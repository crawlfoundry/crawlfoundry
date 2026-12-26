import { z } from 'zod'
import { Interval } from './agent/common.ts'
import { Window } from './analytics.ts'
import { calendarDay, isAfter, shiftDay } from './period-data.ts'

// Reports over a free period. The caller resolves names such as "3m" or "previous".
// 16 months, as long as Search Console goes back.
export const reportDays = 490
export const ReportPeriod = Window.refine(
  ({ from, to }) => Date.parse(to) - Date.parse(from) < reportDays * 86_400_000,
)
export type ReportPeriod = z.infer<typeof ReportPeriod>
export const PeriodRequest = z.strictObject({
  period: ReportPeriod,
  compare: ReportPeriod.nullable().default(null),
  // Adds the course over time in this width.
  interval: Interval.optional(),
})

// The first day of the week (Monday) or month a day belongs to.
export function intervalStart(day: string, interval: Interval) {
  if (interval === 'day') return day
  if (interval === 'month') return day.slice(0, 8) + '01'
  return shiftDay(day, -((new Date(day).getUTCDay() + 6) % 7))
}
// The parts of a period, oldest first. The first and the last one end with it.
export function intervals({ from, to }: Window, interval: Interval): Window[] {
  const parts: Window[] = []
  for (let start = from; !isAfter(start, to);) {
    const first = intervalStart(start, interval)
    const at = new Date(first)
    const next =
      interval === 'day'
        ? shiftDay(first, 1)
        : interval === 'week'
          ? shiftDay(first, 7)
          : calendarDay(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))
    const end = shiftDay(next, -1)
    parts.push({ from: start, to: isAfter(end, to) ? to : end })
    start = next
  }
  return parts
}
