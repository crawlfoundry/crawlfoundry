import { z } from 'zod'
import { AiServiceId } from '../monitoring.ts'
import { GoalChange, GoalQuery, maxGoalChanges } from '../visitor-goals.ts'
import { Day, GivenDay, intervalInput } from './common.ts'
import { readPeriod } from './search-api.ts'

// Goals of a website for programs: how visits lead to them and what counts as one.
const total = z.int().nonnegative()
const number = total.nullable()
const decimal = z.number().nullable()
const text = z.string()

const part = {
  ...readPeriod,
  from: GivenDay.optional().describe('First day of a part of the period, together with to.'),
  to: GivenDay.optional().describe('Last day of this part.'),
  channel: GoalQuery.shape.channel.describe('A name from channels.'),
}
// A course in days or weeks of the whole period, with interval.
export const VisitorGoalsInput = z.strictObject({ ...part, ...intervalInput })
const Figures = z.strictObject({
  visits: total,
  goals: total,
  // Goals of a hundred visits.
  goalsPer100: decimal,
  purchases: total,
  // In the currency of the source. Below zero when more was refunded than sold.
  revenue: decimal,
})
const Point = Figures.extend({ from: Day, to: Day })
export const VisitorGoalsAnswer = z.strictObject({
  figures: Figures.nullable(),
  // The same days one period earlier. Null: nothing to compare with.
  before: Figures.nullable(),
  // Percent. goalsPer100 in points.
  change: z
    .record(z.enum(['visits', 'goals', 'goalsPer100', 'purchases', 'revenue']), decimal)
    .nullable(),
  currency: text.nullable(),
  // First day with visits, when the source is younger than the period before.
  since: Day.nullable(),
  // Read before the latest choice of goals. visitors_sync reads them again.
  outdated: z.boolean(),
  goals: z.array(z.strictObject({ event: text, label: text, count: total, before: number })),
  // Null as name: visits without a known channel and rare ones.
  channels: z.array(Figures.extend({ name: text.nullable(), visitsBefore: number })),
  searches: z.array(z.strictObject({ term: text, count: total })),
  // A lower bound: apps and copied links often name no source.
  fromAi: z
    .strictObject({
      visits: total,
      // Percent of all visits.
      share: decimal,
      services: z.array(z.strictObject({ service: AiServiceId, visits: total })),
    })
    .nullable(),
  series: z.array(Point).nullable(),
  seriesBefore: z.array(Point).nullable(),
})
export const GoalPagesInput = z.strictObject(part)
export const GoalPages = z.strictObject({
  // By first page of the visit. The last row without a path holds all other pages.
  items: z.array(Figures.extend({ path: text.nullable() })),
  currency: text.nullable(),
})
export const GoalEventsInput = z.strictObject(readPeriod)
const Event = z.strictObject({
  event: text,
  label: text,
  counts: z.boolean(),
  // Chosen here. Null: as marked in the source.
  chosen: z.boolean().nullable(),
  // Marked as a key event in Google Analytics. Null: unknown.
  marked: z.boolean().nullable(),
  count: number,
  before: number,
})
export const GoalEventList = z.strictObject({ items: z.array(Event) })
export const GoalSaveInput = z.strictObject({
  goals: z
    .array(
      GoalChange.extend({
        event: GoalChange.shape.event.describe('Name of the event in the source.'),
        counts: GoalChange.shape.counts.describe(
          'Whether it counts as a goal here. null: as marked in Google Analytics.',
        ),
        label: GoalChange.shape.label.describe('Name people read. null: from the event.'),
      }),
    )
    .min(1)
    .max(maxGoalChanges),
})
export const GoalsSaved = z.strictObject({
  goals: z.array(Event),
  // The figures follow with the next reading, visitors_sync does it now.
  outdated: z.boolean(),
})
