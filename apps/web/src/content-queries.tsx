import { useState, type ReactNode } from 'react'
import type { SearchValue } from '@crawlfoundry/contracts/analytics'
import type { Opportunity, PageScore } from '@crawlfoundry/contracts/agent/content'
import { queryShare, type QueryMatch } from '@crawlfoundry/contracts/content-signals'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { Button, DataTable, Icon, Loading, Panel, urlPath } from '@crawlfoundry/ui'
import { searchMetrics, searchSummary } from './analytics-data.ts'
import { metrics, range } from './analytics-labels.ts'
import { errorLabel } from './api.ts'
import { useOpportunities } from './content-api.ts'
import { inText } from './content-evidence.tsx'
import {
  BackToList,
  bandOf,
  ClicksDelta,
  Missing,
  missingText,
  PositionDelta,
  useFigures,
  useReveal,
} from './content-parts.tsx'
import { PageRankings } from './content-rankings.tsx'
import type { SearchData } from './content-source.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { searchValue } from './search-performance-data.ts'
import { CreateSearchWork } from './search-work.tsx'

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

// Another page of the website found for the same query, with the way to its own view.
function OtherPage({ path }: { path: string }) {
  const { t, site, openSite } = usePage()
  const query = useOpportunities({ scope: 'all', path, limit: 1 })
  const row = query.data?.items.find(({ url }) => url && urlPath(url) === path)
  const pageId = row?.pageId
  return (
    <>
      {pageId ? (
        <Button
          variant="link"
          onClick={() => openSite(site, '/content', { url: pageId, ansicht: 'leistung' })}
        >
          <bdi>{path}</bdi>
        </Button>
      ) : (
        <b>
          <bdi>{path}</bdi>
        </b>
      )}
      <small>
        {query.isError
          ? t(errorLabel(query.error))
          : pageId
            ? (row.title ?? '')
            : t(query.isSuccess ? 'coOutsideAudit' : 'loading')}
        {row?.score != null && (
          <>
            {' '}
            <span className={'c-' + bandOf(row.score)}>{row.score}</span>
          </>
        )}
      </small>
    </>
  )
}

// One query beside the list: which page Google shows how often, and what to do about it.
function QueryDetail({
  path,
  match,
  data,
  close,
}: {
  path: string
  match: QueryMatch
  data: SearchData
  close: () => void
}) {
  const { t, locale, site, openSite, setFilterText } = usePage()
  const { number } = useFigures()
  const [shown, show] = useState(4)
  const frame = useReveal(match.query.name)
  const { report, compare } = data
  if (!report) return null
  const { query, others } = match
  const share = queryShare(report, match, compare)
  const paths = [path, ...others]
  const phrase = site.modules?.includes('keywords') ? Phrase.safeParse(query.name).data : undefined
  const portion = (part: number, total: number) =>
    (part / total).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })
  return (
    <section ref={frame} className="cx-card" aria-label={t('coChosenQuery')}>
      <div className="cx-top">
        <BackToList back={close} />
        <div>
          <b>
            <bdi>{t('coQuoted', { phrase: query.name })}</bdi>
          </b>
          <small>{range(t, locale, measuredWindow(report.current))}</small>
        </div>
        <Button
          variant="ghost"
          className="icon-only cx-wide"
          icon="close"
          title={t('coCloseDetail')}
          aria-label={t('coCloseDetail')}
          onClick={close}
        />
      </div>
      {share && others.length > 0 && (
        <p className="cx-say">
          <b>
            {share.current.leader === null
              ? t('coSharedLead')
              : t('coLeads', { page: share.current.leader })}
          </b>{' '}
          {share.previous && share.changed
            ? share.previous.leader === null
              ? t('coLeadNew')
              : t('coLeadBefore', { page: share.previous.leader })
            : compare && !share.previous
              ? t('coLeadUnknown')
              : ''}
        </p>
      )}
      <ul className="cx-shares">
        {paths.slice(0, shown).map((name) => {
          const row = match.pairs.get(name)
          if (!row) return null
          const mine = name === path
          return (
            <li key={name} className={mine ? 'me' : undefined}>
              <div>
                {mine ? (
                  <>
                    <b>
                      <bdi>{name}</bdi>
                    </b>
                    <small>{t('coThisPage')}</small>
                  </>
                ) : (
                  <OtherPage path={name} />
                )}
              </div>
              <span className="v">
                {share && others.length > 0 && (
                  <b title={t('coShareText')}>{portion(row.impressions, share.current.total)}</b>
                )}
              </span>
              <div className="line">
                <small>
                  {t('coShareLine', {
                    impressions: number(row.impressions),
                    clicks: number(row.clicks),
                    position: row.position === null ? '–' : number(row.position, 1),
                  })}
                </small>
                {share?.previous && row.previous && (
                  <small>
                    {t('coShareBefore', {
                      share: portion(row.previous.impressions, share.previous.total),
                    })}
                  </small>
                )}
              </div>
              {compare && (
                <CreateSearchWork report={report} row={row} group="queryPage" saved={data.saved} />
              )}
            </li>
          )
        })}
      </ul>
      {shown < paths.length && (
        <Button variant="link" onClick={() => show(shown + 10)}>
          {t('coMorePages', { count: paths.length - shown })}
        </Button>
      )}
      <div className="cx-foot">
        {others.length > 0 && <span className="sub">{t('coShareHint')}</span>}
        {phrase && (
          <Button
            icon="search"
            onClick={() => {
              setFilterText(phrase, '/keywords')
              openSite(site, '/keywords')
            }}
          >
            {t('coResearch')}
          </Button>
        )}
      </div>
    </section>
  )
}

// Why there is no table yet, in one sentence.
function Waiting({ data }: { data: SearchData }) {
  const { t } = usePage()
  if (data.query.isError) return <LoadProblem query={data.query} />
  if (data.enabled && (data.query.isPending || data.loading)) return <Loading label={t('loading')} />
  return (
    <div className="cx-calm">
      <b>{t('coNoQueries')}</b>
      <p>
        {t(
          !data.enabled
            ? data.unread
            : data.alternate
              ? 'ctPeriodMissing'
              : data.previous
                ? 'gcAwaitingReport'
                : data.unread,
        )}
      </p>
    </div>
  )
}

export function PageQueries({
  score,
  row,
  data,
}: {
  score: PageScore
  row: Opportunity | undefined
  data: SearchData
}) {
  const { t, site, openSite, setFilterText } = usePage()
  const { number } = useFigures()
  const [active, choose] = useState<string>()
  const path = urlPath(score.url)
  const reading = data.values(path)
  const { matches } = reading
  const { report, compare } = data
  const topics = score.parts.find(({ part }) => part === 'topics')
  const written = matches.map(({ query }) => ({ query, found: inText(query.name, score) }))
  const known = written.filter(({ found }) => found !== null)
  const open = known.filter(({ found }) => !found?.there)
  const selected = matches.find(({ query }) => query.name === active)
  const why = missingText(t, topics?.reason)
  const kpi = (label: string, value: ReactNode, tip?: string) => (
    <div>
      <span className="cl" title={tip}>
        {label}
      </span>
      <span className="kv">
        <strong>{value}</strong>
      </span>
    </div>
  )
  const cut = report?.unavailable?.includes('queryPage')
    ? t('gpUnavailable', { groups: t('msQueryPage') })
    : report?.limited?.includes('queryPage')
      ? t('gpLimited')
      : t('ctQueryLimit')
  return (
    <>
      {data.controls}
      <section className="panel cx-kpi" aria-label={t('coFigures')}>
        {kpi(t('coQueries'), report ? number(matches.length) : <Missing why={t(data.unread)} />)}
        {kpi(
          t('coAnswered'),
          known.length ? (
            <>
              {number(known.length - open.length)}{' '}
              <span className="sub">{t('coOf', { count: number(known.length) })}</span>
            </>
          ) : (
            <Missing why={why} />
          ),
          t('coAnsweredTip'),
        )}
        {kpi(
          t('coUnanswered'),
          known.length ? (
            number(open.reduce((sum, { query }) => sum + query.impressions, 0))
          ) : (
            <Missing why={why} />
          ),
          t('coUnansweredTip'),
        )}
        {kpi(
          t('coWithOther'),
          report ? (
            number(matches.filter(({ others }) => others.length).length)
          ) : (
            <Missing why={t(data.unread)} />
          ),
          t('coWithOtherTip'),
        )}
      </section>
      <Panel
        title={t('coQueries')}
        tools={
          <div className="actions">
            {compare && (
              <CreateSearchWork
                key={report?.current.period.from}
                report={report}
                row={reading.row}
                group="page"
                saved={data.saved}
              />
            )}
            {site.modules?.includes('keywords') && (
              <Button
                icon="search"
                title={t('coResearch')}
                aria-label={t('coResearch')}
                onClick={() => {
                  // The strongest query of the page is the natural first search.
                  setFilterText(matches[0]?.query.name ?? row?.keyword ?? '', '/keywords')
                  openSite(site, '/keywords')
                }}
              >
                <span className="cx-label">{t('coResearch')}</span>
              </Button>
            )}
          </div>
        }
      >
        {!report ? (
          <Waiting data={data} />
        ) : (
          <div className={'cx-split cx-queries' + (selected ? ' open' : '')}>
            <div className="cx-table">
              <DataTable
                rows={matches}
                identify={({ query }) => query.name}
                caption={t('msQueryPage')}
                marked={({ query }) => query.name === active}
                pick={({ query }) => choose(query.name === active ? undefined : query.name)}
                empty={
                  <div className="cx-calm">
                    <b>{t('coNoQueries')}</b>
                    <p>{t(report.queryPages ? 'ctNoQueries' : 'gpMissingPairs')}</p>
                  </div>
                }
                columns={[
                  {
                    id: 'query',
                    title: t('coQuery'),
                    mobile: true,
                    sort: ({ query }) => query.name,
                    display: ({ query, others }) => (
                      <div className="cx-name">
                        <b>
                          <bdi>{query.name}</bdi>
                        </b>
                        {others.length > 0 && (
                          <small className="c-warn">
                            {t('coAlso', { page: others[0] ?? '', count: others.length })}
                          </small>
                        )}
                      </div>
                    ),
                  },
                  {
                    id: 'there',
                    title: t('coInText'),
                    mobile: true,
                    sort: ({ query }) => Number(inText(query.name, score)?.there ?? -1),
                    display: ({ query }) => {
                      const found = inText(query.name, score)
                      if (!found) return <Missing why={topics?.evidence ? t('coCutList') : why} />
                      const text = found.there
                        ? t('coThere')
                        : t('coLacks', { words: found.words.join(', ') })
                      return (
                        <span className={found.there ? 'c-good' : 'c-bad'} title={text}>
                          <Icon name={found.there ? 'done' : 'close'} />
                          <span className="sr">{text}</span>
                        </span>
                      )
                    },
                  },
                  {
                    id: 'clicks',
                    title: t('coClicks'),
                    numeric: true,
                    mobile: true,
                    sort: ({ query }) => query.clicks,
                    display: ({ query }) => (
                      <span className="pair">
                        {compare && <ClicksDelta now={query.clicks} before={query.previous?.clicks} />}
                        <b>{number(query.clicks)}</b>
                      </span>
                    ),
                  },
                  {
                    id: 'impressions',
                    title: t('coImpressions'),
                    numeric: true,
                    sort: ({ query }) => query.impressions,
                    display: ({ query }) => number(query.impressions),
                  },
                  {
                    id: 'position',
                    title: t('coPosition'),
                    numeric: true,
                    mobile: true,
                    sort: ({ query }) => query.position ?? 999,
                    display: ({ query }) =>
                      query.position === null ? (
                        <Missing why={t('coNoMeasured')} />
                      ) : (
                        <span className="pair">
                          {compare && (
                            <PositionDelta
                              now={query.position}
                              before={query.previous?.position ?? null}
                            />
                          )}
                          <b>{number(query.position, 1)}</b>
                        </span>
                      ),
                  },
                ]}
              />
              {matches.length > 0 && <p className="cx-say cx-below">{cut}</p>}
            </div>
            {selected && (
              <aside>
                <QueryDetail
                  key={selected.query.name}
                  {...{ path, data }}
                  match={selected}
                  close={() => choose(undefined)}
                />
              </aside>
            )}
          </div>
        )}
      </Panel>
      {site.latest && site.latest.source !== 'sample' && site.modules?.includes('keywords') && (
        <PageRankings auditId={score.auditId} pageId={score.pageId} url={score.url} />
      )}
    </>
  )
}
