import type { AnalyticsDay, PeriodSeries } from './monitoring.ts'

type Value = number | null
const day = 86_400_000
export const calendarDay = (time: number) => new Date(time).toISOString().slice(0, 10)
export const shiftDay = (date: string, n: number) => calendarDay(Date.parse(date) + n * day)
// By time, not by text: the day after 9999-12-31 is written "+010000-01-01" and sorts first, so a
// loop over days that compares texts would never end.
export const isAfter = (day: string, other: string) => Date.parse(day) > Date.parse(other)
export const windowDays = (period: { from: string; to: string }) =>
  1 + (Date.parse(period.to) - Date.parse(period.from)) / day

// The same day n months earlier, or the last day of a shorter month.
export function monthsBefore(day: string, n: number) {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - n, 0)).getUTCDate()
  return calendarDay(Date.UTC(year, month - 1 - n, Math.min(date, last)))
}

// Start on the same calendar date and keep the number of days across leap years.
export function previousYear(current: { from: string; to: string }) {
  const from = monthsBefore(current.from, 12)
  return { from, to: shiftDay(from, windowDays(current) - 1) }
}
export const yearLimit = 90

// A missing date is a gap. It must not be plotted as a measured zero.
export function dailyReadings<T extends { date: string }>(days: T[], from: string, size: number) {
  const values = new Map<string, T | undefined>()
  for (const entry of days) values.set(entry.date, values.has(entry.date) ? undefined : entry)
  return Array.from({ length: size }, (_, i) => values.get(shiftDay(from, i)))
}

export function knownTotal(values: Value[]) {
  return values.length && values.every((value) => value !== null)
    ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : null
}

function perVisit(days: AnalyticsDay[], field: 'bounce' | 'duration', visits: Value) {
  if (!visits) return null
  const weighted = knownTotal(
    days.map((d) =>
      d.visits === 0 ? 0 : d.visits !== null && d[field] !== null ? d[field] * d.visits : null,
    ),
  )
  return weighted === null ? null : weighted / visits
}

export function trafficTotals(days: AnalyticsDay[]) {
  const visits = knownTotal(days.map((d) => d.visits))
  const views = knownTotal(days.map((d) => d.views))
  if (visits === null && views === null) return
  return {
    visitors: null,
    visits,
    views,
    bounce: perVisit(days, 'bounce', visits),
    duration: perVisit(days, 'duration', visits),
  }
}

// The traffic adapters may stop the two native periods at the same UTC time.
// Those paired totals are comparable. Their final buckets are not full days
// and cannot be stitched into a different calendar period.
export function openDay({
  current,
  measuredThrough,
}: {
  current: { period: { to: string } }
  measuredThrough?: number | undefined
}) {
  if (!measuredThrough) return
  const ends = Date.parse(current.period.to)
  if (measuredThrough < ends || measuredThrough >= ends + 86400000 - 1) return
  return new Date(measuredThrough).toISOString().slice(11, 16)
}
export const measurementTime = (data: PeriodSeries) =>
  data.kind === 'traffic' ? openDay(data) : undefined
