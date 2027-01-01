import type { ReactNode } from 'react'
import { Button, Loading, TimeChart } from '@crawlfoundry/ui'
import {
  byMove,
  type CompetitorTimeline,
  type RankingRow,
  type RankingSummary,
  type SerpType,
} from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { googleEvents } from './google-events.ts'
import { LoadProblem } from './evidence.tsx'
import type { Rankings, useCompetitorTimeline, useMovers } from './rankings-data.ts'
import { rangeDays } from './period-range.ts'
import { serpLabel } from './rankings-serp-types.ts'

export type Metric = 'visibility' | 'position' | 'top10' | 'spread'

// Visibility is weighted by search volume as soon as one measured keyword has a
// known volume. Without any volume the plain share stands in, marked as such.
export const weightedBy = (summary: RankingSummary) => summary.current.visibilityVolume !== null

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
  // The newest measurement is held back, so nobody knows the change yet.
  if (row.doubt && row.doubt.state !== 'shallow') return <span className="rk-nil">–</span>
  // new: a first measurement or a return with a position. first: measured without one.
  if (row.status === 'new') return <span className="rk-state blue">{t('rkNew')}</span>
  if (row.status === 'first')
    return <span className="rk-nil">{t('rkFirstMeasured', { depth: row.depth ?? 100 })}</span>
  if (row.status === 'lost') return <span className="rk-state red">{t('rkLost')}</span>
  return <Delta value={row.change} />
}

// Where the hit really stands on its result page, with everything counted above it. Four or
// more elements in between cost it clicks.
export function VisiblePlace({ row }: { row: RankingRow }) {
  const { t, locale } = usePage()
  const { position, absolute, above } = row
  if (position === null) return <span className="rk-nil">–</span>
  if (absolute == null)
    return (
      <span className="rk-nil" title={t('rkVisibleNone')}>
        –
      </span>
    )
  const counts = new Map<string, number>()
  for (const type of above ?? []) if (type !== 'organic') counts.set(type, (counts.get(type) ?? 0) + 1)
  const names = [...counts].map(([type, count]) => {
    const name = serpLabel(type as SerpType, t)
    return count > 1 ? `${count} × ${name}` : name
  })
  const low = absolute - position >= 4
  const text = [
    t('rkVisibleAt', { place: absolute }),
    names.length
      ? t('rkVisibleAbove', { names: new Intl.ListFormat(locale).format(names) })
      : above && absolute === 1 && t('rkVisibleFirst'),
    low && names.length > 0 && t('rkVisibleLow'),
  ]
  return (
    <b className={'rk-num' + (low ? ' low' : '')} title={text.filter(Boolean).join(' ')}>
      {absolute}
    </b>
  )
}

export const dayLabel = (locale: string, range?: Rankings['range']) => (day: string) =>
  new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    ...(range && rangeDays[range] >= 365 ? { year: '2-digit' } : {}),
    timeZone: 'UTC',
  }).format(Date.parse(day))

const moverKinds = [
  ['up', 'teal', 'rkWinners'],
  ['down', 'red', 'rkLosers'],
  ['new', 'blue', 'rkNewPlural'],
  ['lost', 'red', 'rkLostPlural'],
] as const

export function MoversCard({
  r,
  query,
  active,
  filter,
  open,
  limit = 6,
}: {
  r: Rankings
  query: ReturnType<typeof useMovers>
  active: string | undefined
  filter: (kind: 'up' | 'down' | 'new' | 'lost') => void
  open: (rows: RankingRow[], index: number) => void
  limit?: number
}) {
  const { t, locale } = usePage()
  const movers = query.data
  const counts = movers ? (r.baseline === 'previous' ? movers.sinceLast : movers.sinceStart) : undefined
  const lists = movers?.lists[r.baseline]
  // The first ones of every kind, so that many losses never hide what improved.
  const rows = moverKinds
    .flatMap(([kind]) => lists?.[kind].map((row, place) => ({ row, place })) ?? [])
    .toSorted((a, b) => a.place - b.place)
    .slice(0, limit)
    .map(({ row }) => row)
    .toSorted(byMove((row) => ({ ...row, places: [row.position, row.baseline?.position] })))
  const tick = dayLabel(locale, r.range)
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
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !movers ? (
        <Loading label={t('loading')} />
      ) : rows.length ? (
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
  query,
  tools,
}: {
  r: Rankings
  metric: Metric
  query: ReturnType<typeof useCompetitorTimeline>
  // Replaces the metric note in the head, for example a metric choice.
  tools?: ReactNode
}) {
  const { t, locale } = usePage()
  const data = query.data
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
    const known = h.points.filter((p) => pick(p) !== null)
    const [first, end] = [known[0], known.at(-1)]
    const last = end ? pick(end) : null
    // With more keywords in the sample the two ends would not compare the same thing.
    const start = first && first.sample === end?.sample ? pick(first) : null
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
          <span
            className="sub"
            title={data && t(data.weighted ? 'rkRivalsWeightedHint' : 'rkUnweightedHint')}
          >
            {t('rkSameKeywords', { metric: label })} ·{' '}
            {data ? t(data.weighted ? 'rkWeighted' : 'rkUnweighted') : '–'}
          </span>
        )}
      </header>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : own && lines.length > 1 && days.length > 0 ? (
        <>
          <div className="rk-rival-chart">
            <TimeChart
              title={t('rkRivalsOf', { metric: label })}
              events={googleEvents(t, days, data.googleUpdates)}
              series={{ label: own.host, points: own.values }}
              others={lines.slice(1).map((l) => ({ label: l.host, points: l.values }))}
              display={shown}
              tick={dayLabel(locale, r.range)}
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
