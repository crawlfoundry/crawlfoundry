import type { Window } from '@crawlfoundry/contracts/analytics'
import type { AnalyticsDay, ReportData } from '@crawlfoundry/contracts/monitoring'
import { searchSummary, type Measures } from './analytics-data.ts'
import { comparison, measuredWindow, measurementTime, readings } from './monitor-report-data.ts'

export const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const day = 86400000

export function samePeriod(a: Window, b: Window) {
  return a.from === b.from && a.to === b.to
}

function previousPeriod(range: Window): Window {
  const to = Date.parse(range.from) - day
  return { from: iso(to - (Date.parse(range.to) - Date.parse(range.from))), to: iso(to) }
}

type Entry = ReportData['current']['days'][number]
type Series<T> = { period: Window; availableFrom?: string | undefined; days: T[] }

function measured<T extends Entry>(series: Series<T> | null, skipLast: boolean): T[] {
  if (!series) return []
  const { period, availableFrom } = series
  return series.days.filter(
    (row) =>
      row.date >= period.from &&
      row.date <= period.to &&
      (!availableFrom || row.date >= availableFrom) &&
      (!skipLast || row.date !== period.to) &&
      ('clicks' in row || row.visits !== null || row.views !== null || row.visitors !== null),
  )
}
function selectedDays<T extends Entry>(
  period: Window,
  series: { current: Series<T>; previous: Series<T> | null },
  skipLast: boolean,
) {
  const rows = measured(series.current, skipLast).concat(measured(series.previous, skipLast))
  const dates = new Map<string, T | null>()
  for (const row of rows)
    if (row.date >= period.from && row.date <= period.to)
      dates.set(row.date, dates.has(row.date) ? null : row)
  const valid = [...dates.values()].filter((row): row is T => row !== null)
  const total = 1 + (Date.parse(period.to) - Date.parse(period.from)) / day
  return { available: valid.length, total, rows: valid.length === total ? valid : undefined }
}
export function dayCoverage(period: Window, data: ReportData) {
  const { available, total } = selectedDays<Entry>(period, data, !!measurementTime(data))
  return { available, total }
}

function visits(days: AnalyticsDay[]): Measures {
  if (days.length === 1 && days[0]) return days[0]
  const sum = (field: 'views' | 'visits') =>
    days.some((r) => r[field] == null) ? null : days.reduce((n, r) => n + (r[field] ?? 0), 0)
  const sessions = sum('visits')
  function weighted(field: 'duration' | 'bounce') {
    if (!sessions || days.some((r) => r.visits && r[field] == null)) return null
    return days.reduce((n, r) => n + (r.visits ?? 0) * (r[field] ?? 0), 0) / sessions
  }
  // Visitors are unique across the whole period and cannot be summed by day.
  return {
    visitors: null,
    visits: sessions,
    views: sum('views'),
    bounce: weighted('bounce'),
    duration: weighted('duration'),
  }
}

function slice(data: ReportData, period: Window): Measures | undefined {
  for (const series of [data.current, data.previous]) {
    if (
      series &&
      (!series.availableFrom || series.availableFrom <= period.from) &&
      samePeriod(measuredWindow(series), period)
    )
      return readings(series.values)
  }
  if (data.kind === 'search') {
    const { rows } = selectedDays(period, data, false)
    if (rows) return searchSummary(rows)
  } else {
    const { rows } = selectedDays(period, data, !!measurementTime(data))
    if (rows) return visits(rows)
  }
  return undefined
}

export function measuredPeriod(data: ReportData, requested?: Window) {
  const current = measuredWindow(data.current)
  const period = requested ?? current
  const native = samePeriod(period, current)
  const previousWindow = data.previous && measuredWindow(data.previous)
  const original = native || !!(previousWindow && samePeriod(period, previousWindow))
  const through = measurementTime(data)
  const values = slice(data, period)
  if (!values) return
  const partial = data.kind === 'search' && data.partial && data.totals !== 'direct'
  const previous = native ? comparison(data)?.period : previousPeriod(period)
  const partialComparison = previous && previousWindow && samePeriod(previous, previousWindow)
  const aligned = !through || native || (!original && !partialComparison)
  const before = !partial && previous && aligned ? slice(data, previous) : undefined
  return {
    period,
    values,
    previous,
    before,
    partial,
    native,
    original,
    through: original ? through : undefined,
  }
}
