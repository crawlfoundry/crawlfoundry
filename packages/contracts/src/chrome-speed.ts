import { z } from 'zod'
import { AuditId, UrlId, WorkspaceId } from './access.ts'
import { VitalMetric } from './monitoring.ts'
import { coreMetrics, rateVital } from './vitals.ts'
import { SourceFailure } from './sources.ts'

// Loading times of real Chrome users from the Chrome UX Report (docs/public/site-audit.md).
// Never mixed with the lab values of an audit or with the visitors a website measures itself.
// https://developer.chrome.com/docs/crux/history-api
export const SpeedDevice = z.enum(['all', 'phone', 'desktop'])
export type SpeedDevice = z.infer<typeof SpeedDevice>
// The license of the data asks for this name and address beside it.
export const speedLicense = {
  name: 'Chrome UX Report',
  license: 'CC BY 4.0',
  url: 'https://developer.chrome.com/docs/crux',
} as const

const share = z.int().min(0).max(1000)
// p75 in milliseconds, CLS without a unit. Shares of good and poor visits in per mille.
export const SpeedValue = z.tuple([z.number().min(0), share.nullable(), share.nullable()])
const metrics = z.partialRecord(VitalMetric, SpeedValue)
export const SpeedWeek = z.strictObject({
  // The source always covers 28 days, so weeks overlap.
  from: z.iso.date(),
  to: z.iso.date(),
  metrics,
})
export type SpeedWeek = z.infer<typeof SpeedWeek>
export const SpeedReading = z.strictObject({
  device: SpeedDevice,
  origin: z.string().nullable(),
  checkedAt: z.int().positive(),
  // empty: too few visits with Chrome. The others name why the last request failed.
  reason: SourceFailure.nullable(),
  // From the newest week back.
  weeks: z.array(SpeedWeek).max(160),
})
export type SpeedReading = z.infer<typeof SpeedReading>
export const SpeedHost = z.strictObject({
  host: z.string().max(253),
  own: z.boolean(),
  readings: z.array(SpeedReading).max(3),
})
export type SpeedHost = z.infer<typeof SpeedHost>
export const SpeedTarget = z.strictObject({
  // A confirmed competitor. Left out: the own website.
  competitor: z.string().trim().toLowerCase().min(3).max(253).optional(),
  // One page as address or path. Left out: the whole website.
  page: z.string().trim().min(1).max(1100).optional(),
})
export type SpeedTarget = z.infer<typeof SpeedTarget>
export const ChromeSpeed = z.strictObject({
  workspaceId: WorkspaceId,
  // The operator stored a key.
  ready: z.boolean(),
  // This person may fetch new values.
  mayRun: z.boolean(),
  hosts: z.array(SpeedHost).max(11),
})
export type ChromeSpeed = z.infer<typeof ChromeSpeed>

// What a reading says today. An old value never stands in for a missing new one.
export const SpeedState = z.enum(['measured', 'too_few_visits', 'failed', 'never_read', 'not_set_up'])
export type SpeedState = z.infer<typeof SpeedState>
export function speedState(ready: boolean, reading: SpeedReading | undefined): SpeedState {
  if (!reading) return ready ? 'never_read' : 'not_set_up'
  if (reading.reason === 'empty') return 'too_few_visits'
  if (reading.weeks.length) return 'measured'
  return reading.reason ? 'failed' : 'too_few_visits'
}
export function speedValue(week: Pick<SpeedWeek, 'metrics'> | undefined, metric: VitalMetric) {
  const found = week?.metrics[metric]
  if (!found) return null
  const [p75, good, poor] = found
  const rating: 'good' | 'medium' | 'poor' = rateVital(metric, p75)
  const fraction = (value: number | null) => (value === null ? null : value / 1000)
  return { p75, rating, good: fraction(good), poor: fraction(poor) }
}

// The course of several websites on the same days. A week Chrome says nothing about stays a gap.
const week = 7 * 86400000
export const speedSpan = 26
export function speedDays(ends: string[], span: number = speedSpan) {
  const known = ends.toSorted()
  const [first, last] = [known[0], known.at(-1)]
  if (!first || !last) return []
  const length = Math.min(span, 1 + Math.floor((Date.parse(last) - Date.parse(first)) / week))
  return Array.from({ length }, (_, i) =>
    new Date(Date.parse(last) - (length - 1 - i) * week).toISOString().slice(0, 10),
  )
}
export function speedCourse(days: string[], values: [day: string, value: number | null][]) {
  const known = new Map(values)
  return days.map((day) => known.get(day) ?? null)
}
export const speedOf = (weeks: SpeedWeek[], metric: VitalMetric) =>
  weeks.map(({ to, metrics }): [string, number | null] => [to, metrics[metric]?.[0] ?? null])
// The newest value against the oldest one of the course. Negative is faster.
export function speedChange(course: (number | null)[]) {
  const known = course.flatMap((value) => (value === null ? [] : [value]))
  const [first, last] = [known[0], known.at(-1)]
  return known.length < 2 || first === undefined || last === undefined
    ? null
    : Math.round((last - first) * 1000) / 1000
}
// Where the own website stands among everybody with a value, the fastest first. Equal values
// share a place.
export function speedPlace(hosts: { own: boolean; value: number | null }[]) {
  const mine = hosts.find(({ own }) => own)?.value
  const known = hosts.flatMap(({ value }) => (value === null ? [] : [value]))
  if (mine == null || known.length < 2) return null
  return { place: 1 + known.filter((value) => value < mine).length, of: known.length }
}

// One more look at every host at once needs its weeks only for the course.
export const SpeedCompareQuery = z.strictObject({
  weeks: z.coerce.number().int().min(1).max(53).optional(),
})

// Every known page of the website: found by the newest audit, shown by Google or read before.
export const SpeedPageShow = z.enum(['slow', 'few', 'unread'])
export type SpeedPageShow = z.infer<typeof SpeedPageShow>
export const SpeedPageSort = z.enum(['path', ...coreMetrics, 'change', 'clicks'])
export type SpeedPageSort = z.infer<typeof SpeedPageSort>
export const SpeedPageFilter = z.strictObject({
  device: SpeedDevice.default('phone'),
  // A part of the address.
  find: z.string().trim().max(200).optional(),
  show: SpeedPageShow.optional(),
  sort: SpeedPageSort.default('clicks'),
  dir: z.enum(['asc', 'desc']).default('desc'),
})
export type SpeedPageFilter = z.input<typeof SpeedPageFilter>
export const speedPageSizes = [25, 50, 100] as const
export const SpeedPagesQuery = SpeedPageFilter.extend({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  size: z.coerce.number().pipe(z.literal(speedPageSizes)).default(25),
})
export type SpeedPagesQuery = z.input<typeof SpeedPagesQuery>
const amount = z.int().min(0)
export const SpeedPage = z.strictObject({
  path: z.string(),
  // The page in that audit. Null: it was not crawled there.
  urlId: UrlId.nullable(),
  state: SpeedState,
  checkedAt: z.int().positive().nullable(),
  // The 28 days behind the values.
  from: z.iso.date().nullable(),
  to: z.iso.date().nullable(),
  metrics,
  // LCP of each week, the oldest first.
  course: z.array(z.number().nullable()).max(speedSpan),
  change: z.number().nullable(),
  // Clicks from Google. Null: nobody knows them.
  clicks: amount.nullable(),
  lab: z
    .strictObject({ score: z.int().nullable(), lcp: z.number().nullable(), cls: z.number().nullable() })
    .nullable(),
})
export type SpeedPage = z.infer<typeof SpeedPage>
export const SpeedPages = z.strictObject({
  workspaceId: WorkspaceId,
  ready: z.boolean(),
  mayRun: z.boolean(),
  total: amount,
  items: z.array(SpeedPage),
  // How many pages each quick filter shows within the search.
  counts: z.strictObject({ all: amount, slow: amount, few: amount, unread: amount }),
  // The days of the clicks. Null: Search Console is not connected or was never read.
  clicks: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).nullable(),
  // Where the lab values come from.
  audit: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }).nullable(),
})
export type SpeedPages = z.infer<typeof SpeedPages>

// Several addresses in one go. Each takes up to four requests, so one go stays below the limit
// of the installation for a minute.
export const speedBatch = 25
const pagesOf = z.array(z.string().trim().min(1).max(1100)).min(1).max(speedBatch)
export const SpeedBatch = z.union([
  z.strictObject({ pages: pagesOf }),
  // hosts: the website and every confirmed competitor. unread: the pages with the most clicks
  // that have no values yet.
  z.strictObject({ all: z.enum(['hosts', 'unread']) }),
])
export type SpeedBatch = z.infer<typeof SpeedBatch>
// fresh: read within the last day. waiting: the minute is used up. full: the website has reached
// the number of addresses it may keep.
export const SpeedOutcome = z.enum(['read', 'fresh', 'waiting', 'full'])
export type SpeedOutcome = z.infer<typeof SpeedOutcome>
export const SpeedFetched = z.strictObject({
  workspaceId: WorkspaceId,
  ready: z.boolean(),
  items: z.array(
    z.strictObject({
      host: z.string().max(253),
      // Null: the whole website.
      path: z.string().nullable(),
      outcome: SpeedOutcome,
      state: SpeedState,
    }),
  ),
})
export type SpeedFetched = z.infer<typeof SpeedFetched>

// Slow pages as tasks of the Action Center.
export const SpeedTasksInput = z.strictObject({ device: SpeedDevice.default('phone'), pages: pagesOf })
export type SpeedTasksInput = z.input<typeof SpeedTasksInput>
export const SpeedTasks = z.strictObject({
  workspaceId: WorkspaceId,
  created: amount,
  // They exist already, open, done or removed.
  known: amount,
  // Good values, or none at all.
  skipped: amount,
})
export type SpeedTasks = z.infer<typeof SpeedTasks>
