import { isDeepStrictEqual } from 'node:util'
import { locationName } from './providers/keyword-data.ts'
import { Cents } from '@crawlfoundry/contracts/access'
import { type Keyword, type KeywordId, normalize } from '@crawlfoundry/contracts/keywords'
import {
  type OrderId,
  type QuoteItem,
  type QuoteRequest,
  type KeywordQuote,
  OrderPlan,
  RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import type { Scope } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { prepareKeywordData } from './providers/keyword-data.ts'
import { ceilingCents, quotedUnitPrice, quotePrice } from './pricing.ts'

const day = 86400000
export const rateScope = (rates: RateCard) =>
  digest(JSON.stringify(['keyword-data/v1', rates.accountId.toLowerCase(), rates.simulated]))

// The overview endpoint has no device option. Ranking and SERP jobs submit
// the same device-specific search, even after deleting and re-importing a row.
export function purchaseKey(
  site: Scope['site'],
  kind: QuoteRequest['kind'],
  term: Pick<Keyword, 'engine' | 'market' | 'language' | 'device' | 'location' | 'phrase'>,
) {
  return digest(
    JSON.stringify([
      site,
      term.engine,
      term.market,
      term.language,
      kind === 'metrics' ? null : term.device,
      normalize(term.phrase),
      // Local searches are separate purchases. National keys stay unchanged.
      ...(kind !== 'metrics' && term.location !== null ? [term.location.toLowerCase()] : []),
    ]),
  )
}

export function pricedUnits(items: QuoteItem[]) {
  return items.filter((item) => item.unit === item.id).map((item) => item.id)
}

export function basis(
  rates: RateCard,
  kind: KeywordQuote['kind'],
  depth: KeywordQuote['depth'],
  quantity: number,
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
        unitPrice: metrics ? rates.metricsEach : depth === 100 ? rates.serp100 : rates.serp10,
      },
    ],
  })
}

export function breakdown(rates: RateCard, { kind, depth }: Pick<KeywordQuote, 'kind' | 'depth'>) {
  const single = basis(rates, kind, depth, 1)
  return { request: quotedUnitPrice(single, 'request'), lookup: quotedUnitPrice(single, 'result') }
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
  })
}

export function preparePlan(
  scope: Pick<Scope, 'site' | 'org'>,
  id: OrderId,
  card: RateCard,
  request: QuoteRequest,
  rows: Keyword[],
  measured: Map<KeywordId, number>,
  now: number,
  pending?: ReadonlySet<string>,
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
    const measuredAt = measured.get(term.id) ?? null
    if (
      !fresh &&
      measuredAt !== null &&
      measuredAt <= now &&
      now - measuredAt < (kind === 'metrics' ? 30 : 1) * day
    )
      return { ...target, measuredAt, unit: null }
    const key = purchaseKey(scope.site, kind, term)
    if (pending?.has(key)) return { ...target, measuredAt, unit: null, pending: true }
    const unit = unique.get(key) ?? term.id
    unique.set(key, unit)
    return { ...target, measuredAt, unit }
  })
  const price = unique.size ? basis(rates, kind, depth, unique.size) : null
  // Persist the confirmation ceiling for each deliverable quantity. SQL
  // determines the quantity from successfully saved, distinct payable rows.
  const charges = [Cents.parse(0)]
  for (let n = 1; n <= unique.size; n++) charges.push(basis(rates, kind, depth, n).maximumCents)
  const plan = OrderPlan.parse({
    rates,
    scope: rateScope(rates),
    purchases: [...unique.keys()],
    charges,
    exposureCents: price ? ceilingCents(price.purchase.totalEur) : 0,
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
      maximumCents: price?.maximumCents ?? 0,
      externalUsd: rates.channel === 'selfhost' ? (price?.purchase.total ?? '0') : null,
    },
  })
  if (plan.quote.maximumCents > 2147483647 || (price && !plan.exposureCents))
    throw new Fault('limit_reached')
  if (price) {
    try {
      batch(plan, rows)
    } catch {
      throw new Fault('invalid_request')
    }
  }
  return plan
}

export function validatePlan(
  plan: OrderPlan,
  card: RateCard,
  rows: Keyword[],
  measured: Map<KeywordId, number>,
  now: number,
) {
  const q = plan.quote
  if (q.expiresAt <= now || q.createdAt > now || !isDeepStrictEqual(card, plan.rates))
    throw new Fault('conflict')
  const scope = { site: q.workspaceId, org: q.organizationId }
  const request = {
    kind: q.kind,
    depth: q.depth,
    fresh: q.fresh,
    targets: q.items.map(({ id, version }) => ({ id, version })),
  }
  const computed = preparePlan(scope, q.id, card, request, rows, measured, q.createdAt)
  if (!isDeepStrictEqual(plan, computed) || !plan.exposureCents) throw new Fault('conflict')
}
