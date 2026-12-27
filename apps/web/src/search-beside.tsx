import { useState, type ReactNode } from 'react'
import { Button, CardEmpty, EmptyState, GhostChart, GhostKpis, Loading, Panel } from '@crawlfoundry/ui'
import type { BingConnection, BingReport } from '@crawlfoundry/contracts/bing'
import { nearestStep, type GoogleReport, type SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import type { Measure } from './analytics-data.ts'
import { formatDay, metrics, range } from './analytics-labels.ts'
import { bingTrouble } from './bing-guide.tsx'
import { useConnect } from './connect-visit.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { deliveredWindow, measuredWindow } from './monitor-report-data.ts'
import { Trends } from './monitor-report-trends.tsx'
import { selectedSpan } from './period.ts'
import { EngineName, engines, type Engine } from './search-beside-table.tsx'
import { SearchDimensions } from './search-dimensions.tsx'
import { GoogleTables } from './search-performance.tsx'

// Whether Bing stands next to Google here: connected, or offered to a person who may connect it.
export function useBingBeside(enabled: boolean, manages: boolean) {
  const { client } = usePage()
  const query = useSiteQuery(
    ['bing'],
    (signal) => client.bing(signal),
    enabled,
    ({ connection }) => connection?.loading === true,
  )
  const { data } = query
  const shown = data && (data.connection || (data.configured && manages)) ? data : undefined
  return { query, shown, connected: !!data?.connection }
}

function Side({
  id,
  metric,
  tools,
  children,
}: {
  id: Engine
  metric?: string | undefined
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <Panel
      className="sb-engine"
      title={<EngineName id={id} />}
      tools={tools ?? (metric && <span className="sub">{metric}</span>)}
    >
      {children}
    </Panel>
  )
}

const measures = ['clicks', 'impressions', 'ctr', 'position'] as const

type Index = NonNullable<BingReport['index']>
const looks = [
  ['pages', 'sbPages', 1],
  ['links', 'sbLinks', 1],
  ['errors', 'sbErrors', -1],
  ['blocked', 'sbBlocked', 0],
] as const
function BingIndex({ index: { now, before } }: { index: Index }) {
  const { t, locale } = usePage()
  return (
    <Panel
      className="sb-index"
      title={
        <span className="sb-name" data-viz="bing">
          {t('sbIndex')}
        </span>
      }
    >
      <dl>
        {looks.map(([key, label, better]) => {
          const value = now[key]
          const earlier = before?.[key]
          const change = value === null || earlier == null ? null : value - earlier
          const tone = !change || !better ? 'flat' : change * better > 0 ? 'up' : 'down'
          return (
            <div key={key}>
              <dt>{t(label)}</dt>
              <dd>
                <span className="figure">{value?.toLocaleString(locale) ?? '–'}</span>
                {change !== null && (
                  <span className={'monitor-delta ' + tone}>
                    {change ? (change > 0 ? '+' : '−') + Math.abs(change).toLocaleString(locale) : '±0'}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </Panel>
  )
}

export function SearchBeside({
  bing,
  manages,
  report,
  source,
  saved,
  partial,
  canRefresh,
  waiting,
  children,
}: {
  bing: BingConnection
  manages: boolean
  report: GoogleReport | undefined
  source: Connection | undefined
  saved: SavedPeriod | undefined
  // The own report of Google inside a longer window that is still loading.
  partial: boolean
  canRefresh: boolean
  // What stands in the place of the figures of Google while there are none.
  waiting: ReactNode
  children: ReactNode
}) {
  const { t, locale, client, search, site } = usePage()
  const [metric, select] = useState<Measure>('clicks')
  const connect = useConnect()
  const { run, pending, problem } = useCommand()
  const { connection } = bing
  const span = nearestStep(selectedSpan(search.zeit) ?? 30)
  const read = useSiteQuery(
    ['bing-report', connection?.fetchedAt, { span }],
    (signal) => client.bingReport({ span }, signal),
    !!connection,
  )
  const { course, index } = connection && read.data ? read.data : { course: null, index: null }
  const issue = bingTrouble(connection)
  const expired = issue === 'gsNoAccess'
  // Days cut out of a longer report have no rows of their own.
  const dailyOnly = !!report && report !== source?.snapshot && !saved && !partial
  const engine = (id: Engine) => ({ id, name: engines[id], metric, select })
  // Clicks and impressions come by day, places of Bing only by week.
  const pace = (id: Engine) =>
    t(id === 'bing' && metric === 'position' ? 'sbPerWeek' : 'msTrend', { metric: t(metrics[metric]) })
  const again = manages && bing.configured && (
    <Button onClick={() => connect('bing')}>{t('biAgain')}</Button>
  )

  function bingBody() {
    if (!connection)
      return (
        <EmptyState
          state="connect"
          backdrop={
            <>
              <GhostKpis labels={measures.map((key) => t(metrics[key]))} />
              <GhostChart label={pace('bing')} />
            </>
          }
          title={t('sbOffer')}
          note={t('sbOfferNote')}
          action={
            <Button variant={source ? 'primary' : 'plain'} icon="link" onClick={() => connect('bing')}>
              {t('biConnect')}
            </Button>
          }
        />
      )
    if (read.isError) return <LoadProblem query={read} />
    if (course) return <Trends data={course} plain engine={engine('bing')} />
    if (connection.loading || read.isPending)
      return <Loading label={t(connection.loading ? 'sbFirst' : 'loading')} />
    return (
      <CardEmpty
        shape="line"
        text={t('sbNone')}
        note={issue && t(issue)}
        action={
          expired
            ? again
            : bing.configured &&
              connection.usable && (
                <Button
                  icon={pending ? 'loading' : 'refresh'}
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => client.refreshBing(),
                      () => undefined,
                    )
                  }
                >
                  {t('csLoad')}
                </Button>
              )
        }
      />
    )
  }
  function table() {
    if (report && dailyOnly) return null
    const common = {
      canRefresh,
      source,
      saved,
      weeks: ({ from, to }: GoogleReport['current']['period']) => (
        <p className="sub ac-foot">
          {t('sbFootWeeks', { from: formatDay(from, locale), to: formatDay(to, locale) })}
        </p>
      ),
    }
    const key = [source?.id, source?.fetchedAt, saved?.at, span, partial, course?.current.period.to]
    if (report)
      return (
        <GoogleTables
          key={key.join('/')}
          {...common}
          data={report}
          beside={course && !partial ? 'both' : undefined}
        />
      )
    return (
      course && (
        <GoogleTables
          key={key.join('/')}
          {...common}
          data={{
            ...{ kind: 'search', partial: true, previous: null, groups: { query: [], page: [] } },
            current: {
              ...{ period: course.current.period, days: [] },
              values: { clicks: 0, impressions: 0, position: null },
            },
          }}
          beside="alone"
        />
      )
    )
  }

  return (
    <>
      {problem}
      <div className="sb-pair">
        <Side id="search" metric={report && pace('search')}>
          {report ? (
            <Trends key={report.current.period.from} data={report} plain engine={engine('search')} />
          ) : (
            waiting
          )}
        </Side>
        <Side
          id="bing"
          metric={course ? pace('bing') : undefined}
          tools={
            course && expired ? (
              <span className="actions">
                <span className="sb-expired">{t('sbExpired')}</span>
                {again}
              </span>
            ) : undefined
          }
        >
          {bingBody()}
        </Side>
      </div>
      {table()}
      {report && !dailyOnly && <SearchDimensions data={report} />}
      {index && <BingIndex index={index} />}
      {children}
      {(report ?? course) && (
        <p className="sub ac-foot">
          {[
            ...(report
              ? [t('sbFootGoogle', { range: range(t, locale, deliveredWindow(report.current)) })]
              : []),
            ...(course
              ? [t('sbFootBing', { range: range(t, locale, measuredWindow(course.current)) })]
              : []),
            ...(course && issue ? [t(issue, { name: 'Bing', domain: site.domain })] : []),
            ...(report && course ? [t('sbFootNever')] : []),
          ].join(' ')}
        </p>
      )}
    </>
  )
}
