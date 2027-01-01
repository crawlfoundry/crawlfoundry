import { useLayoutEffect, useState } from 'react'
import { Button, DataTable, Loading, Segments, TimeChart, UrlLink, type Column } from '@crawlfoundry/ui'
import type {
  KeywordTableQuery,
  RankingGroups,
  RankingRow,
  RankingSummary,
  RankingTimeline,
} from '@crawlfoundry/contracts/rankings'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import { earlierName } from './comparison.ts'
import { LoadProblem } from './evidence.tsx'
import { usePage, type Search } from './context.ts'
import { googleEvents } from './google-events.ts'
import { rangeName } from './period-range.ts'
import { CompetitorCard, Delta, MoversCard, RowChange, dayLabel, weightedBy } from './rankings-cards.tsx'
import {
  useCompetitorTimeline,
  useMovers,
  useTable,
  useTimeline,
  type Rankings,
} from './rankings-data.ts'
import { useGroups, useScatter } from './rankings-depth.ts'
import { DoubtNote } from './rank-doubt.tsx'
import { Bar, Scatter } from './rankings-heatmap.tsx'
import { OriginFigure } from './supplier-value.tsx'
import type { Label } from './messages.ts'

type Point = RankingTimeline['points'][number]
type State = Omit<Point, 'day' | 'never'>

// Overview (Ü7 in the calm order of Ü5): six small histories with one shared
// hover, the distribution over every measurement, search demand and scatter,
// competitors and movers, the strongest keywords and pages. The full keyword
// list lives on the Keywords tab.
export function Overview({
  r,
  summary,
  open,
  openKeyword,
}: {
  r: Rankings
  summary: RankingSummary
  open: (rows: RankingRow[], index: number) => void
  openKeyword: (keyword: { id: string; phrase: string }) => void
}) {
  const { t, search, go, path } = usePage()
  const timeline = useTimeline(r)
  const movers = useMovers(r)
  const rivals = useCompetitorTimeline(r, 4)
  const points = timeline.data?.points ?? []
  const keywordsTab = (patch: Partial<Search>) =>
    go(path, {
      ...search,
      ansicht: 'keywords',
      rkShow: undefined,
      rkPos: undefined,
      rkMeasured: undefined,
      page: undefined,
      ...patch,
    })
  return (
    <>
      <Histories r={r} summary={summary} points={points} timeline={timeline} />
      <div className="rk-cards rk-ov-row">
        <Distribution r={r} points={points} timeline={timeline} pick={keywordsTab} />
        <Demand summary={summary} />
        <section className="panel rk-card rk-ov-scatter">
          <header className="panel-title">
            <h2>{t('rkScatterTitle')}</h2>
          </header>
          <OverviewScatter r={r} open={openKeyword} />
        </section>
      </div>
      <div className="rk-ov-pair">
        <CompetitorCard r={r} metric="visibility" query={rivals} />
        <MoversCard
          r={r}
          query={movers}
          active={undefined}
          filter={(kind) => keywordsTab({ rkShow: kind })}
          open={open}
          limit={8}
        />
      </div>
      <div className="rk-ov-pair">
        <TopKeywords r={r} open={open} all={() => keywordsTab({})} />
        <TopPages r={r} all={() => go(path, { ...search, ansicht: 'seiten', page: undefined })} />
      </div>
    </>
  )
}

function OverviewScatter({
  r,
  open,
}: {
  r: Rankings
  open: (keyword: { id: string; phrase: string }) => void
}) {
  const scatter = useScatter(
    r,
    { period: r.period, filter: r.filter, baseline: r.baseline } as KeywordTableQuery,
    true,
  )
  return <Scatter data={scatter.data} error={scatter.error} compact open={open} />
}

type History = {
  id: string
  label: Label
  value: (p: State) => number | null
  now: number | null
  // Positive is better: the change shows green.
  better: 1 | -1
  digits: number
  reverse?: boolean
  floor?: number
  sub?: string
  // What the figure counts, as the title of its name.
  hint?: string
}

// Six small histories on one grid, one hovered day for all of them.
function Histories({
  r,
  summary,
  points,
  timeline,
}: {
  r: Rankings
  summary: RankingSummary
  points: Point[]
  timeline: ReturnType<typeof useTimeline>
}) {
  const { t, locale } = usePage()
  const [hover, setHover] = useState<number>()
  // The compared period on the same days, dashed.
  const previous = useTimeline(r, true)
  const comparing = r.against !== 'none'
  const back = Date.parse(r.period.from) - Date.parse(r.previous.from)
  const events = googleEvents(
    t,
    points.map((p) => p.day),
    timeline.data?.googleUpdates,
  )
  const earlier = new Map((previous.data?.points ?? []).map((p) => [p.day, p]))
  const before = (day: string) => earlier.get(calendarDay(Date.parse(day) - back))
  const weighted = weightedBy(summary)
  const unavailable =
    weighted &&
    comparing &&
    previous.data?.points.length &&
    previous.data.points.every((p) => p.visibilityVolume === null)
  const now = summary.current
  // Keywords measured for the first time join the figure, so a change counts the others only.
  const ends = summary.comparison
  const top10 = (p: State) => p.groups.pos1 + p.groups.pos2_3 + p.groups.pos4_10
  const n = (v: number, digits = 0) =>
    v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const items: History[] = [
    {
      id: 'clicks',
      label: 'rkTraffic',
      value: (p) => p.estimatedClicks,
      now: now.estimatedClicks,
      better: 1,
      digits: 0,
      sub: t('rkEstimated'),
    },
    {
      id: 'position',
      label: 'rkPosition',
      value: (p) => p.averagePosition,
      now: now.averagePosition,
      better: -1,
      digits: 1,
      reverse: true,
      floor: 1,
      sub: t('rkRanked', { count: now.ranked }),
    },
    {
      id: 'visibility',
      label: 'rkVisibility',
      value: (p) => (weighted ? p.visibilityVolume : p.visibility),
      now: weighted ? now.visibilityVolume : now.visibility,
      better: 1,
      digits: 1,
      sub: t(unavailable ? 'rkPreviousNoVolume' : weighted ? 'rkWeighted' : 'rkUnweighted'),
    },
    {
      id: 'top10',
      label: 'rkTop10',
      value: top10,
      now: now.top10,
      better: 1,
      digits: 0,
      sub: t('rkOfKeywords', { count: summary.keywords }),
    },
    {
      id: 'near',
      label: 'rkNearTop10',
      value: (p) => p.nearTop10,
      now: now.nearTop10,
      better: 1,
      digits: 0,
      sub: t('rkNearHint'),
    },
    {
      id: 'notFound',
      label: 'rkNotFoundTitle',
      value: (p) => p.notFound + p.beyond,
      now: now.notFound + now.beyond,
      better: -1,
      digits: 0,
      sub: t('rkOfMeasured', { count: now.measured }),
      hint: t('rkNotFoundHint', { full: now.notFound, shallow: now.beyond }),
    },
  ]
  const tick = dayLabel(locale, r.range)
  const day = hover === undefined ? undefined : points[hover]
  const failed = timeline.isError ? timeline : comparing && previous.isError ? previous : undefined
  if (failed)
    return (
      <section className="panel rk-histories" aria-label={t('rkHistories')}>
        <div className="rk-histories-problem">
          <LoadProblem query={failed} />
        </div>
      </section>
    )
  return (
    <section className="panel rk-histories" aria-label={t('rkHistories')}>
      {items.map((item) => {
        const shown = day ? item.value(day) : item.now
        // The set only grows, so the same number of keywords means the same keywords.
        const then = day ? (day.measured === ends?.keywords ? day : undefined) : ends?.now
        const [start, end] = [ends && item.value(ends.before), then ? item.value(then) : null]
        const change =
          start === null || end === null
            ? null
            : Math.round((end - start) * item.better * 10 ** item.digits) / 10 ** item.digits
        return (
          <div key={item.id} className="rk-history">
            <header>
              <span className="rk-history-name" title={item.hint}>
                <span>{t(item.label)}</span>
                <span className="sub">{day ? tick(day.day) : item.sub}</span>
              </span>
              <b className="rk-num">{shown === null ? '–' : n(shown, item.digits)}</b>
              <span
                title={
                  ends ? t('rkCompared', { count: ends.keywords, date: tick(ends.day) }) : undefined
                }
              >
                <Delta value={change} digits={item.digits} />
              </span>
            </header>
            {!timeline.data ? (
              <Loading label={t('loading')} />
            ) : (
              <TimeChart
                title={t('rkChartOf', { metric: t(item.label) })}
                events={events}
                source="rankings"
                series={{
                  label: t(item.label),
                  points: points.map((p) => ({ date: p.day, value: item.value(p) })),
                }}
                previous={
                  comparing && previous.data
                    ? {
                        label: earlierName(t, r.against),
                        points: points.map((p) => {
                          const old = before(p.day)
                          return { date: p.day, value: old ? item.value(old) : null }
                        }),
                      }
                    : undefined
                }
                display={(v) => n(v, item.digits && v < 100 ? item.digits : 0)}
                tick={tick}
                reverse={item.reverse === true}
                {...(item.floor ? { floor: item.floor } : {})}
                fractional={item.digits > 0}
                area={!item.reverse}
                height={84}
                legend={false}
                hover={{ index: hover, change: setHover }}
              />
            )}
          </div>
        )
      })}
    </section>
  )
}

// Position classes of the distribution, bottom to top, with their keyword filter.
const classes = [
  ['top3', 'rkHeatTop3', { rkPos: '1-3' }],
  ['top10', 'rkHeatTop10', { rkPos: '4-10' }],
  ['top20', 'rkHeatTop20', { rkPos: '11-20' }],
  ['top100', 'rkHeatTop21', { rkPos: '21-100' }],
  ['notFound', 'rkHeatNotFound', { rkShow: 'notFound' }],
  ['none', 'rkHeatNone', { rkMeasured: 'never' }],
] as const satisfies readonly (readonly [string, Label, Partial<Search>])[]
type ClassId = (typeof classes)[number][0]
type Column6 = { day: string; values: Record<ClassId, number> }

const classValues = (p: Point): Record<ClassId, number> => ({
  top3: p.groups.pos1 + p.groups.pos2_3,
  top10: p.groups.pos4_10,
  top20: p.groups.pos11_20,
  top100: p.groups.pos21_30 + p.groups.pos31_40 + p.groups.pos41_50 + p.groups.pos51_100,
  notFound: p.notFound + p.beyond,
  // Keywords created by that day and not measured by it, from the server.
  none: p.never,
})

// More than 16 measurements condense to weeks, more than 16 weeks to months:
// each column shows the newest measurement of its week or month.
function condense(points: Point[]) {
  if (points.length <= 16) return points
  const week = (day: string) => Math.floor((Date.parse(day) / 86400000 + 3) / 7)
  const month = (day: string) => day.slice(0, 7)
  const weeks = new Set(points.map((p) => week(p.day))).size
  const key = weeks <= 16 ? (p: Point) => String(week(p.day)) : (p: Point) => month(p.day)
  const last = new Map<string, Point>()
  for (const p of points) last.set(key(p), p)
  return [...last.values()]
}

// Stacked columns per measurement, connected class by class (round 5, V3 over
// the whole period). Hover shows a measurement, a class opens its keywords.
function Distribution({
  r,
  points,
  timeline,
  pick,
}: {
  r: Rankings
  points: Point[]
  timeline: ReturnType<typeof useTimeline>
  pick: (patch: Partial<Search>) => void
}) {
  const { t, locale } = usePage()
  const [hover, setHover] = useState<{ index: number; kind: ClassId }>()
  const columns: Column6[] = condense(points).map((p) => ({
    day: p.day,
    values: classValues(p),
  }))
  const total = Math.max(1, ...columns.map((c) => classes.reduce((s, [k]) => s + c.values[k], 0)))
  const count = columns.length
  const frame = useWidth()
  const width = Math.max(240, frame.width)
  const height = 260
  const pad = { left: 44, right: 8, top: 8, bottom: 26 }
  const plot = height - pad.top - pad.bottom
  const slot = (width - pad.left - pad.right) / Math.max(1, count)
  const bar = count === 1 ? Math.min(120, slot * 0.4) : Math.max(10, Math.min(56, slot * 0.5))
  const left = (i: number) => pad.left + slot * i + (slot - bar) / 2
  const y = (v: number) => pad.top + plot - (v / total) * plot
  const stack = (c: Column6) => {
    let at = 0
    return classes.map(([kind]) => {
      const h = (c.values[kind] / total) * plot
      at += c.values[kind]
      return { kind, y: y(at), h }
    })
  }
  const stacks = columns.map(stack)
  const tick = dayLabel(locale, r.range)
  const n = (v: number) => v.toLocaleString(locale)
  const latest = columns.at(-1)
  const first = columns[0]
  const shown = hover ? columns[hover.index] : undefined
  const room = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(width / 70))))
  const ticks = columns.map((_, i) => i).filter((i) => i % room === 0 || i === count - 1)
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * total))
  return (
    <section className="panel rk-card rk-dist">
      <header className="panel-title">
        <h2>{t('rkDistTitle')}</h2>
        <span className="sub">
          {rangeName(t, r.range)}
          {count > 0 && count < points.length ? ' · ' + t('rkDistCondensed', { count }) : ''}
        </span>
      </header>
      {timeline.isError ? (
        <LoadProblem query={timeline} />
      ) : !timeline.data ? (
        <Loading label={t('loading')} />
      ) : !latest ? (
        <p className="sub rk-empty-list">{t('rkNoTimeline')}</p>
      ) : (
        <div className="rk-dist-chart" ref={frame.ref} onPointerLeave={() => setHover(undefined)}>
          <svg
            width="100%"
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={t('rkDistCaption', {
              classes: classes.map(([k, l]) => t(l) + ' ' + n(latest.values[k])).join(', '),
            })}
          >
            {grid.map((v) => (
              <g key={v} className="rk-scatter-grid">
                <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
                <text x={pad.left - 8} y={y(v) + 4} textAnchor="end">
                  {n(v)}
                </text>
              </g>
            ))}
            {stacks.slice(0, -1).map((parts, i) => {
              const next = stacks[i + 1]!
              const x0 = left(i) + bar
              const x1 = left(i + 1)
              const mid = (x0 + x1) / 2
              return parts.map((part, k) => {
                const to = next[k]!
                if (!part.h && !to.h) return null
                return (
                  <path
                    key={i + '-' + part.kind}
                    className={'rk-flow heat-' + heatOf(part.kind)}
                    d={`M${x0} ${part.y} C${mid} ${part.y} ${mid} ${to.y} ${x1} ${to.y} L${x1} ${to.y + to.h} C${mid} ${to.y + to.h} ${mid} ${part.y + part.h} ${x0} ${part.y + part.h} Z`}
                  />
                )
              })
            })}
            {stacks.map((parts, i) =>
              parts.map((part) =>
                part.h > 0 ? (
                  <g key={i + '-' + part.kind}>
                    <rect
                      className={
                        'rk-dist-bar heat-' +
                        heatOf(part.kind) +
                        (hover?.index === i && hover.kind === part.kind ? ' on' : '') +
                        (i === count - 1 ? '' : ' past')
                      }
                      x={left(i)}
                      y={part.y}
                      width={bar}
                      height={Math.max(1, part.h - 1)}
                      onPointerEnter={() => setHover({ index: i, kind: part.kind })}
                      onClick={
                        i === count - 1
                          ? () => pick(classes.find(([k]) => k === part.kind)![2])
                          : undefined
                      }
                    />
                    {part.h >= 16 && bar >= 26 && (
                      <text
                        className={'rk-dist-count heat-' + heatOf(part.kind)}
                        x={left(i) + bar / 2}
                        y={part.y + part.h / 2 + 4}
                        textAnchor="middle"
                      >
                        {n(columns[i]!.values[part.kind])}
                      </text>
                    )}
                  </g>
                ) : null,
              ),
            )}
            {ticks.map((i) => (
              <text
                key={i}
                className="rk-dist-day"
                x={left(i) + bar / 2}
                y={height - 8}
                textAnchor="middle"
              >
                {tick(columns[i]!.day)}
              </text>
            ))}
          </svg>
          {shown && hover && (
            <div
              className={'rk-dist-tip' + (left(hover.index) > width / 2 ? ' left' : '')}
              role="tooltip"
            >
              <b>{t('rkMeasuredOn', { date: tick(shown.day) })}</b>
              {classes.map(([kind, label]) => (
                <span key={kind} className={kind === hover.kind ? 'on' : undefined}>
                  <i className={'heat-' + heatOf(kind)} aria-hidden="true" />
                  {t(label)}
                  <b className="rk-num">{n(shown.values[kind])}</b>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="rk-dist-fields" role="group" aria-label={t('rkDistOpen')}>
        {classes.map(([kind, label, patch]) => {
          const value = latest?.values[kind] ?? 0
          const change = latest && first && count > 1 ? value - first.values[kind] : null
          const good = kind === 'notFound' || kind === 'none' ? -1 : kind === 'top100' ? 0 : 1
          return (
            <Button
              key={kind}
              variant="ghost"
              className="rk-dist-field"
              title={t('rkDistShow', { label: t(label) })}
              onClick={() => pick(patch)}
            >
              <span className="rk-label">
                <i className={'heat-' + heatOf(kind)} aria-hidden="true" />
                {t(label)}
              </span>
              <span className="rk-line">
                <b className="rk-num">{n(value)}</b>
                <Delta value={change === null ? null : good === 0 ? null : change * good} />
              </span>
            </Button>
          )
        })}
      </div>
    </section>
  )
}
const heatOf = (kind: ClassId) =>
  kind === 'top100' ? 'top50' : kind === 'none' ? 'none' : kind === 'notFound' ? 'notFound' : kind

// Search demand (sum of monthly volumes) by position class, as a ring.
const demandParts = [
  ['pos1_3', 'rkHeatTop3', 'top3'],
  ['pos4_10', 'rkHeatTop10', 'top10'],
  ['pos11_20', 'rkHeatTop20', 'top20'],
  ['pos21_100', 'rkHeatTop21', 'top50'],
  ['notFound', 'rkHeatNotFound', 'notFound'],
] as const
function Demand({ summary }: { summary: RankingSummary }) {
  const { t, locale } = usePage()
  const demand = summary.current.demand
  const n = (v: number) => v.toLocaleString(locale)
  const sum = demand ? demandParts.reduce((s, [k]) => s + demand[k], 0) : 0
  let at = 0
  const radius = 15.9155
  return (
    <section className="panel rk-card rk-demand">
      <header className="panel-title">
        <h2>{t('rkDemandTitle')}</h2>
        <span className="sub">{t('rkDemandUnit')}</span>
      </header>
      {!demand || !sum ? (
        <p className="sub rk-empty-list">{t('rkDemandNone')}</p>
      ) : (
        <>
          <div className="rk-ring">
            <svg viewBox="0 0 42 42" role="img" aria-label={t('rkDemandCaption', { total: n(sum) })}>
              <circle cx="21" cy="21" r={radius} className="rk-ring-track" />
              {demandParts.map(([key, , heat]) => {
                const share = (100 * demand[key]) / sum
                const piece = (
                  <circle
                    key={key}
                    cx="21"
                    cy="21"
                    r={radius}
                    className={'rk-ring-part heat-' + heat}
                    strokeDasharray={`${Math.max(0, share - 0.6)} ${100 - Math.max(0, share - 0.6)}`}
                    strokeDashoffset={-at}
                  />
                )
                at += share
                return share > 0 ? piece : null
              })}
            </svg>
            <span className="rk-ring-total">
              <b className="rk-num">{n(sum)}</b>
              <span className="sub">{t('rkDemandUnit')}</span>
            </span>
          </div>
          <ul className="rk-demand-list">
            {demandParts.map(([key, label, heat]) => (
              <li key={key}>
                <i className={'heat-' + heat} aria-hidden="true" />
                <span>{t(label)}</span>
                <b className="rk-num">{n(demand[key])}</b>
                <span className="sub rk-num">
                  {Math.round((100 * demand[key]) / sum).toLocaleString(locale)} %
                </span>
              </li>
            ))}
          </ul>
          {demand.unknownVolume > 0 && (
            <p className="sub rk-demand-note">{t('rkDemandUnknown', { count: demand.unknownVolume })}</p>
          )}
        </>
      )}
    </section>
  )
}

type TopMode = 'clicks' | 'near' | 'up' | 'down'
// The eight strongest keywords by clicks, close to the top 10, winners or
// losers, from the keyword list on the server.
function TopKeywords({
  r,
  open,
  all,
}: {
  r: Rankings
  open: (rows: RankingRow[], index: number) => void
  all: () => void
}) {
  const { t, locale } = usePage()
  const [mode, setMode] = useState<TopMode>('clicks')
  const base = { period: r.period, filter: r.filter, baseline: r.baseline, page: 1, pageSize: 8 }
  const query: KeywordTableQuery =
    mode === 'clicks'
      ? { ...base, position: { min: 1, max: 100 }, sort: 'traffic', desc: true }
      : mode === 'near'
        ? { ...base, position: { min: 11, max: 20 }, sort: 'volume', desc: true }
        : { ...base, status: mode, sort: 'change', desc: mode === 'up' }
  const table = useTable(r, query)
  const rows = table.data?.items ?? []
  const n = (v: number) => v.toLocaleString(locale)
  const most = Math.max(1, ...rows.map((row) => row.traffic ?? 0))
  const columns: Column<RankingRow>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (row) => (
        <Button variant="link" className="rk-phrase" onClick={() => open(rows, rows.indexOf(row))}>
          <bdi>{row.phrase}</bdi>
        </Button>
      ),
    },
    {
      id: 'position',
      title: t('rkPositionShort'),
      numeric: true,
      mobile: true,
      display: (row) =>
        row.position === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span>
            <b className="rk-num">{row.position}</b>
            <DoubtNote doubt={row.doubt} />
          </span>
        ),
    },
    {
      id: 'change',
      title: t('rkChange'),
      display: (row) => <RowChange row={row} />,
    },
    {
      id: 'volume',
      title: t('rkVolume'),
      numeric: true,
      display: (row) =>
        row.volume === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <OriginFigure field="volume" source={row.volumeSource}>
            {n(row.volume)}
          </OriginFigure>
        ),
    },
    {
      id: 'traffic',
      title: t('rkTraffic'),
      display: (row) =>
        row.traffic === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span className="rk-traffic" title={t('rkTrafficHint')}>
            <b className="rk-num">{n(Math.round(row.traffic))}</b>
            <Bar parts={[{ value: (100 * row.traffic) / most, className: 'shared' }]} />
          </span>
        ),
    },
  ]
  return (
    <section className="panel rk-card rk-top-keywords">
      <header className="panel-title rk-ov-head">
        <h2>{t('rkTopKeywords')}</h2>
        <Segments
          label={t('rkTopBy')}
          value={mode}
          change={setMode}
          options={[
            { value: 'clicks', label: t('rkTopClicks') },
            { value: 'near', label: t('rkNearTop10') },
            { value: 'up', label: t('rkWinners') },
            { value: 'down', label: t('rkLosers') },
          ]}
        />
      </header>
      {table.isError ? (
        <LoadProblem query={table} />
      ) : !table.data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="rk-ov-table">
          <DataTable
            caption={t('rkTopKeywords')}
            rows={rows}
            columns={columns}
            identify={(row) => row.id}
            empty={<p className="sub rk-empty-list">{t('rkTopNone')}</p>}
          />
        </div>
      )}
      <footer className="rk-ov-foot">
        <Button variant="link" icon="next" onClick={all}>
          {t('rkAllKeywords')}
        </Button>
      </footer>
    </section>
  )
}

type Group = RankingGroups['items'][number]
// The eight pages with the most estimated clicks.
function TopPages({ r, all }: { r: Rankings; all: () => void }) {
  const { t, locale } = usePage()
  const groups = useGroups(
    r,
    { period: r.period, filter: r.filter, baseline: r.baseline } as KeywordTableQuery,
    'page',
    { page: 1, pageSize: 10, sort: 'traffic', desc: true },
  )
  const items = groups.data?.items.slice(0, 8) ?? []
  const n = (v: number) => v.toLocaleString(locale)
  const most = Math.max(1, ...items.map((g) => g.traffic ?? 0))
  const spread = (g: Group) => {
    const d = g.distribution
    const total = Math.max(1, d.top3 + d.top10 + d.top20 + d.top100 + d.notFound + d.beyond)
    return [
      { value: (100 * d.top3) / total, className: 'heat-top3' },
      { value: (100 * d.top10) / total, className: 'heat-top10' },
      { value: (100 * d.top20) / total, className: 'heat-top20' },
      { value: (100 * d.top100) / total, className: 'heat-top50' },
      { value: (100 * (d.notFound + d.beyond)) / total, className: 'heat-notFound' },
    ]
  }
  const columns: Column<Group>[] = [
    {
      id: 'name',
      title: t('rkGroupPage'),
      mobile: true,
      display: (g) => (g.name ? <UrlLink url={g.name} /> : <span className="rk-nil">–</span>),
    },
    { id: 'keywords', title: t('rkKwShort'), numeric: true, display: (g) => n(g.keywords) },
    {
      id: 'spread',
      title: t('rkSpread'),
      display: (g) => (
        <span className="rk-spread">
          <Bar parts={spread(g)} />
        </span>
      ),
    },
    {
      id: 'traffic',
      title: t('rkTraffic'),
      mobile: true,
      display: (g) =>
        g.traffic === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span className="rk-traffic" title={t('rkTrafficHint')}>
            <b className="rk-num">{n(Math.round(g.traffic))}</b>
            <Bar parts={[{ value: (100 * g.traffic) / most, className: 'shared' }]} />
          </span>
        ),
    },
  ]
  return (
    <section className="panel rk-card rk-top-pages">
      <header className="panel-title rk-ov-head">
        <h2>{t('rkTopPages')}</h2>
      </header>
      {groups.isError ? (
        <LoadProblem query={groups} />
      ) : !groups.data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="rk-ov-table">
          <DataTable
            caption={t('rkTopPages')}
            rows={items}
            columns={columns}
            identify={(g) => g.name ?? '~'}
            empty={<p className="sub rk-empty-list">{t('rkGroupEmpty')}</p>}
          />
        </div>
      )}
      <footer className="rk-ov-foot">
        <Button variant="link" icon="next" onClick={all}>
          {t('rkAllPages')}
        </Button>
      </footer>
    </section>
  )
}

// The pixel width of a chart frame, so text in the drawing keeps its size.
function useWidth() {
  const [element, ref] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(600)
  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(element)
    return () => resize.disconnect()
  }, [element])
  return { ref, width }
}
