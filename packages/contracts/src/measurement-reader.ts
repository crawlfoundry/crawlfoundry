import { z } from 'zod'
import { WorkspaceId, Site } from './access.ts'
import { Day, SearchValue, Window } from './analytics.ts'
import { AnalyticsValues, reportSpans } from './monitoring.ts'

const span = z.literal(reportSpans)
const cursor = z.string().regex(/^[1-9][0-9]{0,2}\.[a-f0-9]{64}$/)
export const ActivityQuery = z.strictObject({ span: z.string().regex(/^[1-9][0-9]{0,2}$/) })
export const DailyQuery = ActivityQuery.extend({ cursor: cursor.optional() })
export const ActivityInput = z.strictObject({ workspaceId: WorkspaceId, span })
export type ActivityInput = z.infer<typeof ActivityInput>
export const DailyInput = ActivityInput.extend({ cursor: cursor.optional() })
export type DailyInput = z.infer<typeof DailyInput>

const time = z.int().positive()
const count = z.int().nonnegative()
const context = ActivityInput.extend({
  domain: Site.shape.domain,
  period: Window,
  maximumCents: z.literal(0),
})
const daily = context.extend({
  fetchedAt: time,
  source: z.enum(['snapshot', 'saved_period']),
  availableFrom: Day,
  expectedDays: z.int().min(7).max(490),
  observedDays: count.max(490),
  stale: z.boolean(),
  partial: z.boolean(),
  totalsBasis: z.enum(['report', 'complete_days', 'unavailable']),
  nextCursor: cursor.nullable(),
  nextAction: z.enum(['refresh_source', 'save_period', 'review_coverage', 'review_days']),
})
const search = SearchValue.safeExtend({ ctr: z.number().nonnegative().nullable() })
export const SearchDays = daily.extend({
  feature: z.literal('googleSearch'),
  calendar: z.literal('America/Los_Angeles'),
  totals: search.nullable(),
  days: z
    .array(z.strictObject({ date: Day, values: search.nullable() }))
    .min(1)
    .max(31),
})
export const VisitorDays = daily.extend({
  feature: z.literal('monitoring'),
  calendar: z.literal('source'),
  measuredThrough: time.nullable(),
  partialFinalDay: z.boolean(),
  totals: AnalyticsValues.nullable(),
  days: z
    .array(z.strictObject({ date: Day, values: AnalyticsValues.nullable() }))
    .min(1)
    .max(31),
})
const activity = context.extend({
  source: z.literal('stored_documents'),
  calendar: z.literal('UTC'),
  asOf: time,
  nextAction: z.enum(['review_records', 'no_saved_records']),
})
export const VisibilitySummary = activity.extend({
  feature: z.literal('visibility'),
  answers: count,
  questions: count,
  citationMatch: z.literal('stored_host'),
  citingWebsite: count,
  lastObservedAt: time.nullable(),
})
export const ContentSummary = activity.extend({
  feature: z.literal('content'),
  reviews: count,
  pages: count,
  lastUpdatedAt: time.nullable(),
})
