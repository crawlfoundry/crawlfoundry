import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { shortText } from './market-link.ts'
import { AiServiceId, PeriodBinding, periodSteps } from './monitoring.ts'
import { SourceFailure } from './sources.ts'

// Goals of a website. The visitor source reports what people did as events. Some of them are
// marked there as goals, and a website may decide otherwise for itself. Every goal counts the
// events of the whole period, so a choice made today also explains last month.
export const EventName = shortText(100)
const Definition = z.string().regex(/^[0-9a-f]{64}$/)
// The own choice as the reading needs it: only events that differ from the source.
export const GoalChoice = z.strictObject({
  definition: Definition,
  counts: z.record(EventName, z.boolean()),
})
export type GoalChoice = z.infer<typeof GoalChoice>
// Counted by every website, whatever it sells. Offered as goals only when they are marked.
export const plainEvents: ReadonlySet<string> = new Set([
  ...['page_view', 'session_start', 'first_visit', 'user_engagement', 'scroll'],
])
export const purchaseEvent = 'purchase'
export const countsAsGoal = (
  event: { name: string; marked: boolean },
  counts: Readonly<Record<string, boolean>>,
) =>
  // Object.hasOwn keeps an event called `constructor` an event.
  (Object.hasOwn(counts, event.name) ? counts[event.name] : undefined) ??
  (event.marked || event.name === purchaseEvent)

const count = z.int().nonnegative()
const counts = z.array(count).max(550)
// Position in `channels`. Null: every other channel and visits without one.
const channel = z.int().min(0).max(11).nullable()
export const maxChannels = 12
// A missing row of numbers is zero throughout. Money in hundredths of the currency, below
// zero when more was refunded than sold.
const Row = z.strictObject({
  visits: counts.optional(),
  goals: counts.optional(),
  purchases: counts.optional(),
  revenue: z.array(z.int()).max(550).optional(),
})
export type CourseRow = z.infer<typeof Row>
export const courseMeasures = ['visits', 'goals', 'purchases', 'revenue'] as const
export type CourseMeasure = (typeof courseMeasures)[number]

// What the source answered for one period and the one before. Channels are known for every day,
// all finer parts in days up to three months and in weeks beyond.
export const GoalReading = z.strictObject({
  unit: z.enum(['day', 'week']),
  // Of the source, never converted. Null: the source names none.
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  // The source kept back small numbers or summed up rare rows.
  withheld: z.boolean(),
  // The list of marked events was readable. Otherwise events count that were goals so far.
  listed: z.boolean(),
  events: z
    .array(
      z.strictObject({
        name: EventName,
        count,
        before: count.nullable(),
        marked: z.boolean(),
        // The source counts it once for a visit. Here every event counts.
        once: z.boolean(),
      }),
    )
    .max(300),
  channels: z.array(shortText(100)).max(maxChannels),
  daily: z.array(z.strictObject({ channel, now: Row, before: Row })).max(maxChannels + 1),
  goals: z
    .array(
      z.strictObject({
        event: EventName,
        channels: z
          .array(z.strictObject({ channel, now: counts.optional(), before: count }))
          .max(maxChannels + 1),
      }),
    )
    .max(120),
  pages: z
    .array(
      z.strictObject({
        path: shortText(500),
        channels: z.array(Row.extend({ channel })).max(maxChannels + 1),
      }),
    )
    .max(24),
  searches: z
    .array(
      z.strictObject({
        term: shortText(100),
        channels: z.array(z.strictObject({ channel, now: counts })).max(maxChannels + 1),
      }),
    )
    .max(30),
  services: z.array(z.strictObject({ id: AiServiceId, channel, visits: counts })).max(120),
})
export type GoalReading = z.infer<typeof GoalReading>
// Stored beside the period. No reading: the source answered the visits, but not this.
export const GoalCourse = z.strictObject({ definition: Definition, reading: GoalReading.nullable() })
export type GoalCourse = z.infer<typeof GoalCourse>

// Questions of the page and of programs.
export const GoalSpan = z.literal(periodSteps)
export type GoalSpan = z.infer<typeof GoalSpan>
const section = {
  // A part of the period. It is widened to whole weeks where only weeks are known.
  from: Day.optional(),
  to: Day.optional(),
  channel: shortText(100).optional(),
  interval: z.enum(['day', 'week']).optional(),
}
export const GoalQuery = z
  .strictObject({ span: GoalSpan, ...section })
  .refine((value) => !value.from === !value.to && (!value.from || !value.to || value.from <= value.to))
export type GoalQuery = z.infer<typeof GoalQuery>
// The same as text, for an address.
export const GoalAddress = z.strictObject({
  span: z.enum(['7', '30', '90', '180', '365', '480']),
  ...section,
})

const amount = z.int().nullable()
// Goals of a hundred visits, with one decimal. Null without visits.
const rate = z.number().nonnegative().nullable()
const Moved = z.strictObject({ value: amount, before: amount })
export type Moved = z.infer<typeof Moved>
const Values = z.strictObject({
  visits: count,
  goals: count,
  rate,
  purchases: count,
  // Hundredths of the currency. Null: the source names no currency.
  revenue: amount,
})
export type GoalValues = z.infer<typeof Values>
export const goalMeasures = ['goals', 'visits', 'rate', 'purchases', 'revenue'] as const
export type GoalMeasure = (typeof goalMeasures)[number]
const named = { name: shortText(100).nullable() }
// A name of its own, or the name of the event with spaces.
const Label = z.string().min(1).max(100)
const PageRow = z.strictObject({ path: shortText(500).nullable(), ...Values.shape })
export const flowPages = 7
export const GoalReport = z.strictObject({
  // The figures belong to this period, or to the chosen part of it.
  period: Window,
  section: Window.nullable(),
  // Null: nothing to compare with.
  compare: Window.nullable(),
  // First day with visits, when the source is younger than the period before.
  since: Day.nullable(),
  channel: shortText(100).nullable(),
  unit: z.enum(['day', 'week']),
  interval: z.enum(['day', 'week']),
  currency: GoalReading.shape.currency,
  withheld: z.boolean(),
  // Over the whole period, whatever is chosen: whether there is a shop and whether anything counts.
  sells: z.strictObject({ purchases: z.boolean(), revenue: z.boolean() }),
  goalCount: count,
  totals: z.strictObject({
    ...{ visits: Moved, goals: Moved, purchases: Moved, revenue: Moved },
    rate: z.strictObject({ value: rate, before: rate }),
  }),
  // The whole period, also when a part of it is chosen.
  series: z
    .array(z.strictObject({ from: Day, to: Day, now: Values, before: Values.nullable() }))
    .max(550),
  // Every channel, also when one is chosen. Without a name: all others.
  channels: z.array(z.strictObject({ ...named, ...Values.shape, visitsBefore: amount })).max(13),
  // Ranked by the visits of all channels, so the order stays when a channel is chosen. The last
  // row without a path holds every other page.
  pages: z.array(PageRow).max(25),
  // The same with few rows, and the channels their visits came from.
  flow: z
    .array(PageRow.extend({ from: z.array(z.strictObject({ ...named, visits: count })).max(13) }))
    .max(flowPages + 1),
  goals: z
    .array(
      z.strictObject({ event: EventName, label: Label, own: z.boolean(), value: count, before: amount }),
    )
    .max(120),
  searches: z.array(z.strictObject({ term: shortText(100), count })).max(30),
  // At least so many: apps and copied links often name no source.
  ai: z.strictObject({
    visits: count,
    // Percent of all visits.
    share: z.number().min(0).max(100).nullable(),
    services: z.array(z.strictObject({ id: AiServiceId, visits: count })).max(20),
    // The whole period.
    series: z.array(z.strictObject({ from: Day, to: Day, visits: count })).max(100),
  }),
})
export type GoalReport = z.infer<typeof GoalReport>

const source = z.strictObject({
  provider: z.string().max(20),
  // For a new reading of the source.
  key: PeriodBinding.nullable(),
  canManage: z.boolean(),
})
// not_connected: no source. unsupported: the source knows no goals. not_measured: this length
// was not read yet. not_delivered: the source refused the goals.
export const GoalState = z.enum([
  'not_connected',
  'unsupported',
  'not_measured',
  'not_delivered',
  'ready',
])
export type GoalState = z.infer<typeof GoalState>
export const GoalAnswer = z
  .strictObject({
    workspaceId: WorkspaceId,
    span: GoalSpan,
    state: GoalState,
    source: source.nullable(),
    // Read before the latest choice of goals. A new reading follows.
    outdated: z.boolean(),
    issue: SourceFailure.nullable(),
    readAt: z.int().positive().nullable(),
    report: GoalReport.nullable(),
  })
  .refine((value) => (value.state === 'ready') === (value.report !== null))
export type GoalAnswer = z.infer<typeof GoalAnswer>

// Every event that can be a goal, and why it counts.
export const GoalEvent = z.strictObject({
  event: EventName,
  label: Label,
  // The own name, null when it comes from the event.
  ownLabel: z.string().min(1).max(60).nullable(),
  counts: z.boolean(),
  // Null: as in the source.
  ownCounts: z.boolean().nullable(),
  // Null: the source did not say.
  marked: z.boolean().nullable(),
  once: z.boolean(),
  count: count.nullable(),
  before: count.nullable(),
})
export type GoalEvent = z.infer<typeof GoalEvent>
export const GoalEvents = z.strictObject({
  workspaceId: WorkspaceId,
  canManage: z.boolean(),
  period: Window.nullable(),
  events: z.array(GoalEvent).max(620),
})
export type GoalEvents = z.infer<typeof GoalEvents>
export const GoalChange = z.strictObject({
  event: EventName,
  // Null returns to the choice of the source. Left out: unchanged.
  counts: z.boolean().nullable().optional(),
  // Null returns to the name of the event.
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
    .nullable()
    .optional(),
})
export type GoalChange = z.infer<typeof GoalChange>
export const maxGoalChanges = 100
export const GoalChanges = z.strictObject({
  goals: z
    .array(GoalChange)
    .min(1)
    .max(maxGoalChanges)
    .refine((rows) => new Set(rows.map((row) => row.event)).size === rows.length),
})
export type GoalChanges = z.infer<typeof GoalChanges>

// newsletter_anmeldung reads as "Newsletter Anmeldung".
export function readableEvent(event: string) {
  const words = event
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .split(/[\s._-]+/)
    .filter(Boolean)
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') || event
}
