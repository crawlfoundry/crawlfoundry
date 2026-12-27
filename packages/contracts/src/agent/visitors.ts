import { z } from 'zod'
import { Day, Window } from '../analytics.ts'
import { RuleLocale } from '../audit-export.ts'
import { hints } from '../behavior.ts'
import {
  AiServiceId,
  AiVisits,
  analyticsGroups,
  AnalyticsValues,
  Goals,
  RealTime,
  VitalDevice,
  VitalMetric,
} from '../monitoring.ts'
import { ListRange, listOf, SearchTerm } from './common.ts'
import { MeasuredSource, MeasuredSpan, performanceOf, Unmeasured } from './measurement.ts'

const count = z.int().nonnegative()
const known = count.nullable()
// Percent for counts, points for the bounce rate, seconds for the duration.
const Change = z.strictObject({
  visitors: z.number().nullable(),
  visits: z.number().nullable(),
  views: z.number().nullable(),
  bounce: z.number().nullable(),
  duration: z.number().nullable(),
})
export const VisitorPerformance = z.union([
  performanceOf(AnalyticsValues, Change).extend({ subjectToThresholding: z.boolean().optional() }),
  Unmeasured,
])
export type VisitorPerformance = z.infer<typeof VisitorPerformance>

const last = { last: MeasuredSpan.optional() }
const about = {
  source: MeasuredSource,
  readAt: z.int().positive(),
  period: Window,
  compare: Window.nullable(),
}
const Unit = z.enum(['visitors', 'visits', 'views'])
const Part = z.strictObject({
  name: z.string(),
  value: count,
  before: known,
  // Percent.
  share: z.number().nullable(),
  change: z.number().nullable(),
})
export const VisitorBreakdownQuery = z.strictObject({
  ...last,
  ...ListRange,
  by: z.enum([...analyticsGroups.options, 'event']),
  search: SearchTerm.optional(),
})
export type VisitorBreakdownQuery = z.infer<typeof VisitorBreakdownQuery>
export const VisitorBreakdown = z.union([
  listOf(Part).extend({
    ...about,
    subjectToThresholding: z.boolean().optional(),
    unit: Unit.or(z.literal('events')),
  }),
  // What the source splits by instead.
  Unmeasured.extend({ delivered: z.array(z.string()).optional() }),
])
export type VisitorBreakdown = z.infer<typeof VisitorBreakdown>

export const VisitorPageQuery = z.strictObject({
  ...last,
  url: z.string().trim().min(1).max(2048),
})
export type VisitorPageQuery = z.infer<typeof VisitorPageQuery>
// Null inside: the source lists the page nowhere or does not measure this part.
export const PageVisitors = z.strictObject({
  ...about,
  path: z.string(),
  unit: Unit,
  page: Part.omit({ name: true }).nullable(),
  entry: Part.omit({ name: true }).nullable(),
  exit: Part.omit({ name: true }).nullable(),
  values: AnalyticsValues.nullable(),
  channels: z.array(z.strictObject({ channel: z.string(), visits: count })).nullable(),
  goals: z.strictObject({ visits: count, events: z.number().nonnegative() }).nullable(),
  ai: z.strictObject({ value: count, before: known }).nullable(),
})
export const VisitorPage = z.union([PageVisitors, Unmeasured])
export type VisitorPage = z.infer<typeof VisitorPage>

export const AiVisitQuery = z.strictObject({ ...last, service: AiServiceId.optional() })
export type AiVisitQuery = z.infer<typeof AiVisitQuery>
// A lower bound. Apps and copied links often carry no source.
export const AiVisitReport = z.union([
  AiVisits.omit({ days: true }).extend({
    ...about,
    days: z.array(z.strictObject({ date: Day, value: count })).max(550),
  }),
  Unmeasured,
])
export type AiVisitReport = z.infer<typeof AiVisitReport>

export const VisitorGoals = z.union([Goals.extend(about), Unmeasured])
export type VisitorGoals = z.infer<typeof VisitorGoals>

// Sums only. Single visits, cities and paths of a person never leave the app.
export const LiveVisitors = z.union([
  RealTime.pick({ active: true, today: true, last30: true, visitors30: true, pages: true }).extend({
    source: MeasuredSource,
    checkedAt: z.int().positive(),
  }),
  Unmeasured,
])
export type LiveVisitors = z.infer<typeof LiveVisitors>

const Rating = z.enum(['good', 'medium', 'poor'])
const Vital = z.strictObject({
  metric: VitalMetric,
  // Milliseconds, without a unit for the layout shift.
  p75: z.number().nonnegative().nullable(),
  rating: Rating.nullable(),
  // Limits of good and poor.
  limits: z.tuple([z.number(), z.number()]),
  score: z.int().min(0).max(100).nullable(),
  count: known,
  days: z
    .array(z.strictObject({ date: Day, value: z.number().nonnegative().nullable() }))
    .max(550)
    .nullable(),
  devices: z
    .array(
      z.strictObject({
        device: VitalDevice,
        p75: z.number().nonnegative(),
        rating: Rating,
        count: known,
      }),
    )
    .nullable(),
})
export const VisitorVitals = z.union([
  z.strictObject({ ...about, metrics: z.array(Vital).length(VitalMetric.options.length) }),
  Unmeasured,
])
export type VisitorVitals = z.infer<typeof VisitorVitals>
export const VitalPagesQuery = z.strictObject({
  ...ListRange,
  // The slowest pages of this metric first.
  metric: VitalMetric.optional(),
})
export type VitalPagesQuery = z.infer<typeof VitalPagesQuery>
const PageVital = Vital.pick({ metric: true, p75: true, rating: true, count: true })
export const VitalPages = z.union([
  listOf(z.strictObject({ path: z.string(), metrics: z.array(PageVital) })).extend({
    source: MeasuredSource,
    readAt: z.int().positive(),
  }),
  Unmeasured,
])
export type VitalPages = z.infer<typeof VitalPages>

const locale = { locale: RuleLocale.optional() }
const Activity = z.strictObject({
  path: z.string(),
  views: count,
  // Views that reached three quarters of the page, and their share.
  scroll75: known,
  reach: z.number().nullable(),
  clicks: known,
  dead: known,
  rage: known,
  hint: z.enum(hints),
  // What to check next. Null without a hint.
  advice: z.string().nullable(),
})
export const BehaviorPagesQuery = z.strictObject({
  ...ListRange,
  ...locale,
  hint: z.enum(hints).optional(),
  sort: z.enum(['hint', 'views', 'reach', 'clicks', 'dead', 'rage', 'path']).optional(),
  descending: z.boolean().optional(),
})
export type BehaviorPagesQuery = z.infer<typeof BehaviorPagesQuery>
export const BehaviorPages = z.union([
  listOf(Activity).extend({
    source: MeasuredSource,
    period: Window.nullable(),
    // Only the hundred most viewed pages are listed.
    limited: z.boolean(),
    hints: z.record(z.enum(hints), count),
  }),
  Unmeasured,
])
export type BehaviorPages = z.infer<typeof BehaviorPages>
export const BehaviorPageQuery = z.strictObject({ ...locale, url: VisitorPageQuery.shape.url })
export type BehaviorPageQuery = z.infer<typeof BehaviorPageQuery>
const Target = z.strictObject({ target: z.string(), count: z.int().positive() })
export const PageBehavior = z.strictObject({
  source: MeasuredSource,
  activity: Activity,
  // Views that reached each depth in percent of the page.
  depth: z.strictObject({ 25: known, 50: known, 75: known, 100: known }),
  // Where people clicked. Cells divide the page into a grid of column and row.
  links: z.array(Target).max(50),
  cells: z.array(Target).max(50),
  dead: z.array(Target).max(50),
  rage: z.array(Target).max(50),
})
export const BehaviorPage = z.union([PageBehavior, Unmeasured])
export type BehaviorPage = z.infer<typeof BehaviorPage>
