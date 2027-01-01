import { z } from 'zod'
import {
  SearchRowBand,
  SearchRowBandCounts,
  SearchRowBeside,
  SearchRowFocus,
  Window,
} from '../analytics.ts'
import { RuleLocale } from '../audit-export.ts'
import { SavedInspection } from '../google.ts'
import { IndexPageDetail } from '../index-monitor.ts'
import { SearchAiPage, SearchAiSummary, SearchDaily, Sitemap } from '../monitoring.ts'
import { ListRange, listOf, SearchTerm } from './common.ts'
import { MeasuredSource, MeasuredSpan, performanceOf, Unmeasured } from './measurement.ts'

const count = z.int().nonnegative()
const Figures = z.strictObject({
  clicks: count,
  impressions: count,
  // Percent.
  ctr: z.number().nullable(),
  position: z.number().nullable(),
})
// Percent for clicks and impressions, points for the CTR, places gained for the position.
const Change = z.strictObject({
  clicks: z.number().nullable(),
  impressions: z.number().nullable(),
  ctr: z.number().nullable(),
  position: z.number().nullable(),
})
export const SearchPerformance = z.union([
  performanceOf(Figures, Change).extend({ searchAi: SearchAiSummary.optional() }),
  Unmeasured,
])
export type SearchPerformance = z.infer<typeof SearchPerformance>

const last = { last: MeasuredSpan.optional() }
const locale = { locale: RuleLocale.optional() }
// Every list names its report. `limited`: Google returned more rows than were stored.
const about = {
  source: MeasuredSource,
  readAt: z.int().positive(),
  period: Window,
  compare: Window.nullable(),
  limited: z.boolean(),
}
const Row = Figures.extend({
  searchAi: SearchAiPage.optional(),
  query: z.string().nullable(),
  page: z.string().nullable(),
  before: Figures.nullable(),
  change: Change.nullable(),
  // Several pages of the website appear for this search query.
  shared: z.boolean(),
})
export const SearchTableQuery = z
  .strictObject({
    ...last,
    ...ListRange,
    by: z.enum(['query', 'page', 'queryPage']),
    search: SearchTerm.optional(),
    // Pairs of one search query or one page.
    query: z.string().trim().min(1).max(1100).optional(),
    page: z.string().trim().min(1).max(2048).optional(),
    focus: SearchRowFocus.optional(),
    band: SearchRowBand.optional(),
    sort: z.enum(['name', 'clicks', 'impressions', 'ctr', 'position']).optional(),
    descending: z.boolean().optional(),
  })
  .refine((value) => value.by === 'queryPage' || (!value.query && !value.page))
  .refine((value) => !value.query || !value.page)
export type SearchTableQuery = z.infer<typeof SearchTableQuery>
export const SearchTable = z.union([
  listOf(Row).extend({ ...about, bands: SearchRowBandCounts }),
  Unmeasured,
])
export type SearchTable = z.infer<typeof SearchTable>

// The same rows at Google and at Bing.
export const SearchCompareQuery = z.strictObject({
  ...last,
  ...ListRange,
  by: z.enum(['query', 'page']),
  weeks: z.int().min(1).max(69),
  search: SearchTerm.optional(),
  show: SearchRowBeside.optional(),
})
export type SearchCompareQuery = z.infer<typeof SearchCompareQuery>
const Side = Figures.extend({ clicksChange: z.number().nullable() })
export const SearchCompare = listOf(
  z.strictObject({ name: z.string(), google: Side.nullable(), bing: Side.nullable() }),
).extend({
  counts: z.strictObject({ all: z.int(), bing: z.int(), google: z.int(), only: z.int() }),
  googlePeriod: Window.nullable(),
  bingPeriod: Window.nullable(),
})
export type SearchCompare = z.infer<typeof SearchCompare>

export const SearchBreakdownQuery = z.strictObject({
  ...last,
  ...ListRange,
  by: z.enum(['country', 'device', 'appearance', 'type']),
})
export type SearchBreakdownQuery = z.infer<typeof SearchBreakdownQuery>
export const SearchBreakdown = z.union([
  listOf(
    Figures.extend({ name: z.string(), before: Figures.nullable(), change: Change.nullable() }),
  ).extend({
    ...about,
    // Clicks and impressions of the largest parts per day, for countries and devices.
    daily: SearchDaily.nullable(),
  }),
  Unmeasured,
])
export type SearchBreakdown = z.infer<typeof SearchBreakdown>

export const SearchMoversQuery = z.strictObject({
  ...last,
  ...ListRange,
  ...locale,
  by: z.enum(['query', 'page']),
  direction: z.enum(['winners', 'losers']),
  // Smallest number of clicks won or lost.
  minimum: z.int().min(1).max(1_000_000).optional(),
})
export type SearchMoversQuery = z.infer<typeof SearchMoversQuery>
export const SearchMovers = z.union([
  listOf(Row.extend({ difference: z.int() })).extend({
    ...about,
    // Clicks of all listed rows together.
    difference: z.int(),
    advice: z.string(),
  }),
  Unmeasured,
])
export type SearchMovers = z.infer<typeof SearchMovers>

export const opportunityKinds = ['near', 'lowCtr', 'overlap'] as const
export const SearchOpportunityQuery = z.strictObject({
  ...last,
  ...ListRange,
  ...locale,
  kind: z.enum(opportunityKinds).optional(),
  minImpressions: z.int().min(1).max(1_000_000).optional(),
})
export type SearchOpportunityQuery = z.infer<typeof SearchOpportunityQuery>
export const SearchOpportunities = z.union([
  listOf(
    Row.extend({
      kind: z.enum(opportunityKinds),
      // Every page Google showed for the query, the most seen first.
      pages: z.array(z.strictObject({ page: z.string(), clicks: count, impressions: count })).max(10),
      // Why the query is listed and what to do next.
      advice: z.string(),
    }),
  ).extend({ ...about, kinds: z.record(z.enum(opportunityKinds), count) }),
  Unmeasured,
])
export type SearchOpportunities = z.infer<typeof SearchOpportunities>

export const SearchSitemaps = z.union([
  z.strictObject({
    source: MeasuredSource,
    readAt: z.int().positive(),
    items: z.array(Sitemap).max(100),
  }),
  Unmeasured,
])
export type SearchSitemaps = z.infer<typeof SearchSitemaps>

export const IndexPageAddress = z.strictObject({ url: z.string().trim().min(1).max(2048) })
export type IndexPageAddress = z.infer<typeof IndexPageAddress>
export const IndexedPage = z.union([
  z.strictObject({
    source: MeasuredSource,
    path: z.string(),
    // The watch of the whole website and the last single check. One of them is known.
    watch: IndexPageDetail.omit({ workspaceId: true }).nullable(),
    inspection: SavedInspection.nullable(),
  }),
  Unmeasured,
])
export type IndexedPage = z.infer<typeof IndexedPage>

// Every page of the stored report by its path, variants of one address added up.
export const SearchByPage = z.union([
  z.strictObject({
    ...about,
    pages: z.array(
      z.strictObject({
        path: z.string(),
        clicks: count,
        impressions: count,
        clicksBefore: count.nullable(),
      }),
    ),
  }),
  Unmeasured,
])
export type SearchByPage = z.infer<typeof SearchByPage>

// What one page earns in search and with which queries, the most clicked first.
export const PageSearch = z.strictObject({
  searchAi: SearchAiPage.optional(),
  source: MeasuredSource,
  period: Window,
  ...Figures.shape,
  before: Figures.nullable(),
  change: Change.nullable(),
  queries: z.strictObject({
    total: count,
    items: z.array(Figures.extend({ query: z.string() })).max(50),
  }),
})
