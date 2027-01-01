import { z } from 'zod'
import { DomainReport } from '@crawlfoundry/contracts/domain-report'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import { RivalFilter } from '@crawlfoundry/contracts/market-reports'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { locationCodes } from './dataforseo-products.ts'
import { sorts } from './dataforseo-target.ts'
import { place, reaches } from './dataforseo-market-values.ts'
import { metrics, publicUrl, utc, WithheldRows } from './keyword-data-values.ts'

type Module = DomainReport['type']
type Fields = Record<string, unknown>

function historyWindow(day: string, rows: number) {
  const d = new Date(day)
  const date = (months: number, n: number) =>
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, n)).toISOString().slice(0, 10)
  const first = date(rows, 1)
  const date_from = first < '2020-10-01' ? '2020-10-01' : first
  const date_to = date(0, 0)
  if (date_to < date_from) throw new Error('No completed month available')
  return { date_from, date_to }
}

export function domainReportParams(
  type: Module,
  domain: string,
  rows: number,
  day: string,
  rival?: string,
  domains?: readonly string[],
): { body: Fields; defaults: Fields; optional: Fields } {
  z.iso.date().parse(day)
  z.int()
    .min(1)
    .max(type === 'history' ? 120 : type === 'totals' ? 1 : 1000)
    .parse(rows)
  if (WebsiteDomain.parse(domain) !== domain || (type !== 'gap' && rival !== undefined))
    throw new Error('Invalid domain report target')
  if (domains !== undefined && (type !== 'rivals' || !RivalFilter.safeParse(domains).success))
    throw new Error('Invalid rival filter')

  const target = { target: domain }
  const page = { limit: rows, offset: 0 }
  const optional = { ignore_synonyms: false }
  if (type === 'totals') return { body: { ...target, ...page }, defaults: { offset: 0 }, optional }
  if (type === 'history') {
    const defaults = { correlate: true, include_clickstream_data: false }
    return { body: { ...target, ...historyWindow(day, rows), ...defaults }, defaults, optional }
  }

  const base = { offset: 0, include_clickstream_data: false }
  if (type === 'lostKeywords') {
    return {
      body: {
        ...target,
        ...base,
        limit: rows,
        historical_serp_mode: 'lost',
        item_types: ['organic'],
        filters: ['ranked_serp_element.serp_item.rank_group', '<=', 100],
        order_by: sorts.position,
      },
      defaults: base,
      optional: { ...optional, load_rank_absolute: false },
    }
  }
  if (type === 'gap') {
    if (
      !rival ||
      WebsiteDomain.parse(rival) !== rival ||
      belongsTo(rival, domain) ||
      belongsTo(domain, rival)
    )
      throw new Error('Invalid rival')
    return {
      body: {
        target1: rival,
        target2: domain,
        intersections: false,
        item_types: ['organic'],
        limit: rows,
        ...base,
      },
      defaults: base,
      optional: {
        include_serp_info: false,
        filters: null,
        order_by: ['keyword_data.keyword_info.search_volume,desc'],
      },
    }
  }
  if (type !== 'pages' && type !== 'rivals') throw new Error('Unknown domain report')
  const defaults = {
    ...base,
    item_types: ['organic', 'paid'],
    ...(type === 'pages'
      ? { historical_serp_mode: 'live', order_by: ['metrics.organic.etv,desc'] }
      : { max_rank_group: 100, exclude_top_domains: false }),
  }
  // A pool filter asks only for the named domains of the competitor pool.
  const filter = domains ? { filters: ['domain', 'in', [...domains]] } : {}
  return {
    body: { ...target, limit: rows, ...defaults, ...filter },
    defaults,
    optional: {
      ...optional,
      filters: null,
      ...(type === 'rivals' && { order_by: ['metrics.organic.count,desc'] }),
    },
  }
}

const count = z.int().nonnegative()
const segment = z.record(z.string(), z.unknown()).transform((row) => {
  const tail = [row.pos_51_60, row.pos_61_70, row.pos_71_80, row.pos_81_90, row.pos_91_100]
  const fields = {
    keywords: row.count,
    traffic: row.etv,
    trafficValueUsd: row.estimated_paid_traffic_cost,
    pos1: row.pos_1,
    pos2_3: row.pos_2_3,
    pos4_10: row.pos_4_10,
    pos11_20: row.pos_11_20,
    pos21_30: row.pos_21_30,
    pos31_40: row.pos_31_40,
    pos41_50: row.pos_41_50,
    pos51_100: tail.every((n) => n != null)
      ? z
          .array(count)
          .parse(tail)
          .reduce((a, b) => a + b, 0)
      : undefined,
    new: row.is_new,
    up: row.is_up,
    down: row.is_down,
    lost: row.is_lost,
  }
  const known = Object.entries(fields).filter(([, value]) => value != null)
  return known.length ? Object.fromEntries(known) : undefined
})
const summary = z
  .object({ organic: segment.nullish(), paid: segment.nullish() })
  .transform(({ organic, paid }) => ({ ...(organic && { organic }), ...(paid && { paid }) }))
const google = z.literal('google')
const desktop = z.literal('desktop').optional()
const scope = z.object({
  se_type: google,
  location_code: z.int(),
  language_code: z.string(),
  device: desktop,
})
const itemScope = z.looseObject({
  se_type: google.nullish(),
  device: z.literal('desktop').nullish(),
  language_code: z.string().nullish(),
  location_code: z.int().nullish(),
})
const result = scope.extend({
  target: z.string().optional(),
  target1: z.string().optional(),
  target2: z.string().optional(),
  total_count: count.nullish(),
  items_count: count,
  offset: z.literal(0).optional(),
  items: z.array(itemScope).max(1000).nullable(),
})
// Keep every slot for the count check. An invalid hit cannot supply a keyword.
const lostResult = result.extend({ items: z.array(itemScope.catch({})).max(1000).nullable() })
const history = z.object({
  year: z.int().min(2020).max(9999),
  month: z.int().min(1).max(12),
  metrics: summary.nullable(),
})
const page = z.object({ page_address: z.string(), metrics: summary })
const competitor = z.object({
  domain: WebsiteDomain,
  intersections: count.nullish(),
  avg_position: z.number().nullish(),
  metrics: summary.nullish(),
  competitor_metrics: summary.nullish(),
  full_domain_metrics: summary.nullish(),
})
const lostKeyword = z.object({
  keyword_data: scope.partial().extend({ keyword: Phrase }),
  ranked_serp_element: z
    .object({
      se_type: google.nullish(),
      is_lost: z.literal(true).nullish(),
      last_updated_time: utc.nullish(),
      serp_item: z
        .object({
          se_type: google.nullish(),
          type: z.literal('organic').nullish(),
          is_malicious: z.literal(false).nullish(),
          domain: z.string().nullish(),
          url: z.string().nullish(),
          rank_group: z.int().positive().max(100).nullish(),
        })
        .nullish(),
    })
    .nullish(),
})

function lostRow(
  item: unknown,
  data: z.infer<typeof scope>,
  domain: string,
  day: string,
  address: (raw: string, expected: string, host?: string) => string | null | undefined,
) {
  const parsed = lostKeyword.safeParse(item)
  if (!parsed.success) return []
  const { keyword_data: keyword, ranked_serp_element } = parsed.data
  const hit = ranked_serp_element?.serp_item
  if (
    (keyword.location_code ?? data.location_code) !== data.location_code ||
    (keyword.language_code ?? data.language_code) !== data.language_code ||
    (ranked_serp_element?.last_updated_time &&
      new Date(ranked_serp_element.last_updated_time).toISOString().slice(0, 10) > day) ||
    (hit?.domain != null && !belongsTo(hit.domain, domain))
  )
    return []
  const url = hit?.url == null ? undefined : address(hit.url, domain, hit.domain ?? undefined)
  if (url === null) return []
  return [{ phrase: keyword.keyword, position: hit?.rank_group ?? null, url: url ?? null }]
}

const gap = z.object({
  keyword_data: scope.loose().extend({ keyword: z.string() }),
  first_domain_serp_element: z.object({
    se_type: google,
    type: z.literal('organic'),
    is_malicious: z.literal(false).nullish(),
    domain: z.string(),
    url: z.string(),
    rank_group: z.int(),
    rank_absolute: z.int().nullish(),
    etv: z.number().nullish(),
  }),
  second_domain_serp_element: z.null().optional(),
})

// The scope and the counts of an answer belong to the order.
function opened(
  type: Module,
  selection: MarketSelection,
  value: unknown,
  day: string,
  limit: number,
  rival?: string,
  domains?: readonly string[],
) {
  const { domain, market, page: number, from, to, kind } = MarketSelection.parse(selection)
  const { body } = domainReportParams(type, domain, limit, day, rival, domains)
  const schema = type === 'lostKeywords' ? lostResult : result
  const data = schema.parse(value)
  const items = data.items ?? []
  const total = data.total_count
  if (
    kind === 'marketLinks' ||
    number !== 1 ||
    day < from ||
    day > to ||
    market.device !== 'desktop' ||
    market.location !== null ||
    data.location_code !== locationCodes[market.market] ||
    data.language_code !== market.language ||
    data.target !== body.target ||
    data.target1 !== body.target1 ||
    data.target2 !== body.target2 ||
    data.items_count !== items.length ||
    items.length > limit ||
    (total != null && (items.length > total || (!items.length && total !== 0)))
  )
    throw new Error('Invalid domain report scope or counts')
  for (const [i, item] of items.entries()) {
    if (
      (item.location_code ?? data.location_code) === data.location_code &&
      (item.language_code ?? data.language_code) === data.language_code
    )
      continue
    if (type !== 'lostKeywords') throw new Error('Invalid domain report item scope')
    items[i] = {}
  }
  return { domain, data, items, total }
}

// Pages of one folder or host name, each with its delivered address checked against it. A
// path we may not publish costs only the address.
export function readTargetPages(
  selection: MarketSelection,
  value: unknown,
  day: string,
  limit: number,
  target: MarketTarget,
) {
  const { domain, items, total } = opened('pages', selection, value, day, limit)
  let partial = total == null ? items.length > 0 : items.length < total
  let outside = 0
  const rows = items.flatMap((item) => {
    const row = page.parse(item)
    const host = URL.parse(row.page_address)?.hostname
    if (!host || !belongsTo(host, domain)) throw new Error('Invalid report page host')
    const address = place(row.page_address, host)
    if (!address || !reaches(row.page_address, domain, target)) {
      partial = true
      if (address) outside++
      return []
    }
    partial ||= address.reduced && !address.cut
    return [{ url: address.url, ...(address.cut && { cut: true as const }), ...row.metrics }]
  })
  if (items.length && !rows.length && !outside) throw new WithheldRows('No publishable ranking pages')
  return { rows, partial }
}

export function readDomainReport(
  type: Module,
  selection: MarketSelection,
  value: unknown,
  day: string,
  limit: number,
  rival?: string,
  domains?: readonly string[],
): { report: DomainReport; total?: number; partial: boolean; skipped?: number } {
  const { domain, data, items, total } = opened(type, selection, value, day, limit, rival, domains)
  let partial = total == null ? items.length > 0 : items.length < total
  // A foreign host rejects a lost hit or the entire delivery for other reports.
  // Withhold private paths on valid hosts without rewriting them.
  function url(raw: string, expected: string, host?: string) {
    const actual = URL.parse(raw)
    if (
      !actual ||
      !/^https?:$/.test(actual.protocol) ||
      !belongsTo(actual.hostname, expected) ||
      (host !== undefined && actual.hostname !== host)
    ) {
      if (type === 'lostKeywords') return null
      throw new Error('Invalid report page host')
    }
    const clean = publicUrl(raw)
    partial ||= !clean || clean.reduced
    return clean?.url
  }

  function output(rows: unknown[], count = total) {
    const report = DomainReport.parse({
      type,
      rows,
      ...(rival && { rival }),
      ...(domains && { domains: [...domains] }),
    })
    return { report, ...(count != null && { total: count }), partial }
  }

  if (type === 'lostKeywords') {
    const rows = items.flatMap((item) => lostRow(item, data, domain, day, url))
    const skipped = items.length - rows.length
    if (skipped && !rows.length) throw new Error('Invalid lost keywords')
    partial ||= skipped > 0
    return { ...output(rows), skipped }
  }
  if (type === 'totals') return output(items.map((item) => summary.parse(item.metrics)))
  if (type === 'history') {
    const { date_from, date_to } = historyWindow(day, limit)
    const seen = new Set<string>()
    const rows = items.flatMap((item) => {
      const row = history.parse(item)
      const month = String(row.year) + '-' + String(row.month).padStart(2, '0') + '-01'
      if (month < date_from || month > date_to || seen.has(month))
        throw new Error('Invalid historical month')
      seen.add(month)
      // A month without observations is a gap, never evidence of zero traffic.
      if (!row.metrics?.organic && !row.metrics?.paid) return []
      return [{ month, ...row.metrics }]
    })
    partial ||= rows.length < limit
    return output(rows.sort((a, b) => a.month.localeCompare(b.month)))
  }
  if (type === 'pages') {
    const rows = items.flatMap((item) => {
      const row = page.parse(item)
      const address = url(row.page_address, domain)
      return address ? [{ url: address, ...row.metrics }] : []
    })
    if (items.length && !rows.length) throw new WithheldRows('No publishable ranking pages')
    return output(rows)
  }
  if (type === 'rivals') {
    // The supplier ranks the target among its own competitors. Own hosts are no
    // rivals and are not counted as available rows.
    const rows = items
      .map((item) => competitor.parse(item))
      .filter((row) => !belongsTo(row.domain, domain) && !belongsTo(domain, row.domain))
    return output(
      rows.map((row) => ({
        domain: row.domain,
        ...(row.intersections != null && { intersections: row.intersections }),
        ...(row.avg_position != null && { averagePosition: row.avg_position }),
        ...(row.metrics && { ownShared: row.metrics }),
        ...(row.competitor_metrics && { shared: row.competitor_metrics }),
        ...(row.full_domain_metrics && { full: row.full_domain_metrics }),
      })),
      total == null ? total : total - (items.length - rows.length),
    )
  }
  if (!rival) throw new Error('Missing rival')
  return output(
    items.flatMap((item) => {
      const { keyword_data: keyword, first_domain_serp_element: hit } = gap.parse(item)
      if (keyword.location_code !== data.location_code || keyword.language_code !== data.language_code)
        throw new Error('Invalid keyword scope')
      const { metrics: stats } = metrics(keyword)
      if (stats?.trend.some((point) => point.month > day)) throw new Error('Invalid keyword trend')
      const address = url(hit.url, rival, hit.domain)
      if (!address) return []
      return [
        {
          phrase: keyword.keyword,
          url: address,
          position: hit.rank_group,
          ...(hit.rank_absolute != null && { absolute: hit.rank_absolute }),
          ...(hit.etv != null && { traffic: hit.etv }),
          ...(stats && { stats }),
        },
      ]
    }),
  )
}
