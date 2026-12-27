import { isDeepStrictEqual } from 'node:util'
import { locationName } from './providers/keyword-data.ts'
import { Cents } from '@crawlfoundry/contracts/access'
import type { Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  type OrderId,
  type QuoteItem,
  type QuoteRequest,
  type KeywordQuote,
  type QuoteLine,
  OrderPlan,
  RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Scope } from '@crawlfoundry/database'
import { purchaseKey } from './keyword-key.ts'
import { Fault } from './access.ts'
import { prepareKeywordData } from './providers/keyword-data.ts'
import { decimal, units } from './amount.ts'
import { ceilingCents, quotedUnitPrice, quotePrice } from './pricing.ts'

import { rateScope } from './providers/dataforseo-config.ts'
export { rateScope, purchaseKey }

const day = 86400000
export function pricedUnits(items: QuoteItem[]) {
  return items.filter((item) => item.unit === item.id).map((item) => item.id)
}

// An order holds at most 100 keywords. A larger purchase is split into orders of that
// size, and keywords that share one purchase stay in the same order. Keyword data is
// ordered per country and language.
export const orderSize = 100
export function orderChunks(
  site: WorkspaceId,
  kind: KeywordQuote['kind'],
  keywords: readonly Keyword[],
): Keyword[][] {
  const markets = new Map<string, Map<string, Keyword[]>>()
  for (const keyword of keywords) {
    const market = kind === 'metrics' ? keyword.market + '/' + keyword.language : ''
    const groups = markets.get(market) ?? new Map<string, Keyword[]>()
    markets.set(market, groups)
    const key = purchaseKey(site, kind, keyword)
    const group = groups.get(key)
    if (group) group.push(keyword)
    else groups.set(key, [keyword])
  }
  const chunks: Keyword[][] = []
  for (const groups of markets.values()) {
    let current: Keyword[] = []
    for (const group of groups.values()) {
      if (current.length > 0 && current.length + group.length > orderSize) {
        chunks.push(current)
        current = []
      }
      current.push(...group)
    }
    if (current.length > 0) chunks.push(current)
  }
  return chunks
}

// Whether an order of this kind may contain the keyword at all.
export function orderable(kind: KeywordQuote['kind'], depth: KeywordQuote['depth'], keyword: Keyword) {
  try {
    prepareKeywordData({ kind, tag: keyword.id, keywords: [keyword], ...(depth ? { depth } : {}) })
    return true
  } catch {
    return false
  }
}

// Bought values are reused for this long unless a new measurement is asked for.
export const readingLasts = { metrics: 30 * day, serp: day } as const
export function currentReading(kind: KeywordQuote['kind'], at: number | undefined, now: number) {
  return at !== undefined && at <= now && now - at < readingLasts[kind === 'metrics' ? kind : 'serp']
}

// Protection against shortened result lists costs one page per lookup,
// whatever the depth. Keyword data has none.
export function basis(
  rates: RateCard,
  kind: KeywordQuote['kind'],
  depth: KeywordQuote['depth'],
  quantity: number,
  protect = false,
) {
  const metrics = kind === 'metrics'
  return quotePrice({
    priceVersion: rates.priceVersion,
    channel: rates.channel,
    currency: 'USD',
    eurPerUnit: rates.eurPerUsd,
    lines: [
      ...(metrics ? [{ id: 'request', quantity: 1, unitPrice: rates.metricsBase }] : []),
      {
        id: 'result',
        quantity,
        unitPrice: metrics
          ? rates.metricsEach
          : depth === 100
            ? rates.serp100
            : decimal(units(rates.serp10) * BigInt((depth ?? 10) / 10)),
      },
      ...(protect && !metrics ? [{ id: 'protection', quantity, unitPrice: rates.serp10 }] : []),
    ],
  })
}

// The price of one offer. Measurement and protection are rounded together, the
// possible second measurement separately because it becomes an order of its own.
export function price(
  rates: RateCard,
  kind: KeywordQuote['kind'],
  depth: KeywordQuote['depth'],
  quantity: number,
  protect = false,
  rechecks = 0,
) {
  const first = basis(rates, kind, depth, quantity, protect)
  const own = rates.channel === 'selfhost'
  const cents = (p: typeof first) => (own ? ceilingCents(p.purchase.totalEur) : p.maximumCents)
  const exposure = ceilingCents(first.purchase.totalEur)
  const usd = (p: typeof first) => (own ? p.purchase.total : null)
  const single = {
    maximumCents: first.maximumCents,
    exposureCents: exposure,
    externalUsd: usd(first),
  }
  if (!protect || kind === 'metrics') return { ...single, ordered: single }
  const plain = basis(rates, kind, depth, quantity)
  const lines: QuoteLine[] = [
    {
      id: 'measurement',
      quantity,
      unit: quotedUnitPrice(first, 'result'),
      cents: cents(plain),
      externalUsd: usd(plain),
    },
    {
      id: 'protection',
      quantity,
      unit: quotedUnitPrice(first, 'protection'),
      cents: Cents.parse(cents(first) - cents(plain)),
      externalUsd: own ? decimal(units(first.purchase.total) - units(plain.purchase.total)) : null,
    },
  ]
  if (!rechecks) return { ...single, ordered: single, lines }
  const second = basis(rates, kind, depth, rechecks, true)
  const recheck = {
    quantity: rechecks,
    maximumCents: second.maximumCents,
    exposureCents: ceilingCents(second.purchase.totalEur),
    externalUsd: usd(second),
  }
  lines.push({
    id: 'recheck',
    quantity: rechecks,
    unit: quotedUnitPrice(second, 'result', 'protection'),
    cents: cents(second),
    externalUsd: usd(second),
  })
  return {
    maximumCents: Cents.parse(single.maximumCents + recheck.maximumCents),
    exposureCents: Cents.parse(single.exposureCents + recheck.exposureCents),
    externalUsd: own ? decimal(units(first.purchase.total) + units(second.purchase.total)) : null,
    // What this order itself may cost, without the second measurement.
    ordered: single,
    lines,
    recheck,
  }
}

// The same items of several orders as one list.
export function sumLines(orders: QuoteLine[][]) {
  return (['measurement', 'protection', 'recheck'] as const).flatMap((id) => {
    const same = orders.flatMap((lines) => lines.filter((line) => line.id === id))
    const [first] = same
    if (!first) return []
    return {
      id,
      quantity: same.reduce((sum, line) => sum + line.quantity, 0),
      unit: first.unit,
      cents: Cents.parse(same.reduce((sum, line) => sum + line.cents, 0)),
      externalUsd:
        first.externalUsd === null
          ? null
          : decimal(same.reduce((sum, line) => sum + units(line.externalUsd ?? '0'), 0n)),
    }
  })
}

export function breakdown(rates: RateCard, { kind, depth }: Pick<KeywordQuote, 'kind' | 'depth'>) {
  const single = basis(rates, kind, depth, 1, true)
  return {
    request: quotedUnitPrice(single, 'request'),
    lookup: quotedUnitPrice(single, 'result'),
    ...(kind === 'metrics' ? {} : { protection: quotedUnitPrice(single, 'protection') }),
  }
}

export function batch(plan: OrderPlan, rows: Keyword[]) {
  const q = plan.quote
  const terms = new Map(rows.map((term) => [term.id, term]))
  const keywords = pricedUnits(q.items).map((id) => {
    const term = terms.get(id)
    if (!term) throw new Fault('conflict')
    return term
  })
  return prepareKeywordData({
    kind: q.kind,
    tag: q.id,
    keywords,
    ...(q.depth ? { depth: q.depth } : {}),
    ...(q.protect ? { protect: true } : {}),
  })
}

// Which keywords could lose a known position. An offer passes their IDs, the
// check before sending the frozen number. Only paid lookups count.
export type Safeguard = { protect: boolean; rechecks: number | ReadonlySet<KeywordId> }

type MeasurementTime = { at: number; fetchedAt?: number | null | undefined }

export function preparePlan(
  scope: Pick<Scope, 'site' | 'org'>,
  id: OrderId,
  card: RateCard,
  request: QuoteRequest,
  rows: Keyword[],
  measured: ReadonlyMap<KeywordId, MeasurementTime>,
  now: number,
  pending?: ReadonlySet<string>,
  safeguard: Safeguard = { protect: false, rechecks: 0 },
) {
  const rates = RateCard.parse(card)
  if (rates.validUntil <= now) throw new Fault('unavailable')
  const { kind, depth, fresh, targets } = request
  const terms = new Map(rows.map((term) => [term.id, term]))
  const first = rows[0]
  if (!first || targets.length !== rows.length) throw new Fault('not_found')
  const unique = new Map<string, KeywordId>()
  const items = targets.map((target) => {
    const term = terms.get(target.id)
    if (!term || term.version !== target.version) throw new Fault('conflict')
    // Keyword data is national. Search results and rankings measure the
    // named place through the same purchase path.
    if (
      (term.location !== null &&
        (kind === 'metrics' || !locationName.safeParse(term.location).success)) ||
      (kind === 'tracking' && !term.tracked) ||
      (kind === 'metrics' && (term.market !== first.market || term.language !== first.language))
    )
      throw new Fault('invalid_request')
    const known = measured.get(term.id)
    const item = {
      ...target,
      measuredAt: known?.at ?? null,
      ...(known?.fetchedAt && { fetchedAt: known.fetchedAt }),
    }
    if (!fresh && currentReading(kind, known?.fetchedAt ?? known?.at, now))
      return { ...item, unit: null }
    const key = purchaseKey(scope.site, kind, term)
    if (pending?.has(key)) return { ...item, unit: null, pending: true }
    const unit = unique.get(key) ?? term.id
    unique.set(key, unit)
    return { ...item, unit }
  })
  const protect = safeguard.protect && kind !== 'metrics'
  const { rechecks } = safeguard
  const second = !protect
    ? 0
    : typeof rechecks === 'number'
      ? rechecks
      : new Set(items.flatMap((item) => (item.unit && rechecks.has(item.id) ? [item.unit] : []))).size
  if (!Number.isInteger(second) || second < 0 || second > unique.size) throw new Fault('conflict')
  const offer = unique.size ? price(rates, kind, depth, unique.size, protect, second) : null
  // Persist the confirmation ceiling for each deliverable quantity. SQL
  // determines the quantity from successfully saved, distinct payable rows.
  const charges = [Cents.parse(0)]
  for (let n = 1; n <= unique.size; n++) charges.push(basis(rates, kind, depth, n, protect).maximumCents)
  const recheckCharges = [Cents.parse(0)]
  for (let n = 1; n <= second; n++) recheckCharges.push(basis(rates, kind, depth, n, true).maximumCents)
  const plan = OrderPlan.parse({
    rates,
    scope: rateScope(rates),
    purchases: [...unique.keys()],
    charges,
    ...(second ? { recheckCharges } : {}),
    exposureCents: offer?.exposureCents ?? 0,
    quote: {
      id,
      workspaceId: scope.site,
      organizationId: scope.org,
      kind,
      depth,
      fresh,
      items,
      createdAt: now,
      expiresAt: Math.min(now + 300000, rates.validUntil),
      simulated: rates.simulated,
      channel: rates.channel,
      priceVersion: rates.priceVersion,
      maximumCents: offer?.maximumCents ?? 0,
      externalUsd: rates.channel === 'selfhost' ? (offer?.externalUsd ?? '0') : null,
      ...(offer && protect ? { protect: true, lines: offer.lines } : {}),
      ...(offer?.recheck ? { recheck: offer.recheck } : {}),
    },
  })
  if (
    plan.quote.maximumCents > 2147483647 ||
    plan.exposureCents > 2147483647 ||
    (offer && !plan.exposureCents)
  )
    throw new Fault('limit_reached')
  if (offer) {
    try {
      batch(plan, rows)
    } catch {
      throw new Fault('invalid_request')
    }
  }
  return plan
}

// What this order alone may cost at the supplier, without the second measurement.
export function orderedUsd({ rates, quote: q }: OrderPlan) {
  return basis(rates, q.kind, q.depth, pricedUnits(q.items).length, q.protect).purchase.total
}
export const orderedExposure = ({ exposureCents, quote }: OrderPlan) =>
  exposureCents - (quote.recheck?.exposureCents ?? 0)

export function validatePlan(
  plan: OrderPlan,
  card: RateCard,
  rows: Keyword[],
  measured: ReadonlyMap<KeywordId, MeasurementTime>,
  now: number,
) {
  const q = plan.quote
  if (q.expiresAt <= now || q.createdAt > now || !isDeepStrictEqual(card, plan.rates))
    throw new Fault('conflict')
  const scope = { site: q.workspaceId, org: q.organizationId }
  // The version of a keyword rises with its lists, its tags and every reading. None of that changes
  // the price or what is measured. Everything that does is compared below.
  const quoted = new Map(q.items.map(({ id, version }) => [id, version]))
  const terms = rows.map((term) => ({ ...term, version: quoted.get(term.id) ?? term.version }))
  const request = {
    kind: q.kind,
    depth: q.depth,
    fresh: q.fresh,
    targets: q.items.map(({ id, version }) => ({ id, version })),
  }
  // The known positions are not read again. The number is frozen and every
  // amount that follows from it is calculated anew.
  const computed = preparePlan(scope, q.id, card, request, terms, measured, q.createdAt, undefined, {
    protect: q.protect === true,
    rechecks: q.recheck?.quantity ?? 0,
  })
  if (!isDeepStrictEqual(plan, computed) || !plan.exposureCents) throw new Fault('conflict')
}
