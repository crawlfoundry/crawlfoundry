import {
  attentionDays,
  attentionItems,
  AttentionCause,
  AttentionQuery,
  failureCause,
  OrderAttention,
  type AttentionGroup,
  type AttentionState,
} from '@crawlfoundry/contracts/order-attention'
import { SiteCrawl } from '@crawlfoundry/contracts/audit'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import {
  bind,
  orderAttention,
  sessionScope,
  supplierOutage,
  type Database,
  type MissedCrawl,
  type MissedPurchase,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { currentView, orgVersions } from './audit.ts'
import { Fault } from './access.ts'
import { previewMarket, storedMonths } from './market-orders.ts'
import type { SupplierSource } from './providers/market-supplier.ts'

const dayMs = 86400000
// A part that arrived counts for the progress this long, only while others run.
const settledMs = 3600000
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10)

// The same period moved to end today, since a supplier only reads current data.
function periodToday({ from, to }: { from: string; to: string }, now: number) {
  const today = isoDay(now)
  if (to >= today) return { from, to }
  return { from: isoDay(Date.parse(from) + Date.parse(today) - Date.parse(to)), to: today }
}

function purchaseState(orders: MissedPurchase[], now: number): AttentionState | null {
  const [newest] = orders
  if (!newest) return null
  if (newest.status === 'failed')
    // Data of the same day or later is there already. Only its refresh failed.
    return orders.some((o) => o.status === 'completed' && o.detail.to >= newest.detail.to)
      ? null
      : 'open'
  if (newest.status === 'queued' || newest.status === 'checking') return 'running'
  if (newest.status === 'completed' && (newest.detail.finishedAt ?? 0) > now - settledMs) return 'done'
  // Stopped by a person, settled earlier or still being clarified in the list.
  return null
}

type Bucket = Omit<AttentionGroup, 'charged' | 'open' | 'running' | 'done'> & {
  cents: number
  usd: { amount: string; cents: number | null }[]
  unclear: boolean
}

type Allow = (
  area: 'rankings' | 'keywords' | 'audit' | 'backlinks' | 'domains',
  right: 'read' | 'buy',
) => boolean

async function reports(
  tx: Tx,
  s: Scope,
  purchases: MissedPurchase[],
  bucket: (cause: AttentionCause) => Bucket,
  now: number,
  supplier?: SupplierSource,
  allow?: Allow,
) {
  for (const orders of Map.groupBy(purchases, (order) => order.key).values()) {
    const newest = orders[0]
    const missed = orders.find((order) => order.status === 'failed')
    const state = purchaseState(orders, now)
    if (!newest || !missed || !state) continue
    const area = missed.kind === 'marketLinks' ? 'backlinks' : 'domains'
    if (allow && !allow(area, 'read')) continue
    const payer = !allow || allow(area, 'buy')
    const { detail } = missed
    // Failures from before the reasons were stored: unsent ones had missed their turn.
    const cause = detail.failure
      ? failureCause[detail.failure]
      : detail.sentAt === null
        ? 'unsent'
        : 'lost'
    const group = bucket(cause)
    if (group.reports.length >= attentionItems) continue
    const base: QuoteMarket = {
      selection: {
        kind: missed.kind,
        domain: detail.domain,
        market: detail.market,
        ...periodToday(detail, now),
        page: 1,
      },
      refresh: false,
      rows: detail.rows,
      ...(detail.report && { report: detail.report }),
    }
    const price =
      state === 'open'
        ? previewMarket(s, base, supplier, await storedMonths(tx, s, base, supplier))
        : undefined
    const maximumCents = state === 'running' ? newest.detail.maximumCents : (price?.maximumCents ?? null)
    group.reports.push({
      workspaceId: s.site,
      state,
      at: missed.at,
      request: price ? { ...base, rows: price.rows, previewId: price.previewId } : base,
      maximumCents: payer ? maximumCents : null,
      ...(newest.detail.bundle && { bundle: newest.detail.bundle }),
    })
    if (!payer) {
      group.unclear = true
      continue
    }
    for (const order of orders) {
      if (order.status !== 'failed') continue
      const { chargedCents, actualUsd } = order.detail
      // A direct account is billed in USD by the supplier. The cents only track its budget.
      if (chargedCents === null || actualUsd === null) group.unclear = true
      else if (actualUsd !== undefined)
        group.usd.push({ amount: actualUsd, cents: order.detail.budget?.usedCents ?? null })
      else group.cents += chargedCents
    }
  }
}

function crawlRequest({ input, free }: MissedCrawl) {
  if (!free) return null
  const { pageLimit, scope, crawl, urls, rendering, assets } = input
  return (
    SiteCrawl.safeParse({
      pageLimit,
      assets: !!assets,
      ...(scope && { scope }),
      ...(crawl && { crawl }),
      ...(urls && { urls }),
      ...(rendering && { rendering }),
    }).data ?? null
  )
}

const failedCrawl = (run: MissedCrawl | undefined): run is MissedCrawl =>
  !!run && ['failed', 'blocked', 'unresolved'].includes(run.status)
const activeCrawl = (run: MissedCrawl | undefined) =>
  !!run && ['queued', 'running', 'acceptance_unknown'].includes(run.status)

// What the person ordered and still misses, grouped by cause over every website
// the person may see. Read only: it places no order and creates no offer.
export async function ordersAttention(
  db: Database,
  actor: Principal,
  input: AttentionQuery,
  supplier?: SupplierSource,
  now = Date.now(),
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const query = AttentionQuery.parse(input)
  const { collect, finish } = attention(now, supplier)
  const access = await db.read(actor, async (tx) => {
    const snapshot = await sessionScope(tx)
    if (currentView(snapshot.scopes) !== query.view) throw new Fault('conflict')
    const scopes = snapshot.scopes.filter(
      (s) =>
        (!query.workspaceId || query.workspaceId === s.site) &&
        (!query.organizationId || query.organizationId === s.org),
    )
    if (!scopes.length && (query.workspaceId || query.organizationId)) throw new Fault('not_found')
    for (const s of scopes) {
      await bind(tx, s, 'read')
      await collect(tx, s)
    }
    return { stamp: orgVersions(snapshot).orgAccess, outage: await supplierOutage(tx) }
  })
  const current = await db.read(actor, (tx) => sessionScope(tx, 'revisions'))
  if (currentView(current.scopes) !== query.view || orgVersions(current).orgAccess !== access.stamp)
    throw new Fault('conflict')
  return finish(access.outage)
}

export function attention(now: number, supplier?: SupplierSource) {
  const buckets = new Map<AttentionCause, Bucket>()
  const bucket = (cause: AttentionCause) => {
    const known = buckets.get(cause)
    if (known) return known
    const next = { cause, reports: [], rankings: [], crawls: [], cents: 0, usd: [], unclear: false }
    buckets.set(cause, next)
    return next
  }
  async function collect(tx: Tx, s: Scope, allow?: Allow) {
    const missed = await orderAttention(tx, s, now - attentionDays * dayMs)
    await reports(tx, s, missed.purchases, bucket, now, supplier, allow)
    const costs = new Set<string>()
    for (const order of allow && !allow('rankings', 'read') ? [] : missed.rankings) {
      const group = bucket('rankings')
      if (group.rankings.length >= attentionItems) break
      // Tracking needs a tracked keyword. An untracked one is measured once.
      const tracking = order.kind === 'tracking' && order.items.every((item) => item.tracked)
      group.rankings.push({
        workspaceId: s.site,
        state: order.running ? 'running' : 'open',
        at: order.at,
        request: {
          kind: tracking ? 'tracking' : 'serp',
          depth: order.depth,
          fresh: true,
          targets: order.items.map(({ id, version }) => ({ id, version })),
        },
        phrases: order.items.map((item) => item.phrase),
        ...(order.ordered !== null && { ordered: order.ordered }),
      })
      if (costs.has(order.operation_id)) continue
      costs.add(order.operation_id)
      if (allow && !allow(order.kind === 'tracking' ? 'rankings' : 'keywords', 'buy'))
        group.unclear = true
      else if (order.external !== null) group.usd.push({ amount: order.external, cents: order.used })
      else if (order.charged === null) group.unclear = true
      else group.cents += order.charged
    }
    const [newest, before] = allow && !allow('audit', 'read') ? [] : missed.crawls
    const run = failedCrawl(newest) ? newest : activeCrawl(newest) ? before : undefined
    if (failedCrawl(run)) {
      const group = bucket('crawl')
      if (allow && !allow('audit', 'buy')) group.unclear = true
      group.crawls.push({
        workspaceId: s.site,
        state: run === newest ? 'open' : 'running',
        at: run.at,
        reason: run.reason,
        request: crawlRequest(run),
      })
    }
  }
  function finish(outage: OrderAttention['outage']) {
    const groups = AttentionCause.options.flatMap((cause) => {
      const found = buckets.get(cause)
      if (!found) return []
      const { cents, usd, unclear, ...lists } = found
      const size = (state: AttentionState) =>
        lists.reports.filter((item) => item.state === state).length +
        lists.crawls.filter((item) => item.state === state).length +
        lists.rankings
          .filter((item) => item.state === state)
          .reduce((sum, item) => sum + item.phrases.length, 0)
      const open = size('open')
      // An order that cost nothing needs no rate.
      const paid = usd.filter(({ amount }) => /[1-9]/.test(amount))
      const known = paid.every((part) => part.cents !== null)
      const usdCents = paid.reduce((sum, part) => sum + (part.cents ?? 0), 0)
      const running = size('running')
      // Nothing left to do or to wait for: the cause disappears.
      if (!open && !running) return []
      return [
        {
          ...lists,
          open,
          running,
          done: size('done'),
          charged: unclear
            ? null
            : {
                cents,
                usd: sumUsd(usd.map(({ amount }) => amount)),
                ...(known && paid.length > 0 && { usdCents }),
              },
        },
      ]
    })
    return OrderAttention.parse({ groups, outage })
  }
  return { collect, finish }
}
