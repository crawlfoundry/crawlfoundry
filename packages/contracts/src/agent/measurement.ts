import { z } from 'zod'
import { Day, Window } from '../analytics.ts'
import { AnalyticsProvider, reportSpans } from '../monitoring.ts'
import { Comparison, Interval, MissingReason } from './common.ts'

// Periods of measured values, shared by Search Console and visitors.
export const MeasuredSpan = z.literal(reportSpans)
export type MeasuredSpan = z.infer<typeof MeasuredSpan>
const choice = {
  // Counts back from the last day the source was read for, like the app. 30 days when absent.
  last: MeasuredSpan.optional(),
  // Exact days instead. Unique visitors are only known for periods that were read as one.
  period: Window.optional(),
}
export const PeriodChoice = z
  .strictObject({
    ...choice,
    compare: Comparison.optional(),
    // Adds the course over time in this width.
    interval: Interval.optional(),
  })
  .refine((value) => !value.last || !value.period)
export type PeriodChoice = z.infer<typeof PeriodChoice>

const count = z.int().nonnegative()
export const MeasuredSource = z.strictObject({
  id: z.uuid(),
  provider: AnalyticsProvider.or(z.literal('gsc')),
  name: z.string().max(500),
  fetchedAt: z.int().positive().nullable(),
  // Last day of the stored reports and the lengths that were read as one.
  through: Day.nullable(),
  spans: z.array(z.int().positive()).max(9),
  // Why the last read failed.
  issue: z.string().max(40).nullable(),
})
export type MeasuredSource = z.infer<typeof MeasuredSource>

// Values of one period. `known` counts the delivered days of `days`, so an unfinished
// week never reads as a loss. Without a single known day the reason stands in `missing`.
export const measuredOf = <T extends z.ZodType>(values: T) =>
  z.strictObject({
    from: Day,
    to: Day,
    days: count,
    known: count,
    values: values.nullable(),
    missing: MissingReason.nullable(),
  })
export const performanceOf = <T extends z.ZodType, C extends z.ZodType>(values: T, change: C) =>
  z.strictObject({
    source: MeasuredSource,
    availableFrom: Day.nullable().optional(),
    current: measuredOf(values),
    // The same number of delivered days of the period compared with.
    compare: measuredOf(values).nullable(),
    change: change.nullable(),
    series: z.array(measuredOf(values)).max(550).nullable(),
    compareSeries: z.array(measuredOf(values)).max(550).nullable(),
  })
// Answer of a question whose source or report is missing.
export const Unmeasured = z.strictObject({
  missing: MissingReason,
  source: MeasuredSource.nullable(),
})
export type Unmeasured = z.infer<typeof Unmeasured>
