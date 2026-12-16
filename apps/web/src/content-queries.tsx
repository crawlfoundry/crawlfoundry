import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { SearchValue } from '@crawlfoundry/contracts/analytics'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { Button, DataTable, Dialog, Panel } from '@crawlfoundry/ui'
import { useState } from 'react'
import { searchMetrics, searchSummary } from './analytics-data.ts'
import { metrics, range } from './analytics-labels.ts'
import { queryShare } from './content-query-share.ts'
import type { QueryMatch } from './content-signals.ts'
import { useObservedPages, type SearchData } from './content-source.tsx'
import { usePage } from './context.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { searchValue } from './search-performance-detail.tsx'
import { CreateSearchWork } from './search-work.tsx'

export type QueryContext = {
  page: PageInsight | { path: string; address: string | undefined }
  summary: AuditSummary | null
  data: SearchData
}

export function Measurements({
  row,
  previous: prior,
}: {
  row: SearchValue | null | undefined
  previous: SearchValue | null | undefined
}) {
  const { t, locale } = usePage()
  if (!row) return <p className="feature-pad">{t(row === null ? 'ctAmbiguous' : 'ctMissingPage')}</p>
  const current = searchSummary([row])
  const previous = prior && searchSummary([prior])
  return (
    <div className="ct-stats">
      {searchMetrics.map((metric) => (
        <div key={metric}>
          {t(metrics[metric])}
          <strong>{searchValue(metric, current[metric], locale)}</strong>
          {previous && (
            <>
              <Difference metric={metric} now={current[metric]} previous={previous[metric]} />
              <div className="sub">
                {t('msPrevious')} · {searchValue(metric, previous[metric], locale)}
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  )
}

function CompareQuery({
  page,
  summary,
  data,
  match,
  close,
}: QueryContext & { match: QueryMatch; close: () => void }) {
  const { t, site, openSite, locale } = usePage()
  const directory = useObservedPages(summary)
  const [shown, show] = useState(5)
  const { report } = data
  if (!report) return null
  const { compare } = data
  const paths = [page.path, ...match.others]
  const share = queryShare(report, match, compare)
  const portion = (n: number, total: number) =>
    n.toLocaleString(locale) +
    ' / ' +
    total.toLocaleString(locale) +
    ' · ' +
    (n / total).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  return (
    <Dialog dismissible title={t('ctCompare')} close={close} closeLabel={t('close')}>
      <div className="ct-compare-query stack">
        <div>
          <strong>
            <bdi>{match.query.name}</bdi>
          </strong>
          <p className="sub">
            {t('msSearch')} · {range(t, locale, measuredWindow(report.current))}
          </p>
          {compare && report.previous && (
            <p className="sub">
              {t('msPrevious')} · {range(t, locale, report.previous.period)}
            </p>
          )}
        </div>
        {share && (
          <div className="stack compact">
            <p className="sub">{t('ctShareBasis')}</p>
            <strong>
              {t('ctMostImpressions')} · <bdi>{share.current.leader ?? t('ctSharedLead')}</bdi>
            </strong>
            {share.previous ? (
              <>
                <p className="sub">
                  {t('msPrevious')} · <bdi>{share.previous.leader ?? t('ctSharedLead')}</bdi>
                </p>
                {share.changed && <p>{t('ctChangedLead')}</p>}
              </>
            ) : (
              compare && <p className="sub">{t('ctUnpaired')}</p>
            )}
          </div>
        )}
        {directory.status}
        {paths.slice(0, shown).map((path) => {
          const current = page.path === path
          const evidence =
            current && 'urlId' in page ? page : directory.pages?.find((row) => row.path === path)
          const query = match.pairs.get(path)
          if (!query) return null
          return (
            <article key={path} className="stack compact">
              <div>
                {summary && evidence && !current ? (
                  <Button
                    variant="link"
                    onClick={() =>
                      openSite(site, '/content', {
                        report: summary.auditId,
                        url: evidence.urlId,
                        ansicht: 'leistung',
                      })
                    }
                  >
                    <bdi>{path}</bdi>
                  </Button>
                ) : (
                  <strong>
                    <bdi>{path}</bdi>
                  </strong>
                )}
                {directory.pages && !evidence && <span className="sub"> · {t('ctOutsideAudit')}</span>}
                {evidence?.facts?.title && <p>{evidence.facts.title}</p>}
                {evidence?.facts?.description && <p className="sub">{evidence.facts.description}</p>}
              </div>
              {share && (
                <div>
                  {t('ctImpressionShare')} ·{' '}
                  <strong>{portion(query.impressions, share.current.total)}</strong>
                  {share.previous && query.previous && (
                    <p className="sub">
                      {t('msPrevious')} · {portion(query.previous.impressions, share.previous.total)}
                    </p>
                  )}
                </div>
              )}
              <Measurements row={query} previous={compare ? query.previous : null} />
              {compare && (
                <CreateSearchWork report={report} row={query} group="queryPage" saved={data.saved} />
              )}
            </article>
          )
        })}
        {shown < paths.length && (
          <Button onClick={() => show(shown + 10)}>
            {t('more')} · {paths.length - shown}
          </Button>
        )}
        <p className="sub">{t('ctCheckPurpose')}</p>
      </div>
    </Dialog>
  )
}

export function Queries({ page, summary, data }: QueryContext) {
  const { t, locale, site, setFilterText, openSite } = usePage()
  const [shown, show] = useState(10)
  const { matches } = data.values(page.path)
  const { compare } = data
  const unavailable = data.report?.unavailable?.includes('queryPage')
    ? t('gpUnavailable', { groups: t('msQueryPage') })
    : null
  const [active, select] = useState<string>()
  const selected = matches.find((item) => item.query.name === active)
  return (
    <Panel title={t('msQuery') + ' · ' + matches.length} className="ct-queries">
      <DataTable
        rows={matches.slice(0, shown)}
        identify={(item) => item.query.name}
        caption={t('msQueryPage')}
        empty={
          <p className="feature-pad">
            {unavailable ?? t(data.report?.queryPages ? 'ctNoQueries' : 'gpMissingPairs')}
          </p>
        }
        columns={[
          {
            id: 'query',
            title: t('msQueryOne'),
            mobile: true,
            display: ({ query, others }) => {
              const phrase =
                (!summary || site.latest?.auditId === summary.auditId) &&
                site.modules?.includes('keywords')
                  ? Phrase.safeParse(query.name).data
                  : undefined
              return (
                <div className="ct-name">
                  {phrase ? (
                    <Button
                      variant="link"
                      aria-label={t('gpResearch') + ' · ' + phrase}
                      onClick={() => {
                        setFilterText(phrase, '/keywords')
                        openSite(
                          site,
                          '/keywords',
                          summary && 'urlId' in page
                            ? {
                                report: summary.auditId,
                                url: page.urlId,
                                kwSource: 'landing',
                              }
                            : {},
                        )
                      }}
                    >
                      <bdi>{query.name}</bdi>
                    </Button>
                  ) : (
                    <bdi>{query.name}</bdi>
                  )}
                  <span className="sub ct-compact">
                    {t('msImpressions')} · {query.impressions.toLocaleString(locale)}
                    <br />
                    {t('msCtr')} · {searchValue('ctr', searchSummary([query]).ctr, locale)}
                    <br />
                    {t('msPosition')} · {searchValue('position', query.position, locale)}
                  </span>
                  {!!others.length && (
                    <>
                      <span className="sub">
                        {t('ctAlso')}{' '}
                        <bdi>
                          {others.slice(0, 2).join(' · ')}
                          {others.length > 2 && ' +' + (others.length - 2)}
                        </bdi>
                      </span>
                      <Button
                        variant="link"
                        aria-label={t('ctCompare') + ' · ' + query.name}
                        onClick={() => select(query.name)}
                      >
                        {t('ctCompare')}
                      </Button>
                    </>
                  )}
                  {compare && (
                    <CreateSearchWork
                      report={data.report}
                      row={query}
                      group="queryPage"
                      saved={data.saved}
                    />
                  )}
                </div>
              )
            },
          },
          {
            id: 'clicks',
            title: t('msClicks'),
            numeric: true,
            mobile: true,
            display: ({ query }) => (
              <div>
                {query.clicks.toLocaleString(locale)}
                {compare && query.previous && (
                  <div className="sub">
                    {t('msPrevious')} · {query.previous.clicks.toLocaleString(locale)}
                  </div>
                )}
              </div>
            ),
          },
          {
            id: 'impressions',
            title: t('msImpressions'),
            numeric: true,
            display: ({ query }) => query.impressions.toLocaleString(locale),
          },
          {
            id: 'ctr',
            title: t('msCtr'),
            numeric: true,
            display: ({ query }) => searchValue('ctr', searchSummary([query]).ctr, locale),
          },
          {
            id: 'position',
            title: t('msPosition'),
            numeric: true,
            display: ({ query }) => (
              <>
                {searchValue('position', query.position, locale)}
                {compare && query.previous?.position != null && (
                  <div className="sub">
                    {t('before')} · {searchValue('position', query.previous.position, locale)}
                  </div>
                )}
              </>
            ),
          },
        ]}
      />
      {matches.length > 0 && (
        <footer className="ct-empty">
          <span>
            {unavailable ??
              t(data.report?.limited?.includes('queryPage') ? 'gpLimited' : 'ctQueryLimit')}
          </span>
          {shown < matches.length && <Button onClick={() => show(shown + 20)}>{t('more')}</Button>}
        </footer>
      )}
      {selected && (
        <CompareQuery
          page={page}
          summary={summary}
          data={data}
          match={selected}
          close={() => select(undefined)}
        />
      )}
    </Panel>
  )
}
