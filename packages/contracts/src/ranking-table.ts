import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { GoogleUpdate, GoogleUpdateCoverage } from './google-updates.ts'
import { Interval } from './agent/common.ts'
import {
  Description,
  Device,
  FeatureState,
  Intent,
  KeywordId,
  ListName,
  Phrase,
  RankDoubt,
  SerpType,
  TagName,
} from './keywords.ts'
import { Preferences } from './settings.ts'

// Server-side rankings read model (docs/rankings-read.md). Days are UTC
// calendar days, times are UTC ms, positions are organic ranks 1-100.

const day = z.iso.date()
const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0).max(10_000_000_000)
const rank = z.int().min(1).max(100)
const percent = z.number().min(0).max(100)
// Both days included, also across a leap year.
export const maxPeriodDays = 732
export const rankingSince = '2000-01-01'
export const rankingPageSize = 50
export const rankingPageLimit = 100
export const exportLimit = 10_000
export const competitorLimit = 10

const comparisonPeriod = z
  .strictObject({ from: day, to: day })
  .refine(({ from, to }) => from <= to, { message: 'period' })
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / 86400000 < maxPeriodDays, {
    message: 'period',
  })
export const Period = comparisonPeriod.refine(({ from }) => from >= rankingSince, { message: 'period' })
export type Period = z.infer<typeof Period>

// The order of movements in the app, the tools and the reports, the same as in movers of the
// database: the largest first, before all those from or to outside the measured places, whose size
// nobody knows. Then the best place before or after, then the search volume.
type Move = {
  phrase: string
  change: number | null
  volume: number | null
  places: (number | null | undefined)[]
}
export function byMove<T>(read: (row: T) => Move) {
  const keys = (row: T) => {
    const { change, places, volume } = read(row)
    const best = Math.min(...places.map((place) => place ?? Infinity))
    return [change === null ? -Infinity : -Math.abs(change), best, -(volume ?? -1)] as const
  }
  return (a: T, b: T) => {
    const [x, y] = [keys(a), keys(b)]
    const at = x.findIndex((value, i) => value !== y[i])
    return at < 0 ? read(a).phrase.localeCompare(read(b).phrase) : x[at]! < y[at]! ? -1 : 1
  }
}

// Longer steps keep the last stored day of each week (from Monday) or month.
export { Interval as RankInterval }
export function lastOf<T extends { day: string }>(points: T[], interval: Interval = 'day') {
  if (interval === 'day') return points
  const step = ({ day }: T) => {
    if (interval === 'month') return day.slice(0, 7)
    // 1970-01-05 was a Monday.
    return Math.floor((Date.parse(day) / 86400000 - 4) / 7)
  }
  return points.filter((point, i) => i === points.length - 1 || step(point) !== step(points[i + 1]!))
}

// Every dimension is optional. location null selects national measurements.
export const RankingFilter = z.strictObject({
  ids: z.array(KeywordId).min(1).max(100).optional(),
  device: Device.optional(),
  market: Preferences.shape.market.optional(),
  language: Preferences.shape.language.optional(),
  location: Description.nullable().optional(),
  list: ListName.optional(),
  tag: TagName.optional(),
  topic: Description.optional(),
  intent: Intent.optional(),
  tracked: z.boolean().optional(),
  search: z.string().trim().min(1).max(180).optional(),
})
export type RankingFilter = z.infer<typeof RankingFilter>

export const RankingQuery = z.strictObject({
  period: Period,
  filter: RankingFilter.default({}),
})
export type RankingQuery = z.infer<typeof RankingQuery>
export const TimelineQuery = RankingQuery.extend({
  // Use the current period's final day for both visibility lines.
  weightAt: day.refine((value) => value >= rankingSince).optional(),
  interval: Interval.optional(),
  // Only days with a measurement. Every other day repeats the state before it.
  measured: z.literal(true).optional(),
})
export type TimelineQuery = z.infer<typeof TimelineQuery>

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
  previousPeriod: comparisonPeriod,
  keywords: count,
  current: RankState,
  previous: RankState,
  comparable: count,
  // The same keywords at both ends, so one that is new to the list moves no figure. day is the
  // last day before the period or, if nothing was measured by then, the first measured day in it.
  comparison: z.strictObject({ day, keywords: count, before: RankState, now: RankState }).nullable(),
  // Each current point against the measurement before it. The movers
  // endpoint also compares with the first measurement of the period.
  sinceLast: StatusCounts,
  // The newest measurement among those sinceLast compares with.
  comparedAt: time.nullable(),
  // Each current point against the last one before the period, like previous.
  sinceStart: StatusCounts,
  // New positions without any earlier measurement, for the program verdict.
  firstRanked: count.optional(),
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
  googleUpdates: z.array(GoogleUpdate).optional(),
  googleUpdateCoverage: GoogleUpdateCoverage.optional(),
  workspaceId: WorkspaceId,
  period: Period,
  // Sums of the measurements of each day. Days without measurement are absent.
  source: z.enum(['daySums', 'points']),
  points: z.array(TimelinePoint).max(maxPeriodDays),
})
export type RankingTimeline = z.infer<typeof RankingTimeline>

export const Baseline = z.enum(['previous', 'start'])
export type Baseline = z.infer<typeof Baseline>
export const RankBand = z.enum([
  'top3',
  'top10',
  'top20',
  'top50',
  'top100',
  'notFound',
  'beyond',
  'unranked',
])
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

// Who measured a figure beside a ranking and when. research: found by the keyword research of the
// website, which keeps no supplier. The second supplier is named, a purchase without a name came
// from the first one. Left out where nobody noted it.
export const FigureSource = z.strictObject({
  source: z.enum(['provider', 'file', 'manual', 'research']),
  supplier: z.literal('seranking').optional(),
  observedAt: time,
})
export type FigureSource = z.infer<typeof FigureSource>
// The search volume of a keyword in a list together with its source.
export const volumeSource = { volumeSource: FigureSource.optional() }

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

export const RankFeatures = z.strictObject({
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
  features: RankFeatures,
  // Ordered elements recorded above the hit on page one. Null without that page.
  absolute: z.int().min(1).max(250).nullable().optional(),
  above: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/))
    .max(60)
    .nullable()
    .optional(),
  volume: z.int().min(0).nullable(),
  ...volumeSource,
  // Newest cost per click from keyword data, in minor units of its currency.
  cpc: z.strictObject({ minor: z.int().min(0), currency: z.string().length(3) }).nullable(),
  cpcSource: FigureSource.optional(),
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
