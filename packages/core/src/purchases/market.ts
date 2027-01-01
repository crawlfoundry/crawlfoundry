import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { BacklinkPackage, BacklinkPackagePrice, MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { partOf, type Part } from '@crawlfoundry/contracts/agent/market'
import {
  listsPerPurchase,
  MarketDataOrder,
  type SoldArea,
} from '@crawlfoundry/contracts/agent/market-data'
import {
  isFresh,
  isLinkModule,
  marketKey,
  type ProfileModule,
} from '@crawlfoundry/contracts/domain-profile'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { ConfirmMarket, type MarketQuote, type OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import {
  backlinks,
  domainProfile,
  marketAccess,
  marketOrders,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceQuery } from '../access.ts'
import { decimal, units } from '../amount.ts'
import {
  buyMarket,
  currentTerms,
  previewMarket,
  quoteMarketList,
  storedMonths,
} from '../market-orders.ts'
import { standardRows } from '../market-plan.ts'
import { moduleQuery } from '../modules.ts'
import type { SupplierSource } from '../providers/market-supplier.ts'
import { usualPayer } from './payer.ts'
import { purchaseSource, shortPrice, type Offered, type PurchaseDeps } from './source.ts'

type List = MarketDataOrder['lists'][number]
type Line = Offered<unknown>['items'][number]
const moduleOf = Object.fromEntries(
  Object.entries(partOf).map(([module, part]) => [part, module]),
) as Record<Part, ProfileModule>
// Lists whose length the buyer chooses. Figures and histories have their own.
const sized: ReadonlySet<Part> = new Set<Part>([
  ...(['keywords', 'paid_keywords', 'lost_keywords', 'pages', 'rivals', 'keyword_gap'] as const),
  ...(['linking_domains', 'links', 'anchors', 'linked_pages', 'link_gap'] as const),
])
// How the list of orders shows the purchase, as one entry.
const bundles = {
  domains: 'domain',
  competitors: 'competitors',
  backlinks: 'links',
} as const satisfies Record<SoldArea, OrderBundle['kind']>
const today = () => new Date().toISOString().slice(0, 10)
// Lost links and a selection of links are lists of their own, whatever their part is called.
function listModule({ part, lost, linkScope }: List): ProfileModule {
  if (lost) return 'lostLinks'
  if (linkScope) return linkScope === 'one_per_domain' ? 'bestLinks' : 'sourceLinks'
  return moduleOf[part]
}
const listRival = ({ rival, linkScope }: List) =>
  rival ?? (linkScope && linkScope !== 'one_per_domain' ? linkScope : null)

function requestOf(
  { domain, part, rival, package: pack, lost, linkScope }: List,
  { market, rows }: MarketDataOrder,
) {
  const module = moduleOf[part]
  const day = today()
  return QuoteMarket.parse({
    selection: {
      kind: isLinkModule(module) ? 'marketLinks' : 'domainSnapshot',
      ...{ domain, market, from: day, to: day, page: 1 },
    },
    // Whether saved data is current enough is decided below, as in the app. A package takes what
    // the offer itself would reuse.
    refresh: !pack,
    ...(linkScope && { linkScope }),
    ...(lost && { lost }),
    ...(pack && module === 'linkHistory' && { rows: 24 }),
    ...(module !== 'ranked' &&
      module !== 'links' && { report: { type: module, ...(rival && { rival }) } }),
    ...(rows !== null && sized.has(part) && { rows }),
  })
}
const blocks = ({ state }: domainProfile.Order) => ['queued', 'checking'].includes(state)

async function listPrices(
  tx: Tx,
  s: Scope,
  lists: List[],
  wish: MarketDataOrder,
  supplier: SupplierSource | undefined,
) {
  const day = today()
  const saved = new Map<string, domainProfile.Observation[]>()
  const orders = new Map<string, domainProfile.Order[]>()
  for (const domain of new Set(lists.map((list) => list.domain))) {
    saved.set(domain, await domainProfile.observations(tx, s, domain, 2000))
    orders.set(domain, await domainProfile.orders(tx, s, domain))
  }
  const found = []
  for (const list of lists) {
    const module = listModule(list)
    const key = isLinkModule(module) ? 'global' : marketKey(wish.market)
    const rival = listRival(list)
    const same = (row: { module: string; market_key: string | null; rival: string | null }) =>
      row.module === module &&
      row.market_key === key &&
      (row.rival === null ? null : marketDomain(row.rival)) === rival
    const order = orders.get(list.domain)?.find(same)
    const request = requestOf(list, wish)
    const observed = saved.get(list.domain)?.filter((row) => !row.erased) ?? []
    const copy = observed.find((row) => same(row) && row.target_key === null)
    const history =
      list.package && module === 'linkHistory' ? await storedMonths(tx, s, request, supplier) : undefined
    const offer = list.package || request.rows ? previewMarket(s, request, supplier) : undefined
    if (request.rows && offer) request.rows = offer.rows
    const terms = list.package ? currentTerms(s, request, supplier, history) : undefined
    const enough =
      !copy?.partial || (request.rows ?? (list.package ? standardRows('marketLinks') : 0)) <= copy.rows
    const own = list.domain === marketDomain(s.domain)
    const fresh = !!copy && enough && !wish.fresh && isFresh(module, own, copy.observed_day, day)
    const running = order && blocks(order) ? order : undefined
    found.push({
      list,
      module,
      observed,
      copy,
      fresh,
      order: running,
      last: order,
      request,
      terms,
      offer,
    })
  }
  // A package asks for each list what its offer would ask, under both names of the domain.
  const asked = found.flatMap(({ terms }, at) =>
    terms
      ? marketNames(terms.plan.selection.domain).map((domain) => ({
          at,
          plan: { ...terms.plan, selection: { ...terms.plan.selection, domain } },
        }))
      : [],
  )
  const reused = await marketOrders.reusable(
    tx,
    s,
    asked.map(({ plan }) => plan),
  )
  // Without a supplier there is no offer to ask, but a list may still be kept back.
  const held = new Set<string>()
  const unasked = found.filter(({ list, terms }) => list.package && !terms)
  for (const domain of new Set(unasked.map(({ list }) => list.domain)))
    for (const { module } of await backlinks.linksWithheld(tx, s, domain))
      held.add(domain + ' ' + module)
  return found.map(({ observed, terms, offer, ...row }, at) => {
    if (!terms) {
      const kept = !row.copy && !row.list.rival && held.has(row.list.domain + ' ' + row.module)
      return { ...row, withheld: kept, price: offer }
    }
    const id = reused.find((document, i) => document && asked[i]?.at === at)
    const copy = observed.find(({ document_id }) => document_id === id) ?? row.copy
    return { ...row, copy, fresh: !!id && !!copy, withheld: !!id && !copy, price: terms.plan }
  })
}

function standing(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  group: 'keywords' | 'backlinks',
  lists: List[],
  wish: MarketDataOrder,
  supplier: SupplierSource | undefined,
) {
  return moduleQuery(
    group,
    db,
    actor,
    site,
    z.custom<Awaited<ReturnType<typeof listPrices>>>(),
    (tx, s) => listPrices(tx, s, lists, wish, supplier),
  )
}

export function packageLists(
  domain: string,
  rivals: string[],
  packages: BacklinkPackage[],
  referrer?: string,
): List[] {
  if (referrer) return [{ domain, part: 'links', rival: null, package: 'links', linkScope: referrer }]
  const lists: List[] = []
  for (const id of new Set(packages)) {
    const add = (part: Part, target = domain, rival: string | null = null, lost = false) =>
      lists.push({ domain: target, part, rival, package: id, ...(lost && { lost: true as const }) })
    if (id === 'overview') {
      add('link_figures')
      add('link_days')
      add('link_changes')
      add('link_history')
    } else if (id === 'links') {
      add('linking_domains')
      add('links')
      lists.push({ domain, part: 'links', rival: null, package: id, linkScope: 'one_per_domain' })
      add('anchors')
      add('linked_pages')
      add('links', domain, null, true)
    } else {
      for (const rival of new Set(rivals)) {
        add('link_history', rival)
        add('link_gap', domain, rival)
      }
    }
  }
  return lists
}

function packageState(states: string[]) {
  if (states.every((state) => state === 'never')) return 'never'
  if (!states.every((state) => state === 'fresh' || state === 'withheld')) return 'stale'
  return states.includes('withheld') ? 'withheld' : 'fresh'
}

// State and price of one list, without an offer.
const priceOf = ({
  copy,
  fresh,
  withheld,
  order,
  last,
  price,
}: Awaited<ReturnType<typeof listPrices>>[number]) => ({
  date: copy?.observed_day ?? null,
  state: withheld
    ? ('withheld' as const)
    : fresh
      ? ('fresh' as const)
      : copy
        ? ('stale' as const)
        : ('never' as const),
  running: !!order,
  failure:
    last?.state === 'failed' && (!copy || copy.fetched_at < last.created_at)
      ? {
          reason: MarketFailure.safeParse(last.failure).data ?? null,
          ...(last.supplier && { supplier: last.supplier }),
          at: last.created_at,
        }
      : null,
  rows: price?.rows ?? null,
  maximumCents: fresh || withheld || order ? 0 : (price?.maximumCents ?? null),
})

// The single links of some linking domains, one list each.
export async function referrerPrices(
  tx: Tx,
  s: Scope,
  domain: string,
  referrers: string[],
  market: MarketDataOrder['market'],
  supplier?: SupplierSource,
) {
  const lists = referrers.flatMap((referrer) => packageLists(domain, [], ['links'], referrer))
  const found = await listPrices(tx, s, lists, { market, lists, rows: null, fresh: false }, supplier)
  return found.map((entry, i) => ({ referrer: referrers[i]!, ...priceOf(entry) }))
}

export async function packagePrices(
  tx: Tx,
  s: Scope,
  domain: string,
  rivals: string[],
  market: MarketDataOrder['market'],
  supplier?: SupplierSource,
) {
  const ids = BacklinkPackage.options
  const lists = packageLists(domain, rivals, ids)
  const found = await listPrices(tx, s, lists, { market, lists, rows: null, fresh: false }, supplier)
  return ids.map((id) => {
    const parts = found
      .filter(({ list }) => list.package === id)
      .map((entry) => ({
        ...{ domain: entry.list.domain, rival: entry.list.rival, module: entry.module },
        ...priceOf(entry),
      }))
    const unavailable = !parts.length
      ? 'no_rivals'
      : parts.some((p) => p.maximumCents === null)
        ? 'not_configured'
        : null
    const maximumCents = unavailable ? null : parts.reduce((sum, p) => sum + (p.maximumCents ?? 0), 0)
    const dates = parts.flatMap((p) => p.date ?? []).sort()
    return BacklinkPackagePrice.parse({
      id,
      parts,
      maximumCents,
      unavailable,
      date: dates[0] ?? null,
      state: packageState(parts.map((p) => p.state)),
      running: parts.some((p) => p.running),
      selected: maximumCents !== null && maximumCents > 0,
    })
  })
}

// Paid from the balance there is one price for each row, never what the data costs us.
export const perRow = (cents: number, rows: number) =>
  shortPrice(decimal((units(decimal(BigInt(cents), 100n)) + BigInt(rows - 1)) / BigInt(rows)))
type Priced = { part: Part; quote: MarketQuote; coverageCents: number }
// One line for each part.
function items(priced: Priced[]): Line[] {
  return [...Map.groupBy(priced, ({ part }) => part)].map(([part, rows]) => {
    const quantity = rows.reduce((sum, { quote }) => sum + quote.rows, 0)
    const cents = rows.reduce((sum, { quote }) => sum + quote.maximumCents, 0)
    const pricing = rows[0]?.quote.pricing
    return {
      item: part,
      quantity,
      unitPrice: pricing ? shortPrice(pricing.rowUsd) : perRow(cents, quantity),
      fee: pricing ? shortPrice(sumUsd(rows.map(({ quote }) => quote.pricing?.baseUsd ?? '0'))) : null,
      cents,
    }
  })
}

function missingLosses(error: unknown) {
  return (
    error instanceof Fault &&
    error.code === 'not_configured' &&
    error.details.fields?.some(({ path, issue }) => path === 'report.type' && issue === 'lost_keywords')
  )
}

const marketData = (area: SoldArea) => (deps: PurchaseDeps) =>
  purchaseSource({
    kind: `${area}.data`,
    input: MarketDataOrder,
    order: z.array(ConfirmMarket).min(1).max(listsPerPurchase),
    async offer({ db, actor, site }, wish) {
      const supplier = deps.marketSupplier
      const running: string[] = []
      const times: number[] = []
      const priced: Priced[] = []
      let skipped = 0
      const linked = (list: List) => isLinkModule(moduleOf[list.part])
      for (const group of ['keywords', 'backlinks'] as const) {
        const lists = wish.lists.filter((list) => linked(list) === (group === 'backlinks'))
        if (!lists.length) continue
        const found = await standing(db, actor, site, group, lists, wish, supplier)
        for (const { list, fresh, copy, order, request } of found) {
          if (order) running.push(...(order.id ? [order.id] : []))
          else if (fresh && copy) times.push(copy.fetched_at)
          else {
            const result = await quoteMarketList(db, actor, site, request, supplier).catch(
              (error: unknown) => {
                if (list.part !== 'lost_keywords' || wish.lists.length === 1 || !missingLosses(error))
                  throw error
                return null
              },
            )
            if (!result) {
              skipped++
              continue
            }
            if (result.quote.maximumCents) priced.push({ part: partOf[listModule(list)], ...result })
            // Fetched today, also under another name of the domain.
            else if (result.quote.documentId) times.push(Date.parse(today()))
          }
        }
      }
      const quotes = priced.map(({ quote }) => quote)
      const maximumCents = quotes.reduce((sum, quote) => sum + quote.maximumCents, 0)
      const direct = quotes.filter(({ pricing }) => pricing)
      const available = priced.length ? Math.min(...priced.map((list) => list.coverageCents)) : null
      const short = available !== null && available < maximumCents
      const payer = usualPayer(db)
      const balance =
        payer === 'wallet'
          ? await workspaceQuery(db, actor, site, z.int().nullable(), marketAccess.balance)
          : null
      return {
        payer,
        eurPerUsd: direct[0]?.pricing?.eurPerUsd,
        items: items(priced),
        ...(skipped && {
          unsuited: {
            count: skipped,
            reason: 'not_configured' as const,
            part: 'lost_keywords' as const,
          },
        }),
        reused: { count: times.length, times },
        running,
        maximumCents,
        supplierUsd: direct.length
          ? sumUsd(direct.map(({ pricing }) => pricing?.externalUsd ?? '0'))
          : null,
        availableCents: balance,
        budgetCents: quotes.some((quote) => quote.limit?.remainingCents === null) ? null : available,
        // A quote knows the least of balance and limits. The balance tells which of them it is.
        blocked: !short
          ? null
          : payer === 'wallet' && (balance ?? 0) < maximumCents
            ? 'balance'
            : 'limit',
        expiresAt: quotes.length ? Math.min(...quotes.map((quote) => quote.expiresAt)) : 0,
        quotes: quotes.map(({ id }) => ({ source: 'market', id })),
        needs: [],
        order: quotes.length
          ? quotes.map(({ id, priceVersion, maximumCents, pricing }) => ({
              ...{ id, priceVersion, maximumCents, confirmed: true as const },
              ...(pricing && { externalUsd: pricing.externalUsd }),
            }))
          : null,
      }
    },
    async accept({ db, actor, site, quietCents }, orders, key) {
      const bundle = { id: z.uuid().parse(key), kind: bundles[area] }
      for (const order of orders)
        await buyMarket(
          db,
          actor,
          site,
          { ...order, bundle },
          deps.marketSupplier,
          quietCents,
          area === 'backlinks' ? 'marketLinks' : undefined,
        )
    },
  })
export const marketSources = (['domains', 'competitors', 'backlinks'] as const).map(marketData)
