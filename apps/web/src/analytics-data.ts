import { searchSummary } from '@crawlfoundry/contracts/analytics'
import type {
  SearchExport,
  VisitorExport,
  Window,
  VisitorValue,
} from '@crawlfoundry/contracts/analytics'

export { searchSummary }
export type Measurement = SearchExport | VisitorExport
export type Dimension = Measurement['dimension']
export function visitorSummary(rows: VisitorValue[], dimension: VisitorExport['dimension']) {
  function sum(field: keyof VisitorValue) {
    return rows.every((row) => row[field] !== null)
      ? rows.reduce((n, row) => n + (row[field] ?? 0), 0)
      : null
  }
  // A person can return on a second day and a visit can cover several pages.
  const visits = dimension === 'page' && rows.length > 1 ? null : sum('visits')
  const seconds = sum('seconds')
  const bounces = sum('bounces')
  return {
    visitors: rows.length === 1 ? sum('visitors') : null,
    visits,
    views: sum('views'),
    bounce: visits && bounces !== null ? (100 * bounces) / visits : null,
    duration: visits && seconds !== null ? seconds / visits : null,
  }
}

export const searchMetrics = ['clicks', 'impressions', 'ctr', 'position'] as const
export const visitorMetrics = ['visitors', 'visits', 'views', 'bounce', 'duration'] as const
export type Measure = (typeof searchMetrics)[number] | (typeof visitorMetrics)[number]
export type Measures = Partial<Record<Measure, number | null>>
export type Result = { key: string; name: string; page?: string | undefined; values: Measures }
export function totals(data: Measurement): Measures {
  if (data.kind === 'traffic') return visitorSummary(data.rows, data.dimension)
  // A single result can have multiple search appearances.
  if (data.dimension === 'appearance' && data.rows.length > 1) return {}
  return searchSummary(data.rows)
}
export function entries(data: Measurement): Result[] {
  if (data.kind === 'search')
    return data.rows.map((row) => ({
      key: JSON.stringify([row.name, row.page]),
      name: row.name,
      page: row.page,
      values: searchSummary([row]),
    }))
  return data.rows.map((row) => ({
    key: row.name,
    name: row.name,
    values: visitorSummary([row], data.dimension),
  }))
}
export function comparable(a: Measurement, b: Measurement) {
  return (
    a.dimension === b.dimension &&
    a.period.from > b.period.to &&
    Date.parse(a.period.to) - Date.parse(a.period.from) ===
      Date.parse(b.period.to) - Date.parse(b.period.from) &&
    (a.kind === 'search'
      ? b.kind === 'search' && a.property === b.property && a.searchType === b.searchType
      : b.kind === 'traffic' && a.domain === b.domain)
  )
}
export function daySeries(period: Window, data: Result[], metric: Measure) {
  const byDay = new Map(data.map((row) => [row.name, row.values[metric]]))
  return Array.from(
    { length: 1 + (Date.parse(period.to) - Date.parse(period.from)) / 86400000 },
    (_, i) => {
      const date = new Date(Date.parse(period.from) + i * 86400000).toISOString().slice(0, 10)
      return { date, value: byDay.get(date) ?? null }
    },
  )
}
export function opportunity(values: Measures) {
  if (values.position == null || values.impressions == null || values.ctr == null) return null
  if (values.position <= 10 && values.impressions >= 20 && values.ctr < 1) return 'lowCtr'
  if (values.position >= 8 && values.position <= 20) return 'near'
  return null
}
