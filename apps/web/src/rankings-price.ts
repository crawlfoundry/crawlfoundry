import { keywordIssue } from '@crawlfoundry/contracts/keywords'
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
import type { Label, Locale } from './messages.ts'
import { cost, supplierAmount } from './order-money-data.ts'

export type Depth = MeasurePrice['depth']
export const depths = rankDepths

// Differences of totals preserve the rounding and minimum charge of the tariff. `two` is the
// price of twice as many keywords, as a second device needs.
export function trackingExtras(one: MeasurePrice, two: MeasurePrice, depth: Depth, both: boolean) {
  const cents = (price: MeasurePrice, at: Depth) => {
    const row = price.steps?.find((step) => step.depth === at)
    return row?.operatorCents ?? row?.maximumCents
  }
  if (
    one.workspaceId !== two.workspaceId ||
    one.channel !== two.channel ||
    one.simulated !== two.simulated ||
    two.keywords !== 2 * one.keywords
  )
    return
  const base = cents(both ? two : one, 10)
  const first = cents(one, depth)
  const second = cents(two, depth)
  if (base === undefined || first === undefined || second === undefined) return
  return { depthCents: (both ? second : first) - base, secondDeviceCents: second - first }
}
export type Versions = ReadonlyMap<string, RankingRow['version']> & {
  operators?: ReadonlySet<string>
}
export function versionsFor(rows: readonly Pick<RankingRow, 'id' | 'version' | 'phrase'>[]): Versions {
  const versions = new Map(rows.map((row) => [row.id, row.version]))
  const operators = new Set(rows.filter((row) => keywordIssue(row.phrase, 'tracking')).map((r) => r.id))
  return Object.assign(versions, { operators })
}
export type Preview = {
  key: readonly unknown[]
  data: MeasurePrice
  byCount: boolean
  candidates?: MeasurePriceRequest['candidates']
}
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

// The same request at the same website, whatever has changed there since.
export function samePrice(
  scope: readonly unknown[],
  before: readonly unknown[],
  now: readonly unknown[],
) {
  const apart = ({ length }: readonly unknown[], key: readonly unknown[]) =>
    // The revision of the website and those of the keywords.
    hashKey(key.filter((_, at) => at !== length + 2 && at !== length + 4))
  return apart(scope, before) === apart(scope, now)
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

const usdUnits = (usd: string) => {
  const [whole = '', fraction = ''] = sumUsd([usd]).split('.')
  return BigInt(whole + fraction.padEnd(18, '0'))
}
// A matching preview allows the existing personal threshold to apply. A
// missing or changed preview still permits review of the binding offer.
// atMost: a person agreed to the shown amounts as a maximum. Then an offer may contain less,
// such as keywords already being measured, and never more.
export function matchesPrice(
  preview: Preview | undefined,
  key: readonly unknown[],
  offer: MeasureQuotes,
  billable: number,
  rateValidUntil: number | undefined,
  now: number,
  atMost = false,
) {
  if (!preview || hashKey(preview.key) !== hashKey(key)) return false
  const { data } = preview
  const { quotes, operatorCost } = offer
  const agrees = <T extends number | bigint>(shown: T, offered: T) =>
    atMost ? offered <= shown : offered === shown
  return (
    data.validUntil > now &&
    (rateValidUntil === undefined || rateValidUntil === data.validUntil) &&
    data.workspaceId === offer.workspaceId &&
    agrees(data.keywords, billable) &&
    agrees(data.orders, quotes.length) &&
    agrees(data.maximumCents, offer.maximumCents) &&
    agrees(
      data.rechecks ?? 0,
      quotes.reduce((sum, q) => sum + (q.recheck?.quantity ?? 0), 0),
    ) &&
    quotes.every(
      (q) => q.depth === data.depth && q.channel === data.channel && q.simulated === data.simulated,
    ) &&
    (operatorCost === null
      ? data.operatorCost === null
      : data.operatorCost !== null &&
        operatorCost.cents !== null &&
        agrees(data.operatorCost.cents, operatorCost.cents) &&
        agrees(usdUnits(data.operatorCost.usd), usdUnits(operatorCost.usd)))
  )
}

// A shown price. about: provider cost of the own access, an estimate in euro.
export type Price = { cents: number; about: boolean }
export function priceText(
  price: Price,
  locale: Locale,
  t: (key: Label, values?: Record<string, string | number>) => string,
) {
  const text = cost(price.cents, locale)
  return price.about && price.cents ? t('rkAbout', { price: text }) : text
}

// The price of an offer: the provider cost in euro (an estimate) with the own
// access, in dollars when no rate is known, otherwise the balance charge.
export function offerPrice(
  offer: Pick<MeasureQuotes, 'operatorCost' | 'maximumCents'>,
  linked: boolean,
  locale: Locale,
  t: (key: Label, values?: Record<string, string | number>) => string,
  rate?: string,
) {
  if (!offer.operatorCost) return cost(offer.maximumCents, locale)
  if (offer.operatorCost.cents === null && linked) return '–'
  if (offer.operatorCost.cents === null)
    return t('rkAbout', { price: supplierAmount(offer.operatorCost.usd, locale, rate, true) })
  // Bought at Crawl Foundry the reservation is the binding maximum, not an estimate.
  return priceText({ cents: offer.operatorCost.cents, about: !linked }, locale, t)
}

// The reservation of the whole offer at the operator's exchange rate.
export function offerBudget({ quotes, operatorCost }: Pick<MeasureQuotes, 'operatorCost' | 'quotes'>) {
  const eurPerUsd = quotes[0]?.availability?.budget?.eurPerUsd
  if (!eurPerUsd || !operatorCost || operatorCost.cents === null) return undefined
  return { eurPerUsd, maximumCents: operatorCost.cents }
}
