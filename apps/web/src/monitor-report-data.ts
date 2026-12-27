import type { ReportData } from '@crawlfoundry/contracts/monitoring'
import { measuredWindow, readings } from '@crawlfoundry/contracts/monitoring'

export { change, searchEntry, type SearchEntry } from '@crawlfoundry/contracts/measures'
export {
  comparison,
  measuredWindow,
  measurementTime,
  readings,
} from '@crawlfoundry/contracts/monitoring'

type Series = ReportData['current']
export function deliveredWindow(series: Series) {
  const window = measuredWindow(series)
  return series.availableTo ? { ...window, to: series.availableTo } : window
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
