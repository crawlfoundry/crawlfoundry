import { z } from 'zod'
import { SearchRowBeside } from '../analytics.ts'
import { SourceFailure } from '../sources.ts'
import { Day, Instant, Period, PeriodName, SearchTerm, searchTerm } from './common.ts'

// Bing Webmaster Tools as agents and programs see it. The app speaks bing.ts.
const total = z.int().min(0)
const number = total.nullable()
const decimal = z.number().nullable()
const period = {
  period: PeriodName.optional().describe(
    'Whole weeks up to the last day with data, because Bing counts by week. 1m if left out.',
  ),
}
const search = {
  search: searchTerm(200).optional().describe('Only rows that contain this text.'),
}
export const BingInput = z.strictObject({})
export const BingState = z.strictObject({
  // not_set_up: the operator stored no access for Bing. sign_in: a person has to sign in again.
  state: z.enum(['connected', 'sign_in', 'not_connected', 'not_set_up']),
  address: z.string().nullable(),
  fetchedAt: Instant.nullable(),
  // Why the last fetch failed. Older values stay readable.
  issue: SourceFailure.nullable(),
  // The days with stored values.
  from: Day.nullable(),
  to: Day.nullable(),
})
export const BingSummaryInput = z.strictObject({
  ...period,
  series: z.boolean().optional().describe('true adds one entry per day.'),
})
// position: the average place of the search queries, weighted by impressions, 1 is the first.
const Figures = z.strictObject({ clicks: total, impressions: total, ctr: decimal, position: decimal })
const Index = z.strictObject({
  date: Day,
  pages: number,
  links: number,
  crawledPages: number,
  crawlErrors: number,
  blockedByRobots: number,
})
export const BingSummary = z.strictObject({
  connection: BingState,
  figures: Figures.nullable(),
  // The same number of days before. Null: Bing did not cover them in full.
  before: Figures.nullable(),
  series: z.array(z.strictObject({ date: Day, clicks: number, impressions: number })).nullable(),
  // The newest look of Bing at the whole website.
  index: Index.nullable(),
  // The last look before the period.
  indexBefore: Index.nullable(),
})
const row = {
  clicks: total,
  impressions: total,
  // Percent.
  ctr: decimal,
  // Average place in the results of Bing, 1 is the first.
  position: decimal,
  clicksBefore: number,
  impressionsBefore: number,
}
export const BingRowsInput = z.strictObject({ ...period, ...search })
export const BingQueries = z.strictObject({
  items: z.array(z.strictObject({ query: z.string(), ...row })),
})
export const BingPages = z.strictObject({
  items: z.array(z.strictObject({ page: z.string(), ...row })),
})
// The same query or page at Google and at Bing.
export const BingCompareInput = z.strictObject({
  by: z.enum(['query', 'page']).optional().describe('query if left out.'),
  ...period,
  search: SearchTerm.optional().describe('Only rows that contain this text.'),
  show: SearchRowBeside.optional().describe(
    'bing: at least one place ahead at Bing. google: at least one place ahead at Google. only: Bing names it, Google does not.',
  ),
})
const Side = z.strictObject({
  ...{ clicks: total, impressions: total, ctr: decimal, position: decimal },
  // Percent against the equally long period before. Null: not comparable.
  clicksChange: decimal,
})
export const BingCompare = z.strictObject({
  // How all found rows divide, whatever show says.
  counts: z.strictObject({ all: total, bing: total, google: total, only: total }),
  // Bing counts whole weeks, so the days of the two periods differ slightly.
  googlePeriod: Period.nullable(),
  bingPeriod: Period.nullable(),
  items: z.array(
    z.strictObject({
      query: z.string().nullable(),
      page: z.string().nullable(),
      // Null: not named there in this period.
      google: Side.nullable(),
      bing: Side.nullable(),
    }),
  ),
})
export const BingCourseInput = z
  .strictObject({
    ...period,
    query: z.string().min(1).max(2000).optional().describe('One search query as queries names it.'),
    page: z.string().min(1).max(2000).optional().describe('One page as pages names it.'),
  })
  .refine(({ query, page }) => !query || !page, { path: ['page'] })
export const BingCourseOutput = z.strictObject({
  // week is the first day. A week without the row counts zero.
  items: z.array(
    z.strictObject({ week: Day, clicks: total, impressions: total, ctr: decimal, position: decimal }),
  ),
})
export const BingLinksInput = z.strictObject(search)
export const BingLinksOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      page: z.string(),
      links: total,
      // Some linking pages, for the pages with the most links only. A tool names 5, REST up to 100.
      from: z.array(z.strictObject({ url: z.string(), anchor: z.string() })),
    }),
  ),
})
export const BingDisconnected = z.strictObject({ disconnected: z.literal(true) })
