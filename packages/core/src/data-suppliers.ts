import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChooseDataSource,
  ConfirmKeywordData,
  DataSources,
  KeywordDataQuoteRequest,
  SupplierFailure,
  SupplierOrder,
  SupplierOrders,
  suppliedLasts,
  type KeywordDataOrders,
  type KeywordDataQuote,
  type SupplierOffer,
} from '@crawlfoundry/contracts/data-suppliers'
import { keywordIssue } from '@crawlfoundry/contracts/keywords'
import type { BatchQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  dataSuppliers as store,
  keywordDiscovery,
  keywords,
  modules,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, requireBuyer, workspaceCommand, workspaceQuery } from './access.ts'
import { eurOfUsd } from './amount.ts'
import { purchaseRoom } from './keyword-discovery-quote.ts'
import type { keywordBatches } from './keyword-order-batch.ts'
import type { keywordOrderService } from './keyword-orders.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents } from './pricing.ts'
import { seRankingSource, seRankingUnits } from './providers/keyword-supplies.ts'
import { orderKey } from './purchases/order-key.ts'
import { creditCents, exportUnits } from './ranking-sale.ts'
import { markupPercent } from './wallet-purchase.ts'
import { limitCode } from './spending.ts'
import {
  euroCents,
  SupplierTargets,
  type SupplierMetricsPlan,
  type SupplierTarget,
} from './supplier-plan.ts'

const day = 86400000
const quoteMinutes = 10
const quotesPerMinute = 20
// Keywords one purchase asks the second supplier for, like a purchase from the first one.
const mostKeywords = 1000

// Who delivers first. Without a website the choice counts for the installation.
export function dataSourceService(db: Database) {
  function operator(actor: Principal) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return actor
  }
  return {
    installation: (actor: Principal) => db.read(operator(actor), (tx) => store.sources(tx, null)),
    chooseForAll(actor: Principal, raw: unknown) {
      const choice = ChooseDataSource.parse(raw)
      if (choice.supplier === null) throw new Fault('invalid_request')
      return db.write(operator(actor), async (tx) => {
        if ((await store.choose(tx, null, choice)) !== 'ok') throw new Fault('not_configured')
        return store.sources(tx, null)
      })
    },
    website: (actor: Principal, site: WorkspaceId) =>
      workspaceQuery(db, actor, site, DataSources, (tx, s) => store.sources(tx, s.site)),
    choose(actor: Principal, site: WorkspaceId, raw: unknown) {
      const choice = ChooseDataSource.parse(raw)
      if (
        actor.kind !== 'session' &&
        (actor.kind === 'own_agent' || actor.area !== 'sites' || actor.right !== 'write')
      )
        throw new Fault('forbidden')
      return workspaceCommand(db, actor, site, async (tx, s) => {
        if ((await store.choose(tx, s.site, choice)) !== 'ok') throw new Fault('not_configured')
        return store.sources(tx, s.site)
      })
    },
  }
}

// What orders of the first supplier cost at most in euro cents, whoever bills them.
const exposure = (
  rate: string | undefined,
  orders: { maximumCents: number; externalUsd: string | null }[],
) =>
  orders.reduce(
    (sum, { maximumCents, externalUsd }) =>
      sum + (externalUsd !== null && rate ? ceilingCents(eurOfUsd(externalUsd, rate)) : maximumCents),
    0,
  )

type Wish = {
  selection: KeywordDataQuoteRequest['selection']
  fresh: boolean
  // Orders of the first supplier whose gaps are filled. Null: the second supplier leads.
  first: Pick<BatchQuote, 'quotes' | 'running'> | null
}

// The part of the second supplier while nothing has to be bought from it.
const unpriced = { second: null, blocked: null, limit: null, remainingCents: null }

// Search volumes and further figures of keywords from the leading supplier, and once from the
// other one for what is missing. Each supplier keeps its own order and its own receipt.
export function keywordDataService(
  db: Database,
  orders: ReturnType<typeof keywordOrderService>,
  batches: ReturnType<typeof keywordBatches>,
) {
  const rateOf = (s: Scope) => orders.current(s)?.eurPerUsd

  // Prices the second supplier and stores the price for a few minutes.
  async function offer(tx: Tx, s: Scope, wish: Wish) {
    const { first, fresh, selection } = wish
    const counts = { reused: 0, unknown: 0, pending: 0, unsuited: 0, left: 0 }
    const terms = await store.metricOffer(tx, s)
    if (!terms) {
      if (first) return { counts, ...unpriced }
      throw new Fault((await settings.preferences(tx, s)).canBuy ? 'not_configured' : 'forbidden')
    }
    const found = await keywords.bulkSelect(tx, s, selection)
    if (found.status === 'limit_reached') throw new Fault('limit_reached')
    if (selection.kind === 'ids' && found.rows.length !== selection.ids.length)
      throw new Fault('not_found')
    const rows = await store.standing(
      tx,
      s,
      found.rows.map(({ id }) => id),
    )
    const plans = await store.openPlans(tx, s, 'supplier_metrics', SupplierTargets)
    const name = (source: string, key: string) => source + ' ' + key
    const waiting = new Set(plans.flatMap(({ plan }) => plan.targets.map((t) => name(t.source, t.key))))
    const ordered = new Set(
      first?.quotes.flatMap((q) => q.items.filter((i) => i.unit !== null).map((i) => i.id)),
    )
    const now = Date.now()
    const targets = new Map<string, SupplierTarget>()
    for (const row of rows) {
      // A stored volume that nobody measures again leaves no gap.
      if (first && row.filled && !ordered.has(row.id)) continue
      const source = seRankingSource(row.market)
      const own = name(source, row.normalized)
      const lasts = (row.known ? suppliedLasts.known : suppliedLasts.unknown) * day
      if (row.local || keywordIssue(row.phrase, 'metrics')) counts.unsuited++
      else if (waiting.has(own)) counts.pending++
      else if (row.asked_at !== null && now - row.asked_at < lasts && !(fresh && row.known))
        counts[row.known ? 'reused' : 'unknown']++
      // The same term on another device has the same figures and is asked for once.
      else if (targets.has(own)) counts.reused++
      else if (targets.size >= mostKeywords) counts.left++
      else targets.set(own, { id: row.id, phrase: row.phrase, key: row.normalized, source })
    }
    if (!targets.size) return { counts, ...unpriced }
    if (!(await keywordDiscovery.takeUsage(tx, s, quotesPerMinute, 'quote')))
      throw new Fault('rate_limited', { retryAfter: 60 })
    await requireMarketService(db, tx)
    const list = [...targets.values()]
    const requests = [...new Set(list.map(({ source }) => source))].map((source) => ({ source }))
    const { binding, epoch, available } = terms
    const { sale } = binding
    const channel = sale?.channel ?? 'selfhost'
    const most = (count: number) => (sale ? exportUnits(sale, count) : seRankingUnits(count))
    const maximumUnits = requests.reduce(
      (sum, { source }) => sum + most(list.filter((t) => t.source === source).length),
      0,
    )
    const maximumCents = sale
      ? creditCents(sale.channel, maximumUnits, binding.eurPer1000Units)
      : euroCents(maximumUnits, binding.eurPer1000Units)
    const id = randomUUID()
    const expiresAt = Math.min(now + quoteMinutes * 60000, binding.validUntil)
    const plan = {
      ...{ meter: 'seranking', channel, epoch, binding, priceVersion: binding.priceVersion },
      // SQL reads fresh: a volume from a research then fills no gap.
      ...{ targets: list, requests, maximumUnits, fresh },
      after: first ? [...new Set([...first.quotes.map((q) => q.id), ...first.running])] : [],
    } satisfies z.input<typeof SupplierMetricsPlan> & object
    const task = { id, run: null, kind: 'supplier_metrics' as const, plan, maximumCents, expiresAt }
    await keywordDiscovery.insertTask(tx, s, task, now)
    const second: SupplierOffer = {
      ...{ id, supplier: 'seranking', keywords: list.length, units: maximumUnits },
      ...{ eurPer1000Units: binding.eurPer1000Units, maximumCents, expiresAt },
      priceVersion: binding.priceVersion,
      ...(sale && { channel: sale.channel, markupPercent: markupPercent[sale.channel] }),
    }
    const combined = Cents.parse(maximumCents + exposure(rateOf(s), first?.quotes ?? []))
    const { budget, limit: cap, blocked: full } = await purchaseRoom(tx, s, combined)
    const remainingCents =
      available == null
        ? budget.remainingCents
        : Cents.parse(Math.max(0, Math.min(available, budget.remainingCents ?? available)))
    const blocked =
      full || (remainingCents !== null && remainingCents < maximumCents) ? ('limit' as const) : null
    return { counts, second, blocked, limit: cap, remainingCents }
  }

  // Leaves out keywords without a volume of the first supplier that the second one knows.
  // selection null: nothing is left to ask for.
  function covered(
    actor: Principal,
    site: WorkspaceId,
    selection: Wish['selection'],
  ): Promise<{ selection: Wish['selection'] | null; count: number }> {
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await store.sources(tx, s.site)).second) return { selection, count: 0 }
      const found = await keywords.bulkSelect(tx, s, selection)
      if (found.status === 'limit_reached') throw new Fault('limit_reached')
      const all = found.rows.map(({ id }) => id)
      const since = Date.now() - suppliedLasts.known * day
      const filled = new Set(
        (await store.standing(tx, s, all))
          .filter((row) => !row.filled && row.known && (row.asked_at ?? 0) > since)
          .map(({ id }) => id),
      )
      if (!filled.size) return { selection, count: 0 }
      const ids = all.filter((id) => !filled.has(id))
      return { selection: ids.length ? { kind: 'ids', ids } : null, count: filled.size }
    })
  }

  async function quote(actor: Principal, site: WorkspaceId, raw: unknown): Promise<KeywordDataQuote> {
    const request = KeywordDataQuoteRequest.parse(raw)
    const { selection, fresh, fillGaps } = request
    const supplier =
      request.source !== 'leading'
        ? request.source
        : await workspaceQuery(db, actor, site, z.enum(['dataforseo', 'seranking']), (tx, s) =>
            store.leading(tx, s, 'keywordMetrics'),
          )
    // What the other supplier filled lately stays: asking the leading one again would only cost.
    const kept =
      supplier === 'dataforseo' && request.source === 'leading' && !fresh
        ? await covered(actor, site, selection)
        : { selection, count: 0 }
    const first =
      supplier === 'dataforseo' && kept.selection
        ? await batches.quote(actor, site, {
            ...{ kind: 'metrics', depth: null, fresh },
            selection: kept.selection,
          })
        : null
    const none = { reused: 0, unknown: 0, pending: 0, unsuited: 0, left: 0 }
    const { rate, counts, second, blocked, limit, remainingCents } = await moduleCommand(
      'keywords',
      db,
      actor,
      site,
      async (tx, s) => ({
        rate: rateOf(s),
        ...(supplier === 'dataforseo' && (!first || !fillGaps)
          ? { counts: { ...none, reused: kept.count }, ...unpriced }
          : await offer(tx, s, { selection, fresh, first })),
      }),
    )
    const ends = [first?.expiresAt, second?.expiresAt].filter((at) => at != null)
    const maximumCents = Cents.parse(exposure(rate, first?.quotes ?? []) + (second?.maximumCents ?? 0))
    const short = second?.channel && remainingCents !== null && maximumCents > remainingCents
    return {
      ...{ workspaceId: site, supplier, first, second, counts, remainingCents, maximumCents },
      limit: limit ?? first?.limit ?? null,
      blocked: first?.blocked ?? (short ? 'limit' : blocked),
      expiresAt: ends.length ? Math.min(...ends) : null,
    }
  }

  // Admits the price of the second supplier once.
  function admitSecond(
    actor: Principal,
    site: WorkspaceId,
    key: string,
    { id, maximumCents, priceVersion }: NonNullable<ConfirmKeywordData['second']>,
  ) {
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      const task = await keywordDiscovery.task(tx, s.site, id)
      if (task?.kind !== 'supplier_metrics') throw new Fault('not_found')
      if (task.state === 'quoted') await requireMarketService(db, tx)
      const decision = await keywordDiscovery.admit(tx, s, id, key, maximumCents, priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, maximumCents))
      if (decision === 'channel') throw new Fault('conflict', { reason: 'sale_closed' })
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok') {
        // Somebody ordered a part of it after this price was made.
        const mine = new Set(SupplierTargets.parse(task.plan).targets.map((t) => t.source + ' ' + t.key))
        const since = await keywordDiscovery.orderedSince(tx, s, task)
        const taken = since.flatMap((plan) => SupplierTargets.parse(plan).targets)
        if (taken.some((t) => mine.has(t.source + ' ' + t.key))) throw new Fault('conflict')
        await keywordDiscovery.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
      }
      return id
    })
  }

  // The orders of the first supplier come first. Refused there, the second one is not bought either.
  async function confirm(
    actor: Principal,
    site: WorkspaceId,
    key: string,
    raw: unknown,
  ): Promise<KeywordDataOrders> {
    requireBuyer(actor)
    const consent = ConfirmKeywordData.parse(raw)
    const purchase = z.uuid().parse(key)
    const rate = await moduleQuery('keywords', db, actor, site, z.string().nullable(), (_, s) =>
      Promise.resolve(rateOf(s) ?? null),
    )
    const sum =
      exposure(rate ?? undefined, consent.first?.orders ?? []) + (consent.second?.maximumCents ?? 0)
    // The person agreed to one sum. It has to be the one of the parts.
    if (sum !== consent.maximumCents) throw new Fault('conflict')
    const second = consent.second
    const secondKey = second && orderKey(purchase, ['seranking', second])
    if (!consent.first)
      return {
        ...{ workspaceId: site, first: null, open: null },
        second: second && secondKey ? await admitSecond(actor, site, secondKey, second) : null,
      }
    const first = await batches.admit(actor, site, purchase, consent.first)
    const done = { workspaceId: site, first, second: null, open: null }
    if (!second || !secondKey) return done
    if (first.state === 'partial') return { ...done, open: first.reason }
    try {
      return { ...done, second: await admitSecond(actor, site, secondKey, second) }
    } catch (error) {
      if (!(error instanceof Fault)) throw error
      return { ...done, open: error.code }
    }
  }

  // Purchases from the second supplier that run or ended within the last 30 days.
  function list(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, SupplierOrders, async (tx, s) => {
      const rows = await keywordDiscovery.recent(tx, s, ['supplier_metrics'], Date.now() - 30 * day)
      return { items: rows.map(orderOf) }
    })
  }
  return { quote, confirm, list }
}

const Progress = z.object({
  asked: z.int().default(0),
  delivered: z.int().default(0),
  reason: SupplierFailure.nullable().default(null),
})
function orderOf(row: keywordDiscovery.TaskRow): SupplierOrder {
  const { asked, delivered, reason } = Progress.parse(row.progress)
  const plan = z
    .object({
      targets: z.array(z.unknown()),
      after: z.array(z.string()),
      channel: z.enum(['selfhost', 'cloud', 'connect']).default('selfhost'),
    })
    .parse(row.plan)
  return SupplierOrder.parse({
    ...{ id: row.id, supplier: 'seranking', state: row.state, gaps: plan.after.length > 0 },
    ...(plan.channel !== 'selfhost' && { channel: plan.channel }),
    ...{ keywords: plan.targets.length, asked, delivered, reason },
    ...{ maximumCents: row.maximum_cents, chargedCents: row.charged_cents, heldCents: row.held_cents },
    ...{ acceptedAt: row.accepted_at, finishedAt: row.finished_at, canCancel: row.can_cancel },
  })
}
