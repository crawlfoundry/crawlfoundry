import { z } from 'zod'
import { Day, Window, SearchValue, SearchDimension, VisitorDimension } from './analytics.ts'
import { SearchAi } from './search-ai.ts'
export * from './search-ai.ts'
import { aiServices } from './ai-services.ts'
import { shortText } from './market-link.ts'
import { PeriodBinding } from './settings.ts'
export { PeriodBinding }
import { previousYear } from './period-data.ts'
export * from './period-data.ts'
export * from './measured-period.ts'

export const AnalyticsProvider = z.enum([
  'tracking',
  'ga4',
  'matomo',
  'plausible',
  'cloudflare',
  'umami',
])
export type AnalyticsProvider = z.infer<typeof AnalyticsProvider>
const quantity = z.int().nonnegative().nullable()
const ratio = z.number().min(0).max(100).nullable()
const seconds = z.number().min(0).nullable()
export const AnalyticsValues = z.strictObject({
  visitors: quantity,
  visits: quantity,
  views: quantity,
  bounce: ratio,
  duration: seconds,
})
export type AnalyticsValues = z.infer<typeof AnalyticsValues>
export const AnalyticsDay = AnalyticsValues.extend({ date: Day })
export type AnalyticsDay = z.infer<typeof AnalyticsDay>
export const analyticsGroups = VisitorDimension.exclude(['date'])
const Series = z.strictObject({
  period: Window,
  availableFrom: Day.optional(),
  // The last day the source has delivered, when the window reaches further.
  availableTo: Day.optional(),
  values: AnalyticsValues,
  days: z.array(AnalyticsDay).max(550),
})
export const Ranked = z.strictObject({
  name: shortText(500),
  value: z.int().nonnegative(),
  before: quantity,
  share: ratio,
})
export type Ranked = z.infer<typeof Ranked>
export const Rankings = z.partialRecord(analyticsGroups, z.array(Ranked).max(500))
export type Rankings = z.infer<typeof Rankings>
export const LatestVisit = z.strictObject({
  at: z.int().positive(),
  path: shortText(500),
  views: quantity,
  source: shortText(253).nullable(),
  device: shortText(80).nullable(),
  browser: shortText(80).nullable(),
  city: shortText(120).nullable(),
  os: shortText(80).nullable().optional(),
  country: shortText(80).nullable().optional(),
})
export const RealTime = z.strictObject({
  active: quantity,
  today: AnalyticsValues,
  last30: quantity,
  visitors30: quantity.optional(),
  pages: z
    .array(z.strictObject({ path: shortText(500), views: z.int().nonnegative() }))
    .max(5)
    .optional(),
  topPage: shortText(500).nullable(),
  latest: z.array(LatestVisit).max(50),
})
export type RealTime = z.infer<typeof RealTime>
export const VitalMetric = z.enum(['lcp', 'inp', 'cls', 'fcp', 'ttfb'])
export type VitalMetric = z.infer<typeof VitalMetric>
export const VitalDevice = z.enum([
  'desktop',
  'laptop',
  'mobile',
  'tablet',
  'console',
  'smarttv',
  'wearable',
  'embedded',
  'xr',
])
export type VitalDevice = z.infer<typeof VitalDevice>
// Timings are milliseconds. Layout shift is dimensionless. A missing series
// is distinct from a successful read with gaps or no measurements.
const p75 = z.number().nonnegative()
const VitalDetail = z.strictObject({
  count: quantity,
  daily: z
    .array(z.strictObject({ date: Day, p75: p75.nullable() }))
    .max(550)
    .nullable(),
  devices: z
    .array(z.strictObject({ device: VitalDevice, p75, count: z.int().positive().nullable() }))
    .max(VitalDevice.options.length)
    .nullable(),
})
export type VitalDetail = z.infer<typeof VitalDetail>
export const Vitals = z.strictObject({
  lcp: p75.nullable(),
  inp: p75.nullable(),
  cls: p75.nullable(),
  fcp: p75.nullable().optional(),
  ttfb: p75.nullable().optional(),
  count: quantity,
  details: z.record(VitalMetric, VitalDetail).optional(),
})
export type Vitals = z.infer<typeof Vitals>

// The legacy count was the largest sample across metrics. Never transfer it
// to one metric, total device counts or derive a period P75 from daily P75s.
export function vitalReading(vitals: Vitals, metric: VitalMetric) {
  const detail = vitals.details?.[metric]
  const count = detail?.count ?? null
  const p75 = (detail ? count : vitals.count) === 0 ? null : (vitals[metric] ?? null)
  return { p75, count }
}
// Key events (conversions), purchases and searches on the website, from Google Analytics.
const moved = { value: z.number().nonnegative(), before: z.number().nonnegative().nullable() }
const visited = { visits: z.int().nonnegative(), events: z.number().nonnegative() }
export const Goals = z.strictObject({
  events: z.strictObject(moved),
  purchases: z.strictObject(moved),
  // In the currency of the property, never converted.
  revenue: z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), ...moved }).nullable(),
  byEvent: z.array(z.strictObject({ name: shortText(100), ...moved })).max(100),
  channels: z.array(z.strictObject({ name: shortText(100), ...visited })).max(50),
  entries: z.array(z.strictObject({ path: shortText(500), ...visited })).max(200),
  // How visits to the first page came to the website.
  entryChannels: z
    .array(
      z.strictObject({
        path: shortText(500),
        channel: shortText(100),
        visits: z.int().nonnegative(),
      }),
    )
    .max(500),
  searches: z.array(z.strictObject({ term: shortText(100), count: z.int().positive() })).max(100),
})
export type Goals = z.infer<typeof Goals>
export const TrafficReport = z.strictObject({
  subjectToThresholding: z.boolean().optional(),
  kind: z.literal('traffic'),
  measuredThrough: z.int().positive().optional(),
  current: Series,
  previous: Series.nullable(),
  groups: Rankings,
  events: z.array(Ranked).max(100).optional(),
  // Null: this read failed while the rest arrived. Missing for sources without goals.
  goals: Goals.nullable().optional(),
  byPage: z
    .array(AnalyticsValues.extend({ path: shortText(500) }))
    .max(10)
    .optional(),
  live: RealTime.nullable(),
  vitals: Vitals.nullable(),
  groupMetric: z.enum(['visitors', 'visits', 'views']),
})
export type TrafficReport = z.infer<typeof TrafficReport>

// Visits sent by the services of ai-services.ts. A lower bound: apps and copied
// links often carry no referrer, and Google's AI answers count as Google search.
export const AiServiceId = z.enum(aiServices.map(({ id }) => id))
export type AiServiceId = z.infer<typeof AiServiceId>
export const aiPageLimit = 50
// Before: null without a comparable period, or when a shortened list hides the row.
const aiCount = { value: z.int().nonnegative(), before: quantity }
export const AiVisits = z.strictObject({
  // arrivals: page views opened straight from the service. A reload counts again.
  unit: z.enum(['visits', 'arrivals']),
  ...aiCount,
  // One count for every day of the current period, in its order.
  days: z.array(z.int().nonnegative()).max(550),
  // May add up to less than `value` when the source does not name every service.
  services: z.array(z.strictObject({ id: AiServiceId, ...aiCount })).max(aiServices.length),
  pages: z.array(z.strictObject({ path: shortText(500), ...aiCount })).max(aiPageLimit),
})
export type AiVisits = z.infer<typeof AiVisits>

export const SearchGroup = SearchDimension.exclude(['date', 'queryPage']).or(z.literal('type'))
export type SearchGroup = z.infer<typeof SearchGroup>
export const SearchResult = SearchValue.safeExtend({
  name: shortText(1024),
  previous: SearchValue.nullable(),
})
export type SearchResult = z.infer<typeof SearchResult>
const GoogleSeries = z.strictObject({
  period: Window,
  availableFrom: Day.optional(),
  // Search Console delivers final days about three days late. Later days of the
  // window are not delivered yet: open, never zero.
  availableTo: Day.optional(),
  values: SearchValue,
  days: z.array(SearchValue.safeExtend({ date: Day })).max(550),
})
export const reportSpans = [7, 30, 60, 90, 180, 365, 480] as const
// Existing requests and saved 28-day reports retain their original meaning.
export const dashboardSpans = [...reportSpans, 28] as const
export const DashboardSpan = z.literal(dashboardSpans)
export type DashboardSpan = z.infer<typeof DashboardSpan>

// The one definition of a period. Every page and every source counts fixed days back:
// 7 d = 7, 1 m = 30, 3 m = 90, 6 m = 180, 12 m = 365 and 16 m = 480 days. No calendar
// months anywhere. Days are UTC days.
export const periodSteps = [7, 30, 90, 180, 365, 480] as const
export type PeriodStep = (typeof periodSteps)[number]
const dayLength = 86400000
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

// A number of days from an older address or request names the nearest step that is at
// least as long: 28 reads as 30, 60 and 84 as 90.
export function nearestStep(days: number): PeriodStep {
  return periodSteps.find((step) => days <= step) ?? 480
}

// The first instant of a window of `span` days whose last day holds `lastDay`.
export function dashboardStart(lastDay: number, span: number) {
  return (Math.floor(lastDay / dayLength) + 1 - span) * dayLength
}

// The window that ends on a given last day and the equally long window right before it.
export function windowEnding(lastDay: number, span: number, compare: 'previous' | 'year' = 'previous') {
  const from = dashboardStart(lastDay, span)
  const window = (start: number) => ({ from: dayOf(start), to: dayOf(start + (span - 1) * dayLength) })
  const current = window(from)
  return {
    current,
    previous: compare === 'year' ? previousYear(current) : window(from - span * dayLength),
  }
}

// The window of a step as of now. It ends yesterday, the last complete day. A source
// that has not delivered its newest days yet keeps this window: those days are open,
// never zero.
export function periodWindow(span: number, now: number, compare: 'previous' | 'year' = 'previous') {
  return windowEnding(now - dayLength, span, compare)
}
export const SavedPeriod = z.strictObject({ span: DashboardSpan, at: z.int().positive() })
export type SavedPeriod = z.infer<typeof SavedPeriod>
export const SavedPeriods = z.strictObject({
  previousAccount: z.literal(true).optional(),
  key: PeriodBinding,
  canRefresh: z.boolean(),
  saved: z.array(SavedPeriod).max(dashboardSpans.length),
})
export type SavedPeriods = z.infer<typeof SavedPeriods>
export const Sitemap = z.strictObject({
  path: shortText(1000),
  submittedAt: z.int().positive().nullable(),
  downloadedAt: z.int().positive().nullable(),
  pending: z.boolean().nullable(),
  errors: z.int().nonnegative().nullable(),
  warnings: z.int().nonnegative().nullable(),
  pages: z.int().nonnegative().nullable(),
})
export type Sitemap = z.infer<typeof Sitemap>
// Clicks and impressions of the largest parts of one dimension for every day
// from `from` on. All series are equally long, a day without rows counts zero.
const dayCounts = z.array(z.int().nonnegative()).max(550)
export const SearchDaily = z
  .strictObject({
    from: Day,
    parts: z
      .array(z.strictObject({ name: shortText(64), clicks: dayCounts, impressions: dayCounts }))
      .max(8),
  })
  .refine((value) =>
    value.parts.every(
      (part) =>
        part.clicks.length === part.impressions.length &&
        part.clicks.length === value.parts[0]?.clicks.length,
    ),
  )
export type SearchDaily = z.infer<typeof SearchDaily>
export const SearchDailyGroup = z.enum(['device', 'country'])
export type SearchDailyGroup = z.infer<typeof SearchDailyGroup>
export const SearchSection = z.union([SearchGroup, z.enum(['queryPage', 'date', 'previous'])])
export type SearchSection = z.infer<typeof SearchSection>
export const GoogleReport = z.strictObject({
  searchAi: SearchAi.optional(),
  unavailable: z.array(SearchSection).max(10).optional(),
  limited: z.array(SearchSection).max(10).optional(),
  kind: z.literal('search'),
  current: GoogleSeries,
  previous: GoogleSeries.nullable(),
  queryPages: z
    .array(SearchResult.safeExtend({ page: shortText(1024) }))
    .max(2500)
    .optional(),
  groups: z.partialRecord(SearchGroup, z.array(SearchResult).max(5000)),
  gone: z
    .partialRecord(
      z.enum(['query', 'page']),
      z.array(SearchValue.safeExtend({ name: SearchResult.shape.name })).max(500),
    )
    .optional()
    .describe('Top previous-only rows by clicks. Each list requires a complete previous breakdown.'),
  // Older snapshots hold each dimension for the whole period only.
  daily: z.partialRecord(SearchDailyGroup, SearchDaily).optional(),
  partial: z.boolean(),
  // Older snapshots did not distinguish limited breakdowns from aggregate coverage.
  totals: z.literal('direct').optional(),
  sitemaps: z.array(Sitemap).max(100).nullable().optional(),
})
export type GoogleReport = z.infer<typeof GoogleReport>
export const ReportData = z.discriminatedUnion('kind', [GoogleReport, TrafficReport])
export type ReportData = z.infer<typeof ReportData>

export const PeriodSeries = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('traffic'),
    measuredThrough: TrafficReport.shape.measuredThrough,
    subjectToThresholding: TrafficReport.shape.subjectToThresholding,
    breakdown: TrafficReport.omit({
      kind: true,
      current: true,
      previous: true,
      live: true,
      vitals: true,
      measuredThrough: true,
      subjectToThresholding: true,
    }).optional(),
    // Null: this read failed while the totals arrived. Missing in older records.
    ai: AiVisits.nullable().optional(),
    current: Series,
    previous: Series.nullable(),
  }),
  z.strictObject({
    kind: z.literal('search'),
    breakdown: GoogleReport.omit({
      kind: true,
      current: true,
      previous: true,
      sitemaps: true,
    }).optional(),
    current: GoogleSeries,
    previous: GoogleSeries.nullable(),
  }),
])
export type PeriodSeries = z.infer<typeof PeriodSeries>
// The totals and days of a stored report without its lists.
const [traffic, search] = PeriodSeries.options
export const StoredTraffic = traffic.omit({ breakdown: true, ai: true })
export const StoredSearch = search.omit({ breakdown: true })
export const StoredSeries = z.discriminatedUnion('kind', [StoredTraffic, StoredSearch])
export type StoredSeries = z.infer<typeof StoredSeries>
