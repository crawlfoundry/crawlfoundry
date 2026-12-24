import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { KeywordQuote, RankDepth } from './keyword-orders.ts'
import { DecimalAmount } from './order-money.ts'
import {
  Description,
  Device,
  FeatureState,
  KeywordId,
  ListName,
  Phrase,
  RankDoubt,
  SerpType,
} from './keywords.ts'
export { SerpType }
import { Preferences, WebsiteDomain } from './settings.ts'

// Server-side rankings read model (docs/rankings-read.md). Days are UTC
// calendar days, times are UTC ms, positions are organic ranks 1-100.

const day = z.iso.date()
const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0).max(10_000_000_000)
const rank = z.int().min(1).max(100)
const percent = z.number().min(0).max(100)
// A period of at most 16 months (488 days), both days included.
export const maxPeriodDays = 488
export const rankingPageSize = 50
export const rankingPageLimit = 100
export const exportLimit = 10_000
export const competitorLimit = 10

export const Period = z
  .strictObject({ from: day, to: day })
  .refine(({ from, to }) => from <= to && from >= '2000-01-01', { message: 'period' })
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / 86400000 < maxPeriodDays, {
    message: 'period',
  })
export type Period = z.infer<typeof Period>

// Every dimension is optional. location null selects national measurements.
export const RankingFilter = z.strictObject({
  device: Device.optional(),
  market: Preferences.shape.market.optional(),
  language: Preferences.shape.language.optional(),
  location: Description.nullable().optional(),
  list: ListName.optional(),
  topic: Description.optional(),
  tracked: z.boolean().optional(),
  search: z.string().trim().min(1).max(180).optional(),
})
export type RankingFilter = z.infer<typeof RankingFilter>

export const RankingQuery = z.strictObject({
  period: Period,
  filter: RankingFilter.default({}),
})
export type RankingQuery = z.infer<typeof RankingQuery>

// Eight rank groups that add up to the ranked keywords (plan 9.5). Top 3 is
// the first two groups, top 10 the first three.
export const RankGroups = z.strictObject({
  pos1: count,
  pos2_3: count,
  pos4_10: count,
  pos11_20: count,
  pos21_30: count,
  pos31_40: count,
  pos41_50: count,
  pos51_100: count,
})
export type RankGroups = z.infer<typeof RankGroups>

// Measured = ranked + notFound + beyond. notFound needs a check to position
// 100, beyond counts shallower checks without a hit (no substitute rank).
export const RankState = z.strictObject({
  measured: count,
  ranked: count,
  notFound: count,
  beyond: count,
  // Estimated click share relative to position 1 for every measured keyword.
  visibility: percent,
  // The same share weighted by search volume at measurement time, over the
  // measured keywords with a known volume. Null when the request is not
  // weighted (weightedByVolume) or no volume is known that day.
  visibilityVolume: percent.nullable(),
  volumeKnown: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  groups: RankGroups,
  top3: count,
  top10: count,
  top20: count,
  top50: count,
  top100: count,
  // Positions 11-20: close to the top 10.
  nearTop10: count,
  // Estimated clicks per month: search volume x click rate of the position
  // (basis.clickRates, positions 11-100 count 0). An estimate. Null without
  // any known volume.
  estimatedClicks: z.number().min(0).nullable(),
  // Search demand (sum of volumes) per position class. Null without volume.
  demand: z
    .strictObject({
      pos1_3: count,
      pos4_10: count,
      pos11_20: count,
      pos21_100: count,
      notFound: count,
      unknownVolume: count,
    })
    .nullable(),
})
export type RankState = z.infer<typeof RankState>

// Visibility is weighted by search volume only when at least 80 % of the
// measured keywords on the last day of the period have a known volume.
// Decided once per request for the whole period, the previous period and
// every host (docs/rankings-read.md, "Visibility by search volume").
export const weightedByVolume = (measured: number, volumeKnown: number) =>
  volumeKnown > 0 && volumeKnown * 5 >= measured * 4

// new: a position now, none at the comparison point or no measurement before.
// first: a first measurement without a position.
export const RankStatus = z.enum(['up', 'down', 'unchanged', 'new', 'lost', 'first', 'unknown'])
// Measurement state of an observed keyword: measured, a loss not confirmed yet,
// in an open order, or never measured.
export const RankMeasurement = z.enum(['measured', 'unconfirmed', 'measuring', 'never'])
export type RankMeasurement = z.infer<typeof RankMeasurement>
export type RankStatus = z.infer<typeof RankStatus>
export const StatusCounts = z.strictObject(
  Object.fromEntries(RankStatus.options.map((key) => [key, count])) as Record<RankStatus, typeof count>,
)
export type StatusCounts = z.infer<typeof StatusCounts>

// Current = the state on the last day of the period: the newest measurement
// of every keyword up to that day (docs/rankings-read.md, "State of a day").
// Previous = the state on the day before the period. keywords counts the
// observed keywords of the selection: tracked or measured, the rows of the
// table. Changes compare keywords measured in both (comparable).
export const RankingSummary = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  previousPeriod: Period,
  keywords: count,
  current: RankState,
  previous: RankState,
  comparable: count,
  // Each current point against the measurement before it. The movers
  // endpoint also compares with the first measurement of the period.
  sinceLast: StatusCounts,
  basis: z.strictObject({
    visibility: z.literal('ctr'),
    clickRates: z.array(z.number()).length(10),
    pageTwo: z.number(),
  }),
  lastMeasuredAt: time.nullable(),
})
export type RankingSummary = z.infer<typeof RankingSummary>

export const TimelinePoint = RankState.omit({
  demand: true,
  top3: true,
  top10: true,
  top20: true,
  top50: true,
  top100: true,
}).extend({
  day,
  // Observed keywords of the selection created by that day and not yet
  // measured by it.
  never: count,
})
export type TimelinePoint = z.infer<typeof TimelinePoint>
export const RankingTimeline = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Sums of the measurements of each day. Days without measurement are absent.
  source: z.enum(['daySums', 'points']),
  points: z.array(TimelinePoint).max(maxPeriodDays),
})
export type RankingTimeline = z.infer<typeof RankingTimeline>

export const Baseline = z.enum(['previous', 'start'])
export type Baseline = z.infer<typeof Baseline>
export const RankBand = z.enum(['top3', 'top10', 'top20', 'top50', 'top100', 'notFound', 'beyond'])
export type RankBand = z.infer<typeof RankBand>
export const RankingSort = z.enum([
  'phrase',
  'position',
  'change',
  'volume',
  'url',
  'measured',
  'traffic',
  'cpc',
])
export type RankingSort = z.infer<typeof RankingSort>

// Reasons a keyword stands out, in this order of importance (docs/rankings-read.md).
export const RankFlag = z.enum([
  'leftTop100',
  'leftTop10',
  'drop',
  'urlChanged',
  'multipleUrls',
  'targetMismatch',
])
export type RankFlag = z.infer<typeof RankFlag>
// A drop is a loss of at least this many positions against the baseline.
export const dropPositions = 10

const range = <T extends z.ZodNumber>(value: T) =>
  z
    .strictObject({ min: value.optional(), max: value.optional() })
    .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max, { message: 'range' })
const words = z.string().trim().min(1).max(180)

export const KeywordTableQuery = RankingQuery.extend({
  baseline: Baseline.default('previous'),
  status: RankStatus.optional(),
  measurement: RankMeasurement.optional(),
  band: RankBand.optional(),
  url: z.string().trim().min(1).max(200).optional(),
  // Column filters. Several values of one column match any of them. A null
  // location is national, a null topic means no topic.
  flag: z.union([RankFlag, z.literal('any')]).optional(),
  position: range(rank).optional(),
  volume: range(z.int().min(0).max(2_000_000_000)).optional(),
  change: range(z.int().min(-99).max(99)).optional(),
  excludePhrase: words.optional(),
  excludeUrl: z.string().trim().min(1).max(200).optional(),
  devices: z.array(Device).min(1).max(2).optional(),
  locations: z.array(Description.nullable()).min(1).max(100).optional(),
  lists: z.array(ListName).min(1).max(50).optional(),
  topics: z.array(Description.nullable()).min(1).max(100).optional(),
  // Counts per value of each column under the other active filters.
  facets: z.boolean().optional(),
  sort: RankingSort.default('position'),
  desc: z.boolean().default(false),
  page: z.int().min(1).max(10000).default(1),
  pageSize: z.int().min(1).max(rankingPageLimit).default(rankingPageSize),
})
export type KeywordTableQuery = z.infer<typeof KeywordTableQuery>
export const ExportQuery = KeywordTableQuery.omit({ page: true, pageSize: true, facets: true })
export type ExportQuery = z.infer<typeof ExportQuery>

const Features = z.strictObject({
  ai: FeatureState,
  snippet: FeatureState,
  local: FeatureState,
})
export const Sparkline = z.array(z.strictObject({ day, position: rank.nullable(), depth: rank }))
export const RankingRow = z.strictObject({
  id: KeywordId,
  // The keyword version for quotes (keyword orders).
  version: Revision,
  phrase: Phrase,
  market: Preferences.shape.market,
  language: Preferences.shape.language,
  device: Device,
  location: Description.nullable(),
  topic: Description.nullable(),
  lists: z.array(ListName).max(20),
  tracked: z.boolean(),
  // Null for a keyword without a measurement (measurement 'measuring' or 'never').
  measuredAt: time.nullable(),
  position: rank.nullable(),
  depth: rank.nullable(),
  measurement: RankMeasurement,
  // Absent without a held back measurement. Position, change and history stay
  // those of the measurement before it.
  doubt: RankDoubt.optional(),
  url: z.string().max(2048).nullable(),
  targetPage: z.string().max(2048).nullable(),
  // True when a ranking page differs from the chosen target page.
  targetMismatch: z.boolean(),
  baseline: z
    .strictObject({
      measuredAt: time,
      position: rank.nullable(),
      depth: rank,
      url: z.string().max(2048).nullable(),
    })
    .nullable(),
  status: RankStatus.nullable(),
  // Positive when the keyword improved. Null without two ranked positions.
  change: z.int().min(-99).max(99).nullable(),
  // Every applying reason, most important first. Empty when nothing stands out.
  flags: z.array(RankFlag).max(6),
  features: Features,
  volume: z.int().min(0).nullable(),
  // Newest cost per click from keyword data, in minor units of its currency.
  cpc: z.strictObject({ minor: z.int().min(0), currency: z.string().length(3) }).nullable(),
  // Estimated clicks per month at the current position (volume x click rate).
  traffic: z.number().min(0).nullable(),
  // Every element type on the result page. Null for measurements before
  // these were stored (unknown, never "absent").
  serp: z
    .array(z.lazy(() => SerpType))
    .max(64)
    .nullable(),
  // Free addition from imported Google Search rows, never a measured rank.
  searchConsole: z
    .strictObject({
      position: z.number().min(1),
      clicks: count,
      impressions: count,
      from: day,
      to: day,
    })
    .nullable(),
  sparkline: Sparkline.max(30),
})
export type RankingRow = z.infer<typeof RankingRow>
const facet = <T extends z.ZodType>(value: T, max: number) =>
  z.array(z.strictObject({ value, count })).max(max)
export const Facets = z.strictObject({
  devices: facet(Device, 2),
  locations: facet(Description.nullable(), 500),
  lists: facet(ListName, 500),
  topics: facet(Description.nullable(), 500),
  statuses: facet(RankStatus.nullable(), 8),
  measurements: facet(RankMeasurement, 4),
  flags: facet(RankFlag, 6),
})
export type Facets = z.infer<typeof Facets>
export const RankingTable = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  baseline: Baseline,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  // Rows with a flag under every filter except the flag filter.
  flaggedCount: count,
  items: z.array(RankingRow).max(rankingPageLimit),
  facets: Facets.nullable(),
})
export type RankingTable = z.infer<typeof RankingTable>

export const MoverKind = z.enum(['up', 'down', 'new', 'lost'])
export const RankingMovers = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  sinceLast: StatusCounts,
  sinceStart: StatusCounts,
  // The ten largest changes of each kind, measured against the previous
  // measurement of the keyword or the first measurement in the period.
  lists: z.strictObject({
    previous: z.record(MoverKind, z.array(RankingRow).max(10)),
    start: z.record(MoverKind, z.array(RankingRow).max(10)),
  }),
})
export type RankingMovers = z.infer<typeof RankingMovers>

export const HistoryQuery = z.strictObject({ period: Period })
export type HistoryQuery = z.infer<typeof HistoryQuery>
export const HistoryPoint = z.strictObject({
  day,
  measuredAt: time,
  position: rank.nullable(),
  depth: rank,
  url: z.string().max(2048).nullable(),
  features: Features,
  results: z.int().min(0).max(250),
  // The first ten organic results of the measurement, while stored (400 days).
  top10: z
    .array(
      z.strictObject({
        position: rank,
        host: z.string().max(253),
        url: z.string().max(2048),
        own: z.boolean(),
        // url names only the host, see Result.
        cut: z.literal(true).optional(),
      }),
    )
    .max(10),
})
export const CompetitorSeries = z.strictObject({
  host: z.string().max(253),
  fixed: z.boolean(),
  points: z.array(z.strictObject({ day, position: rank.nullable() })).max(maxPeriodDays),
})
export const UrlChange = z.strictObject({
  day,
  from: z.string().max(2048).nullable(),
  to: z.string().max(2048).nullable(),
})
export const KeywordHistory = z.strictObject({
  workspaceId: WorkspaceId,
  keyword: RankingRow.pick({
    id: true,
    phrase: true,
    market: true,
    language: true,
    device: true,
    location: true,
    topic: true,
    targetPage: true,
  }),
  period: Period,
  points: z.array(HistoryPoint).max(maxPeriodDays),
  // Fixed competitors and the five best other hosts of the latest result list.
  competitors: z.array(CompetitorSeries).max(competitorLimit + 5),
  urlChanges: z.array(UrlChange).max(maxPeriodDays),
  // Every own page that ranked in the period. More than one suggests cannibalization.
  urls: z
    .array(z.strictObject({ url: z.string().max(2048), days: count, first: day, last: day, best: rank }))
    .max(100),
})
export type KeywordHistory = z.infer<typeof KeywordHistory>

export const CompetitorRow = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  fixed: z.boolean(),
  // Keywords whose latest result list in the period contains the host.
  keywords: count,
  shared: count,
  top3: count,
  top10: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  visibility: percent,
})
export const CompetitorQuery = RankingQuery.extend({
  limit: z.int().min(1).max(100).default(25),
})
export type CompetitorQuery = z.infer<typeof CompetitorQuery>
export const RankingCompetitors = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Keywords with a stored result list. The sample behind every share.
  sample: count,
  // Visibility weighted by search volume, the same decision as the summary.
  weighted: z.boolean(),
  own: CompetitorRow.omit({ label: true, fixed: true, shared: true }),
  items: z.array(CompetitorRow).max(100 + competitorLimit),
  canManage: z.boolean(),
})
export type RankingCompetitors = z.infer<typeof RankingCompetitors>

// Daily competitor values over the period. Fixed competitors come first,
// then the strongest other hosts. Each day counts the measurements of that day.
export const CompetitorTimelineQuery = RankingQuery.extend({
  limit: z.int().min(0).max(10).default(5),
})
export type CompetitorTimelineQuery = z.infer<typeof CompetitorTimelineQuery>
export const HostDay = z.strictObject({
  day,
  // Keywords with a stored result list measured that day.
  sample: count,
  keywords: count,
  top10: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  visibility: percent,
})
export const HostSeries = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  fixed: z.boolean(),
  points: z.array(HostDay).max(maxPeriodDays),
})
export const CompetitorTimeline = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // hostSums: precomputed day sums. points: computed from the results for
  // list, tracking or search filters.
  source: z.enum(['hostSums', 'points']),
  // Visibility weighted by search volume, the same decision as the summary.
  weighted: z.boolean(),
  own: HostSeries.omit({ label: true, fixed: true }),
  items: z.array(HostSeries).max(competitorLimit + 10),
  // Days whose host sums are still being computed (about a minute).
  pendingDays: count,
})
export type CompetitorTimeline = z.infer<typeof CompetitorTimeline>

// Measuring a selection: explicit keywords or the current table filters.
// Larger selections become several binding quotes of at most 100 keywords.
export const MeasureSelection = z.union([
  z.strictObject({ ids: z.array(KeywordId).min(1).max(exportLimit) }),
  z.strictObject({ query: ExportQuery }),
])
export type MeasureSelection = z.infer<typeof MeasureSelection>
export const MeasureRequest = z.strictObject({
  selection: MeasureSelection,
  depth: RankDepth.default(100),
})
export type MeasureRequest = z.infer<typeof MeasureRequest>
// A free price preview from the tariff. Creates no quote and stores nothing.
// Saved keywords (a selection, the observed ones by a query) or a number of
// new keywords. Device and place do not change the price of a measurement.
export const MeasurePriceRequest = z
  .strictObject({
    selection: MeasureSelection.optional(),
    count: z.int().min(1).max(exportLimit).optional(),
    depth: RankDepth.default(100),
  })
  .refine((value) => (value.selection === undefined) !== (value.count === undefined), {
    message: 'Either a selection or a count',
  })
export type MeasurePriceRequest = z.infer<typeof MeasurePriceRequest>
export const MeasurePrice = z.strictObject({
  workspaceId: WorkspaceId,
  // Tracked keywords priced: each distinct search counts once.
  keywords: count,
  orders: count,
  depth: RankDepth,
  channel: z.enum(['cloud', 'connect', 'selfhost']),
  simulated: z.boolean(),
  // The most the organization's balance would be charged. Zero in self-hosting.
  maximumCents: count,
  // Provider cost the operator pays with the instance's own account.
  operatorCost: z.strictObject({ usd: DecimalAmount, cents: count }).nullable(),
  // Second measurements the maximum includes, for keywords that could lose a
  // known position. Absent or zero without one.
  rechecks: count.optional(),
  // For a number of new keywords: the same maximum at every depth.
  steps: z
    .array(z.strictObject({ depth: RankDepth, maximumCents: count, operatorCents: count.nullable() }))
    .max(10)
    .optional(),
  validUntil: time,
})
export type MeasurePrice = z.infer<typeof MeasurePrice>
// One binding quote per order of at most 100 keywords. Each is confirmed
// with the keyword order confirmation (POST /api/v1/workspaces/:workspaceId/keywords/orders with an Idempotency-Key).
export const MeasureQuotes = z.strictObject({
  workspaceId: WorkspaceId,
  keywords: count,
  // The most the organization's balance is charged. Zero when the operator pays the provider.
  maximumCents: count,
  // Provider cost the operator pays with the instance's own account (self-hosting):
  // estimated USD and its EUR budget in cents, rounded up. Null when the balance pays.
  operatorCost: z.strictObject({ usd: DecimalAmount, cents: count.nullable() }).nullable(),
  quotes: z.array(KeywordQuote).max(100),
})
export type MeasureQuotes = z.infer<typeof MeasureQuotes>
export const RetryRequest = z.strictObject({ orderId: z.uuid().toLowerCase() })
export type RetryRequest = z.infer<typeof RetryRequest>

// Saved table views of the signed-in person. The area names the table.
export const ViewArea = z.enum(['rankings', 'keywordResearch'])
export type ViewArea = z.infer<typeof ViewArea>
const viewName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const SavedView = z.strictObject({
  id: z.uuid(),
  area: ViewArea,
  name: viewName,
  // The table state as the page keeps it (filters, sort, columns), at most 16 KB.
  state: z.record(z.string(), z.unknown()),
  createdAt: time,
  updatedAt: time,
  version: z.int().min(1),
})
export type SavedView = z.infer<typeof SavedView>
export const SavedViews = z.strictObject({
  workspaceId: WorkspaceId,
  area: ViewArea,
  items: z.array(SavedView).max(50),
})
export type SavedViews = z.infer<typeof SavedViews>
export const SaveView = z.strictObject({
  area: ViewArea,
  // Without id a new view. With id and version an update of that view.
  id: z.uuid().optional(),
  version: z.int().min(1).optional(),
  name: viewName,
  state: z.record(z.string(), z.unknown()),
})
export type SaveView = z.infer<typeof SaveView>
export const RemoveView = z.strictObject({ area: ViewArea, id: z.uuid() })
export type RemoveView = z.infer<typeof RemoveView>
export const ViewsQuery = z.strictObject({ area: ViewArea })

export const FixedCompetitor = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  createdAt: time,
})
export const FixedCompetitors = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(FixedCompetitor).max(competitorLimit),
  canManage: z.boolean(),
})
export type FixedCompetitors = z.infer<typeof FixedCompetitors>
export const AddCompetitor = z.strictObject({
  domain: WebsiteDomain,
  label: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
    .nullable()
    .default(null),
})
export type AddCompetitor = z.infer<typeof AddCompetitor>
export const RemoveCompetitor = z.strictObject({ domain: WebsiteDomain })
export type RemoveCompetitor = z.infer<typeof RemoveCompetitor>

// The host as stored: lowercase, without "www.".
export function competitorHost(domain: string) {
  return domain.toLowerCase().replace(/^www\./, '')
}

// ---------------------------------------------------------------------------
// Data depth (API.md, "Datentiefe"). Every endpoint reads the same selection
// as the table: period, filter and the table's column filters.

// Features whose sources are stored per host.
export const FeatureKind = z.enum(['ai', 'snippet', 'local'])
export type FeatureKind = z.infer<typeof FeatureKind>
export const Owner = z.enum(['own', 'competitor', 'other', 'unknown'])
export type Owner = z.infer<typeof Owner>
const paging = {
  page: z.int().min(1).max(10000).default(1),
  pageSize: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).default(50),
}
const host = z.string().max(253)
const url = z.string().max(2048)

// Heatmap keyword x measurement. Columns are the measurement days of the
// period, condensed into equal buckets when there are more than columns.
// A cell shows the newest measurement inside its bucket.
export const HeatmapQuery = KeywordTableQuery.omit({ facets: true }).extend({
  pageSize: paging.pageSize,
  columns: z.int().min(5).max(60).default(30),
})
export type HeatmapQuery = z.infer<typeof HeatmapQuery>
export const HeatClass = z.enum(['top3', 'top10', 'top20', 'top50', 'top100', 'notFound', 'beyond'])
export const HeatCell = z
  .strictObject({
    position: rank.nullable(),
    // notFound: '>depth' (checked to depth without a hit).
    depth: rank,
    class: HeatClass,
  })
  .nullable()
export const RankingHeatmap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  columns: z.array(z.strictObject({ from: day, to: day })).max(60),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  rows: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        device: Device,
        location: Description.nullable(),
        cells: z.array(HeatCell).max(60),
        // Per cell: the ranking URL and whether its page differs from the
        // measurement before (also one before the period). Null without a URL.
        urls: z.array(z.strictObject({ url: url.nullable(), changed: z.boolean() }).nullable()).max(60),
      }),
    )
    .max(rankingPageLimit),
})
export type RankingHeatmap = z.infer<typeof RankingHeatmap>

// Position x search volume. Up to 2000 single points. Above that the points
// are aggregated into position x volume cells.
export const ScatterQuery = KeywordTableQuery.omit({
  facets: true,
  page: true,
  pageSize: true,
  sort: true,
  desc: true,
})
export type ScatterQuery = z.infer<typeof ScatterQuery>
export const RankingScatter = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  aggregated: z.boolean(),
  // Keywords with a position or a not-found check and a known volume.
  plotted: count,
  // Measured keywords without a known volume (not plotted).
  withoutVolume: count,
  points: z
    .array(
      z.strictObject({
        // Null: not found (plotted beyond the depth).
        position: rank.nullable(),
        volume: count,
        keywords: count,
        // The keyword of a single point.
        keyword: z.strictObject({ id: KeywordId, phrase: Phrase }).nullable(),
        // The keywords of the point with the most volume, at most 3.
        top: z
          .array(
            z.strictObject({ id: KeywordId, phrase: Phrase, position: rank.nullable(), volume: count }),
          )
          .max(3),
      }),
    )
    .max(2000),
})
export type RankingScatter = z.infer<typeof RankingScatter>

// Ranking pages, directories, topics and lists of the own website, from the
// state on the last day of the period, change against the previous period.
export const GroupBy = z.enum(['page', 'directory', 'topic', 'list'])
export type GroupBy = z.infer<typeof GroupBy>
export const GroupQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend({
  by: GroupBy,
  // Directory depth: /a/ (1) up to /a/b/c/ (3).
  level: z.int().min(1).max(3).default(1),
  sort: z.enum(['keywords', 'position', 'change', 'volume', 'traffic', 'name']).default('traffic'),
  pageSize: paging.pageSize,
  // Only groups with a cannibalization conflict.
  conflicted: z.boolean().optional(),
})
export type GroupQuery = z.infer<typeof GroupQuery>
const Distribution = z.strictObject({
  top3: count,
  top10: count,
  top20: count,
  top100: count,
  notFound: count,
  beyond: count,
})
export const GroupRow = z.strictObject({
  // URL, directory path, topic or list name. Null: no topic.
  name: z.string().max(2048).nullable(),
  keywords: count,
  // Distinct ranking pages (directories, topics, lists).
  pages: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  // Positive when the average position improved.
  change: z.number().min(-99).max(99).nullable(),
  volume: count.nullable(),
  traffic: z.number().min(0).nullable(),
  distribution: Distribution,
  // The best ranking keyword of the group (best position, then volume).
  best: z.strictObject({ phrase: Phrase, position: rank }).nullable(),
  // Keywords of the group with several own pages in their newest result list.
  conflicts: count,
  // Pages only (null otherwise): the other own pages in the result lists of
  // the group's keywords, by shared keywords, at most 5, and their number.
  rivals: z
    .strictObject({
      total: count,
      items: z.array(z.strictObject({ url, path: url, keywords: count })).max(5),
    })
    .nullable(),
})
export const RankingGroups = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  by: GroupBy,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  // Groups with a conflict under every other filter.
  withConflict: count,
  items: z.array(GroupRow).max(rankingPageLimit),
})
export type RankingGroups = z.infer<typeof RankingGroups>

// Keywords with several own URLs in one result list or a change of the
// ranking URL inside the period.
export const CannibalQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend(
  {
    pageSize: paging.pageSize,
  },
)
export type CannibalQuery = z.infer<typeof CannibalQuery>
export const RankingCannibalization = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Measured keywords of the selection.
  measured: count,
  keywords: count,
  pages: count,
  share: percent,
  switches: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        position: rank.nullable(),
        // Own URLs of the newest result list, best first.
        urls: z.array(z.strictObject({ url, position: rank })).max(10),
        // Ranking URL changes inside the period, newest first.
        switches: z.array(z.strictObject({ day, from: url.nullable(), to: url })).max(20),
        // Which own URL ranked when: the period in at most 30 equal slices,
        // equal neighbours merged. Null url: measured without a ranking page.
        // cut: ranked with an address that is not published.
        band: z
          .array(
            z.strictObject({
              from: day,
              to: day,
              url: url.nullable(),
              cut: z.literal(true).optional(),
            }),
          )
          .max(30),
      }),
    )
    .max(rankingPageLimit),
})
export type RankingCannibalization = z.infer<typeof RankingCannibalization>

// Overlap with every domain of the result lists (state on the last day).
export const OverlapQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend({
  sort: z.enum(['shared', 'ahead', 'top10', 'ai', 'host']).default('shared'),
  pageSize: paging.pageSize,
})
export type OverlapQuery = z.infer<typeof OverlapQuery>
export const CompetitorOverlap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Keywords with a stored result list.
  sample: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        host,
        fixed: z.boolean(),
        // Keywords where both rank.
        shared: count,
        // The competitor ranks better / the own site ranks better.
        ahead: count,
        behind: count,
        // Only the competitor was found.
        only: count,
        top3: count,
        top10: count,
        averagePosition: z.number().min(1).max(100).nullable(),
        // Null for measurements before feature sources were stored.
        aiCitations: count.nullable(),
        snippets: count.nullable(),
      }),
    )
    .max(rankingPageLimit),
})
export type CompetitorOverlap = z.infer<typeof CompetitorOverlap>
// Own position against the best fixed competitor of a keyword: both found and
// own better (ahead) or worse (behind), only a competitor, only the website.
export const Relation = z.enum(['ahead', 'behind', 'onlyThem', 'onlyUs'])
export type Relation = z.infer<typeof Relation>
// Keyword x fixed competitor, state on the last day.
export const CompetitorHeatmap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  hosts: z.array(host).max(competitorLimit),
  // Keywords per relation under every other filter.
  relations: z.strictObject({ ahead: count, behind: count, onlyThem: count, onlyUs: count }),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  rows: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        volume: count.nullable(),
        relation: Relation.nullable(),
        // Own position minus the best fixed competitor, a missing side at
        // depth + 1. Positive: behind. Null without a stored result list.
        gap: z.int().min(-100).max(100).nullable(),
        own: HeatCell,
        // One cell per host, same order. Null cell: no stored result list.
        cells: z.array(HeatCell).max(competitorLimit),
      }),
    )
    .max(rankingPageLimit),
})
export type CompetitorHeatmap = z.infer<typeof CompetitorHeatmap>

// Result pages of the selection: feature landscape, owners and changes.
export const SerpOverview = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Measured keywords with element types stored (newest measurement).
  analyzed: count,
  // Measured keywords without stored element types (older measurements).
  unknown: count,
  ownAiCitations: count,
  ownSnippets: count,
  // Feature appeared or disappeared between consecutive measurements.
  changes: count,
  features: z
    .array(
      z.strictObject({
        type: SerpType,
        keywords: count,
        share: percent,
        // Who appears, for ai, featured_snippet and local_pack only.
        owners: z
          .strictObject({ own: count, competitor: count, other: count, unknown: count })
          .nullable(),
        // The most frequent hosts of ai, featured_snippet and local_pack, at most 10.
        hosts: z
          .array(z.strictObject({ host, keywords: count, owner: Owner.exclude(['unknown']) }))
          .max(10)
          .nullable(),
      }),
    )
    .max(64),
})
export type SerpOverview = z.infer<typeof SerpOverview>
export const SerpKeywordsQuery = KeywordTableQuery.omit({ facets: true, pageSize: true }).extend({
  type: SerpType.optional(),
  // Only keywords whose features changed inside the period.
  changed: z.boolean().optional(),
  pageSize: paging.pageSize,
})
export type SerpKeywordsQuery = z.infer<typeof SerpKeywordsQuery>
export const SerpKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        position: rank.nullable(),
        measuredAt: time,
        types: z.array(SerpType).max(64).nullable(),
        volume: count.nullable(),
        // Net change of the period: types present at the end but not at the
        // first stored measurement of the period, and the reverse.
        added: z.array(SerpType).max(64),
        removed: z.array(SerpType).max(64),
        owners: z
          .array(z.strictObject({ feature: FeatureKind, owner: Owner, hosts: z.array(host).max(20) }))
          .max(3),
        changes: z
          .array(z.strictObject({ day, type: SerpType, change: z.enum(['added', 'removed']) }))
          .max(50),
      }),
    )
    .max(rankingPageLimit),
})
export type SerpKeywords = z.infer<typeof SerpKeywords>

// Result page 1 of the newest measurement of a keyword, for a later Google
// view. Titles and texts are provider data, shown as plain text only.
export const SerpPage = z.strictObject({
  workspaceId: WorkspaceId,
  keywordId: KeywordId,
  measuredAt: time.nullable(),
  source: z.literal('provider'),
  items: z
    .array(
      z.strictObject({
        type: z.string().max(40),
        absolute: z.int().min(1).max(200),
        organic: rank.nullable(),
        title: z.string().max(200).nullable(),
        url: url.nullable(),
        host: host.nullable(),
        // Snippet or element text, cut to 300 characters.
        text: z.string().max(300).nullable(),
        owner: Owner,
      }),
    )
    .max(60),
})
export type SerpPage = z.infer<typeof SerpPage>

// The keywords of one measurement order with their result.
export const OrderKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  orderId: z.uuid(),
  depth: RankDepth.nullable(),
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        state: z.enum(['delivered', 'missing', 'pending']),
        position: rank.nullable(),
        depth: rank.nullable(),
        measuredAt: time.nullable(),
        // Measured without the website and held back, see RankingRow.doubt.
        unconfirmed: z.literal(true).optional(),
      }),
    )
    .max(100),
})
export type OrderKeywords = z.infer<typeof OrderKeywords>
// Same selection, order and paging as the keyword table.
export const CompetitorHeatmapQuery = KeywordTableQuery.omit({ facets: true, pageSize: true }).extend({
  pageSize: paging.pageSize,
  // shared: both found, the own website ahead or behind.
  relation: z.union([Relation, z.literal('shared')]).optional(),
  // Order by the gap instead of sort: largest deficit (behind) or largest
  // lead (ahead) first, keywords without a gap last.
  gap: z.enum(['behind', 'ahead']).optional(),
})
export type CompetitorHeatmapQuery = z.infer<typeof CompetitorHeatmapQuery>
// Same selection as the table, without paging.
export const SerpQuery = ScatterQuery
export type SerpQuery = ScatterQuery
