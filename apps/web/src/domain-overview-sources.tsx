import type { ReactNode } from 'react'
import { Badge, Button, DataTable, Icon, Notice, Panel } from '@crawlfoundry/ui'
import { Phrase, type Market } from '@crawlfoundry/contracts/keywords'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { usePage, displayDate } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { useLatestBacklinks } from './backlinks-source.ts'
import { LinkGroups } from './domain-overview-links.tsx'
import { useSource } from './overview-sources.ts'
import { searchSnapshot } from './source-measurement.ts'
import { useSourceWindow } from './window-report.tsx'
import { Trends } from './monitor-report-trends.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { metricValue, formatDay, range } from './analytics-labels.ts'
import { useLibrary } from './keyword-library-query.ts'
import { rankingFilter } from './ranking-data.ts'
import { regionParams } from './keyword-region.ts'
import { linkProfile, searchHighlights, type LinkProfile } from './domain-overview-data.ts'
import { coverageLabel } from './audit-source.ts'

function SearchDetails({ data, links }: { data: GoogleReport; links: LinkProfile | undefined }) {
  const { t, site, openSite, setFilterText, locale } = usePage()
  const { queries, pages } = searchHighlights(data, links)
  const count = (value: number) => value.toLocaleString(locale)
  return (
    <>
      <Trends data={data} sample={false} />
      {data.partial && <span className="sub">{t('doPartial')}</span>}
      {!!queries.length && (
        <Panel title={t('doQueries')} tools={<span className="sub">{t('doByImpressions')}</span>}>
          <DataTable
            caption={t('doQueries')}
            rows={queries}
            identify={(row) => row.id}
            empty={null}
            columns={[
              {
                id: 'name',
                title: t('msQueryOne'),
                mobile: true,
                display: (row) => {
                  const phrase = site.modules?.includes('keywords')
                    ? Phrase.safeParse(row.name).data
                    : undefined
                  return (
                    <div className="cell-label">
                      {phrase ? (
                        <Button
                          variant="link"
                          onClick={() => {
                            setFilterText(phrase, '/keywords')
                            openSite(site, '/keywords')
                          }}
                        >
                          <bdi>{phrase}</bdi>
                        </Button>
                      ) : (
                        <bdi>{row.name}</bdi>
                      )}
                      <span
                        className="sub"
                        title={t(row.reason === 'lowCtr' ? 'msCtrDetail' : 'msNearDetail')}
                      >
                        {t(row.reason === 'lowCtr' ? 'doSnippet' : 'doIntent')}
                      </span>
                    </div>
                  )
                },
              },
              {
                id: 'impressions',
                title: t('msImpressions'),
                mobile: true,
                numeric: true,
                display: (row) => count(row.impressions),
              },
              { id: 'clicks', title: t('msClicks'), numeric: true, display: (row) => count(row.clicks) },
              {
                id: 'ctr',
                title: t('msCtr'),
                numeric: true,
                display: (row) => metricValue('ctr', row.ctr, locale, t),
              },
              {
                id: 'position',
                title: t('msPosition'),
                mobile: true,
                numeric: true,
                display: (row) => metricValue('position', row.position, locale, t),
              },
            ]}
          />
        </Panel>
      )}
      {!!pages.length && (
        <Panel
          title={t('doPages')}
          tools={
            links && (
              <span className="sub">
                {t('doLinksAsOf', { date: formatDay(links.date, locale) })}
                {links.partial ? ' · ' + t('blPartial') : ''}
              </span>
            )
          }
        >
          <DataTable
            caption={t('doPages')}
            rows={pages}
            identify={(row) => row.id}
            empty={null}
            columns={[
              {
                id: 'page',
                title: t('msPageOne'),
                mobile: true,
                display: (row) => <bdi>{row.name}</bdi>,
              },
              {
                id: 'clicks',
                title: t('msClicks'),
                mobile: true,
                numeric: true,
                display: (row) => count(row.clicks),
              },
              {
                id: 'impressions',
                title: t('msImpressions'),
                numeric: true,
                display: (row) => count(row.impressions),
              },
              {
                id: 'position',
                title: t('msPosition'),
                mobile: true,
                numeric: true,
                display: (row) => metricValue('position', row.position, locale, t),
              },
              ...(links
                ? [
                    {
                      id: 'links',
                      title: t('doActiveLinks'),
                      numeric: true,
                      display: (row: (typeof pages)[number]) =>
                        row.links === null ? '–' : count(row.links),
                    },
                  ]
                : []),
            ]}
          />
        </Panel>
      )}
    </>
  )
}

function SearchPerformance({ links }: { links: LinkProfile | undefined }) {
  const { site, t, locale, search, openSite } = usePage()
  const source = useSource('googleSearch')
  const state = source.isSuccess ? source.data : undefined
  const native = searchSnapshot(state, site.workspaceId)
  const status = site.indicators?.search
  const { report, controls } = useSourceWindow(
    'googleSearch',
    native ? state?.source : undefined,
    state?.canRefresh === true,
  )
  const data = report?.kind === 'search' ? report : undefined
  return (
    <section className="stack">
      <div className="feature-row split">
        <div>
          <h2>{t('doSearch')}</h2>
          {data && (
            <div className="sub">
              Google Search Console · {range(t, locale, measuredWindow(data.current))} · {t('doPacific')}
            </div>
          )}
        </div>
        <Button
          variant="link"
          onClick={() => openSite(site, '/uebersicht', { tab: 'google', zeit: search.zeit ?? '30' })}
        >
          {t('ovAllSearch')}
          <Icon name="next" />
        </Button>
      </div>
      <ResultPanel query={source}>
        {({ source }) =>
          !native ? (
            <Notice
              icon="search"
              title={t(
                !source
                  ? 'ovNoSearch'
                  : source.failure === 'empty'
                    ? 'ovFirstGoogle'
                    : source.failure
                      ? 'scFailed'
                      : 'scWaiting',
              )}
            />
          ) : (
            <>
              {controls}
              {data && (
                <>
                  {(source?.failure || status?.stale) && (
                    <div>
                      <Badge tone="neutral">{t('ovPrevious')}</Badge>
                    </div>
                  )}
                  <SearchDetails data={data} links={links} />
                </>
              )}
            </>
          )
        }
      </ResultPanel>
    </section>
  )
}

function Snapshot({
  title,
  action,
  open,
  children,
}: {
  title: string
  action: string
  open: () => void
  children: ReactNode
}) {
  return (
    <section className="panel ov-tile">
      <div className="ov-tile-heading">
        <h2>{title}</h2>
      </div>
      {children}
      <Button className="ov-link" variant="link" onClick={open}>
        {action}
        <Icon name="next" />
      </Button>
    </section>
  )
}

function Tracking({ market }: { market: Market }) {
  const { site, t, locale, search, openSite } = usePage()
  const tracking = useLibrary({
    ...rankingFilter({ zeit: search.zeit }),
    market: market.market,
    language: market.language,
    device: market.device,
  })
  // A movement opens the keyword tab of the rankings with that quick filter.
  const rankings = (rkShow?: 'up' | 'down' | 'new') =>
    openSite(site, '/rankings', {
      ...regionParams(market),
      device: market.device === 'mobile' ? 'mobile' : undefined,
      kwLocation: market.location ?? undefined,
      zeit: search.zeit ?? '30',
      ...(rkShow ? { ansicht: 'keywords', rkShow } : {}),
    })
  return (
    <Snapshot title={t('doTracking')} action={t('doManage')} open={() => rankings()}>
      <ResultPanel query={tracking}>
        {(data) =>
          !data.total ? (
            <p>{t('kwTrackEmpty')}</p>
          ) : (
            <>
              <div className="ov-stat">
                <strong>{data.total.toLocaleString(locale)}</strong>
                {t('kwTracked')}
              </div>
              <ul>
                <li>
                  <span className="ov-caption">{t('kwSerp')}</span>
                  <span>{data.withSerp.toLocaleString(locale)}</span>
                </li>
                <li>
                  <span className="ov-caption">{t('kwTopTen')}</span>
                  <span>{data.withSerp ? data.topTen.toLocaleString(locale) : '–'}</span>
                </li>
                {(
                  [
                    ['up', 'dmImproved'],
                    ['down', 'dmFell'],
                    ['new', 'dmEntered'],
                  ] as const
                ).map(([id, label]) => {
                  const count = data.summary?.[id]
                  return count ? (
                    <li key={id}>
                      <Button variant="link" onClick={() => rankings(id)}>
                        {t(label)} · {count.toLocaleString(locale)}
                      </Button>
                    </li>
                  ) : null
                })}
                <li>{t('doAllLocations')}</li>
              </ul>
            </>
          )
        }
      </ResultPanel>
    </Snapshot>
  )
}

export function DomainSources({ market }: { market: Market }) {
  const { t, site, locale, openSite, search } = usePage()
  const allowed = site.modules?.includes('backlinks') === true
  const snapshot = useLatestBacklinks(allowed)
  const current =
    allowed && snapshot.isSuccess && snapshot.data ? linkProfile(snapshot.data.body) : undefined
  const audit =
    site.latest?.workspaceId === site.workspaceId &&
    site.latest.domain === site.domain &&
    site.latest.source !== 'sample'
      ? site.latest
      : undefined
  const number = (n: number) => n.toLocaleString(locale)
  return (
    <>
      {site.modules?.includes('googleSearch') && <SearchPerformance links={current} />}
      <section className="stack compact">
        <h2>{t('doSnapshots', { domain: site.domain })}</h2>
        <div className="sub">{t('doSnapshotNote')}</div>
        <div className="do-snapshots">
          {site.modules?.includes('keywords') && <Tracking market={market} />}
          {allowed && (
            <Snapshot
              title={t('backlinks')}
              action={t('ovAllLinks')}
              open={() =>
                openSite(site, '/backlinks', {
                  entry: snapshot.data?.id,
                  url: site.domain,
                  linkScope: 'domain',
                  ...regionParams(market),
                  zeit: search.zeit ?? '30',
                })
              }
            >
              <ResultPanel query={snapshot}>
                {(data) => {
                  if (!data || !current) return <p>{t('ovNoLinks')}</p>
                  const links = current
                  const count = (value: number) => (!value && links.partial ? '–' : number(value))
                  return (
                    <>
                      <div className="ov-stat">
                        <strong>{count(links.active)}</strong>
                        {t('doActiveLinks')}
                      </div>
                      <ul>
                        <li>
                          <span className="ov-caption">{t('blDomains')}</span>
                          <span>{count(links.domains)}</span>
                        </li>
                        <li>
                          <span className="ov-caption">{t('blLost')}</span>
                          <span>{count(links.lost)}</span>
                        </li>
                        <li>
                          {formatDay(links.date, locale)}
                          {links.partial ? ' · ' + t('blPartial') : ''}
                        </li>
                      </ul>
                    </>
                  )
                }}
              </ResultPanel>
            </Snapshot>
          )}
          <Snapshot
            title={t('audit')}
            action={t('goAudit')}
            open={() => openSite(site, '/audit', { report: audit?.auditId })}
          >
            {!audit ? (
              <p>{t('ovNoAudit')}</p>
            ) : (
              <>
                <div className="ov-stat">
                  <strong>{number(audit.pagesChecked)}</strong>
                  {t('pages')}
                </div>
                <ul>
                  <li>
                    <span className="ov-caption">{t('errors')}</span>
                    <span>{number(audit.findingCount - audit.warningCount)}</span>
                  </li>
                  <li>
                    <span className="ov-caption">{t('warnings')}</span>
                    <span>{number(audit.warningCount)}</span>
                  </li>
                  <li>
                    {displayDate(audit.checkedAt, locale)}
                    {coverageLabel(audit) ? ' · ' + t(coverageLabel(audit) ?? 'partial') : ''}
                  </li>
                </ul>
              </>
            )}
          </Snapshot>
        </div>
        {current && <LinkGroups profile={current} />}
      </section>
    </>
  )
}
