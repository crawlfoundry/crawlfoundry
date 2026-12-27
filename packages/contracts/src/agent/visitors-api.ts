import { z } from 'zod'
import { hints } from '../behavior.ts'
import { ExportFormat } from '../exports.ts'
import {
  AiServiceId,
  AiVisits,
  analyticsGroups,
  AnalyticsProvider,
  Goals,
  RealTime,
  VitalDevice,
  VitalMetric,
} from '../monitoring.ts'
import { CheckResult, SourceFailure } from '../sources.ts'
import {
  comparedInput,
  Day,
  Id,
  Instant,
  Interval,
  intervalInput,
  periodInput,
  SearchTerm,
  sortBy,
} from './common.ts'
import { connection, page, readPeriod, SourceChange } from './search-api.ts'

// What programs send and read about visitors, web vitals and behavior
// (docs/adr/0020-agent-access.md). Only sums, never a single visit or person.
export const sample = { source: '0f7a5b1e-0000-4000-8000-0000000000e1' } as const
const total = z.int().nonnegative()
const number = total.nullable()
const text = z.string()
const decimal = z.number().nullable()
const language = z
  .enum(['de', 'en'])
  .optional()
  .describe('Language of the explanations, en if left out.')
const Unit = z.enum(['visitors', 'visits', 'views', 'events'])

const Figures = z.strictObject({
  visitors: number,
  visits: number,
  views: number,
  // Percent of visits with a single view.
  bounceRate: decimal,
  // Average length of a visit.
  seconds: decimal,
})
const Point = Figures.extend({
  ...{ from: Day, to: Day },
  // Only while days are missing: how many of the days from `from` to `to` the figures count.
  known: total.optional(),
})
export const VisitorSummaryInput = z.strictObject({
  ...periodInput,
  ...comparedInput,
  ...intervalInput,
})
export const VisitorSummary = z.strictObject({
  subjectToThresholding: z.boolean().optional(),
  figures: Figures.nullable(),
  before: Figures.nullable(),
  // Percent, points for the bounce rate, seconds for the length.
  change: z
    .strictObject({
      ...{ visitors: decimal, visits: decimal, views: decimal },
      ...{ bounceRate: decimal, seconds: decimal },
    })
    .nullable(),
  days: total,
  known: total,
  series: z.array(Point).nullable(),
  seriesBefore: z.array(Point).nullable(),
})
export const VisitorSeriesInput = VisitorSummaryInput.extend({ interval: Interval })

const Part = z.strictObject({
  name: text,
  value: total,
  before: number,
  // Percent of all.
  share: decimal,
  // Percent against the period before.
  change: decimal,
})
export const PartsInput = z.strictObject({
  ...readPeriod,
  by: analyticsGroups.describe(
    'referrer: the websites visitors come from. entry: the first page of a visit.',
  ),
  search: SearchTerm.optional().describe('Only names that contain this text.'),
})
export const Parts = z.strictObject({
  items: z.array(Part),
  unit: Unit.nullable(),
  subjectToThresholding: z.boolean().optional(),
})
export const EventsInput = PartsInput.omit({ by: true })
export const PageInput = z.strictObject({ ...readPeriod, url: page })
const Small = Part.omit({ name: true })
export const PageVisits = z.strictObject({
  path: text,
  unit: Unit.nullable(),
  // null: the source does not list the page.
  page: Small.nullable(),
  entry: Small.nullable(),
  exit: Small.nullable(),
  figures: Figures.nullable(),
  channels: z.array(z.strictObject({ channel: text, visits: total })),
  conversions: decimal,
  fromAi: number,
})
export const AiInput = z.strictObject({ ...readPeriod, service: AiServiceId.optional() })
export const AiVisitsAnswer = z.strictObject({
  // A lower bound. Apps and copied links often name no source.
  value: number,
  before: number,
  unit: AiVisits.shape.unit.nullable(),
  services: AiVisits.shape.services,
  // The pages these visits opened, the 50 with the most.
  items: AiVisits.shape.pages,
  // Visits of value without a page here: the source names none or it comes after the 50.
  withoutPage: number,
  days: z.array(z.strictObject({ date: Day, value: total })),
})
export const GoalsInput = z.strictObject(readPeriod)
export const Conversions = z.strictObject({
  events: Goals.shape.events.nullable(),
  byEvent: Goals.shape.byEvent,
  channels: Goals.shape.channels,
  // By the first page of the visit.
  items: Goals.shape.entries,
})
export const Shop = z.strictObject({
  purchases: Goals.shape.purchases.nullable(),
  // In the currency of the property, never converted.
  revenue: Goals.shape.revenue,
})
export const SiteSearches = z.strictObject({ items: Goals.shape.searches })
export const Live = z.strictObject({
  at: Instant.nullable(),
  // People on the website right now.
  active: number,
  today: Figures.nullable(),
  // Views and visitors of the last 30 minutes.
  views30: number,
  visitors30: number,
  pages: RealTime.shape.pages.unwrap(),
})
export const Rating = z.enum(['good', 'medium', 'poor'])
const Vital = z.strictObject({
  metric: VitalMetric,
  // Three of four visits were at least this fast. Milliseconds, none for cls.
  p75: decimal,
  rating: Rating.nullable(),
  // Up to the first good, above the second poor.
  limits: z.tuple([z.number(), z.number()]),
  score: number,
  count: number,
  devices: z.array(
    z.strictObject({ device: VitalDevice, p75: z.number(), rating: Rating, count: number }),
  ),
})
export const WebVitals = z.strictObject({ metrics: z.array(Vital) })
export const VitalPagesInput = z.strictObject({
  metric: VitalMetric.optional().describe('The slowest pages of this metric first. lcp if left out.'),
})
const PageVital = z.strictObject({ p75: decimal, rating: Rating.nullable(), count: number })
export const VitalPages = z.strictObject({
  items: z.array(
    z.strictObject({
      path: text,
      ...{ lcp: PageVital, inp: PageVital, cls: PageVital, fcp: PageVital, ttfb: PageVital },
    }),
  ),
})
export const BehaviorInput = z.strictObject({
  language,
  hint: z.enum(hints).optional().describe('Only pages with this finding.'),
  sort: sortBy('hint', 'views', 'reach', 'clicks', 'dead', 'rage', 'path')
    .optional()
    .describe('-hint if left out, the most urgent first.'),
})
const Activity = {
  path: text,
  views: total,
  // Percent of views that reached three quarters of the page.
  reach: decimal,
  clicks: number,
  // Clicks without an effect and repeated angry clicks.
  dead: number,
  rage: number,
  hint: z.enum(hints),
  advice: text.nullable(),
}
export const Behavior = z.strictObject({
  items: z.array(z.strictObject(Activity)),
  hints: z.record(z.enum(hints), total).nullable(),
  // Only the hundred most viewed pages are listed.
  limited: z.boolean(),
})
const Target = z.strictObject({ target: text, count: total })
export const BehaviorPageInput = z.strictObject({ language, url: page })
export const BehaviorPage = z.strictObject({
  activity: z.strictObject(Activity).nullable(),
  // Views that reached each depth in percent of the page.
  depth: z.strictObject({ 25: number, 50: number, 75: number, 100: number }).nullable(),
  links: z.array(Target),
  // The page as a grid of column and row.
  cells: z.array(Target),
  dead: z.array(Target),
  rage: z.array(Target),
})

export const Sources = z.strictObject({
  items: z.array(z.strictObject({ id: Id, provider: AnalyticsProvider, ...connection })),
  // What a person can connect in the app.
  available: z.array(AnalyticsProvider),
})
export const PropertiesInput = z.strictObject({
  provider: z
    .literal('ga4')
    .optional()
    .describe('Google Analytics. Other providers need their key in the app.'),
})
export const SourceInput = z.strictObject({
  sourceId: Id.optional().describe('The connected source if left out.'),
})
export const VisitorSourceChange = SourceInput.extend(SourceChange)
export const VisitorSync = SourceInput.extend({
  period: readPeriod.period.describe(
    'Also reads this length as a whole, 1m with the visits from AI services.',
  ),
})
export const Verified = z.strictObject({
  at: Instant,
  // installed: counted once. duplicate: twice. script and google: the code stands on the page.
  status: CheckResult.shape.status,
})
export const VitalsRun = z.strictObject({ url: page })
export const VitalsRead = z.strictObject({
  issue: SourceFailure.nullable(),
  metrics: z.array(z.strictObject({ metric: VitalMetric, p75: decimal, rating: Rating.nullable() })),
})
export const VisitorExportInput = z.strictObject({
  type: z.enum(['breakdown', 'days', 'behavior']).optional().describe('breakdown if left out.'),
  by: PartsInput.shape.by.optional().describe('For breakdown, page if left out.'),
  format: ExportFormat.optional(),
  period: readPeriod.period,
})
