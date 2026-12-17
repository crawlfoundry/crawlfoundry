import type { ReactNode } from 'react'
import { Button, StackChart, TimeChart, type SeriesPoint, type Tone } from '@crawlfoundry/ui'
import type {
  CompetitorTimeline,
  RankingMovers,
  RankingRow,
  RankingSummary,
  RankingTimeline,
} from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { rangeName } from './period-range.ts'
import { bandCounts, type Rankings } from './rankings-data.ts'
import type { Label } from './messages.ts'

export type Metric = 'visibility' | 'position' | 'top10' | 'spread'
type Point = RankingTimeline['points'][number]

const top10 = (p: { groups: Point['groups'] }) => p.groups.pos1 + p.groups.pos2_3 + p.groups.pos4_10
// Visibility is weighted by search volume as soon as one measured keyword has a
// known volume. Without any volume the plain share stands in, marked as such.
type Visible = { visibility: number; visibilityVolume: number | null }
export const weightedBy = (summary: RankingSummary) => summary.current.visibilityVolume !== null
const visibleOf = (weighted: boolean, p: Visible) => (weighted ? p.visibilityVolume : p.visibility)
const valueOf = (metric: Exclude<Metric, 'spread'>, p: Point, weighted: boolean) =>
  metric === 'visibility' ? visibleOf(weighted, p) : metric === 'position' ? p.averagePosition : top10(p)

// A change with direction: green when it is better, red when worse.
export function Delta({ value, digits = 0 }: { value: number | null | undefined; digits?: number }) {
  const { locale, t } = usePage()
  if (value === null || value === undefined) return <span className="rk-nil">–</span>
  const rounded = Number(value.toFixed(digits))
  if (rounded === 0) return <span className="rk-delta neutral">±0</span>
  const text = Math.abs(rounded).toLocaleString(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return (
    <span className={'rk-delta ' + (rounded > 0 ? 'up' : 'down')}>
      <span aria-hidden="true">{rounded > 0 ? '▲' : '▼'}</span>
      <span className="sr">{t(rounded > 0 ? 'rkBetter' : 'rkWorse')} </span>
      {text}
    </span>
  )
}

// Change of one row: a number, "new" or "lost".
export function RowChange({ row }: { row: RankingRow }) {
  const { t } = usePage()
  // Not measured yet: the quiet state instead of a change. A measured keyword
  // in an open order arrives as 'measuring' too, so the date decides.
  if (row.measuredAt === null)
    return (
      <span className="rk-nil rk-unmeasured">
        {t(row.measurement === 'measuring' ? 'rkMeasuring' : 'rkNeverMeasured')}
      </span>
    )
  // new: a first measurement or a return with a position. first: measured without one.
  if (row.status === 'new') return <span className="rk-state blue">{t('rkNew')}</span>
  if (row.status === 'first') return <span className="rk-nil">{t('rkFirstMeasured')}</span>
  if (row.status === 'lost') return <span className="rk-state red">{t('rkLost')}</span>
  return <Delta value={row.change} />
}

function verdict(visibility: number): { tone: Tone; label: Label } {
  if (visibility >= 40) return { tone: 'teal', label: 'rkStrong' }
  if (visibility >= 12) return { tone: 'amber', label: 'rkFair' }
  return { tone: 'red', label: 'rkWeak' }
}

const dayLabel =
  (locale: string, long = false) =>
  (day: string) =>
    new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      ...(long ? { year: '2-digit' } : {}),
      timeZone: 'UTC',
    }).format(Date.parse(day))

export function StandCard({
  r,
  summary,
  timeline,
  previous,
  metric,
  pick,
  showNear,
}: {
  r: Rankings
  summary: RankingSummary
  timeline: RankingTimeline | undefined
  previous: RankingTimeline | undefined
  metric: Metric
  pick: (metric: Metric) => void
  showNear: () => void
}) {
  const { t, locale } = usePage()
  const points = timeline?.points ?? []
  const first = points[0]
  const now = summary.current
  const before = r.compare && summary.previous.measured ? summary.previous : undefined
  const weighted = weightedBy(summary)
  const visible = visibleOf(weighted, now) ?? 0
  const vis = Math.round(visible)
  const status = verdict(visible)
  const was = before ? visibleOf(weighted, before) : first ? visibleOf(weighted, first) : null
  const deltas = {
    visibility: was === null ? null : visible - was,
    position:
      now.averagePosition === null
        ? null
        : before?.averagePosition != null
          ? before.averagePosition - now.averagePosition
          : first?.averagePosition != null
            ? first.averagePosition - now.averagePosition
            : null,
    top10: before ? now.top10 - before.top10 : first ? now.top10 - top10(first) : null,
  }
  const spread = bandCounts(now.groups)
  const n = (v: number) => v.toLocaleString(locale)
  const tile = (id: Metric, label: string, body: ReactNode) => (
    <Button
      variant="ghost"
      className="rk-tile"
      aria-pressed={metric === id}
      title={t('rkShowInChart', { metric: label })}
      onClick={() => pick(id)}
    >
      <span className="rk-label">{label}</span>
      {body}
    </Button>
  )
  const near = now.groups.pos11_20
  const tick = dayLabel(locale, r.range === '12m' || r.range === '16m')
  const chartLabel = {
    visibility: t('rkVisibility'),
    position: t('rkPosition'),
    top10: t('rkTop10'),
    spread: t('rkSpread'),
  }[metric]
  let chart: ReactNode
  if (!points.length) chart = <p className="sub rk-empty-chart">{t('rkNoTimeline')}</p>
  else if (metric === 'spread')
    chart = (
      <StackChart
        title={t('rkChartOf', { metric: chartLabel })}
        columns={points.map((p) => ({ date: p.day, values: bandCounts(p.groups) }))}
        parts={[t('rkTop3'), '4–10', '11–20', t('rkBeyond')]}
        tick={tick}
        display={n}
      />
    )
  else {
    const series: SeriesPoint[] = points.map((p) => ({
      date: p.day,
      value: valueOf(metric, p, weighted),
    }))
    const length = (Date.parse(r.period.to) - Date.parse(r.period.from)) / 86400000 + 1
    const earlier = new Map((previous?.points ?? []).map((p) => [p.day, p]))
    const shifted = (day: string) =>
      new Date(Date.parse(day) - length * 86400000).toISOString().slice(0, 10)
    chart = (
      <TimeChart
        title={t('rkChartOf', { metric: chartLabel })}
        series={{ label: chartLabel, points: series }}
        previous={
          r.compare && previous
            ? {
                label: t('rkPreviousPeriod'),
                points: points.map((p) => {
                  const old = earlier.get(shifted(p.day))
                  return { date: p.day, value: old ? valueOf(metric, old, weighted) : null }
                }),
              }
            : undefined
        }
        display={(v) =>
          metric === 'position'
            ? v.toLocaleString(locale, { maximumFractionDigits: 1 })
            : metric === 'visibility'
              ? v.toLocaleString(locale, { maximumFractionDigits: 1 })
              : n(Math.round(v))
        }
        tick={tick}
        reverse={metric === 'position'}
        floor={metric === 'position' ? 1 : 0}
        fractional={metric !== 'top10'}
        area={metric !== 'position'}
        height={150}
      />
    )
  }
  return (
    <section className="panel rk-card rk-stand">
      <header className="panel-title">
        <h2>{t('rkStand')}</h2>
        <span
          className="sub"
          title={
            weighted
              ? t('rkWeightedHint', { known: n(now.volumeKnown), measured: now.measured })
              : t('rkUnweightedHint')
          }
        >
          {rangeName(t, r.range)} · {t(weighted ? 'rkWeighted' : 'rkUnweighted')}
        </span>
      </header>
      <div className="rk-tiles" role="group" aria-label={t('rkChartMetric')}>
        {tile(
          'visibility',
          t('rkVisibility'),
          <>
            <span className="rk-line">
              <b>{n(vis)}</b>
              <span className="sub">{t('rkOf100')}</span>
              <Delta value={deltas.visibility} />
            </span>
            <span className={'rk-verdict ' + status.tone}>
              <i aria-hidden="true" />
              {t(status.label)}
            </span>
          </>,
        )}
        {tile(
          'position',
          t('rkPosition'),
          <>
            <span className="rk-line">
              <b>
                {now.averagePosition === null
                  ? '–'
                  : now.averagePosition.toLocaleString(locale, {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    })}
              </b>
              <Delta value={deltas.position} digits={1} />
            </span>
            <span className="sub">{t('rkRanked', { count: now.ranked })}</span>
          </>,
        )}
        {tile(
          'top10',
          t('rkTop10'),
          <>
            <span className="rk-line">
              <b>{n(now.top10)}</b>
              <Delta value={deltas.top10} />
            </span>
            <span className="sub">{t('rkOfKeywords', { count: summary.keywords })}</span>
          </>,
        )}
        {tile(
          'spread',
          t('rkSpread'),
          <>
            <MiniBar values={spread} />
            <span className="sub rk-num">{spread.map(n).join(' · ')}</span>
          </>,
        )}
      </div>
      <div className="rk-chart">{chart}</div>
      <footer className="rk-foot">
        <span>
          <span className={'rk-verdict ' + status.tone}>
            <i aria-hidden="true" />
            {t(status.label)}
          </span>{' '}
          · {near ? t('rkNextNear', { count: near }) : t('rkNextNone')}
        </span>
        {near > 0 && (
          <Button variant="link" onClick={showNear}>
            {t('rkShow')}
          </Button>
        )}
      </footer>
    </section>
  )
}

function MiniBar({ values }: { values: number[] }) {
  const total = values.reduce((a, b) => a + b, 0) || 1
  let x = 0
  return (
    <svg className="rk-mini" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
      {values.map((v, i) => {
        const w = (v / total) * 100
        const rect = <rect key={i} className={'tone-' + (i + 1)} x={x} width={w} height={8} />
        x += w
        return rect
      })}
    </svg>
  )
}

const moverKinds = [
  ['up', 'teal', 'rkWinners'],
  ['down', 'red', 'rkLosers'],
  ['new', 'blue', 'rkNewPlural'],
  ['lost', 'red', 'rkLostPlural'],
] as const

export function MoversCard({
  r,
  movers,
  active,
  filter,
  open,
}: {
  r: Rankings
  movers: RankingMovers | undefined
  active: string | undefined
  filter: (kind: 'up' | 'down' | 'new' | 'lost') => void
  open: (rows: RankingRow[], index: number) => void
}) {
  const { t, locale } = usePage()
  const counts = movers ? (r.baseline === 'previous' ? movers.sinceLast : movers.sinceStart) : undefined
  const lists = movers?.lists[r.baseline]
  const weight = (row: RankingRow) =>
    row.status === 'new' || row.status === 'lost' ? 30 : Math.abs(row.change ?? 0)
  const rows = moverKinds
    .flatMap(([kind]) => lists?.[kind] ?? [])
    .toSorted((a, b) => weight(b) - weight(a) || (b.volume ?? 0) - (a.volume ?? 0))
    .slice(0, 6)
  const tick = dayLabel(locale)
  return (
    <section className="panel rk-card rk-movers">
      <header className="panel-title">
        <h2>{t(r.range === '7d' ? 'rkSinceLast' : 'rkMovers')}</h2>
        <span className="sub rk-num">
          {tick(r.period.from)} → {tick(r.period.to)}
        </span>
      </header>
      <div className="rk-counts" role="group" aria-label={t('rkFilterTable')}>
        {moverKinds.map(([kind, tone, label]) => (
          <Button
            key={kind}
            variant="ghost"
            className={'rk-count ' + tone}
            aria-pressed={active === kind}
            title={t('rkFilterTable')}
            onClick={() => filter(kind)}
          >
            <b>{counts ? counts[kind].toLocaleString(locale) : '–'}</b>
            <span>{t(label)}</span>
          </Button>
        ))}
      </div>
      {rows.length ? (
        <ul className="rk-list">
          {rows.map((row, i) => (
            <li key={row.id}>
              <Button variant="ghost" onClick={() => open(rows, i)}>
                <bdi className="rk-truncate">{row.phrase}</bdi>
                <b className="rk-num">{row.position ?? '–'}</b>
                <RowChange row={row} />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub rk-empty-list">{t('rkNoMovers')}</p>
      )}
    </section>
  )
}

// Competitors on the same keywords as lines over the period. The card follows
// the chosen tile, distribution falls back to visibility.
export function CompetitorCard({
  r,
  metric,
  data,
  tools,
}: {
  r: Rankings
  metric: Metric
  data: CompetitorTimeline | undefined
  // Replaces the metric note in the head, for example a metric choice.
  tools?: ReactNode
}) {
  const { t, locale } = usePage()
  const key = metric === 'spread' ? 'visibility' : metric
  const label = { visibility: t('rkVisibility'), position: t('rkPosition'), top10: t('rkTop10') }[key]
  type Day = CompetitorTimeline['own']['points'][number]
  const pick = (p: Day) =>
    key === 'visibility' ? p.visibility : key === 'position' ? p.averagePosition : p.top10
  const hosts = data
    ? [
        { host: data.own.host, label: null as string | null, own: true, points: data.own.points },
        ...data.items.slice(0, 4).map((h) => ({ ...h, own: false })),
      ]
    : []
  const days = [...new Set(hosts.flatMap((h) => h.points.map((p) => p.day)))].toSorted()
  const lines = hosts.map((h, i) => {
    const at = new Map(h.points.map((p) => [p.day, pick(p)]))
    const values = days.map((day) => ({ date: day, value: at.get(day) ?? null }))
    const known = values.filter((v) => v.value !== null)
    const last = known.at(-1)?.value ?? null
    const start = known[0]?.value ?? null
    return {
      ...h,
      tone: h.own ? 'own' : 'other-' + i,
      values,
      last,
      change:
        last === null || start === null || known.length < 2
          ? null
          : key === 'position'
            ? start - last
            : last - start,
    }
  })
  const ranked = lines.toSorted((a, b) =>
    key === 'position' ? (a.last ?? 101) - (b.last ?? 101) : (b.last ?? -1) - (a.last ?? -1),
  )
  const shown = (v: number | null) =>
    v === null
      ? '–'
      : key === 'top10'
        ? v.toLocaleString(locale)
        : v.toLocaleString(locale, { maximumFractionDigits: 1 })
  const own = lines[0]
  return (
    <section className="panel rk-card rk-rivals">
      <header className="panel-title">
        <h2>{t('rkCompetitors')}</h2>
        {tools ?? (
          <span className="sub" title={t(data?.weighted ? 'rkRivalsWeightedHint' : 'rkUnweightedHint')}>
            {t('rkSameKeywords', { metric: label })} ·{' '}
            {t(data?.weighted ? 'rkWeighted' : 'rkUnweighted')}
          </span>
        )}
      </header>
      {own && lines.length > 1 && days.length > 0 ? (
        <>
          <div className="rk-rival-chart">
            <TimeChart
              title={t('rkRivalsOf', { metric: label })}
              series={{ label: own.host, points: own.values }}
              others={lines.slice(1).map((l) => ({ label: l.host, points: l.values }))}
              display={shown}
              tick={dayLabel(locale, r.range === '12m' || r.range === '16m')}
              reverse={key === 'position'}
              floor={key === 'position' ? 1 : 0}
              fractional={key !== 'top10'}
              height={112}
            />
          </div>
          <ul className="rk-rival-list">
            {ranked.map((line) => (
              <li key={line.host} className={line.own ? 'own' : undefined}>
                <i className={'rk-dot ' + line.tone} aria-hidden="true" />
                <bdi
                  className="rk-truncate"
                  title={line.label ? line.label + ' · ' + line.host : line.host}
                >
                  {line.host}
                </bdi>
                <b className="rk-num">{shown(line.last)}</b>
                <Delta value={line.change} digits={key === 'top10' ? 0 : 1} />
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="sub rk-empty-list">{t('rkNoCompetitors')}</p>
      )}
      {data && data.pendingDays > 0 && (
        <footer className="rk-foot sub" role="status">
          {t('rkRivalsPending', { count: data.pendingDays })}
        </footer>
      )}
    </section>
  )
}
