import type { ReactNode } from 'react'
import { Button, Icon } from '@crawlfoundry/ui'
import {
  Change,
  columnLabels,
  formatValue,
  periodCaption,
  PeriodMarks,
  Spark,
} from './dashboard-metrics.tsx'
import type { PeriodStatus } from './dashboard-periods.tsx'
import type { Source } from './dashboard-data.ts'
import {
  difference,
  jobFields,
  line,
  measurement,
  metric,
  type SiteRow,
  type Website,
} from './customers-data.ts'
import type { OrganizationPage } from './organization-context.ts'

export type Board = {
  page: OrganizationPage
  source: Source
  visits: boolean
  // Background loads of the chosen period, per source.
  loads?: ((source: Source) => PeriodStatus) | undefined
  // Moves a website to another client. Absent without the right to do so.
  assign?: (website: Website) => void
  // The tile of the budget and whether its table stands below. Absent without the right to see it.
  budget?: { active: boolean; tile: ReactNode } | undefined
}
// The same columns on every step: visitors, visits and the rest.
export function fields(source: Source) {
  return source === 'a' ? [0, 1, 2] : source === 'b' ? [0, 4, 1, 2, 3] : [0, 1, 2, 3]
}
export function heading(source: Source, index: number) {
  if (source === 'a') return (['cuActive', 'cuAttention', 'completed'] as const)[index] ?? 'jobs'
  return index === 4 ? 'msVisits' : (columnLabels(source)[index] ?? 'noData')
}
function Delta({ board, index, value }: { board: Board; index: number; value: number | null }) {
  if (value === null) return null
  if (index !== 3) return <Change value={value} />
  const n = Number(value.toFixed(1))
  const direction = n === 0 ? 'equal' : n > 0 ? 'up' : 'down'
  return (
    <span className={'db-delta ' + direction} title={board.page.t('dbChange')}>
      {direction !== 'equal' && <Icon name={direction} />}
      {n.toLocaleString(board.page.locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        signDisplay: 'exceptZero',
      })}
    </span>
  )
}

function number(board: Board, source: Source, index: number, value: number | null, limited = false) {
  if (source !== 'a') return formatValue(source, index, value, board.page.locale)
  if (value === null || (!value && limited)) return '–'
  return (limited ? '≥ ' : '') + value.toLocaleString(board.page.locale)
}

export function Metric({
  board,
  row,
  index,
  graph = false,
}: {
  board: Board
  row: SiteRow
  index: number
  graph?: boolean
}) {
  const { source, page } = board
  const reading = source === 'a' ? null : row[source]
  const value = metric(row, source, index)
  const before = reading?.previous?.[index] ?? null
  const change =
    index === 0
      ? (reading?.change ?? null)
      : source === 'g' && index === 1
        ? difference(value, before)
        : source === 'g' && index === 3
          ? before !== null && value !== null
            ? before - value
            : null
          : null
  const series = graph && source !== 'a' && value !== null ? line(row, source, index) : []
  return (
    <span
      className="cu-metric"
      title={reading ? periodCaption(reading, page.locale, page.t) : undefined}
    >
      <span>
        {number(board, source, index, value, row.jobs.limited)}{' '}
        {value !== null && <Delta board={board} index={index} value={change} />}
      </span>
      {series.length > 1 && <Spark values={series} />}
    </span>
  )
}

export function MetricTabs({
  board,
  rows,
  select,
}: {
  board: Board
  rows: SiteRow[]
  select: (source: Source) => void
}) {
  const {
    page: { t, locale },
    source,
    visits,
    budget,
  } = board
  const limited = rows.some((row) => row.jobs.limited)
  const jobs = jobFields.map((key) => rows.reduce((n, row) => n + row.jobs[key], 0))
  const sources = { b: measurement(rows, 'b'), g: measurement(rows, 'g') }
  const labels = { b: 'msVisitors', g: 'dbSearch', a: 'jobs' } as const
  const current = source === 'a' ? null : sources[source]
  const values = (key: Source) => (key === 'a' ? jobs : sources[key].values)
  const footnote =
    source === 'a'
      ? t(limited ? 'cuLimited' : 'cuDates')
      : current?.period
        ? [
            periodCaption({ ...current.period, fetchedAt: null }, locale, t),
            current.changes.some((v) => v !== null) ? t('dbChange') : null,
            source === 'b' && !visits && current.count > 1 ? t('dbVisitorNote') : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : t('cuNoPeriod')
  return (
    <>
      {/* The period note explains the figures on hover: no loose line between
          the figures and the list. */}
      <div
        className="cu-tabs"
        data-four={budget && ''}
        role="group"
        aria-label={t('cuMetrics')}
        title={budget?.active ? undefined : footnote}
      >
        {(['b', 'g', 'a'] as const).map((key) => {
          const info = key === 'a' ? null : sources[key]
          const indices = key === 'g' ? [0, 1, 2, 3] : key === 'a' ? [0, 2] : [0, 1]
          const count =
            info?.count ??
            rows.filter((row) => row.jobs.latest || jobFields.some((key) => row.jobs[key] > 0)).length
          const title = info?.period ? periodCaption(info.period, locale, t) : undefined
          return (
            <Button
              key={key}
              className="cu-tab"
              aria-pressed={key === source && !budget?.active}
              onClick={() => select(key)}
              title={title}
            >
              <span className="cu-tab-title">
                <strong>{t(labels[key])}</strong>
                {info && (
                  <PeriodMarks
                    period={info.period}
                    visits={key === 'b' && visits && info.count > 0}
                    status={board.loads?.(key)}
                  />
                )}
                <span className="sub">{t('dbConnected', { n: count, total: rows.length })}</span>
              </span>
              <span className="cu-values">
                {indices.map((index) => (
                  <span key={index}>
                    <span className="sub">{t(heading(key, index))}</span>
                    <strong>{number(board, key, index, values(key)[index] ?? null, limited)}</strong>
                    {info && info.changes[index] == null ? (
                      // The line of the change keeps its place, or the head grows once it arrives.
                      <span
                        className={'db-delta ' + (board.loads?.(key).loading ? 'equal' : 'none')}
                        aria-hidden="true"
                      >
                        {'\u00a0'}
                      </span>
                    ) : (
                      <Delta board={board} index={index} value={info?.changes[index] ?? null} />
                    )}
                    {key === 'a' && index === 0 && !!jobs[1] && (
                      <small className="cu-attention">
                        {t('cuAttention')} · {number(board, key, 1, jobs[1], limited)}
                      </small>
                    )}
                  </span>
                ))}
              </span>
              {info?.partial && <small className="cu-attention">{t('cuPartial')}</small>}
            </Button>
          )
        })}
        {budget?.tile}
      </div>
    </>
  )
}
