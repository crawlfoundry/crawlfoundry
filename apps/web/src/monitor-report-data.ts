import type { PeriodSeries, ReportData, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { searchSummary, type Measure, type Measures } from './analytics-data.ts'
import { isRate } from './analytics-labels.ts'

export { measurementTime } from '@crawlfoundry/contracts/monitoring'

type Series = ReportData['current']
export function readings(row: Series['values']): Measures {
  return 'clicks' in row ? searchSummary([row]) : row
}

export function measuredWindow({ period, availableFrom }: Series) {
  return availableFrom && availableFrom > period.from && availableFrom <= period.to
    ? { from: availableFrom, to: period.to }
    : period
}

// A day after the last delivered one: open, to be named as such, never zero.
export function undelivered({ availableTo }: Series, date: string) {
  return !!availableTo && date > availableTo
}

export function days(series: Series) {
  const values = new Map(series.days.map((row) => [row.date, readings(row)]))
  const window = measuredWindow(series)
  const start = Date.parse(window.from)
  const length = 1 + (Date.parse(window.to) - start) / 86400000
  return Array.from({ length }, (_, i) => {
    const date = new Date(start + i * 86400000).toISOString().slice(0, 10)
    return { date, values: values.get(date) }
  })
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

// Rank movements count places gained. A lower bounce rate is good too, but
// its direction stays negative because the unit is percentage points.
export function change(
  metric: Measure,
  now: number | null | undefined,
  previous: number | null | undefined,
) {
  if (now == null || previous == null) return null
  if (now === previous) return 0
  if (metric === 'position') return previous - now
  if (metric === 'duration' || isRate(metric)) return now - previous
  return previous === 0 ? null : ((now - previous) / previous) * 100
}

type SearchMetric = keyof ReturnType<typeof searchSummary>
export function searchEntry(row: SearchResult) {
  const current = searchSummary([row])
  const prior = row.previous && searchSummary([row.previous])
  const movement = (key: SearchMetric) => change(key, current[key], prior?.[key])
  return {
    name: row.name,
    ...current,
    prior,
    clicksChange: movement('clicks'),
    impressionsChange: movement('impressions'),
    positionChange: movement('position'),
  }
}
export type SearchEntry = ReturnType<typeof searchEntry>
type Order = { column: string; descending: boolean }

// Compare the entire filtered result before limiting visible rows. Unknown
// values belong at the end in both directions, independently of true zeros.
export function sortEntries<T extends object>(rows: T[], order: Order, locale: string) {
  const collator = new Intl.Collator(locale, { numeric: true })
  const field = order.column as keyof T
  return rows.toSorted((a, b) => {
    const x = a[field],
      y = b[field]
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    const result =
      typeof x === 'string' && typeof y === 'string' ? collator.compare(x, y) : Number(x) - Number(y)
    return order.descending ? -result : result
  })
}
