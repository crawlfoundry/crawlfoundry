import type { Funds } from '@crawlfoundry/contracts/funds'
import type { OrgView } from '@crawlfoundry/contracts/organization'
import type { Search } from './context.ts'
import type { Translate } from './messages.ts'

export type Booking = Funds['bookings'][number]
export const bookingPurposes = {
  keywords: 'fundsKeywords',
  market: 'fundsMarket',
  audit: 'fundsAudit',
} as const
export const entries = ['reserve', 'capture', 'release'] as const
const labels = {
  reserve: ['fundsStart', 'fundsReserve'],
  capture: ['fundsSettle', 'fundsCapture'],
  release: ['fundsClear', 'fundsRelease'],
} as const
export function bookingLabel(t: Translate, entry: Booking['entry'], paid: boolean) {
  return t(labels[entry][paid ? 1 : 0])
}

export function ledger(
  funds: Funds,
  search: Pick<Search, 'status' | 'filter' | 'direction' | 'page' | 'entry'>,
  websites: OrgView['sites'] = [],
) {
  const paid = !!funds.wallet || funds.bookings.some((entry) => entry.amountCents > 0)
  const domains = new Set(funds.bookings.map((row) => row.domain))
  const sites = domains.size > (domains.has(null) ? 1 : 0)
  const choices = websites.filter((site) => domains.has(site.domain))
  const selected = choices.find((site) => site.workspaceId === search.entry)
  const status = entries.find((entry) => entry === search.status) ?? 'all'
  const range = search.filter === 'month' ? 'month' : 'all'
  const filtered = funds.bookings.filter(
    (b) =>
      (!search.entry || b.domain === selected?.domain) &&
      (status === 'all' || b.entry === status) &&
      (range === 'all' || b.at >= funds.usage.from),
  )
  if (search.direction === 'asc') filtered.reverse()
  const size = 20
  const pages = Math.max(1, Math.ceil(filtered.length / size))
  const page = Math.max(1, Math.min(search.page ?? 1, pages))
  const start = (page - 1) * size
  return {
    paid,
    sites,
    choices: domains.size > 1 || search.entry ? choices : [],
    status,
    range,
    filtered,
    page,
    pages,
    start,
    rows: filtered.slice(start, start + size),
  }
}

export function financialRows({ paid, sites, filtered }: ReturnType<typeof ledger>, t: Translate) {
  const purpose = filtered.some((row) => row.purpose)
  return [
    [
      t('fundsUtc'),
      t(paid ? 'fundsBooking' : 'fundsEvent'),
      ...(sites ? [t('fundsWebsite')] : []),
      t('fundsReference'),
      ...(purpose ? [t('fundsPurpose')] : []),
      ...(paid ? [t('fundsCents'), t('fundsPriceVersion')] : []),
    ],
    ...filtered.map((row) => [
      new Date(row.at).toISOString(),
      bookingLabel(t, row.entry, paid),
      ...(sites ? [row.domain] : []),
      row.reference,
      ...(purpose ? [row.domain ? t(bookingPurposes[row.purpose ?? 'audit']) : null] : []),
      ...(paid ? [row.amountCents, row.priceVersion] : []),
    ]),
  ]
}
