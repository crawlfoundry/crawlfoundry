import type { SearchValue } from './analytics.ts'
import type { GoogleReport, SearchResult, SearchSection } from './monitoring.ts'
import { previousYear, shiftDay, windowDays } from './period-data.ts'

type Coverage = Pick<GoogleReport, 'limited' | 'unavailable'>
type Period = Pick<GoogleReport['current'], 'period' | 'availableFrom' | 'availableTo'>
type Comparison = Coverage & { current: Period; previous: Period | null }
type LossWindow = Comparison & Pick<GoogleReport, 'partial' | 'totals'>
type LossReport = LossWindow &
  Pick<GoogleReport, 'queryPages'> & { groups: { page?: SearchResult[] | undefined } }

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

// Hold the query mix fixed. A new query at a low rank cannot lower this score.
export function positionChange(matches: readonly { query: QueryPage }[]) {
  let weight = 0
  let change = 0
  for (const { query } of matches) {
    const before = query.previous
    if (query.position == null || before?.position == null) continue
    const common = Math.min(before.impressions, query.impressions)
    change += common * (query.position - before.position)
    weight += common
  }
  return weight >= 30 ? change / weight : null
}

export function lossWindow(report: LossWindow) {
  const { current, previous } = report
  if (!previous || !searchComparison(report) || (report.partial && !report.totals)) return 'coverage'
  const year = previous.period.from === previousYear(current.period).from
  if (!year && shiftDay(previous.period.to, 1) !== current.period.from) return 'gap'
  const days = windowDays({ from: current.period.from, to: current.availableTo ?? current.period.to })
  if (!year) {
    for (const { period } of [current, previous]) {
      const first = period.from.slice(0, 4)
      const end = shiftDay(period.from, days - 1)
      if (period.from.endsWith('-01-01') || (period.from <= first + '-12-31' && end >= first + '-12-24'))
        return 'season'
    }
  }
  // Single weekdays only tip short windows. From four weeks on they carry too little weight.
  if (
    days < 28 &&
    days % 7 &&
    new Date(current.period.from).getUTCDay() !== new Date(previous.period.from).getUTCDay()
  )
    return 'weekdays'
  return year ? 'year' : 'matched'
}

export function seasonalQuery(name: string) {
  return /\b(winter|summer|sommer|herbst|spring|autumn|saison|season|ostern|easter|weihnacht\w*|christmas)\b/i.test(
    name,
  )
}

export function lossEvidence(report: LossReport, group: 'page' | 'queryPage', index: number) {
  const period = lossWindow(report)
  if ((period !== 'matched' && period !== 'year') || !searchCoverage(report, group)) return false
  const pair = group === 'queryPage' ? report.queryPages?.[index] : undefined
  const row = group === 'page' ? report.groups.page?.[index] : pair
  if (!row?.previous || Math.min(row.impressions, row.previous.impressions) < 30) return false
  const page = pair?.page ?? row.name
  const queries = (report.queryPages ?? []).filter((q) => q.page === page)
  if (period !== 'year' && queries.some((q) => seasonalQuery(q.name))) return false
  const total = report.groups.page?.filter((p) => p.name === page)
  if (
    total?.length !== 1 ||
    !total[0]?.previous ||
    total[0].clicks > total[0].previous.clicks ||
    Math.min(total[0].impressions, total[0].previous.impressions) < 30
  )
    return false
  const lost = row.previous.clicks - row.clicks
  if (lost > 0) return lost >= 5 && lost * 5 >= row.previous.clicks
  if (
    lost < 0 ||
    !searchCoverage(report, 'queryPage') ||
    row.position == null ||
    row.previous.position == null ||
    row.position <= row.previous.position
  )
    return false
  if (new Set(queries.map((q) => q.name)).size !== queries.length) return false
  return (positionChange((pair ? [pair] : queries).map((query) => ({ query }))) ?? 0) >= 1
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
