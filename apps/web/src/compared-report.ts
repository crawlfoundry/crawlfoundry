import { previousYear, type PeriodSeries, type ReportData } from '@crawlfoundry/contracts/monitoring'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'
import type { Against } from './comparison.ts'

export type YearBefore = Exclude<PeriodResult['comparison'], undefined>
type Previous<K extends ReportData['kind']> = Extract<ReportData, { kind: K }>['previous']

const within = <D extends { date: string }>(days: D[], { from, to }: { from: string; to: string }) =>
  days.filter(({ date }) => date >= from && date <= to)

// The totals of the year before come from the server, its days from a longer stored period.
function yearSeries(current: ReportData['current'], year: YearBefore | undefined) {
  if (!year || !('period' in year)) return
  const period = previousYear(current.period)
  // Both windows count the same delivered days.
  return { period, ...(year.period.to < period.to && { availableTo: year.period.to }) }
}
function searchYear(
  report: Extract<ReportData, { kind: 'search' }>,
  year: YearBefore | undefined,
  long: PeriodSeries | null | undefined,
): Previous<'search'> {
  const window = yearSeries(report.current, year)
  if (!window || !year || !('values' in year) || !('clicks' in year.values)) return null
  const { clicks, impressions, position } = year.values
  const days = long?.kind === 'search' ? [...(long.previous?.days ?? []), ...long.current.days] : []
  return { ...window, values: { clicks, impressions, position }, days: within(days, window.period) }
}
function trafficYear(
  report: Extract<ReportData, { kind: 'traffic' }>,
  year: YearBefore | undefined,
  long: PeriodSeries | null | undefined,
): Previous<'traffic'> {
  const window = yearSeries(report.current, year)
  if (!window || !year || !('values' in year) || !('views' in year.values)) return null
  const days = long?.kind === 'traffic' ? [...(long.previous?.days ?? []), ...long.current.days] : []
  return { ...window, values: year.values, days: within(days, window.period) }
}

const earlier = new Set(['before', 'previous', 'compare'])
// The same answer without anything it was compared with.
export function withoutEarlier<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutEarlier) as T
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [key, earlier.has(key) ? null : withoutEarlier(part)]),
  ) as T
}

// A report as it compares now. Its lists only know the period before, so with any other choice
// their earlier figures are unknown, never the wrong ones.
export function comparedReport(
  report: ReportData,
  against: Against,
  year?: YearBefore,
  long?: PeriodSeries | null,
): ReportData {
  if (against === 'previous') return report
  const bare = withoutEarlier(report)
  const on = against === 'year'
  if (bare.kind === 'search' && report.kind === 'search') {
    const { current } = report
    return { ...bare, current, gone: undefined, previous: on ? searchYear(report, year, long) : null }
  }
  if (bare.kind === 'traffic' && report.kind === 'traffic') {
    const { current } = report
    return { ...bare, current, previous: on ? trafficYear(report, year, long) : null }
  }
  return report
}
