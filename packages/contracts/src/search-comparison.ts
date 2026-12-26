import type { SearchValue } from './analytics.ts'
import type { GoogleReport, SearchSection } from './monitoring.ts'
import { shiftDay, windowDays } from './period-data.ts'

type Coverage = Pick<GoogleReport, 'limited' | 'unavailable'>
type Period = Pick<GoogleReport['current'], 'period' | 'availableFrom' | 'availableTo'>
type Comparison = Coverage & { current: Period; previous: Period | null }

// Each breakdown has its own coverage. Missing daily rows do not invalidate
// the totals that Search Console returned directly for a page or query.
export function searchCoverage(report: Coverage, section: SearchSection) {
  return !report.limited?.includes(section) && !report.unavailable?.includes(section)
}

function measuredDays({ period, availableTo }: Period) {
  const to = availableTo ?? period.to
  return to < period.from || to > period.to ? 0 : windowDays({ from: period.from, to })
}

// Compare the same number of delivered days. Both windows can still have
// open days at the end while Google finalizes its measurements.
export function searchComparison(report: Comparison) {
  const { current, previous } = report
  const days = measuredDays(current)
  return (
    !!previous &&
    searchCoverage(report, 'previous') &&
    !current.availableFrom &&
    !previous.availableFrom &&
    previous.period.to < current.period.from &&
    windowDays(previous.period) === windowDays(current.period) &&
    days > 0 &&
    measuredDays(previous) === days
  )
}

// Content recommendations and search work additionally require adjacent periods.
export function comparableClicks(report: Comparison) {
  return (
    !!report.previous &&
    searchComparison(report) &&
    shiftDay(report.previous.period.to, 1) === report.current.period.from
  )
}

export function searchLoss(
  current: SearchValue | null | undefined,
  previous: SearchValue | null | undefined,
) {
  const declining = !!current && !!previous && current.clicks < previous.clicks
  const losingPosition =
    current?.position != null && previous?.position != null && current.position > previous.position
  return { declining, losingPosition, lost: declining || losingPosition }
}

export type QueryPage = NonNullable<GoogleReport['queryPages']>[number]

// Keep the original pair for evidence selection. Duplicate rows for a pair
// cannot be assigned a unique measurement, even when their values agree.
export function queryPageGroups(report: GoogleReport, pageKey: (page: string) => string | undefined) {
  const groups = new Map<string, Map<string, QueryPage | null>>()
  for (const row of report.queryPages ?? []) {
    const key = pageKey(row.page)
    if (!key) continue
    const group = groups.get(row.name) ?? new Map<string, QueryPage | null>()
    group.set(key, group.has(key) ? null : row)
    groups.set(row.name, group)
  }
  return groups
}

export function observedPages(group: ReadonlyMap<string, QueryPage | null>) {
  return [...group.keys()].filter((page) => group.get(page)?.impressions)
}

// Distinct pages with impressions for the same query establish overlap.
// Whether a page lost clicks or position is a separate observation.
export function overlappingQueries(report: GoogleReport) {
  const multiple = new Set<string>()
  for (const [name, group] of queryPageGroups(report, (page) => page))
    if (observedPages(group).length > 1) multiple.add(name)
  return multiple
}
