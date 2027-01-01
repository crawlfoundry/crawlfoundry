import type { OperatorFigures } from '@crawlfoundry/contracts/operator-board'
import type { PurchaseKind } from '@crawlfoundry/contracts/runs'
import type { Label, Translate } from './messages.ts'
import { providerNames } from './provider-store.ts'

const day = 86_400_000
export type Channel = OperatorFigures['products'][number]['channel']
export type Column = Channel | 'all'
export const columns = ['cloud', 'connect', 'selfhost', 'all'] as const satisfies readonly Column[]

// ---------- Months ----------
// The server counts in days of UTC, so the months of this page do as well.
export const monthOf = (at: number) => new Date(at).toISOString().slice(0, 7)
export function shifted(month: string, by: number) {
  const [year = 0, number = 1] = month.split('-').map(Number)
  return monthOf(Date.UTC(year, number - 1 + by, 1))
}
const start = (month: string) => Date.parse(month + '-01T00:00:00Z')

// A month that is still running is only compared with an equally long part of the one before.
export function monthRange(month: string, now: number) {
  const from = start(month)
  const end = start(shifted(month, 1))
  const until = Math.max(from + 1, Math.min(end, now))
  const earlier = start(shifted(month, -1))
  const before = { from: earlier, until: until < end ? Math.min(from, earlier + until - from) : from }
  return { from, until, before }
}

// ---------- Sums ----------
const keys = [
  'revenueCents',
  'giftCents',
  'supplierCents',
  'marginCents',
  'lostCents',
  'uncoveredCents',
  'paymentFeeCents',
  'openMaximumCents',
] as const
export type Sum = Record<(typeof keys)[number], number>
const none = (): Sum => ({
  revenueCents: 0,
  giftCents: 0,
  supplierCents: 0,
  marginCents: 0,
  lostCents: 0,
  uncoveredCents: 0,
  paymentFeeCents: 0,
  openMaximumCents: 0,
})
export function sum(rows: readonly Sum[]) {
  const total = none()
  for (const row of rows) for (const key of keys) total[key] += row[key]
  return total
}
const within = <T extends { channel: Channel }>(rows: readonly T[], column: Column) =>
  column === 'all' ? rows : rows.filter((row) => row.channel === column)
export const columnSum = (figures: OperatorFigures, column: Column) =>
  // The server rounds the entire bill once. Each product can have a fraction of a cent.
  column === 'all' ? figures.total : sum(within(figures.products, column))

// One value for every day of the period, also for the days without a purchase.
export function daily(figures: OperatorFigures, column: Column) {
  const count = Math.max(1, Math.ceil((figures.until - figures.from) / day))
  const days = Array.from({ length: count }, (_, index) => ({
    at: figures.from + index * day,
    ...none(),
  }))
  for (const row of within(figures.daily, column)) {
    const target = days[Math.round((row.day - figures.from) / day)]
    if (target) for (const key of keys) target[key] += row[key]
  }
  return days
}

// The change against the same number of days. A shorter month before cuts both sides.
export function change(
  figures: OperatorFigures,
  former: OperatorFigures | null,
  column: Column,
  key: 'revenueCents' | 'supplierCents',
) {
  if (!former) return null
  const length = former.until - former.from
  const whole = former.until === figures.from && figures.until === endOf(figures.from)
  const now =
    whole || figures.until - figures.from <= length
      ? columnSum(figures, column)[key]
      : sum(daily(figures, column).filter(({ at }) => at + day <= figures.from + length))[key]
  const then = columnSum(former, column)[key]
  return then > 0 ? ((now - then) / then) * 100 : null
}
const endOf = (from: number) => start(shifted(monthOf(from), 1))

// ---------- Products ----------
const products: Record<PurchaseKind, Label> & Record<string, Label> = {
  keyword: 'cnProduct_keywordMetrics',
  keywordMetrics: 'cnProduct_keywordMetrics',
  metrics: 'cnProduct_keywordMetrics',
  organic: 'cnProduct_organic',
  serp: 'cnProduct_organic',
  tracking: 'cnProduct_organic',
  discovery: 'cnProduct_keywordDiscovery',
  keywordDiscovery: 'cnProduct_keywordDiscovery',
  area: 'cnProduct_area',
  areaMaps: 'cnProduct_areaMaps',
  domainSnapshot: 'cnProduct_domainSnapshot',
  domainReport: 'cnProduct_domainSnapshot',
  targetReport: 'cnProduct_domainSnapshot',
  market: 'cnProduct_marketLinks',
  marketLinks: 'cnProduct_marketLinks',
  linkReport: 'cnProduct_marketLinks',
  targetLinkReport: 'cnProduct_marketLinks',
  businessProfiles: 'cnProduct_businessProfiles',
  visibility: 'cnProduct_visibility',
  visibility_app: 'cnProduct_visibility_app',
  localKeywordMetrics: 'cnProduct_localKeywordMetrics',
  agent: 'cnProduct_agent',
  text: 'cnProduct_text',
  companyBrief: 'cnProduct_text',
  reviewAnswer: 'cnProduct_text',
  websiteAnalysis: 'odWebsiteAnalysis',
  answerLab: 'odAnswerLab',
  contentComparison: 'odContentComparison',
  studyWording: 'odStudyWording',
  localVolume: 'odVolume',
  audit: 'audit',
  connect: 'obConnectBuys',
  payments: 'obFees',
}
const providers: Record<string, Label> = providerNames
export type Product = Sum & { id: string; name: string }
// Several names of the server stand for the same thing a customer buys.
export function productRows(figures: OperatorFigures, column: Column, t: Translate): Product[] {
  const rows = new Map<string, Product>()
  for (const { product, channel, ...values } of figures.products) {
    if (column !== 'all' && channel !== column) continue
    const label = Object.hasOwn(products, product) ? products[product] : undefined
    const provider = Object.hasOwn(providers, product) ? providers[product] : undefined
    const id = label ?? provider ?? 'cnProduct_other'
    const name = provider ? t('obAccessOf', { name: t(provider) }) : t(label ?? 'cnProduct_other')
    rows.set(id, { ...sum([rows.get(id) ?? none(), values]), id, name })
  }
  return [...rows.values()]
    .filter((row) => row.revenueCents || row.supplierCents || row.marginCents)
    .sort((a, b) => b.revenueCents - a.revenueCents || b.supplierCents - a.supplierCents)
}

// ---------- Sales ----------
export const isEmpty = (figures: OperatorFigures) =>
  keys.every((key) => figures.products.every((row) => row[key] === 0))
