import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { previousRank } from '@crawlfoundry/contracts/content-signals'
import { Button, DataTable, Panel } from '@crawlfoundry/ui'
import { useState } from 'react'
import { RequestError } from './api.ts'
import { Change, useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { Intent, MarketInfo } from './keyword-library.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { periodStart } from './period.ts'
import { subjectSearch } from './result-pages-data.ts'

// Measured places of saved keywords that lead to this page, beside what Google reports.
export function PageRankings({
  auditId,
  pageId,
  url,
}: {
  auditId: AuditId
  pageId: UrlId
  url: string
}) {
  const { client, site, t, openSite, search } = usePage()
  const { number, day } = useFigures()
  const [shown, show] = useState(10)
  const now = Date.now()
  const start = periodStart(search.zeit ?? '30', now)
  const query = useSiteQuery(['content-rankings', auditId, pageId, start], async (signal) => {
    const data = await client.contentRankings(auditId, pageId, start, signal)
    if (
      data.workspaceId !== site.workspaceId ||
      data.auditId !== auditId ||
      data.urlId !== pageId ||
      data.items.some(
        (item) => !item.position?.url || URL.parse(item.position.url)?.href !== URL.parse(url)?.href,
      )
    )
      throw new RequestError('not_found')
    return data
  })
  const compares = !!site.modules?.includes('keywords')
  return (
    <Panel title={t('coMeasuredPlaces')}>
      <ResultPanel query={query}>
        {({ items, total }) => {
          const rows = items.filter(
            ({ position }) => position && position.observedAt >= start && position.observedAt <= now,
          )
          return (
            <>
              <DataTable
                rows={rows.slice(0, shown)}
                identify={(row) => row.id}
                caption={t('coMeasuredPlaces')}
                empty={
                  <div className="cx-calm">
                    <b>{t('coNoPlaces')}</b>
                    <p>{t('coNoPlacesText')}</p>
                  </div>
                }
                columns={[
                  {
                    id: 'query',
                    title: t('coKeyword'),
                    mobile: true,
                    sort: (row) => row.phrase,
                    display: (row) => (
                      <div className="cx-name">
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
                      </div>
                    ),
                  },
                  { id: 'intent', title: t('kwIntent'), display: (row) => <Intent row={row} /> },
                  {
                    id: 'date',
                    title: t('coMeasuredAt'),
                    sort: (row) => row.position?.observedAt ?? 0,
                    display: ({ position }) =>
                      position && (
                        <span title={t(readingLabel(position.source))}>
                          {day(new Date(position.observedAt).toISOString())}
                        </span>
                      ),
                  },
                  {
                    id: 'position',
                    title: t('coPosition'),
                    numeric: true,
                    mobile: true,
                    sort: (row) => row.position?.organic ?? 999,
                    display: (row) => {
                      const place = row.position?.organic
                      const before = previousRank(row, start)
                      const change = place != null && before !== null ? before - place : 0
                      return (
                        <span className="pair">
                          {change !== 0 && (
                            <span title={t('coPositionBefore', { position: before ?? 0 })}>
                              <Change value={change} text={number(Math.abs(change))} />
                            </span>
                          )}
                          <b>{place ?? '–'}</b>
                        </span>
                      )
                    },
                  },
                  ...(compares
                    ? [
                        {
                          id: 'compare',
                          title: t('coFirstPage'),
                          display: (row: (typeof rows)[number]) => (
                            <Button
                              variant="link"
                              aria-label={t('coCompare') + ' · ' + row.phrase}
                              onClick={() =>
                                openSite(
                                  site,
                                  '/ergebnisse',
                                  subjectSearch(
                                    {
                                      ...{ phrase: row.phrase, market: row.market },
                                      ...{ language: row.language, device: row.device },
                                      location: row.location,
                                    },
                                    'compare',
                                  ),
                                )
                              }
                            >
                              {t('coCompare')}
                            </Button>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
              {rows.length > 0 && (
                <div className="cx-foot">
                  <span className="sub">
                    {t('ctRankLimit', { count: Math.min(shown, rows.length), total: rows.length })}
                    {items.length < total && ' ' + t('ctRankSample', { count: items.length, total })}
                  </span>
                  {shown < rows.length && <Button onClick={() => show(shown + 20)}>{t('more')}</Button>}
                </div>
              )}
            </>
          )
        }}
      </ResultPanel>
    </Panel>
  )
}
