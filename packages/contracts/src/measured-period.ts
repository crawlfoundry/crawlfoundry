import { searchSummary, type Window } from './analytics.ts'
import type { Measures } from './measures.ts'
import type { AnalyticsDay, PeriodSeries, ReportData } from './monitoring.ts'
import { calendarDay, measurementTime, shiftDay } from './period-data.ts'

// Figures of one period from a stored measurement: the measured totals of its own window, or
// the sum of the stored days for any other one. Reports, the overview and the server read them here.
const day = 86400000

type Series = ReportData['current']
export function readings(row: Series['values']): Measures {
  return 'clicks' in row ? searchSummary([row]) : row
}

export function measuredWindow({ period, availableFrom }: Series) {
  return availableFrom && availableFrom > period.from && availableFrom <= period.to
    ? { from: availableFrom, to: period.to }
    : period
}

export function comparison({ current, previous }: PeriodSeries) {
  if (
    !previous ||
    previous.period.to >= current.period.from ||
    current.availableFrom ||
    previous.availableFrom
  )
    return null
  const duration = (s: Series) => Date.parse(s.period.to) - Date.parse(s.period.from)
  return duration(previous) === duration(current) ? previous : null
}

// A stored period as a report of its source. Live visitors and vitals belong to the last report only.
// Without lists there are still the totals, which a period always reads for themselves.
export function seriesReport(series: PeriodSeries): ReportData {
  if (series.kind === 'search')
    return {
      kind: 'search',
      current: series.current,
      previous: series.previous,
      ...(series.breakdown ?? { groups: {}, partial: true, totals: 'direct' as const }),
    }
  return {
    kind: 'traffic',
    current: series.current,
    previous: series.previous,
    measuredThrough: series.measuredThrough,
    ...(series.subjectToThresholding != null && { subjectToThresholding: series.subjectToThresholding }),
    live: null,
    vitals: null,
    ...(series.breakdown ?? { groups: {}, groupMetric: 'views' }),
  }
}

export function samePeriod(a: Window, b: Window) {
  return a.from === b.from && a.to === b.to
}

function previousPeriod(range: Window): Window {
  const to = Date.parse(range.from) - day
  return { from: calendarDay(to - (Date.parse(range.to) - Date.parse(range.from))), to: calendarDay(to) }
}

type Entry = ReportData['current']['days'][number]
type DaySeries<T> = { period: Window; availableFrom?: string | undefined; days: T[] }

function measured<T extends Entry>(series: DaySeries<T> | null, skipLast: boolean): T[] {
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
  series: { current: DaySeries<T>; previous: DaySeries<T> | null },
  skipLast: boolean,
) {
  const rows = measured(series.current, skipLast).concat(measured(series.previous, skipLast))
  const dates = new Map<string, T | null>()
  for (const row of rows)
    if (row.date >= period.from && row.date <= period.to)
      dates.set(row.date, dates.has(row.date) ? null : row)
  const valid = [...dates.values()].filter((row): row is T => row !== null)
  const total = 1 + (Date.parse(period.to) - Date.parse(period.from)) / day
  return { available: valid.length, total, valid, rows: valid.length === total ? valid : undefined }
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

// What the figures compare with: the equally long window before, the same days a year
// earlier, nothing, or one named window.
export type Baseline = 'previous' | 'year' | 'none' | Window
function baselineOf(data: ReportData, period: Window, native: boolean, baseline: Baseline) {
  if (baseline === 'none') return
  if (baseline === 'year') return { from: shiftDay(period.from, -365), to: shiftDay(period.to, -365) }
  if (baseline !== 'previous') return baseline
  return native ? comparison(data)?.period : previousPeriod(period)
}

export function measuredPeriod(data: ReportData, requested?: Window, baseline: Baseline = 'previous') {
  const current = measuredWindow(data.current)
  const period = requested ?? current
  const native = samePeriod(period, current)
  const previousWindow = data.previous && measuredWindow(data.previous)
  const original = native || !!(previousWindow && samePeriod(period, previousWindow))
  const through = measurementTime(data)
  const values = slice(data, period)
  if (!values) return
  const partial = data.kind === 'search' && data.partial && data.totals !== 'direct'
  const previous = baselineOf(data, period, native, baseline)
  const partialComparison = previous && previousWindow && samePeriod(previous, previousWindow)
  const aligned =
    !through ||
    (native && (baseline === 'previous' || partialComparison)) ||
    (!original && !partialComparison)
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
