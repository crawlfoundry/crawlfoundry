import type { Comparison, Interval, MissingReason } from './agent/common.ts'
import { searchSummary, type SearchValue, type Window } from './analytics.ts'
import { samePeriod } from './measured-period.ts'
import { change, type Measure, type Measures } from './measures.ts'
import type { AnalyticsDay, AnalyticsValues } from './monitoring.ts'
import {
  calendarDay,
  isAfter,
  openDay,
  previousYear,
  shiftDay,
  trafficTotals,
  windowDays,
} from './period-data.ts'

// The one place that reads clicks and visits of any period from the stored reports of a source.
// Single answers, the overview, the course of a goal and reports show the same figures through it.
type Series<D> = {
  period: Window
  availableFrom?: string | undefined
  availableTo?: string | undefined
  values: Omit<D, 'date'>
  days: D[]
}
export type StoredReport<D> = {
  current: Series<D>
  previous?: Series<D> | null | undefined
  // Inside the last day both periods stopped at this time of it. That is no full day.
  measuredThrough?: number | undefined
}
// How values of a source read as one: the total a report states, one day, and several days.
export type Kind<D, T> = {
  whole: (values: Omit<D, 'date'>) => T
  sum: (days: D[]) => T | undefined
  empty?: (day: D) => boolean
}
export type SearchDay = SearchValue & { date: string }
export const searchKind = {
  whole: ({ clicks, impressions, position }: SearchValue) =>
    searchSummary([{ clicks, impressions, position }]),
  sum: (days: SearchDay[]) => searchSummary(days),
}
export const visitorKind = {
  whole: ({ visitors, visits, views, bounce, duration }: AnalyticsValues): AnalyticsValues => ({
    ...{ visitors, visits, views, bounce, duration },
  }),
  // Visitors of several days cannot be added up. They are only known for a period read as one.
  sum: (days: AnalyticsDay[]) => trafficTotals(days),
  empty: ({ visitors, visits, views }: AnalyticsDay) =>
    visitors === null && visits === null && views === null,
}

const delivered = <D>({ period, availableFrom, availableTo }: Series<D>, open: boolean) => {
  const to = availableTo ?? period.to
  return {
    from: availableFrom && availableFrom > period.from ? availableFrom : period.from,
    to: open && to === period.to ? shiftDay(to, -1) : to,
  }
}
export type Measured<T> = Window & {
  days: number
  known: number
  values: T | null
  missing: MissingReason | null
}
// size: the delivered days a comparison may count on. stated: the period of the report that names
// this total itself.
type Reading<T> = Measured<T> & { size: number; stated: Window | null }

// Every day the stored reports know, the freshest report first. The days join up, so any
// period inside them can be read and compared, also with the year before.
export function measuredCalendar<D extends { date: string }, T extends Measures>(
  reports: readonly StoredReport<D>[],
  { whole, sum, empty }: Kind<D, T>,
) {
  const all = reports.flatMap((report) =>
    [report.current, ...(report.previous ? [report.previous] : [])].map((series) => ({
      ...series,
      delivered: delivered(series, !!openDay(report)),
    })),
  )
  // Null: delivered without a value. Absent: before the first or after the last delivery.
  const days = new Map<string, D | null>()
  for (const series of all) {
    const rows = new Map(series.days.map((row) => [row.date, row]))
    const { from, to } = series.delivered
    for (let day = from; !isAfter(day, to); day = shiftDay(day, 1)) {
      const row = rows.get(day)
      if (!days.get(day)) days.set(day, row && !empty?.(row) ? row : null)
    }
  }
  const last = [...days.keys()].reduce((a, b) => (a > b ? a : b), '')

  // `size` limits a comparison to as many days as the current period has delivered.
  function measure(window: Window, size = windowDays(window)): Reading<T> {
    const known: D[] = []
    let [end, open, joined, seen] = [0, false, true, false]
    for (let i = 0; i < size; i++) {
      const row = days.get(shiftDay(window.from, i))
      if (row === undefined) open = true
      else {
        seen = true
        // Days missing before a delivered one leave nothing to compare.
        if (open) joined = false
        else end = i + 1
        if (row) known.push(row)
      }
    }
    const full = size === windowDays(window)
    const to = shiftDay(window.from, end - 1)
    const stated = all.find((series) => {
      if (full && samePeriod(series.period, window)) return true
      return joined && end > 0 && samePeriod(series.delivered, { from: window.from, to })
    })
    const [first] = known
    const single = known.length === 1 && first ? whole(first) : sum(known)
    const values = stated ? whole(stated.values) : known.length ? (single ?? null) : null
    return {
      ...{ from: window.from, to: window.to, days: windowDays(window), known: known.length },
      values,
      missing: values ? null : seen || window.from > last ? 'not_delivered' : 'not_measured',
      ...{ size: joined ? end : 0, stated: stated?.period ?? null },
    }
  }
  const plain = ({ from, to, days, known, values, missing }: Measured<T>): Measured<T> => ({
    ...{ from, to, days, known, values, missing },
  })
  // Search leaves out days without a click. Traffic needs equally many days with values, or two
  // complete periods: November has a day less than October.
  const complete = ({ known, days }: Reading<T>) => known === days
  const comparable = (now: Reading<T>, then: Reading<T>) =>
    !empty || now.known === then.known || (complete(now) && complete(then))
  // Compares equally many delivered days, and two complete periods as they are: a month with the
  // month before. Without all of those days there is no change.
  function pair(window: Window, before: Window) {
    const twins = reports.find(
      (report) =>
        openDay(report) &&
        report.previous &&
        samePeriod(report.current.period, window) &&
        samePeriod(report.previous.period, before),
    )
    if (twins?.previous) {
      const read = (at: Window, series: Series<D>) => ({ ...measure(at), values: whole(series.values) })
      const now = read(window, twins.current)
      const then = read(before, twins.previous)
      return { now, then, size: windowDays(before), even: comparable(now, then) }
    }
    const now = measure(window)
    const length = windowDays(before)
    const size = now.size === now.days ? length : Math.min(now.size, length)
    const then = measure(before, size)
    const even = size > 0 && then.size === size && !!now.values && !!then.values && comparable(now, then)
    return { now, then, size, even }
  }
  return {
    last,
    first: [...days.keys()].reduce<string | null>((a, b) => (!a || a > b ? b : a), null),
    has: (day: string) => days.has(day),
    // From the first to the last delivered day inside a period.
    part({ from, to }: Window): Window | null {
      const inside = [...days.keys()].filter((day) => day >= from && day <= to).sort()
      const [first] = inside
      return first ? { from: first, to: inside.at(-1) ?? first } : null
    },
    // The days with a value inside a period.
    days: ({ from, to }: Window) =>
      [...days.values()]
        .flatMap((row) => (row && row.date >= from && row.date <= to ? [row] : []))
        .sort((a, b) => (a.date < b.date ? -1 : 1)),
    measure,
    pair,
    of: (window: Window) => plain(measure(window)),
    series: (window: Window, interval: Interval) =>
      split(window, interval).map((part) => plain(measure(part))),
    compare(window: Window, before: Window) {
      const { now, then, even } = pair(window, before)
      const keys = Object.keys(now.values ?? {}) as Measure[]
      return {
        current: plain(now),
        compare: plain(then),
        change: even
          ? (Object.fromEntries(
              keys.map((key) => [key, change(key, now.values?.[key], then.values?.[key])]),
            ) as Record<keyof T, number | null>)
          : null,
      }
    },
  }
}
// Weeks start on Monday, months on their first day. The ends are cut to the period.
export function split({ from, to }: Window, interval: Interval) {
  const parts: Window[] = []
  for (let start = from; !isAfter(start, to);) {
    const at = new Date(start)
    const end =
      interval === 'day'
        ? start
        : interval === 'week'
          ? shiftDay(start, 6 - ((at.getUTCDay() + 6) % 7))
          : calendarDay(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0))
    parts.push({ from: start, to: isAfter(end, to) ? to : end })
    start = shiftDay(end, 1)
  }
  return parts
}

// The equally long period right before, or the same days a year earlier.
export function comparedWindow(current: Window, compare: Exclude<Comparison, 'none'>): Window {
  const size = windowDays(current)
  if (compare === 'year') return previousYear(current)
  const from = shiftDay(current.from, -size)
  return { from, to: shiftDay(from, size - 1) }
}
