import { z } from 'zod'
import { SearchRowBand, SearchRowBandCounts, SearchRowFocus } from '../analytics.ts'
import { ExportFormat } from '../exports.ts'
import { GoogleUpdate, GoogleUpdateCoverage } from '../google-updates.ts'
import { PropertyReach } from '../google.ts'
import {
  IndexAge,
  indexCheckLimit,
  IndexMove,
  IndexSort,
  IndexStatus,
  IndexStatusFilter,
  IndexWatch,
} from '../index-monitor.ts'
import { SearchAiPage, SearchAiSummary, SearchDaily } from '../monitoring.ts'
import { SourceFailure } from '../sources.ts'
import {
  comparedInput,
  Day,
  Id,
  Instant,
  Interval,
  intervalInput,
  periodInput,
  PeriodName,
  SearchTerm,
  sortBy,
} from './common.ts'
import type { MeasuredSpan } from './measurement.ts'
import { opportunityKinds } from './search.ts'

// What programs send and read about Search Console and the Google index
// (docs/adr/0020-agent-access.md). Everything but a check reads stored reports.
const total = z.int().nonnegative()
const number = total.nullable()
const text = z.string()
const decimal = z.number().nullable()
export const page = z.string().trim().min(1).max(2048).describe('Address or path of a page.')
const language = z
  .enum(['de', 'en'])
  .optional()
  .describe('Language of the explanations, en if left out.')
// Counts back from the last day the source delivered, like the app.
export const readPeriod = {
  period: PeriodName.optional().describe('Ends on the last day with data. 1m if left out.'),
}
// How long a stored report is, by the name of its period.
export const spanOf = {
  ...{ '7d': 7, '1m': 30, '2m': 60, '3m': 90 },
  ...{ '6m': 180, '12m': 365, '16m': 480 },
} as const satisfies Record<PeriodName, MeasuredSpan>
export const NoInput = z.strictObject({})

const Figures = z.strictObject({
  clicks: total,
  impressions: total,
  // Percent.
  ctr: decimal,
  // Average place, 1 is the first.
  position: decimal,
})
const before = { clicksBefore: number, impressionsBefore: number, positionBefore: decimal }
const Point = Figures.extend({
  ...{ from: Day, to: Day },
  // Only while days are missing: how many of the days from `from` to `to` the figures count.
  known: total.optional(),
})
export const SearchSummaryInput = z.strictObject({
  ...periodInput,
  ...comparedInput,
  ...intervalInput,
})
export const SearchSummary = z.strictObject({
  searchAi: SearchAiSummary.optional(),
  figures: Figures.nullable(),
  before: Figures.nullable(),
  // Percent for clicks and impressions, points for the CTR, places gained for the position.
  change: z
    .strictObject({ clicks: decimal, impressions: decimal, ctr: decimal, position: decimal })
    .nullable(),
  // Days of the period and how many of them Google delivered.
  days: total,
  known: total,
  knownBefore: total.optional().describe('Known days in an incomplete comparison period.'),
  // null: no interval was asked for.
  googleUpdates: z.array(GoogleUpdate).optional(),
  googleUpdateCoverage: GoogleUpdateCoverage.optional(),
  series: z.array(Point).nullable(),
  seriesBefore: z.array(Point).nullable(),
})
export const SearchSeriesInput = SearchSummaryInput.extend({ interval: Interval })

const filters = {
  ...readPeriod,
  search: SearchTerm.optional().describe('Only rows that contain this text.'),
  focus: SearchRowFocus.optional().describe(
    'near: seen just behind the first places. lowCtr: seen often, clicked rarely. growth, decline: against the period before. overlap: several pages for one query.',
  ),
  places: SearchRowBand.optional().describe(
    'top: 1 to 3. first: 4 to 10. second: 11 to 20. beyond: behind.',
  ),
  sort: sortBy('clicks', 'impressions', 'ctr', 'position', 'name')
    .optional()
    .describe('-clicks if left out.'),
}
const rest = { ...Figures.shape, ...before }
const about = {
  // Google had more rows than it delivered.
  limited: z.boolean(),
  // Rows by their average place.
  places: SearchRowBandCounts.nullable(),
}
export const QueriesInput = z.strictObject(filters)
export const Queries = z.strictObject({
  items: z.array(z.strictObject({ query: text, ...rest, severalPages: z.boolean() })),
  ...about,
})
export const Pages = z.strictObject({
  items: z.array(z.strictObject({ page: text, ...rest, searchAi: SearchAiPage.optional() })),
  ...about,
})
export const QueryPagesInput = z.strictObject({
  ...filters,
  query: z
    .string()
    .trim()
    .min(1)
    .max(1100)
    .optional()
    .describe('All pages Google showed for this search query.'),
  page: page.optional().describe('All search queries this page was shown for. Not with query.'),
})
export const QueryPages = z.strictObject({
  items: z.array(z.strictObject({ query: text, page: text, ...rest })),
  ...about,
})
export const BreakdownInput = z.strictObject({
  ...readPeriod,
  by: z.enum(['device', 'country', 'appearance', 'type']).describe('appearance: kind of result.'),
  daily: z.boolean().optional().describe('Adds clicks and impressions per day by device or country.'),
})
export const Breakdown = z.strictObject({
  items: z.array(z.strictObject({ name: text, ...rest })),
  daily: SearchDaily.nullable(),
})
export const MoversInput = z.strictObject({
  ...readPeriod,
  language,
  by: z.enum(['query', 'page']).optional().describe('query if left out.'),
  direction: z.enum(['losers', 'winners']).optional().describe('losers if left out.'),
  minClicks: z.int().min(1).max(1_000_000).optional().describe('Smallest number won or lost.'),
})
export const Movers = z.strictObject({
  items: z.array(z.strictObject({ name: text, difference: z.int(), ...rest })),
  // Clicks of all losers or all winners together, also of those on later pages. Google names
  // only a part of the queries, so this is never the change of the whole website.
  difference: z.int().nullable(),
  advice: text.nullable(),
})
export const OpportunitiesInput = z.strictObject({
  ...readPeriod,
  language,
  kind: z
    .enum(opportunityKinds)
    .optional()
    .describe(
      'near: just behind the first places. lowCtr: seen often, clicked rarely. overlap: several own pages compete.',
    ),
  minImpressions: z.int().min(1).max(1_000_000).optional(),
})
export const Opportunities = z.strictObject({
  items: z.array(
    z.strictObject({
      kind: z.enum(opportunityKinds),
      query: text,
      // The page Google shows most often for the query.
      page: text.nullable(),
      // Clicks and impressions of the query over all pages. pageImpressions: of this page alone.
      ...rest,
      pageImpressions: total.nullable(),
      otherPages: z
        .array(z.strictObject({ page: text, clicks: total, impressions: total }))
        .max(5)
        .describe('The next five pages Google showed. query_pages with this query lists all of them.'),
    }),
  ),
  kinds: z.strictObject({ near: total, lowCtr: total, overlap: total }).nullable(),
  // What to do about each kind in this answer.
  advice: z.strictObject({ near: text, lowCtr: text, overlap: text }).partial(),
})
export const Sitemaps = z.strictObject({
  items: z.array(
    z.strictObject({
      url: text,
      submittedAt: Instant.nullable(),
      readAt: Instant.nullable(),
      pending: z.boolean().nullable(),
      errors: number,
      warnings: number,
      pages: number,
    }),
  ),
})

// A connected source, the same for Search Console and visitors.
export const Daily = z.strictObject({
  mode: z.enum(['off', 'on', 'blocked']),
  nextAt: Instant.nullable(),
})
export const connection = {
  // The property or website at the provider.
  target: text,
  name: text,
  // ready, never_read, or why reading fails: reconnect needs a person in the app.
  state: z.enum(['ready', 'never_read', 'failing', 'reconnect']),
  issue: SourceFailure.nullable(),
  fetchedAt: Instant.nullable(),
  // Last day with data and the periods that were read as a whole.
  through: Day.nullable(),
  periods: z.array(PeriodName),
  daily: Daily,
}
export const SearchConnection = z.strictObject({
  connection: z.strictObject({ id: Id, ...connection }).nullable(),
})
export const Properties = z.strictObject({
  items: z.array(
    z.strictObject({
      // Google account in the app that can read the property.
      account: Id,
      target: text,
      name: text,
      covers: PropertyReach.nullable(),
      connected: z.boolean(),
    }),
  ),
  failures: z.array(z.strictObject({ account: Id, issue: SourceFailure })),
})
export const ConnectInput = z.strictObject({})
export const ConnectLink = z.strictObject({
  // A person opens it and signs in at the provider. Nothing is connected before.
  url: z.url(),
})
export const SourceChange = {
  target: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe('Target from the list of properties. Replaces the connected one together with account.'),
  account: Id.optional().describe('Account from the same row. Needed with target.'),
  dailyFetch: z.boolean().optional().describe('Reads the newest days once a day.'),
}
export const SearchConsoleChange = z.strictObject(SourceChange)
export const Disconnected = z.strictObject({ disconnected: z.literal(true) })

export const SyncInput = z.strictObject({
  period: PeriodName.optional().describe(
    'Also reads this length as a whole. Without it only the last month.',
  ),
})
export const Synced = z.strictObject({
  // false: the stored values are still fresh, or issue says why nothing was read.
  updated: z.boolean(),
  issue: SourceFailure.nullable(),
  fetchedAt: Instant.nullable(),
  through: Day.nullable(),
})

// The Google index.
const Move = z.strictObject({ kind: IndexMove, was: IndexStatus, at: Instant })
const IndexRow = z.strictObject({
  id: z.int().positive(),
  path: text,
  // null: not checked yet.
  status: IndexStatus.nullable(),
  checkedAt: Instant.nullable(),
  crawledAt: Instant.nullable(),
  clicks: total,
  impressions: total,
  change: Move.nullable(),
})
const Counted = IndexWatch.shape.statuses
export const IndexOverview = z.strictObject({
  watched: z.boolean(),
  // Why the watch rests. user: someone paused it.
  paused: IndexWatch.shape.pause,
  // Pages under watch, or that a watch would cover.
  pages: total,
  checked: total,
  // Pages beyond the limit of the watch.
  skipped: total,
  statuses: Counted,
  // Pages with a change, by their status now.
  dropped: Counted,
  gained: Counted,
  // Seen once. It counts after a second reading.
  pending: Counted,
  roundEndsAt: Instant.nullable(),
  // Checks of today, shared by the watch and single checks.
  quota: z.strictObject({ used: total, limit: total }).nullable(),
})
export const IndexPagesInput = z.strictObject({
  status: IndexStatusFilter.optional().describe('excluded: every status but indexed.'),
  change: IndexMove.optional().describe('dropped: left the index. gained: entered it.'),
  checked: IndexAge.optional(),
  search: SearchTerm.optional().describe('Only paths that contain this text.'),
  sortBy: IndexSort.optional().describe('clicks if left out, the largest first.'),
  ascending: z.boolean().optional(),
})
export const IndexPages = z.strictObject({ items: z.array(IndexRow) })
export const IndexPageInput = z.strictObject({ url: page })
export const IndexPageIdInput = z.strictObject({ pageId: z.coerce.number().int().positive() })
export const IndexPageDetails = IndexRow.extend({
  id: IndexRow.shape.id.nullable(),
  clicks: total.nullable(),
  impressions: total.nullable(),
  // The address Google chose instead of this one.
  googleCanonical: text.nullable(),
  // What Google said word for word, only after a single check.
  verdict: text.nullable(),
  nextCheckAt: Instant.nullable(),
  history: z.array(z.strictObject({ at: Instant, status: IndexStatus })),
})
export const IndexHistory = z.strictObject({
  items: z.array(z.strictObject({ day: Day, gained: total, dropped: total })),
})
export const IndexCheckInput = z.strictObject({
  urls: z
    .array(page)
    .min(1)
    .max(indexCheckLimit)
    .describe(`Addresses or paths of this website, ${indexCheckLimit} at most.`),
})
export const IndexChecked = z.strictObject({
  issue: SourceFailure.nullable(),
  items: z.array(
    z.strictObject({
      url: text,
      status: IndexStatus,
      // Google's own words.
      coverage: text.nullable(),
      crawledAt: Instant.nullable(),
      googleCanonical: text.nullable(),
      userCanonical: text.nullable(),
      richIssues: z.array(z.strictObject({ item: text, severity: text, message: text })),
    }),
  ),
})
export const IndexChange = z.strictObject({
  watch: z.enum(['start', 'pause', 'resume']).describe('The watch of all pages. It costs nothing.'),
})
export const SearchExportInput = z.strictObject({
  type: z.enum(['queries', 'pages', 'query_pages', 'opportunities', 'days']).optional(),
  format: ExportFormat.optional(),
  period: readPeriod.period,
})
export const IndexExportInput = IndexPagesInput.pick({
  status: true,
  change: true,
  checked: true,
  search: true,
}).extend({ format: ExportFormat.optional() })
export type SearchFigures = z.infer<typeof Figures>
