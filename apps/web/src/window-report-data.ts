import {
  calendarDay,
  dashboardStart,
  type DashboardSpan,
  type ReportData,
} from '@crawlfoundry/contracts/monitoring'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'

const refetchAfter = 6 * 3600000
const transient = new Set(['quota', 'unavailable'])

// A saved period is fetched again on its own once the source reports a newer
// last day or the stored figures are older than a few hours.
export function needsFetch(
  current: Pick<PeriodResult, 'series' | 'stale' | 'fetchedAt' | 'issue'>,
  through: string | undefined,
  now = Date.now(),
) {
  // A missing grant or setup needs a person. A busy or briefly unreachable source
  // deserves another try, which the caller limits to one per stored state and visit.
  if (current.issue) return transient.has(current.issue)
  if (!current.series || !current.fetchedAt) return true
  if (!current.stale) return false
  return (
    (!!through && current.series.current.period.to < through) || current.fetchedAt <= now - refetchAfter
  )
}

// Older data, the one rule for the dashboard, the organization page and the website
// overview: the source itself is behind, the last load failed, or the report ends
// before the source's newest day. A report of the same days that was merely loaded
// before the latest source refresh is not older.
export function olderData(
  report: { failed: boolean; to: string },
  source: { stale: boolean; to: string | undefined },
) {
  return source.stale || report.failed || (!!source.to && report.to < source.to)
}

// The source's own report inside a longer window: the measured days stay where
// they are, the earlier part of the window is still open.
export function partialReport(native: ReportData, span: DashboardSpan): ReportData | undefined {
  const { from, to } = native.current.period
  const start = calendarDay(dashboardStart(Date.parse(to), span))
  if (start >= from) return
  const window = { period: { from: start, to }, availableFrom: native.current.availableFrom ?? from }
  return native.kind === 'search'
    ? { ...native, current: { ...native.current, ...window }, previous: null }
    : { ...native, current: { ...native.current, ...window }, previous: null }
}
