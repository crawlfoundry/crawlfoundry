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

// Daily series end with yesterday and reach `rows` days back.
function days(day: string, rows: number) {
  const end = Date.parse(day) - 86400000
  const from = new Date(end - (rows - 1) * 86400000).toISOString().slice(0, 10)
  if (from < '2019-01-01') throw new Error('Unsupported history range')
  return { date_from: from, date_to: new Date(end).toISOString().slice(0, 10) }
}

export function linkReportParams(
  type: Type,
  domain: string,
  rows: number,
  day: string,
  offset = 0,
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
  if (type === 'linkDays' || type === 'linkChanges') {
    // The gained and lost series has no rank and takes no rank scale.
    const defaults =
      type === 'linkDays'
        ? { ...scope, group_range: 'day' }
        : { include_subdomains: true, group_range: 'day' }
    return { body: { ...target, ...defaults, ...days(day, rows) }, defaults, optional: {} }
  }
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
    body: { ...target, ...defaults, offset, limit: rows, ...order },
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
const attributes = z.object({ nofollow: count.nullish() })
const live = metrics.extend({
  first_seen: date.nullish(),
  broken_backlinks: count.nullish(),
  referring_links_attributes: attributes.nullish(),
})
const groups = z.record(z.string(), count).nullish()
const spamScore = z.int().min(0).max(100).nullish().catch(null)
const summary = live.extend({
  broken_pages: count.nullish(),
  referring_links_tld: groups,
  referring_links_platform_types: groups,
  referring_links_attributes: attributes.catchall(count).nullish(),
  referring_links_types: groups.catch(null),
  referring_links_semantic_locations: groups.catch(null),
  referring_links_countries: groups.catch(null),
  referring_ips: count.nullish().catch(null),
  referring_subnets: count.nullish().catch(null),
  backlinks_spam_score: spamScore,
  items: z.never().optional(),
  items_count: z.never().optional(),
})
const anchor = live.extend({ type: z.literal('backlinks_anchor'), anchor: z.string().nullable() })
const referrer = live.extend({
  type: z.literal('backlinks_referring_domain'),
  domain: WebsiteDomain,
  backlinks_spam_score: spamScore,
})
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
const change = z.object({
  type: z.literal('backlinks_timeseries_new_lost_summary'),
  date,
  new_backlinks: count,
  lost_backlinks: count,
  new_referring_domains: count.nullish(),
  lost_referring_domains: count.nullish(),
})
const list = z.object({
  items_count: count,
  total_count: count.nullish(),
  offset: count.optional(),
  items: z.array(z.unknown()).max(1000).nullable(),
})

// The supplier counts nofollow links and domains apart from the totals. On small
// domains a nofollow count can exceed its total. Such a count is unknown, never a reason
// to drop the whole paid report.
function values(
  row: z.infer<typeof live>,
  given: number | null | undefined = row.referring_links_attributes &&
  row.referring_links_attributes.nofollow === undefined
    ? 0
    : row.referring_links_attributes?.nofollow,
) {
  const nofollow = given != null && given <= row.backlinks ? given : null
  const nofollowDomains =
    row.referring_domains_nofollow != null &&
    (row.referring_domains == null || row.referring_domains_nofollow <= row.referring_domains)
      ? row.referring_domains_nofollow
      : null
  return {
    links: row.backlinks,
    ...(row.rank != null && { rank: row.rank }),
    ...(row.referring_domains != null && { domains: row.referring_domains }),
    ...(nofollowDomains != null && { nofollowDomains }),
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
  offset = 0,
): { report: LinkReport; total?: number; partial: boolean } {
  const { kind, domain, from, to, page: pageNumber } = MarketSelection.parse(selection)
  const { body } = linkReportParams(type, domain, limit, day)
  if (kind !== 'marketLinks' || pageNumber !== 1 || day < from || day > to)
    throw new Error('Invalid report scope')
  z.object({ target: z.literal(domain) }).parse(value)
  let partial = false
  function result(rows: unknown[], total: number | null | undefined, expected = total) {
    const report = LinkReport.parse({ type, rows })
    if (!linkReportScope(report, domain, day)) throw new Error('Invalid link report data')
    partial ||= expected == null ? rows.length > 0 : rows.length < expected
    return { report, ...(total != null && { total }), partial }
  }
  // The ten largest named groups. Unnamed or cut groups mark the report partial.
  function distribution(raw: Record<string, number | null | undefined>) {
    const entries = Object.entries(raw).flatMap(([name, count]) =>
      name !== '' && name.length <= 64 && count != null ? [{ name, count }] : [],
    )
    partial ||= entries.length >= 10 || Object.keys(raw).length > entries.length
    return entries.toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 10)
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
          ...(row.referring_links_attributes && {
            attributes: distribution(row.referring_links_attributes),
          }),
          ...(row.referring_links_types && { types: distribution(row.referring_links_types) }),
          ...(row.referring_links_semantic_locations && {
            locations: distribution(row.referring_links_semantic_locations),
          }),
          ...(row.referring_links_countries && {
            countries: distribution(row.referring_links_countries),
          }),
          ...(row.referring_ips != null && { ips: row.referring_ips }),
          ...(row.referring_subnets != null && { subnets: row.referring_subnets }),
          ...(row.backlinks_spam_score != null && { spam: row.backlinks_spam_score }),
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
    (data.offset ?? offset) !== offset ||
    (data.total_count != null && items.length > 0 && data.total_count < offset + items.length)
  )
    throw new Error('Invalid row count')
  if (type === 'linkHistory') {
    const range = z
      .object({ date_from: Day, date_to: Day, group_range: z.literal('month') })
      .parse(value)
    if (
      range.date_from !== body.date_from ||
      range.date_to !== body.date_to ||
      (data.total_count != null && data.total_count > limit)
    )
      throw new Error('Invalid history range')
    const rows = items.map((item) => {
      const row = history.parse(item)
      if (row.date < range.date_from || row.date > range.date_to) throw new Error('Invalid month')
      return { ...values(row, row.backlinks_nofollow), date: row.date }
    })
    return result(rows, data.total_count, limit)
  }
  if (type === 'linkDays' || type === 'linkChanges') {
    const range = z.object({ date_from: Day, date_to: Day, group_range: z.literal('day') }).parse(value)
    if (
      range.date_from !== body.date_from ||
      range.date_to !== body.date_to ||
      (data.total_count != null && data.total_count > limit)
    )
      throw new Error('Invalid history range')
    const inside = (date: string) => {
      if (date < range.date_from || date > range.date_to) throw new Error('Invalid day')
      return date
    }
    const rows = items.map((item) => {
      if (type === 'linkDays') {
        const row = history.parse(item)
        return { ...values(row, row.backlinks_nofollow), date: inside(row.date) }
      }
      const row = change.parse(item)
      return {
        date: inside(row.date),
        newLinks: row.new_backlinks,
        lostLinks: row.lost_backlinks,
        ...(row.new_referring_domains != null && { newDomains: row.new_referring_domains }),
        ...(row.lost_referring_domains != null && { lostDomains: row.lost_referring_domains }),
      }
    })
    return result(rows, data.total_count, limit)
  }
  const rows = items.flatMap((item): unknown[] => {
    if (type === 'referrers') {
      const row = referrer.parse(item)
      return [
        {
          ...values(row),
          domain: row.domain,
          ...(row.backlinks_spam_score != null && { spam: row.backlinks_spam_score }),
        },
      ]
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
