import { z } from 'zod'
import { reasonEnum } from './errors.ts'
import { WorkspaceId } from './access.ts'
import { windowDays, yearLimit } from './period-data.ts'
import { WebsiteDomain } from './settings.ts'

const label = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const Day = z.iso.date().refine((day) => day >= '1990-01-01')
// Search Console dates and on-chart events share a Pacific calendar day,
// including daylight saving transitions.
// Loading a time zone takes longer than all schemas here, so only its first use pays.
let searchCalendar: Intl.DateTimeFormat | undefined
export function pacificDay(now: number) {
  searchCalendar ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = searchCalendar.formatToParts(now)
  return Day.parse(
    ['year', 'month', 'day'].map((name) => parts.find((p) => p.type === name)?.value).join('-'),
  )
}
// Days of a period, both ends included. Longer ones have views of their own.
export const windowLimit = 541
// No period ends later. A day has no such end of its own: an entry may be valid until 2200.
export const calendarEnd = '2100-01-01'
export const Window = z
  .strictObject({ from: Day, to: Day.refine((day) => day < calendarEnd) })
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < windowLimit * 86400000)
export type Window = z.infer<typeof Window>
const count = z.int().min(0).max(1_000_000_000_000)
export const SearchValue = z
  .strictObject({
    clicks: count,
    impressions: count,
    position: z.number().min(1).max(100000).nullable(),
  })
  .refine((row) => row.impressions > 0 || (row.position === null && row.clicks === 0))
export type SearchValue = z.infer<typeof SearchValue>
export function searchSummary(rows: SearchValue[]) {
  const clicks = rows.reduce((n, r) => n + r.clicks, 0)
  const impressions = rows.reduce((n, r) => n + r.impressions, 0)
  const weighted = rows.reduce((n, r) => n + r.impressions * (r.position ?? 0), 0)
  const known = rows.every((r) => !r.impressions || r.position !== null)
  return {
    clicks,
    impressions,
    ctr: impressions ? (100 * clicks) / impressions : null,
    position: known && impressions ? weighted / impressions : null,
  }
}

export const SearchDimension = z.enum([
  'date',
  'query',
  'page',
  'country',
  'device',
  'appearance',
  'queryPage',
])
export type SearchDimension = z.infer<typeof SearchDimension>
export const SearchRow = SearchValue.safeExtend({ name: label, page: label.optional() })
export type SearchRow = z.infer<typeof SearchRow>
export const Property = label
  .refine((v) => {
    if (v.startsWith('sc-domain:')) return WebsiteDomain.safeParse(v.slice(10)).success
    const url = URL.parse(v)
    return (
      !!url &&
      /^https?:$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      WebsiteDomain.safeParse(url.hostname).success
    )
  })
  .transform((v) =>
    v.startsWith('sc-domain:') ? 'sc-domain:' + WebsiteDomain.parse(v.slice(10)) : new URL(v).href,
  )
export function covers(property: string, domain: string) {
  if (property.startsWith('sc-domain:')) {
    const host = WebsiteDomain.safeParse(property.slice(10))
    return host.success && host.data === domain
  }
  return URL.parse(property)?.hostname === domain
}
export function propertyPage(property: string, page: string) {
  const url = URL.parse(page)
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    return false
  if (property.startsWith('sc-domain:')) {
    const host = WebsiteDomain.safeParse(property.slice(10))
    return host.success && (url.hostname === host.data || url.hostname.endsWith('.' + host.data))
  }
  const prefix = URL.parse(property)
  return !!prefix && prefix.origin === url.origin && url.pathname.startsWith(prefix.pathname)
}
export const SearchExport = z
  .strictObject({
    kind: z.literal('search'),
    source: z.literal('file'),
    period: Window,
    property: Property,
    dimension: SearchDimension,
    searchType: z.enum(['web', 'image', 'video', 'news', 'discover', 'googleNews']),
    partial: z.boolean(),
    rows: z.array(SearchRow).min(1).max(5000),
  })
  .refine((v) =>
    v.rows.every((row) => {
      if (v.dimension === 'queryPage')
        return row.page !== undefined && propertyPage(v.property, row.page)
      if (row.page !== undefined) return false
      if (v.dimension === 'page') return propertyPage(v.property, row.name)
      if (v.dimension === 'date')
        return Day.safeParse(row.name).success && row.name >= v.period.from && row.name <= v.period.to
      return true
    }),
  )
  .refine(
    (v) => new Set(v.rows.map((row) => JSON.stringify([row.name, row.page]))).size === v.rows.length,
  )
export type SearchExport = z.infer<typeof SearchExport>

const searchKey = z
  .string()
  .trim()
  .min(1)
  .max(1100)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const SearchRowDimension = z.enum(['query', 'page', 'queryPage'])
export type SearchRowDimension = z.infer<typeof SearchRowDimension>
export const SearchRowSpan = z.literal([7, 28, 30, 60, 90, 180, 365, 480])
export type SearchRowSpan = z.infer<typeof SearchRowSpan>
export const SearchRowSort = z.enum([
  'name',
  'clicks',
  'clicksChange',
  'impressions',
  'impressionsChange',
  'ctr',
  'position',
  'positionChange',
  // With beside only. gap: how many places Bing is ahead of Google.
  'bingClicks',
  'bingClicksChange',
  'bingPosition',
  'gap',
])
export type SearchRowSort = z.infer<typeof SearchRowSort>
export const SearchRowBand = z.enum(['all', 'top', 'first', 'second', 'beyond', 'unranked'])
export type SearchRowBand = z.infer<typeof SearchRowBand>

export function positionBand(position: number | null): Exclude<SearchRowBand, 'all'> {
  if (position === null) return 'unranked'
  return position <= 3 ? 'top' : position <= 10 ? 'first' : position <= 20 ? 'second' : 'beyond'
}

export const SearchRowFocus = z.enum(['all', 'near', 'lowCtr', 'growth', 'decline', 'overlap'])
export type SearchRowFocus = z.infer<typeof SearchRowFocus>
// Rows of Bing next to those of Google: all of them, ahead at Bing, ahead at Google, only at Bing.
export const SearchRowBeside = z.enum(['all', 'bing', 'google', 'only'])
export type SearchRowBeside = z.infer<typeof SearchRowBeside>
export const SearchRowPivot = z.strictObject({
  field: z.enum(['query', 'page']),
  value: searchKey,
})
export type SearchRowPivot = z.infer<typeof SearchRowPivot>
export const RowComparison = z.enum(['previous', 'year'])
export function validComparison(query: {
  span?: number | undefined
  period?: Window | undefined
  compare?: z.infer<typeof RowComparison> | undefined
}) {
  return (
    query.compare !== 'year' ||
    ((query.span ?? 30) <= yearLimit && (!query.period || windowDays(query.period) <= yearLimit))
  )
}
export const SearchRowQuery = z
  .strictObject({
    dimension: SearchRowDimension,
    span: SearchRowSpan.optional(),
    compare: RowComparison.optional(),
    period: Window.optional(),
    periodKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    search: z.string().max(200).optional(),
    focus: SearchRowFocus.optional(),
    band: SearchRowBand.optional(),
    pivot: SearchRowPivot.optional(),
    beside: SearchRowBeside.optional(),
    sort: SearchRowSort.optional(),
    direction: z.enum(['asc', 'desc']).optional(),
    page: z.int().min(1).max(5000).optional(),
    pageSize: z.int().min(1).max(1000).optional(),
  })
  .refine(validComparison, { path: ['compare'] })
  .refine((value) => value.compare !== 'year' || !value.beside, { path: ['beside'] })
  .refine((value) => !value.pivot || value.dimension === 'queryPage')
  // Bing names no pairs of a query and its page.
  .refine((value) => !value.beside || value.dimension !== 'queryPage')
export type SearchRowQuery = z.infer<typeof SearchRowQuery>
export const SearchRowBandCounts = z.strictObject({
  all: count,
  top: count,
  first: count,
  second: count,
  beyond: count,
  unranked: count,
})
export type SearchRowBandCounts = z.infer<typeof SearchRowBandCounts>
export const BesideFigures = z.strictObject({
  // As Bing names the row, a page by its path.
  name: z.string().min(1).max(2000),
  clicks: count,
  impressions: count,
  ctr: z.number().min(0).max(100).nullable(),
  position: z.number().min(1).max(100000).nullable(),
  // Null: Bing did not cover the weeks before in full.
  before: z.strictObject({ clicks: count, impressions: count }).nullable(),
  clicksChange: z.number().nullable(),
})
export type BesideFigures = z.infer<typeof BesideFigures>
export const SearchRowItem = z.strictObject({
  id: z.string().min(1).max(2300),
  name: searchKey,
  query: searchKey.optional(),
  page: searchKey.optional(),
  clicks: count,
  impressions: count,
  ctr: z.number().min(0).max(100).nullable(),
  position: z.number().min(1).max(100000).nullable(),
  previous: SearchValue.nullable(),
  clicksChange: z.number().nullable(),
  impressionsChange: z.number().nullable(),
  positionChange: z.number().nullable(),
  overlap: z.boolean().optional(),
  // Null: not at Bing. A row without impressions stands at Bing only.
  bing: BesideFigures.nullable().optional(),
})
export type SearchRowItem = z.infer<typeof SearchRowItem>
export const SearchRowPage = z.strictObject({
  workspaceId: WorkspaceId,
  source: z.enum(['rows', 'snapshot', 'none']),
  fetchedAt: z.int().positive().nullable(),
  period: Window.nullable(),
  previousPeriod: Window.nullable(),
  dimension: SearchRowDimension,
  page: z.int().min(1).max(5000),
  pageSize: z.int().min(1).max(1000),
  total: count,
  unfilteredTotal: count,
  counts: SearchRowBandCounts,
  hasComparison: z.boolean(),
  comparisonReason: z.literal('no_comparison').optional(),
  availableFrom: Day.nullable().optional(),
  hasOverlap: z.boolean(),
  limited: z.boolean(),
  unavailable: z.boolean(),
  availableDimensions: z.array(SearchRowDimension).max(3),
  // The whole weeks of Bing and how the rows divide.
  beside: z
    .strictObject({
      period: Window.nullable(),
      counts: z.strictObject({ all: count, bing: count, google: count, only: count }),
    })
    .optional(),
  items: z.array(SearchRowItem).max(1000),
})
export type SearchRowPage = z.infer<typeof SearchRowPage>
export const SearchRowSyncRequest = z
  .strictObject({
    source: z.uuid().optional(),
    span: SearchRowSpan.optional(),
    compare: RowComparison.optional(),
  })
  .refine(validComparison, { path: ['compare'] })
export type SearchRowSyncRequest = z.infer<typeof SearchRowSyncRequest>
export const SearchRowSyncCounts = z.strictObject({
  query: count,
  page: count,
  queryPage: count,
})
export type SearchRowSyncCounts = z.infer<typeof SearchRowSyncCounts>
// Why a measurement source could not be read. access: the connected account lost
// its permission. setup: the installation lacks the provider client. The map
// lives here because sources.ts already depends on this module.
export const sourceFailureFamily = {
  access: 'user',
  unavailable: 'transient',
  invalid: 'internal',
  quota: 'transient',
  mismatch: 'internal',
  setup: 'operator',
  empty: 'site',
} as const
export const SearchRowFailure = reasonEnum(sourceFailureFamily)
export type SearchRowFailure = z.infer<typeof SearchRowFailure>
export const SearchRowSyncResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    workspaceId: WorkspaceId,
    source: z.uuid(),
    fetchedAt: z.int().positive(),
    span: SearchRowSpan,
    period: Window,
    previousPeriod: Window.nullable(),
    comparisonReason: z.literal('no_comparison').optional(),
    availableFrom: Day.nullable().optional(),
    counts: SearchRowSyncCounts,
    limited: z.array(SearchRowDimension).max(3),
    unavailable: z.array(z.union([SearchRowDimension, z.literal('previous')])).max(4),
  }),
  z.strictObject({ ok: z.literal(false), issue: SearchRowFailure }),
])
export type SearchRowSyncResult = z.infer<typeof SearchRowSyncResult>

export const VisitorDimension = z.enum([
  'date',
  'page',
  'entry',
  'exit',
  'referrer',
  'channel',
  'country',
  'device',
  'browser',
  'os',
  'language',
])
export type VisitorDimension = z.infer<typeof VisitorDimension>
export const VisitorValue = z
  .strictObject({
    visitors: count.nullable(),
    visits: count.nullable(),
    views: count.nullable(),
    bounces: count.nullable(),
    seconds: count.nullable(),
  })
  .refine((v) => v.visitors !== null || v.visits !== null || v.views !== null)
  .refine((v) =>
    v.visits === null
      ? v.bounces === null && v.seconds === null
      : v.bounces === null || v.bounces <= v.visits,
  )
export type VisitorValue = z.infer<typeof VisitorValue>
export const VisitorRow = VisitorValue.safeExtend({ name: label })
export type VisitorRow = z.infer<typeof VisitorRow>
export const VisitorExport = z
  .strictObject({
    kind: z.literal('traffic'),
    source: z.literal('file'),
    domain: WebsiteDomain,
    period: Window,
    dimension: VisitorDimension,
    rows: z.array(VisitorRow).min(1).max(5000),
  })
  .refine((v) =>
    v.rows.every((row) => {
      if (v.dimension === 'date')
        return Day.safeParse(row.name).success && row.name >= v.period.from && row.name <= v.period.to
      if (v.dimension === 'referrer')
        return row.name === '(direct)' || WebsiteDomain.safeParse(row.name).success
      if (v.dimension === 'page' || v.dimension === 'entry' || v.dimension === 'exit')
        return /^\/(?!\/)[^?#\\]*$/.test(row.name)
      return true
    }),
  )
  .refine((v) => new Set(v.rows.map((row) => row.name)).size === v.rows.length)
export type VisitorExport = z.infer<typeof VisitorExport>
