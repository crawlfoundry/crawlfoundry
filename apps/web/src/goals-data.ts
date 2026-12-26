import { readableEvent, type GoalMeasure, type GoalReport } from '@crawlfoundry/contracts/visitor-goals'
import type { Label, Locale, Translate } from './messages.ts'

export const measureNames = {
  goals: 'glReached',
  purchases: 'glPurchases',
  revenue: 'glRevenue',
  visits: 'msVisits',
  rate: 'glRate',
} as const satisfies Record<GoalMeasure, Label>

// What Google itself and most shops call their events.
const known = new Map<string, Label>([
  ['purchase', 'glEvPurchase'],
  ['generate_lead', 'glEvLead'],
  ['sign_up', 'glEvSignUp'],
  ['login', 'glEvLogin'],
  ['form_submit', 'glEvForm'],
  ['form_start', 'glEvFormStart'],
  ['file_download', 'glEvDownload'],
  ['begin_checkout', 'glEvCheckout'],
  ['add_to_cart', 'glEvCart'],
  ['view_item', 'glEvItem'],
  ['click', 'glEvClick'],
  ['scroll', 'glEvScroll'],
  ['view_search_results', 'glEvSearch'],
  ['video_start', 'glEvVideo'],
  ['video_complete', 'glEvVideoEnd'],
  ['page_view', 'glEvView'],
  ['session_start', 'glEvSession'],
  ['first_visit', 'glEvFirst'],
  ['user_engagement', 'glEvActive'],
])
export function eventName(t: Translate, event: string, own?: string | null) {
  const label = known.get(event)
  return own ?? (label ? t(label) : readableEvent(event))
}

// Hundredths of a currency. Sums need no cents, the value of one purchase does.
export function money(value: number, currency: string, locale: Locale, exact = false) {
  const amount = value / 100
  const digits = Math.abs(amount) >= (exact ? 1000 : 10) || Number.isInteger(amount) ? 0 : 2
  return amount.toLocaleString(locale, {
    ...{ style: 'currency', currency },
    ...{ minimumFractionDigits: digits, maximumFractionDigits: digits },
  })
}
export function measured(
  measure: GoalMeasure,
  value: number | null,
  currency: string | null,
  locale: Locale,
) {
  if (value === null) return '–'
  if (measure === 'revenue') return currency ? money(value, currency, locale) : '–'
  // A rate always has one digit, so a column of them reads evenly.
  const digits = measure === 'rate' ? 1 : 0
  return value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: 1 })
}

// With a shop, purchases and revenue stand beside the goals. Without one the rate takes their place.
export function shownMeasures({ sells, currency }: GoalReport): GoalMeasure[] {
  return [
    'goals',
    ...(sells.purchases ? (['purchases'] as const) : []),
    ...(sells.revenue && currency ? (['revenue'] as const) : []),
    'visits',
    ...(sells.purchases ? [] : (['rate'] as const)),
  ]
}

// Where the chosen days lie among the points of the course.
export function chosenPart(series: GoalReport['series'], from?: string, to?: string) {
  const last = Math.max(0, series.length - 1)
  if (!from || !to) return { from: 0, to: last }
  const first = series.findIndex((point) => point.to >= from)
  const end = series.findLastIndex((point) => point.from <= to)
  return first < 0 || end < first ? { from: 0, to: last } : { from: first, to: end }
}

// The room is the same for every part and channel, so only the period changes it.
export const flowHeight = (channels: number) => Math.max(430, (channels + 1) * 44)
