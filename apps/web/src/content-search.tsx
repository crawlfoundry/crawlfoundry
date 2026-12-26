import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Button, DataTable, Panel } from '@crawlfoundry/ui'
import { useState } from 'react'
import { RequestError } from './api.ts'
import { Measurements, Queries, type QueryContext } from './content-queries.tsx'
import { CompareResults } from './content-serp.tsx'
import { formatDay, range } from './analytics-labels.ts'
import { previousRank } from '@crawlfoundry/contracts/content-signals'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { Intent, MarketInfo } from './keyword-library.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { periodStart } from './period.ts'
import { CreateSearchWork } from './search-work.tsx'

function Rankings({ page, summary }: { page: PageInsight; summary: AuditSummary }) {
  const { client, site, t, locale, openSite, search } = usePage()
  const [shown, show] = useState(10)
  const now = Date.now()
  const start = periodStart(search.zeit ?? '30', now)
  const query = useSiteQuery(['content-rankings', summary.auditId, page.urlId], async (signal) => {
    const data = await client.contentRankings(summary.auditId, page.urlId, signal)
    const expected = new URL(page.path, site.origin ?? 'https://' + site.domain)
    if (
      data.workspaceId !== site.workspaceId ||
      data.auditId !== summary.auditId ||
      data.urlId !== page.urlId ||
      data.items.some(
        (item) => !item.position?.url || URL.parse(item.position.url)?.href !== expected.href,
      )
    )
      throw new RequestError('not_found')
    return data
  })
  return (
    <Panel title={t('rankings')} className="ct-rankings">
      <ResultPanel query={query}>
        {({ items, total }) => {
          const positions = items.filter(
            ({ position }) => position && position.observedAt >= start && position.observedAt <= now,
          )
          return (
            <>
              <DataTable
                rows={positions.slice(0, shown)}
                identify={(row) => row.id}
                caption={t('rankings')}
                empty={<p className="feature-pad">{t('ctNoRankings')}</p>}
                columns={[
                  {
                    id: 'keyword',
                    title: t('keyword'),
                    mobile: true,
                    display: (row) => (
                      <div className="ct-name">
                        <Button
                          variant="link"
                          onClick={() =>
                            openSite(site, '/keyword', {
                              term: row.id,
                              origin: row.tracked ? 'tracking' : 'database',
                            })
                          }
                        >
                          {row.phrase}
                        </Button>
                        <MarketInfo row={row} />
                        <CompareResults page={page} row={row} />
                        {row.position && (
                          <span className="sub ct-compact">
                            {displayDate(row.position.observedAt, locale)} ·{' '}
                            {t(readingLabel(row.position.source))}
                            {row.metrics?.value.intent && (
                              <>
                                <br />
                                <Intent row={row} />
                              </>
                            )}
                          </span>
                        )}
                      </div>
                    ),
                  },
                  { id: 'intent', title: t('kwIntent'), display: (row) => <Intent row={row} /> },
                  {
                    id: 'position',
                    title: t('kwPosition'),
                    numeric: true,
                    mobile: true,
                    display: (row) => {
                      const previous = previousRank(row, start)
                      return (
                        <div>
                          {row.position?.organic ?? '–'}
                          {previous !== null && (
                            <div className="sub">
                              {t('before')} · {previous}
                            </div>
                          )}
                        </div>
                      )
                    },
                  },
                  {
                    id: 'date',
                    title: t('ctMeasured'),
                    display: ({ position }) =>
                      position && (
                        <div>
                          {displayDate(position.observedAt, locale)}
                          <div className="sub">{t(readingLabel(position.source))}</div>
                        </div>
                      ),
                  },
                ]}
              />
              <footer className="ct-empty">
                <span>
                  {t('msPeriod', {
                    from: formatDay(new Date(start).toISOString(), locale),
                    to: formatDay(new Date(now).toISOString(), locale),
                  })}{' '}
                  UTC ·{' '}
                  {t('ctRankLimit', {
                    count: Math.min(shown, positions.length),
                    total: positions.length,
                  })}
                  {items.length < total && ' ' + t('ctRankSample', { count: items.length, total })}
                </span>
                {shown < positions.length && (
                  <Button onClick={() => show(shown + 20)}>{t('more')}</Button>
                )}
              </footer>
            </>
          )
        }}
      </ResultPanel>
    </Panel>
  )
}

export function SearchPerformance({ page, summary, data }: QueryContext) {
  const { t, site, openSite, locale, setFilterText } = usePage()
  const { report } = data
  const reading = data.values(page.path)
  if (summary?.source === 'sample')
    return (
      <Panel>
        <p className="feature-pad">{t('ctSampleOnly')}</p>
      </Panel>
    )
  return (
    <>
      <Panel
        title={t('googleSearch')}
        tools={
          <div className="actions">
            {!data.historical &&
              ('urlId' in page || page.address) &&
              site.modules?.includes('keywords') && (
                <CompareResults page={page} suggestion={reading.matches[0]?.query.name} />
              )}
            {summary &&
              'urlId' in page &&
              site.latest?.auditId === summary.auditId &&
              site.modules?.includes('keywords') && (
                <Button
                  icon="search"
                  onClick={() => {
                    // The page's strongest Google query is the natural first search.
                    setFilterText(reading.matches[0]?.query.name ?? '', '/keywords')
                    openSite(site, '/keywords')
                  }}
                >
                  {t('krPageAction')}
                </Button>
              )}
          </div>
        }
      >
        {report ? (
          <>
            <Measurements row={reading.row} previous={reading.previous} />
            <div className="ct-empty">
              <span>{range(t, locale, measuredWindow(report.current))}</span>
              {report.previous && data.compare && reading.previous ? (
                <span>
                  {t('msPrevious')} · {range(t, locale, report.previous.period)}
                </span>
              ) : (
                <span>{t('msNoComparison')}</span>
              )}
              {data.compare && (
                <CreateSearchWork
                  key={report.current.period.from}
                  report={report}
                  row={reading.row}
                  group="page"
                  saved={data.saved}
                />
              )}
            </div>
            {report.unavailable?.includes('page') && (
              <p className="ct-empty">{t('gpUnavailable', { groups: t('msPage') })}</p>
            )}
            {report.limited?.includes('page') && <p className="ct-empty">{t('gpLimited')}</p>}
          </>
        ) : data.alternate ? (
          <p className="feature-pad">{t(data.loading ? 'loading' : 'ctPeriodMissing')}</p>
        ) : (
          <p className="feature-pad">
            {t(
              !data.enabled
                ? 'ctGoogleOff'
                : data.query.isPending
                  ? 'loading'
                  : data.query.isError
                    ? 'unavailable'
                    : data.previous
                      ? 'gcAwaitingReport'
                      : 'ctNoClicks',
            )}
          </p>
        )}
      </Panel>
      {report && (
        <Queries
          key={report.current.period.from + report.current.period.to}
          page={page}
          summary={summary}
          data={data}
        />
      )}
      {summary && 'urlId' in page && site.modules?.includes('keywords') && (
        <Rankings summary={summary} page={page} />
      )}
    </>
  )
}
