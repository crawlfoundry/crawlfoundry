import type { SiteJobs } from './dashboard-figures.ts'
import { selectedSpan } from './period.ts'
import { searchSummary } from './analytics-data.ts'
import { measurementTime } from './monitor-report-data.ts'
import { olderData } from './window-report-data.ts'
import type { OrderStatus } from '@crawlfoundry/contracts/orders'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'
import type { Against } from './comparison.ts'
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
// The saved report of exactly the chosen step, and under `more` other saved steps of
// the same source: a longer one to cut the window from, a shorter one as partial cover.
export type SavedReadings = Partial<Record<'b' | 'g', PeriodResult>> & {
  more?: Partial<Record<'b' | 'g', PeriodResult[]>>
}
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
  // The last delivered day, when the source has not delivered the end of the window yet.
  through?: string
  fetchedAt: Value
  // Visits of the same days, for the separate column of the organization page.
  visits?: Value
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

type Daily<T> = Pick<Analytics, 'period' | 'availableFrom' | 'availableTo'> & { days: T[] }

// A shorter range can reuse daily readings, never a longer range's rankings or unique visitors.
function dailyPeriod<T extends { date: string }, V>(
  { current, previous }: { current: Daily<T>; previous: Daily<T> | null },
  period: Analytics['period'],
  summarize: (days: T[]) => V | undefined,
  compare: boolean,
) {
  const size = windowDays(period)
  // Days the source has not delivered yet stay open. Both windows are read over
  // the same number of delivered days, so they remain comparable.
  const end = current.availableTo && current.availableTo < period.to ? current.availableTo : period.to
  if (end < period.from) return
  const delivered = windowDays({ from: period.from, to: end })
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
    const days = sequence(rows, from, delivered)
    if (!days.every((d) => d !== undefined)) return null
    const values = summarize(days)
    if (values === undefined) return null
    const open = delivered < size ? { availableTo: shift(from, delivered - 1) } : {}
    return { period: { from, to }, values, days, ...open }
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
  const { current, previous, measuredThrough } = traffic
  const own = { series: { kind: 'traffic', current, previous, measuredThrough }, ...traffic } as const
  return bestCover([own, ...stored(saved?.more?.b, 'traffic')], period)?.kind === 'cut'
}

type Cover = { series: PeriodSeries; stale: boolean; fetchedAt: Value }
const stored = (list: PeriodResult[] | undefined, kind: PeriodSeries['kind']) =>
  (list ?? []).flatMap((item): Cover[] =>
    item.series?.kind === kind
      ? [{ series: item.series, stale: !!item.issue, fetchedAt: item.fetchedAt }]
      : [],
  )

// How a stored report serves the window that ends on the source's newest day:
// exactly, as a cut of a longer report, or as the part delivered so far. `days`
// counts its days inside that window, so an older report counts for less.
function cover({ series }: Cover, period: Period, through: string) {
  const { current } = series
  const span = selectedSpan(period)
  const start = span ? stamp(dashboardStart(Date.parse(current.period.to), span)) : current.period.from
  const wanted = span ? stamp(dashboardStart(Date.parse(through), span)) : start
  const first = [start, wanted, current.period.from, current.availableFrom ?? ''].sort().at(-1) ?? start
  const last = current.period.to < through ? current.period.to : through
  const days = first > last ? 0 : windowDays({ from: first, to: last })
  if (start === current.period.from) return { kind: 'exact', days } as const
  if (start < current.period.from) return { kind: 'partial', days } as const
  // A cut only counts where its days add up to totals. Otherwise a shorter report
  // with real totals serves the window better.
  const values = span ? localPeriod(series, span)?.current.values : undefined
  const whole = values && ('views' in values ? values.visits : values.clicks) !== null
  return whole ? ({ kind: 'cut', days } as const) : undefined
}

// Of all stored reports of one source the one with the most days inside the window.
// With equal days the newer report wins, then an exact one over a cut. The first
// candidate is the source's own report and sets the newest day.
function bestCover(candidates: Cover[], period: Period) {
  const order = { exact: 0, cut: 1, partial: 2 }
  const through = candidates[0]?.series.current.period.to ?? ''
  return candidates
    .flatMap((candidate) => {
      const found = cover(candidate, period, through)
      return found ? [{ ...candidate, ...found }] : []
    })
    .sort(
      (a, b) =>
        b.days - a.days ||
        b.series.current.period.to.localeCompare(a.series.current.period.to) ||
        order[a.kind] - order[b.kind],
    )[0]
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
  const shown = !exact && selected ? selected.current : current
  const days = sequence<AnalyticsDay | Search['days'][number]>(shown.days, from, size)
  const through = shown.availableTo && shown.availableTo < to ? shown.availableTo : undefined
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
    ...(through ? { through } : {}),
    stale,
    fetchedAt,
    change: delta(values[0], prior?.[0] ?? null),
    lines: [
      days.map((d) => (d && 'clicks' in d ? d.clicks : (d?.[key] ?? null))),
      days.map((d) => (d && 'impressions' in d ? d.impressions : (d?.views ?? null))),
    ],
    values,
    ...(prior ? { previous: prior } : {}),
    ...(selected && 'views' in selected.current.values
      ? { visits: selected.current.values.visits }
      : {}),
  }
}

function older(chosen: Cover, source: { stale: boolean; current: { period: { to: string } } | null }) {
  return olderData(
    { failed: chosen.stale, to: chosen.series.current.period.to },
    { stale: source.stale, to: source.current?.period.to },
  )
}

export function trafficReading(
  report: Indicators['traffic'],
  period: Period,
  useVisits = false,
  more?: PeriodResult[],
): Reading | null | undefined {
  if (!report?.current || report.history?.previousAccount) return report ? null : undefined
  const { current, previous, measuredThrough } = report
  const own = { series: { kind: 'traffic', current, previous, measuredThrough }, ...report } as const
  const best = bestCover([own, ...stored(more, 'traffic')], period) ?? own
  return reading(best.series, period, { ...best, stale: older(best, report) }, useVisits)
}

export function searchReading(
  report: Indicators['search'],
  period: Period,
  more?: PeriodResult[],
): Reading | null | undefined {
  if (!report?.current || report.history?.previousAccount) return report ? null : undefined
  const { current, previous } = report
  const own = { series: { kind: 'search', current, previous }, ...report } as const
  const best = bestCover([own, ...stored(more, 'search')], period) ?? own
  return reading(best.series, period, { ...best, stale: older(best, report) })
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
  const to =
    sources
      .map((value) => value.to)
      .sort()
      .at(-1) ?? ''
  // One window for the card: the one of the websites whose report reaches the newest
  // day. A website whose report still ends earlier adds only its days inside that
  // window, never its own older window on top.
  const behind = (value: Reading) => value.to < to
  const from = sources.flatMap((value) => (behind(value) ? [] : value.from)).sort()[0] ?? ''
  const size = from && to ? windowDays({ from, to }) : 0
  const start = (value: Reading) => Math.round((Date.parse(value.from) - Date.parse(from)) / 86400000)
  const inside = (value: Reading, index: 0 | 1) =>
    Array.from({ length: size }, (_, i) => value.lines[index][i - start(value)] ?? null)
  const series = ([0, 1] as const).map((index) => ({
    value: sum(
      sources.map((value) => (behind(value) ? sum(inside(value, index)) : value.values[index])),
    ),
    line: Array.from({ length: size }, (_, i) =>
      sum(sources.map((value) => value.lines[index][i - start(value)] ?? null)),
    ),
  }))
  const fetched = new Set(sources.map((value) => value.fetchedAt))
  // The earliest last delivered day among the websites of this source.
  const open = sources.flatMap((value) => value.through ?? (behind(value) ? value.to : [])).sort()[0]
  const partial = sources.flatMap((value) => (value.limited ? value.from : [])).sort()[0]
  const period = first && {
    from,
    to,
    fetchedAt: fetched.size === 1 ? first.fetchedAt : null,
    // Where the partly covered websites begin, not the start of the fully covered ones.
    ...(partial ? { limited: true, since: partial } : {}),
    ...(open ? { through: open } : {}),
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
  against: Against = 'previous',
): Website {
  const { traffic, search } = site.indicators ?? {}
  const savedTraffic = traffic?.history?.previousAccount ? undefined : extra?.b,
    savedSearch = search?.history?.previousAccount ? undefined : extra?.g
  const counts: Counts = { ...site.counts }
  if (!site.counts) for (const { status } of site.operations) counts[status] = (counts[status] ?? 0) + 1
  const row: Website = {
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
              stale:
                traffic.stale ||
                !!savedTraffic.issue ||
                (!!traffic.current && savedTraffic.series.current.period.to < traffic.current.period.to),
            },
            'all',
            useVisits,
          )
        : trafficReading(traffic, period, useVisits, extra?.more?.b),
    g:
      search && savedSearch?.series?.kind === 'search'
        ? searchReading(
            {
              ...savedSearch.series,
              fetchedAt: savedSearch.fetchedAt,
              stale:
                search.stale ||
                !!savedSearch.issue ||
                (!!search.current && savedSearch.series.current.period.to < search.current.period.to),
            },
            'all',
          )
        : searchReading(search, period, extra?.more?.g),
  }
  return {
    ...row,
    b: compared(row.b, against, savedTraffic),
    g: compared(row.g, against, savedSearch),
  }
}

// The reading as the page compares now. Against the year before every row counts visits, because
// visitors cannot be added up from the days of that year.
function compared(
  reading: Reading | null | undefined,
  against: Against,
  result: PeriodResult | undefined,
): Reading | null | undefined {
  if (!reading || against === 'previous') return reading
  const year = result?.comparison
  if (against === 'none' || reading.limited || !year || 'reason' in year) {
    const plain = { ...reading, change: null }
    delete plain.previous
    return plain
  }
  const { values } = year
  const previous: Values =
    'views' in values
      ? [values.visits, values.views, values.bounce, values.duration]
      : [values.clicks, values.impressions, values.ctr ?? null, values.position]
  return { ...reading, previous, change: delta(reading.values[0], previous[0]) }
}

export function currentFailures(row: Website, jobs: SiteJobs | undefined): Website {
  const audit = jobs?.get(row.id)?.audit ?? []
  const failed = audit.find((entry) => entry.state === 'failed')?.count ?? 0
  return { ...row, counts: { ...row.counts, failed } }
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
