import { z } from 'zod'
import { Day } from '@crawlfoundry/contracts/analytics'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { LinkReport, linkReportScope } from '@crawlfoundry/contracts/link-report'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { publicUrl, utc } from './keyword-data-values.ts'

type Type = LinkReport['type']
type Fields = Record<string, unknown>

// Timeseries returns one row per calendar month touched, even for partial months.
// The first supported date is 2019-01-30. Never request the current month.
function months(day: string, rows: number) {
  const end = new Date(day)
  end.setUTCDate(1)
  const start = new Date(end)
  start.setUTCMonth(start.getUTCMonth() - rows)
  const from = start.toISOString().slice(0, 10)
  if (from < '2019-01-01') throw new Error('Unsupported history range')
  end.setUTCDate(0)
  return {
    date_from: from === '2019-01-01' ? '2019-01-30' : from,
    date_to: end.toISOString().slice(0, 10),
  }
}

export function linkReportParams(
  type: Type,
  domain: string,
  rows: number,
  day: string,
): {
  body: Fields
  defaults: Fields
  optional: Fields
} {
  Day.parse(day)
  if (
    WebsiteDomain.parse(domain) !== domain ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > (type === 'linkTotals' ? 1 : type === 'linkHistory' ? 120 : 1000)
  )
    throw new Error('Invalid link report request')
  const target = { target: domain }
  const scope = { include_subdomains: true, rank_scale: 'one_thousand' }
  if (type === 'linkHistory') {
    const defaults = { ...scope, group_range: 'month' }
    return { body: { ...target, ...defaults, ...months(day, rows) }, defaults, optional: {} }
  }
  const live = {
    ...scope,
    backlinks_status_type: 'live',
    exclude_internal_backlinks: true,
    internal_list_limit: 10,
    ...(type !== 'linkPages' && { include_indirect_links: true }),
  }
  const optional = { backlinks_filters: null }
  if (type === 'linkTotals') return { body: { ...target, ...live }, defaults: live, optional }
  // domain_pages has nested metrics and does not reliably accept order_by.
  const defaults = { ...live, offset: 0 }
  const order = type === 'linkPages' ? {} : { order_by: ['backlinks,desc'] }
  return {
    body: { ...target, ...defaults, limit: rows, ...order },
    defaults,
    optional: { ...optional, filters: null, ...(type === 'linkPages' && { order_by: null }) },
  }
}

const count = z.int().nonnegative()
const date = utc.transform((time) => new Date(time).toISOString().slice(0, 10))
const metrics = z.object({
  backlinks: count,
  rank: count.max(1000).nullish(),
  referring_domains: count.nullish(),
  referring_domains_nofollow: count.nullish(),
  referring_pages: count.nullish(),
})
const live = metrics.extend({
  first_seen: date.nullish(),
  broken_backlinks: count.nullish(),
  referring_links_attributes: z.object({ nofollow: count.nullish() }).nullish(),
})
const groups = z.record(z.string(), count).nullish()
const summary = live.extend({
  broken_pages: count.nullish(),
  referring_links_tld: groups,
  referring_links_platform_types: groups,
  items: z.never().optional(),
  items_count: z.never().optional(),
})
const anchor = live.extend({ type: z.literal('backlinks_anchor'), anchor: z.string().nullable() })
const referrer = live.extend({ type: z.literal('backlinks_referring_domain'), domain: WebsiteDomain })
const page = z.object({
  type: z.literal('backlinks_domain_page'),
  page: z.string(),
  domain: WebsiteDomain,
  status_code: count.nullish(),
  page_summary: live,
})
const history = metrics.extend({
  type: z.literal('backlinks_timeseries_summary'),
  date,
  backlinks_nofollow: count.nullish(),
})
const list = z.object({
  items_count: count,
  total_count: count.optional(),
  offset: z.literal(0).optional(),
  items: z.array(z.unknown()).max(1000).nullable(),
})

function values(row: z.infer<typeof live>, nofollow = row.referring_links_attributes?.nofollow) {
  return {
    links: row.backlinks,
    ...(row.rank != null && { rank: row.rank }),
    ...(row.referring_domains != null && { domains: row.referring_domains }),
    ...(row.referring_domains_nofollow != null && { nofollowDomains: row.referring_domains_nofollow }),
    ...(row.referring_pages != null && { pages: row.referring_pages }),
    ...(row.first_seen != null && { first: row.first_seen }),
    ...(row.broken_backlinks != null && { broken: row.broken_backlinks }),
    ...(nofollow != null && { nofollow }),
  }
}

export function readLinkReport(
  type: Type,
  selection: MarketSelection,
  value: unknown,
  day: string,
  limit: number,
): { report: LinkReport; total?: number; partial: boolean } {
  const { kind, domain, from, to, page: pageNumber } = MarketSelection.parse(selection)
  const { body } = linkReportParams(type, domain, limit, day)
  if (kind !== 'marketLinks' || pageNumber !== 1 || day < from || day > to)
    throw new Error('Invalid report scope')
  z.object({ target: z.literal(domain) }).parse(value)
  let partial = false
  function result(rows: unknown[], total: number) {
    const report = LinkReport.parse({ type, rows })
    if (!linkReportScope(report, domain, day)) throw new Error('Invalid link report data')
    return { report, total, partial: partial || rows.length < total }
  }
  function distribution(raw: Record<string, number>) {
    const entries = Object.entries(raw)
    partial ||= entries.length >= 10 || Object.hasOwn(raw, '')
    return entries.filter(([name]) => name !== '').map(([name, count]) => ({ name, count }))
  }
  if (type === 'linkTotals') {
    const row = summary.parse(value)
    return result(
      [
        {
          ...values(row),
          ...(row.broken_pages != null && { brokenPages: row.broken_pages }),
          ...(row.referring_links_tld && { tlds: distribution(row.referring_links_tld) }),
          ...(row.referring_links_platform_types && {
            platforms: distribution(row.referring_links_platform_types),
          }),
        },
      ],
      1,
    )
  }
  const data = list.parse(value)
  const items = data.items ?? []
  if (
    items.length !== data.items_count ||
    items.length > limit ||
    (data.total_count !== undefined && data.total_count < items.length)
  )
    throw new Error('Invalid row count')
  if (type === 'linkHistory') {
    const range = z
      .object({ date_from: Day, date_to: Day, group_range: z.literal('month') })
      .parse(value)
    if (
      range.date_from !== body.date_from ||
      range.date_to !== body.date_to ||
      (data.total_count !== undefined && data.total_count > limit)
    )
      throw new Error('Invalid history range')
    const rows = items.map((item) => {
      const row = history.parse(item)
      if (row.date < range.date_from || row.date > range.date_to) throw new Error('Invalid month')
      return { ...values(row, row.backlinks_nofollow), date: row.date }
    })
    return result(rows, limit)
  }
  if (data.total_count === undefined) throw new Error('Missing report total')
  const rows = items.flatMap((item): unknown[] => {
    if (type === 'referrers') {
      const row = referrer.parse(item)
      return [{ ...values(row), domain: row.domain }]
    }
    if (type === 'anchors') {
      const row = anchor.parse(item)
      const label = row.anchor?.trim()
      const valid = label && label.length <= 300 && !/[\p{Cc}\p{Cs}]/u.test(label)
      partial ||= !!label && !valid
      return [{ ...values(row), anchor: valid ? label : null }]
    }
    const row = page.parse(item)
    const target = URL.parse(row.page)
    if (
      !target ||
      !/^https?:$/.test(target.protocol) ||
      target.hostname !== row.domain ||
      !belongsTo(row.domain, domain)
    )
      throw new Error('Invalid link target')
    // A page on the target whose address is not publishable, such as a token-like
    // path, is withheld without rewriting it and the report is marked partial.
    const clean = publicUrl(row.page, row.domain)
    partial ||= !clean || clean.reduced
    if (!clean) return []
    const status = row.status_code ? { status: row.status_code } : {}
    return [{ ...values(row.page_summary), url: clean.url, ...status }]
  })
  return result(rows, data.total_count)
}
