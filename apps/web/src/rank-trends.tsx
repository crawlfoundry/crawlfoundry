import { useState } from 'react'
import { Button, Segments, Select, Table, TimeChart } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { readingLabel } from './keyword-library-data.ts'
import { dailyRankings, rankDemand, rankSeries, type RankMetric } from './rank-trends-data.ts'
import { rankingDays, type Ranking } from './ranking-data.ts'
import { Keyword, RankingList, Reading, SavedResults } from './ranking-evidence.tsx'

export function RankTrends({ rows }: { rows: Ranking[] }) {
  const { t } = usePage()
  const [open, show] = useState(false)
  const [mode, change] = useState<'rnDaily' | 'rnByRank'>('rnDaily')
  const count = rankingDays(rows).length
  if (!count) return <p className="feature-pad sub">{t('rnPeriodEmpty')}</p>
  return (
    <details className="rn-trends" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{t('rnTrends', { n: count })}</summary>
      {open && (
        <div className="stack compact">
          <div className="feature-row">
            <Segments
              label={t('rnAnalysis')}
              value={mode}
              change={change}
              options={[
                { value: 'rnDaily', label: t('rnDaily') },
                { value: 'rnByRank', label: t('rnByRank') },
              ]}
            />
          </div>
          {mode === 'rnDaily' ? <Daily rows={rows} /> : <Demand rows={rows} />}
        </div>
      )}
    </details>
  )
}

function Daily({ rows }: { rows: Ranking[] }) {
  const { t, locale } = usePage()
  const [metric, select] = useState<RankMetric>('rnVisibility')
  const metrics: RankMetric[] = ['rnVisibility', 'rnClicks', 'rnMean', 'rnTop', 'rnDemand']
  const days = dailyRankings(rows)
  const points = rankSeries(days, metric)
  const years = new Set(days.map((day) => day.date.slice(0, 4)))
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const tick = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    ...(years.size > 1 && { year: '2-digit' }),
    timeZone: 'UTC',
  })
  const display = (n: number) =>
    n.toLocaleString(locale, { maximumFractionDigits: 1 }) + (metric === 'rnVisibility' ? ' %' : '')
  return (
    <>
      <div className="feature-row">
        <Select
          label={t('rnMetric')}
          value={metric}
          change={select}
          options={metrics.map((value) => ({ value, label: t(value) }))}
        />
      </div>
      {points.some(({ value }) => value != null) ? (
        <TimeChart
          key={metric}
          title={t(metric)}
          series={{ label: t(metric), points }}
          display={display}
          date={(d) => date.format(new Date(d))}
          tick={(d) => tick.format(new Date(d))}
          reverse={metric === 'rnMean'}
          fractional={metric === 'rnMean' || metric === 'rnVisibility'}
        />
      ) : (
        <p className="sub">{t('rnNoValues')}</p>
      )}
      <p className="sub">{t('rnDailyScope')}</p>
      {(metric === 'rnClicks' || metric === 'rnDemand') && <p className="sub">{t('rnDailyVolume')}</p>}
      <details>
        <summary>{t('rnCoverage')}</summary>
        <Table caption={t('rnCoverage')}>
          <thead>
            <tr>
              <th scope="col">{t('mkDate')} (UTC)</th>
              <th scope="col">{t(metric)}</th>
              <th scope="col">{t('rnIncluded')}</th>
            </tr>
          </thead>
          <tbody>
            {days.toReversed().map((day) => {
              const { value, count } = day[metric]
              return (
                <tr key={day.date}>
                  <th scope="row">
                    <time dateTime={day.date}>{date.format(new Date(day.date))}</time>
                  </th>
                  <td>{value == null ? '–' : display(value)}</td>
                  <td>{t('rnSampleCount', { n: count, total: day.measured })}</td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </details>
    </>
  )
}

type Groups = ReturnType<typeof rankDemand>

function Demand({ rows }: { rows: Ranking[] }) {
  const { t, locale } = usePage()
  const [group, select] = useState<string>()
  const groups = rankDemand(rows)
  const active = groups.find(({ id }) => id === group)
  const largest = Math.max(1, ...groups.map(({ volume }) => volume ?? 0))
  const points = (active ? [active] : groups).flatMap(({ points }) => points)
  return (
    <>
      <p className="sub">{t('rnDemandScope')}</p>
      <div className="rn-demand">
        <div>
          <strong>{t('rnBands')}</strong>
          {groups.map(({ id, label, volume, entries, points }) => (
            <Button
              key={id}
              className="rn-band"
              variant="ghost"
              active={id === group}
              aria-pressed={id === group}
              disabled={!entries.length}
              onClick={() => select(id === group ? undefined : id)}
            >
              <span>{label}</span>
              <svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
                <rect width={((volume ?? 0) * 100) / largest} height={8} />
              </svg>
              <span>{volume?.toLocaleString(locale) ?? '–'}</span>
              <span className="sub">
                {points.length}/{entries.length}
              </span>
            </Button>
          ))}
        </div>
        <div>
          <strong>{t('rnScatter')}</strong>
          {points.length ? <Scatter points={points} /> : <p className="sub">{t('rnNoValues')}</p>}
        </div>
      </div>
      {active && (
        <div className="feature-list rn-terms">
          <RankingList key={group} rows={active.entries}>
            {(visible) =>
              visible.map(({ entry, rank, volume }) => {
                const metrics = entry.row.metrics
                return (
                  <div className="rn-term" key={entry.row.id}>
                    <Keyword entry={entry} />
                    <div>
                      <strong>
                        #{rank} · {t('kwVolume')} {volume?.toLocaleString(locale) ?? '–'}
                      </strong>
                      {metrics && (
                        <div className="sub">
                          {t('doMetricsDate', { date: displayDate(metrics.observedAt, locale) })} ·{' '}
                          {t(readingLabel(metrics.source))}
                        </div>
                      )}
                      {entry.position && <Reading point={entry.position} />}
                    </div>
                    {!entry.position?.compact && <SavedResults entry={entry} />}
                  </div>
                )
              })
            }
          </RankingList>
        </div>
      )}
    </>
  )
}

function Scatter({ points }: { points: Groups[number]['points'] }) {
  const { t, locale } = usePage()
  const largest = points.reduce((max, point) => Math.max(max, point.volume), 1)
  const last = points.reduce((max, point) => Math.max(max, point.rank), 1)
  const depth = last <= 10 ? 10 : last <= 20 ? 20 : last <= 50 ? 50 : 100
  const ticks = depth === 10 ? [1, 5, 10] : [1, 10, 20, 50, 100].filter((n) => n <= depth)
  const y = (rank: number) => 4 + ((rank - 1) * 92) / (depth - 1) + '%'
  return (
    <div className="rn-scatter">
      <svg role="img" aria-label={t('rnScatter')} width="100%" height="230">
        {ticks.map((rank) => (
          <g key={rank}>
            <text x={-6} y={y(rank)} dy=".35em" textAnchor="end">
              #{rank}
            </text>
            <line x1={0} x2="100%" y1={y(rank)} y2={y(rank)} />
          </g>
        ))}
        {points.map(({ entry, rank, volume }) => (
          <circle key={entry.row.id} cx={(volume * 100) / largest + '%'} cy={y(rank)} r={4.5}>
            <title>
              {entry.row.phrase} · #{rank} · {t('kwVolume')} {volume.toLocaleString(locale)}
            </title>
          </circle>
        ))}
      </svg>
      <div className="feature-row split sub">
        <span>0</span>
        <span>{t('kwVolume')}</span>
        <span>{largest.toLocaleString(locale)}</span>
      </div>
    </div>
  )
}
