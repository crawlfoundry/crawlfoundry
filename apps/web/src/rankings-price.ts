import { hashKey } from '@tanstack/react-query'
import type { Site } from '@crawlfoundry/contracts/access'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import type {
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  RankingRow,
} from '@crawlfoundry/contracts/rankings'

export type Depth = MeasurePrice['depth']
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
