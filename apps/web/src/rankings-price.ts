import { hashKey } from '@tanstack/react-query'
import type { Site } from '@crawlfoundry/contracts/access'
import { rankDepths, type KeywordQuote, type QuoteLine } from '@crawlfoundry/contracts/keyword-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import type {
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  RankingRow,
} from '@crawlfoundry/contracts/rankings'

export type Depth = MeasurePrice['depth']
export const depths = rankDepths
export type Versions = ReadonlyMap<string, RankingRow['version']>
export type Preview = { key: readonly unknown[]; data: MeasurePrice; byCount: boolean }
export type Operator = MeasureQuotes['operatorCost']

// A count is priced before new rows have IDs. For saved rows keep the entire
// selection, including the query's filters and the website's current revision.
export function priceKey(
  scope: readonly unknown[],
  site: Site,
  request: MeasurePriceRequest,
  versions?: Versions,
) {
  const { selection } = request
  const revisions =
    selection && 'ids' in selection ? selection.ids.map((id) => versions?.get(id)) : undefined
  return [...scope, 'measure-price', site.organizationId, site.revision, request, revisions]
}

function operatorTotal(quotes: KeywordQuote[]): Operator {
  const usd: string[] = []
  let cents: number | null = 0
  for (const quote of quotes) {
    if (quote.externalUsd === null) continue
    usd.push(quote.externalUsd)
    const budget = quote.availability?.budget
    cents = cents !== null && budget ? cents + budget.maximumCents : null
  }
  return usd.length ? { usd: sumUsd(usd), cents } : null
}

export function matchesOperator(quotes: KeywordQuote[], operator: Operator) {
  if (!operator) return quotes.every((q) => q.externalUsd === null)
  if (quotes.some((q) => q.externalUsd === null)) return false
  const total = operatorTotal(quotes)
  return total?.usd === sumUsd([operator.usd]) && total.cents === operator.cents
}

// Keep the original quote IDs and exact ceilings of the unconfirmed part.
export function remainingQuotes(quotes: KeywordQuote[]) {
  return {
    quotes,
    keywords: quotes.reduce((count, q) => count + q.items.length, 0),
    maximumCents: quotes.reduce((sum, q) => sum + q.maximumCents, 0),
    operatorCost: operatorTotal(quotes),
  }
}

// The items of an offer with their finished amounts. An offer has one quote per
// 100 keywords, so the amounts of the same item are added, never multiplied.
export type OfferLine = {
  id: QuoteLine['id']
  quantity: number
  unit: string | undefined
  cents: number | null
  usd: string | null
}
export function offerLines(quotes: KeywordQuote[]): OfferLine[] {
  const quantity = quotes.reduce(
    (sum, q) => sum + q.items.filter((item) => item.unit === item.id).length,
    0,
  )
  const operator = operatorTotal(quotes)
  const items = quotes.map((q) => q.lines ?? [])
  if (items.length && items.every((lines) => lines.length))
    return (['measurement', 'protection', 'recheck'] as const).flatMap((id) => {
      const same = items.flatMap((lines) => lines.filter((line) => line.id === id))
      const [first] = same
      if (!first) return []
      const usd = same.flatMap((line) => line.externalUsd ?? [])
      return {
        id,
        quantity: same.reduce((sum, line) => sum + line.quantity, 0),
        unit: first.unit,
        cents: same.reduce((sum, line) => sum + line.cents, 0),
        usd: usd.length ? sumUsd(usd) : null,
      }
    })
  return [
    {
      id: 'measurement',
      quantity,
      unit: quotes[0]?.breakdown?.lookup,
      cents: operator ? operator.cents : quotes.reduce((sum, q) => sum + q.maximumCents, 0),
      usd: operator?.usd ?? null,
    },
  ]
}

// A matching preview allows the existing personal threshold to apply. A
// missing or changed preview still permits review of the binding offer.
export function matchesPrice(
  preview: Preview | undefined,
  key: readonly unknown[],
  offer: MeasureQuotes,
  billable: number,
  rateValidUntil: number | undefined,
  now: number,
) {
  if (!preview || hashKey(preview.key) !== hashKey(key)) return false
  const { data } = preview
  const { quotes, operatorCost } = offer
  return (
    data.validUntil > now &&
    (rateValidUntil === undefined || rateValidUntil === data.validUntil) &&
    data.workspaceId === offer.workspaceId &&
    data.keywords === billable &&
    data.orders === quotes.length &&
    data.maximumCents === offer.maximumCents &&
    (data.rechecks ?? 0) === quotes.reduce((sum, q) => sum + (q.recheck?.quantity ?? 0), 0) &&
    quotes.every(
      (q) => q.depth === data.depth && q.channel === data.channel && q.simulated === data.simulated,
    ) &&
    (operatorCost === null
      ? data.operatorCost === null
      : data.operatorCost !== null &&
        data.operatorCost.cents === operatorCost.cents &&
        sumUsd([data.operatorCost.usd]) === sumUsd([operatorCost.usd]))
  )
}
