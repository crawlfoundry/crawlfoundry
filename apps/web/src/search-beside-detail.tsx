import { useState, type ReactNode } from 'react'
import { Button, Loading, TimeChart } from '@crawlfoundry/ui'
import type { BingWeek } from '@crawlfoundry/contracts/bing'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { nearestStep, type GoogleReport } from '@crawlfoundry/contracts/monitoring'
import type { Connection, PeriodSelection } from '@crawlfoundry/contracts/sources'
import { searchMetrics, type Measure } from './analytics-data.ts'
import { formatDay, isRate, metrics, range } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { MeasurementHistory } from './measurement-history.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { selectedSpan } from './period.ts'
import { EngineName, engines, type Engine } from './search-beside-table.tsx'
import { searchValue, type DetailedSearchRow } from './search-performance-data.ts'

type Metric = (typeof searchMetrics)[number]
type Figures = { [K in Metric]: number | null }
const share = (part: number, whole: number) => (whole ? (100 * part) / whole : null)

// One search engine: its course above, its figures below. A figure chooses the course of both.
function Side({
  id,
  period,
  now,
  before,
  metric,
  select,
  children,
}: {
  id: Engine
  period: Window | null
  now: Figures | null
  before: Partial<Figures> | null | undefined
  metric: Metric
  select: (metric: Metric) => void
  children: ReactNode
}) {
  const { t, locale } = usePage()
  return (
    <section className="sb-side" data-viz={id}>
      <header>
        <h3>
          <EngineName id={id} />
        </h3>
        {period && <span className="sub">{range(t, locale, period)}</span>}
      </header>
      <div className="sb-course">{children}</div>
      <div role="group" aria-label={engines[id] + ' · ' + t('msDetails')}>
        {searchMetrics.map((key) => (
          <Button
            key={key}
            variant="row"
            className="sb-figure"
            aria-pressed={key === metric}
            onClick={() => select(key)}
          >
            <span>{t(metrics[key])}</span>
            {now && <Difference metric={key} now={now[key]} previous={before?.[key]} />}
            <b>{searchValue(key, now?.[key] ?? null, locale)}</b>
          </Button>
        ))}
      </div>
    </section>
  )
}

function BingCourse({ row, metric }: { row: DetailedSearchRow; metric: Metric }) {
  const { t, locale, client, search } = usePage()
  const span = nearestStep(selectedSpan(search.zeit) ?? 30)
  const kind = row.page ? 'page' : 'query'
  const name = row.bing?.name ?? ''
  const query = useSiteQuery(['bing-course', { kind, name, span }], (signal) =>
    client.bingCourse({ kind, name, span }, signal),
  )
  if (query.isError) return <LoadProblem query={query} />
  if (!query.data) return <Loading label={t('loading')} />
  const { weeks } = query.data
  if (!weeks.length) return <p className="sub">{t('sbNoCourse')}</p>
  const value = ({ clicks, impressions, position }: BingWeek) =>
    metric === 'ctr' ? share(clicks, impressions) : { clicks, impressions, position }[metric]
  const title = engines.bing + ' · ' + t('sbPerWeek', { metric: t(metrics[metric]) })
  return (
    <TimeChart
      key={metric}
      source="bing"
      title={title}
      series={{
        label: t('sbPerWeek', { metric: t(metrics[metric]) }),
        points: weeks.map((week) => ({ date: week.week, value: value(week) })),
      }}
      tick={(day) => formatDay(day, locale, false)}
      date={(day) => formatDay(day, locale)}
      unavailable={t('msUnavailable')}
      reverse={metric === 'position'}
      fractional={isRate(metric) || metric === 'position'}
      display={(found) => searchValue(metric, found, locale)}
    />
  )
}

export function BesideDetail({
  row,
  data,
  source,
  canRefresh,
  selection,
  period,
}: {
  row: DetailedSearchRow
  data: GoogleReport
  source: Connection | undefined
  canRefresh: boolean
  selection: PeriodSelection | undefined
  // The whole weeks of Bing.
  period: Window | null
}) {
  const { t } = usePage()
  const [metric, choose] = useState<Metric>('clicks')
  const select = (next: Measure) => {
    const found = searchMetrics.find((key) => key === next)
    if (found) choose(found)
  }
  const { bing } = row
  const named = row.impressions > 0
  const none = <p className="sub">{t('sbNoCourse')}</p>
  return (
    <div className="sb-two">
      <Side
        id="search"
        period={named ? measuredWindow(data.current) : null}
        now={named ? row : null}
        before={row.prior}
        {...{ metric, select }}
      >
        {!named ? (
          <p className="sub">{t('sbNotGoogle')}</p>
        ) : selection && source ? (
          <MeasurementHistory
            {...{ source, canRefresh, selection, none }}
            engine={{ id: 'search', name: engines.search, metric, select }}
          />
        ) : (
          none
        )}
      </Side>
      <Side
        id="bing"
        period={bing ? period : null}
        now={bing ?? null}
        before={
          bing?.before && {
            ...bing.before,
            ctr: share(bing.before.clicks, bing.before.impressions),
          }
        }
        {...{ metric, select }}
      >
        {bing ? <BingCourse row={row} metric={metric} /> : <p className="sub">{t('sbNotBing')}</p>}
      </Side>
    </div>
  )
}
