import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ResearchDataOrder } from '@crawlfoundry/contracts/agent/research-data'
import {
  CandidateKey,
  ConfirmDiscovery,
  type DiscoveryKind,
  type DiscoveryQuote,
  RunNumber,
  metricAge,
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  keywordDiscovery as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { decimal, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { candidateFilter } from '../keyword-discovery-enrich.ts'
import { currentRun, findRun } from '../keyword-discovery-runs.ts'
import { keywordDiscoveryService } from '../keyword-discovery.ts'
import { moduleQuery } from '../modules.ts'
import { suppliesIdeas } from '../supplier-ideas.ts'
import { usualPayer } from './payer.ts'
import { purchaseSource, shortPrice, type Offered, type PurchaseDeps } from './source.ts'

type Wish = ResearchDataOrder['wish']
type Line = Offered<unknown>['items'][number]

const names = {
  metrics: 'keyword_metrics',
  related: 'related_keywords',
  competitor: 'competitor_keywords',
  fanout: 'ai_question',
} as const satisfies Record<DiscoveryKind, string>
const lineNames: Record<string, string> = {
  relatedKeywords: 'related_searches',
  keywordSuggestions: 'keyword_suggestions',
  keywordIdeas: 'keyword_ideas',
}

// Parts that add up to the maximum, however each of them rounds.
export function shares(maximumCents: number, amounts: bigint[]) {
  const total = amounts.reduce((sum, amount) => sum + amount, 0n)
  let seen = 0n
  let given = 0
  return amounts.map((amount) => {
    seen += amount
    const upTo = total ? Number((BigInt(maximumCents) * seen) / total) : 0
    const part = upTo - given
    given = upTo
    return part
  })
}
function items(quote: DiscoveryQuote): Line[] {
  const { kind, lines, maximumCents, purchased } = quote
  const name = names[kind]
  // Its account bills in euros, every row at the same price.
  if (quote.supplier === 'seranking')
    return [
      {
        item: 'second_source',
        quantity: purchased,
        unitPrice: shortPrice(lines[0]?.unitPrice ?? '0'),
        fee: null,
        cents: maximumCents,
      },
    ]
  // Paid from the balance there is one price, never what the data costs us.
  if (!lines.length)
    return [
      {
        item: name,
        quantity: purchased,
        unitPrice: shortPrice(
          decimal(
            (units(decimal(BigInt(maximumCents), 100n)) + BigInt(purchased - 1)) / BigInt(purchased),
          ),
        ),
        fee: null,
        cents: maximumCents,
      },
    ]
  // 'metrics:request' and 'metrics:row' are the two parts of one price.
  const parts = new Map<string, { rows: number; price: string; fee: bigint }>()
  for (const { id, quantity, unitPrice } of lines) {
    const [product = id, part] = kind === 'fanout' ? [id] : id.split(':')
    const found = parts.get(product) ?? { rows: 0, price: '0', fee: 0n }
    if (part === 'request') found.fee = units(unitPrice) * BigInt(quantity)
    else Object.assign(found, { rows: quantity, price: unitPrice })
    parts.set(product, found)
  }
  const priced = [...parts]
  const amounts = priced.map(([, { rows, price, fee }]) => units(price) * BigInt(rows) + fee)
  const cents = shares(maximumCents, amounts)
  return priced.map(([product, { rows, price, fee }], index) => ({
    item: lineNames[product] ?? name,
    quantity: Math.max(1, rows),
    unitPrice: shortPrice(price),
    fee: fee ? shortPrice(decimal(fee)) : null,
    cents: cents[index] ?? 0,
  }))
}

const Ordered = z.object({
  keys: z.array(z.string()).optional(),
  domain: z.string().optional(),
  requests: z.array(z.object({ product: z.string() })).optional(),
  prompts: z.array(z.object({ text: z.string() })).optional(),
})
// What of this wish is on its way already. Related keywords are compared by the service.
function pending(open: store.OpenOrder[], run: store.RunRow, wish: Wish, own: string) {
  const same = open.filter(
    (order) =>
      order.kind === wish.kind && order.market === run.market && order.language === run.language,
  )
  const read = (order: store.OpenOrder) => Ordered.safeParse(order.plan).data ?? {}
  if (wish.kind === 'metrics') {
    const keys = new Set(wish.keys)
    const orders = same.filter((order) => read(order).keys?.some((key) => keys.has(key)))
    return { orders, keys: new Set(orders.flatMap((order) => read(order).keys ?? [])), all: false }
  }
  const orders = same.filter((order) => {
    const { domain, requests, prompts } = read(order)
    if (order.run !== run.id) return false
    if (wish.kind === 'related' && wish.supplier) return order.plan.meter === wish.supplier
    if (wish.kind === 'competitor')
      return (
        domain === marketDomain(wish.domain) &&
        (requests?.[0]?.product === 'gap') === (wish.gapOnly && domain !== own)
      )
    if (wish.kind === 'fanout')
      return !wish.prompts || wish.prompts.some((text) => prompts?.some((p) => p.text === text))
    return true
  })
  return { orders, keys: new Set<string>(), all: wish.kind !== 'related' && orders.length > 0 }
}
// When the free part was measured, as far as the research knows.
async function measuredAt(tx: Tx, s: Scope, run: store.RunRow, wish: Wish) {
  const { site } = s
  const since = Date.now() - metricAge
  if (wish.kind === 'metrics') {
    const keys = wish.keys ?? []
    const rows = await store.candidatesByKey(tx, site, run, keys)
    return rows.flatMap(({ fetched_at, measured_at }) =>
      measured_at !== null && fetched_at !== null && fetched_at >= since ? [measured_at] : [],
    )
  }
  if (wish.kind !== 'related') return []
  const second = wish.supplier ? wish.supplier === 'seranking' : await suppliesIdeas(tx, s)
  const ideas = second ? 'supplier_ideas' : 'related'
  return (await store.tasks(tx, site, run.id)).flatMap(({ kind, finished_at }) =>
    kind === ideas && finished_at !== null && finished_at >= since ? [finished_at] : [],
  )
}

// Figures and more keywords for one research, each as in the dialogs of the app.
export const researchData = ({ research }: PurchaseDeps) =>
  purchaseSource({
    kind: 'research.data',
    input: ResearchDataOrder,
    order: ConfirmDiscovery.extend({ run: RunNumber }),
    async offer({ db, actor, site }, { run: number, wish: wanted, fresh }) {
      if (!research) throw new Fault('not_configured')
      const wish = wanted.kind === 'metrics' ? { ...wanted, fresh } : wanted
      const known = await moduleQuery(
        'keywords',
        db,
        actor,
        site,
        z.custom<{
          open: ReturnType<typeof pending>
          times: number[]
          balance: number | null
        }>(),
        async (tx, s) => {
          const run = await findRun(tx, s, number, false)
          return {
            open: pending(await store.openOrders(tx, s.site), run, wish, marketDomain(s.domain)),
            times: await measuredAt(tx, s, run, wish),
            balance: db.serviceMode === 'cloud' ? await store.balance(tx, s) : null,
          }
        },
      )
      const { open, times } = known
      const running = open.orders.map(({ id }) => id)
      const free = (count: number, payer: Offered<never>['payer']) => ({
        payer,
        items: [],
        reused: { count, times: count && !fresh ? times : [] },
        running,
        maximumCents: 0,
        supplierUsd: null,
        availableCents: known.balance,
        blocked: null,
        expiresAt: 0,
        quotes: [],
        needs: [],
        order: null,
      })
      const usual = usualPayer(db)
      const keys = wish.kind === 'metrics' ? wish.keys?.filter((key) => !open.keys.has(key)) : undefined
      if (open.all || (running.length && keys && !keys.length)) return free(0, usual)
      const service = keywordDiscoveryService(db, research)
      const quote = await service.quote(actor, site, number, keys ? { ...wish, keys } : wish)
      const payer = quote.connect ? 'connect' : quote.payer === 'wallet' ? 'wallet' : 'supplier'
      const details = {
        ...(quote.connect && { availableCents: quote.connect.availableCents }),
        ...(quote.omitted && { omitted: quote.omitted }),
        ...(quote.emptyCents !== undefined && { emptyCents: quote.emptyCents }),
      }
      if (!quote.purchased) return { ...free(quote.reused, payer), ...details }
      return {
        ...free(quote.reused, payer),
        ...details,
        items: items(quote),
        maximumCents: quote.maximumCents,
        supplierUsd: quote.externalUsd,
        eurPerUsd: quote.eurPerUsd ?? undefined,
        blocked: quote.blocked === 'balance' ? 'balance' : quote.blocked ? 'limit' : null,
        expiresAt: quote.expiresAt,
        quotes: [{ source: 'discovery', id: quote.id }],
        order: {
          run: number,
          id: quote.id,
          maximumCents: quote.maximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true as const,
        },
      }
    },
    async accept({ db, actor, site }, { run, ...consent }, key) {
      if (!research) throw new Fault('not_configured')
      await keywordDiscoveryService(db, research).confirm(actor, site, run, key, consent)
    },
  })

// The keywords of a research a preview names, at most as many as one purchase takes. A filter
// or no choice puts those without current figures first.
export function researchKeys(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  number: number,
  { keys, filter, most }: { keys?: string[]; filter?: object; most: number },
) {
  return currentRun(db, actor, site, number, z.array(CandidateKey), async (tx, s, run) => {
    if (keys) {
      const wanted = [...new Set(keys)]
      const found = await store.candidatesByKey(tx, s.site, run, wanted)
      if (found.length !== wanted.length) throw new Fault('not_found')
      return wanted
    }
    const rows = await store.candidateList(tx, s.site, run, candidateFilter(filter ?? {}))
    const since = Date.now() - metricAge
    const current = (row: store.CandidateRow) => row.fetched_at !== null && row.fetched_at >= since
    return [...rows.filter((row) => !current(row)), ...rows.filter(current)]
      .slice(0, Math.min(most, runLimits.metricsPerOrder))
      .map((row) => row.key)
  })
}
