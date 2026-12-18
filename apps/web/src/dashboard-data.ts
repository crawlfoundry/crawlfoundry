import { selectedSpan } from './period.ts'
import { searchSummary } from './analytics-data.ts'
import { measurementTime } from './monitor-report-data.ts'
import type { OrderStatus } from '@crawlfoundry/contracts/orders'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'
import {
  dashboardStart,
  calendarDay as stamp,
  shiftDay as shift,
  windowDays,
  dailyReadings as sequence,
  trafficTotals,
  type DashboardSpan,
  type AnalyticsDay,
  type GoogleReport,
  type PeriodSeries,
  type TrafficReport,
} from '@crawlfoundry/contracts/monitoring'

export { windowDays }
export type Source = 'b' | 'g' | 'a'
export type Period = `${DashboardSpan}` | 'all'
export type SavedReadings = Partial<Record<'b' | 'g', PeriodResult>>
export type State = OrderStatus | 'review' | 'planned'
export type Counts = Partial<Record<State, number>>
type Value = number | null
type Values = [Value, Value, Value, Value]
export type Reading = {
  from: string
  to: string
  values: Values
  previous?: Values
  lines: [Value[], Value[]]
  change: Value
  stale: boolean
  limited?: boolean
  fetchedAt: Value
}
export type Website = {
  id: string
  domain: string
  org: string
  organization: string
  index: number
  mine: boolean
  site?: WorkspaceOverview
  counts: Counts
  b: Reading | null | undefined
  g: Reading | null | undefined
}

function delta(value: Value, before: Value) {
  return value !== null && before !== null && before > 0 ? (value / before - 1) * 100 : null
}

type Analytics = TrafficReport['current']
type Search = GoogleReport['current']
function windowFor(current: Analytics | Search, period: Period) {
  const to = current.period.to
  const span = selectedSpan(period)
  const requested = span ? stamp(dashboardStart(Date.parse(to), span)) : current.period.from
  const limited =
    !!current.availableFrom && current.availableFrom > requested && requested >= current.period.from
  const from = limited && current.availableFrom ? current.availableFrom : requested
  return {
    span,
    size: windowDays({ from, to }),
    from,
    to,
    limited,
    exact: current.period.from === requested,
  }
}

function comparable(current: Analytics | Search, previous: Analytics | Search) {
  return (
    !previous.availableFrom &&
    windowDays(previous.period) === windowDays(current.period) &&
    shift(previous.period.to, 1) === current.period.from
  )
}

type Daily<T> = Pick<Analytics, 'period' | 'availableFrom'> & { days: T[] }

// A shorter range can reuse daily readings, never a longer range's rankings or unique visitors.
function dailyPeriod<T extends { date: string }, V>(
  { current, previous }: { current: Daily<T>; previous: Daily<T> | null },
  period: Analytics['period'],
  summarize: (days: T[]) => V | undefined,
  compare: boolean,
) {
  const size = windowDays(period)
  function read(from: string, to: string) {
    if (current.availableFrom && from < current.availableFrom) return null
    let rows = current.days
    if (from < current.period.from) {
      if (
        !previous ||
        shift(previous.period.to, 1) !== current.period.from ||
        from < (previous.availableFrom ?? previous.period.from)
      )
        return null
      rows = [...previous.days, ...rows]
    }
    const days = sequence(rows, from, size)
    if (!days.every((d) => d !== undefined)) return null
    const values = summarize(days)
    return values === undefined ? null : { period: { from, to }, values, days }
  }
  const selected = read(period.from, period.to)
  if (!selected) return
  const prior = compare ? read(shift(period.from, -size), shift(period.from, -1)) : null
  return { current: selected, previous: prior }
}

export function localPeriod(
  report: PeriodSeries | undefined,
  span: DashboardSpan,
): PeriodSeries | undefined {
  if (!report) return
  const { to } = report.current.period
  const from = stamp(dashboardStart(Date.parse(to), span))
  if (from <= report.current.period.from) return
  if (report.kind === 'search') {
    const series = dailyPeriod(
      report,
      { from, to },
      (days) => {
        const { clicks, impressions, position } = searchSummary(days)
        return { clicks, impressions, position }
      },
      true,
    )
    return series && { kind: 'search', ...series }
  }
  // The earlier final bucket is a full day. Its value at today's cutoff is unknown.
  const series = dailyPeriod(report, { from, to }, trafficTotals, !measurementTime(report))
  return series && { kind: 'traffic', measuredThrough: report.measuredThrough, ...series }
}

type Indicators = NonNullable<WorkspaceOverview['indicators']>
// A shorter cut of daily values cannot deduplicate visitors. If a row needs the cut,
// show visits on every row until an exact report is available for that site.
export function needsDailyVisits(traffic: Indicators['traffic'], period: Period, saved?: SavedReadings) {
  if (
    !traffic?.current ||
    traffic.history?.previousAccount ||
    period === 'all' ||
    saved?.b?.series?.kind === 'traffic'
  )
    return false
  const { from, exact } = windowFor(traffic.current, period)
  return !exact && from >= traffic.current.period.from
}

function reading(
  report: PeriodSeries,
  period: Period,
  { stale, fetchedAt }: Pick<Reading, 'stale' | 'fetchedAt'>,
  useVisits = false,
): Reading | null {
  const { current } = report
  const window = windowFor(current, period)
  // A window longer than the report at hand: its days are the part delivered so far.
  // They stay visible as partial coverage, the earlier days are open, never zero.
  const open = window.from < current.period.from
  const { span, to } = window
  const from = open ? (current.availableFrom ?? current.period.from) : window.from
  const size = open ? windowDays({ from, to }) : window.size
  const exact = open || window.exact
  const limited = open || window.limited
  const selected = !exact && span ? localPeriod(report, span) : report
  const days =
    !exact && selected
      ? selected.current.days
      : sequence<AnalyticsDay | Search['days'][number]>(current.days, from, size)
  // Daily visitor counts overlap. For a shorter window the UI shows visits instead.
  const key = useVisits || !exact ? 'visits' : 'visitors'
  function metrics({ values }: Analytics | Search): Values {
    if ('views' in values) return [values[key], values.views, values.bounce, values.duration]
    const { clicks, impressions, position } = values
    return [clicks, impressions, impressions ? (100 * clicks) / impressions : null, position]
  }
  const values: Values = selected ? metrics(selected.current) : [null, null, null, null]
  const prior =
    !limited && selected?.previous && comparable(selected.current, selected.previous)
      ? metrics(selected.previous)
      : undefined
  return {
    from,
    to,
    ...(limited ? { limited } : {}),
    stale,
    fetchedAt,
    change: delta(values[0], prior?.[0] ?? null),
    lines: [
      days.map((d) => (d && 'clicks' in d ? d.clicks : (d?.[key] ?? null))),
      days.map((d) => (d && 'impressions' in d ? d.impressions : (d?.views ?? null))),
    ],
    values,
    ...(prior ? { previous: prior } : {}),
  }
}

export function trafficReading(
  report: Indicators['traffic'],
  period: Period,
  useVisits = false,
): Reading | null | undefined {
  if (!report?.current || report.history?.previousAccount) return report ? null : undefined
  const { current, previous, measuredThrough } = report
  return reading({ kind: 'traffic', current, previous, measuredThrough }, period, report, useVisits)
}

export function searchReading(report: Indicators['search'], period: Period): Reading | null | undefined {
  if (!report?.current || report.history?.previousAccount) return report ? null : undefined
  const { current, previous } = report
  return reading({ kind: 'search', current, previous }, period, report)
}

const sum = (values: Value[]) => {
  const known = values.filter((value) => value !== null)
  return known.length ? known.reduce((total, value) => total + value, 0) : null
}

// A website counts once it has a figure for the period. Websites report on their
// own days, so the totals add every website's period and the lines meet by day.
export function aggregate(rows: Website[], key: 'b' | 'g') {
  const sources = rows.flatMap((row) => {
    const value = row[key]
    return value && (value.values[0] !== null || value.values[1] !== null) ? [value] : []
  })
  const first = sources[0]
  const from = sources.map((value) => value.from).sort()[0] ?? ''
  const to =
    sources
      .map((value) => value.to)
      .sort()
      .at(-1) ?? ''
  const aligned = sources.every((value) => value.from === from && value.to === to)
  const size = aligned ? (first?.lines[0].length ?? 0) : windowDays({ from, to })
  const start = (value: Reading) => (aligned ? 0 : windowDays({ from, to: value.from }) - 1)
  const series = ([0, 1] as const).map((index) => ({
    value: sum(sources.map((value) => value.values[index])),
    line: Array.from({ length: size }, (_, i) =>
      sum(sources.map((value) => value.lines[index][i - start(value)] ?? null)),
    ),
  }))
  const fetched = new Set(sources.map((value) => value.fetchedAt))
  const period = first && {
    from,
    to,
    fetchedAt: fetched.size === 1 ? first.fetchedAt : null,
    ...(sources.some((value) => value.limited) ? { limited: true } : {}),
  }
  return { count: sources.length, series, period, stale: sources.some((value) => value.stale) }
}

export function liveWebsite(
  site: WorkspaceOverview,
  index: number,
  mine: boolean,
  period: Period,
  useVisits = false,
  extra?: SavedReadings,
): Website {
  const { traffic, search } = site.indicators ?? {}
  const savedTraffic = traffic?.history?.previousAccount ? undefined : extra?.b,
    savedSearch = search?.history?.previousAccount ? undefined : extra?.g
  const counts: Counts = { ...site.counts }
  if (!site.counts) for (const { status } of site.operations) counts[status] = (counts[status] ?? 0) + 1
  return {
    id: site.workspaceId,
    org: site.organizationId,
    organization: site.organization,
    domain: site.domain,
    mine,
    index,
    site,
    counts,
    b:
      traffic && savedTraffic?.series?.kind === 'traffic'
        ? trafficReading(
            {
              ...savedTraffic.series,
              fetchedAt: savedTraffic.fetchedAt,
              stale: traffic.stale || savedTraffic.stale || !!savedTraffic.issue,
            },
            'all',
            useVisits,
          )
        : trafficReading(traffic, period, useVisits),
    g:
      search && savedSearch?.series?.kind === 'search'
        ? searchReading(
            {
              ...savedSearch.series,
              fetchedAt: savedSearch.fetchedAt,
              stale: search.stale || savedSearch.stale || !!savedSearch.issue,
            },
            'all',
          )
        : searchReading(search, period),
  }
}

export function countJobs(rows: Website[], status?: State) {
  return rows.reduce(
    (sum, row) =>
      sum + (status ? (row.counts[status] ?? 0) : Object.values(row.counts).reduce((a, b) => a + b, 0)),
    0,
  )
}

export function groupsOf(rows: Website[]) {
  const byOrg = new Map<string, Website[]>()
  for (const row of rows) {
    const group = byOrg.get(row.org)
    if (group) group.push(row)
    else byOrg.set(row.org, [row])
  }
  return [...byOrg.values()].flatMap((list) =>
    list[0] ? [{ id: list[0].org, name: list[0].organization, rows: list }] : [],
  )
}
