import type { AuditSummary, WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { RunInfo } from '@crawlfoundry/contracts/reader'
import { Badge, Button, Loading } from '@crawlfoundry/ui'
import { useMemo } from 'react'
import { RequestError } from './api.ts'
import { formatDay, range } from './analytics-labels.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { dayCoverage } from './reports-period.ts'
import { useSearchWorkExpired } from './search-work.tsx'
import { previousAccount, searchSnapshot } from './source-measurement.ts'
import { useSourceWindow } from './window-report.tsx'
import { comparableClicks } from './content-data.ts'
import { searchIndex } from './content-signals.ts'

export function verifyRun(run: RunInfo, auditId: string, site: WorkspaceOverview) {
  const { summary } = run
  if (
    summary.workspaceId !== site.workspaceId ||
    summary.domain !== site.domain ||
    summary.auditId !== auditId
  )
    throw new RequestError('not_found')
  if (run.details === 'expired' || !run.expiresAt || run.expiresAt <= Date.now())
    throw new RequestError('detail_expired')
  return run.expiresAt
}

// Only the page finder, landing page reconciliation and comparisons need the full audit.
// The API bounds a run to 100 pages and returns at most 20 projections at a time.
export function useObservedPages(summary: AuditSummary | null) {
  const { client, site, t } = usePage()
  const query = useSiteQuery(
    ['content-pages', summary?.auditId],
    async (signal) => {
      if (!summary || summary.workspaceId !== site.workspaceId || summary.domain !== site.domain)
        throw new RequestError('not_found')
      const { auditId, pagesChecked } = summary
      const pages = new Map<string, PageInsight>()
      let expiresAt = Infinity
      for (let i = 1; i <= Math.ceil(pagesChecked / 20); i++) {
        const part = await client.insights(auditId, { part: 'inventory', page: String(i) }, signal)
        if (
          part.workspaceId !== site.workspaceId ||
          part.auditId !== auditId ||
          part.part !== 'inventory' ||
          part.total !== pagesChecked
        )
          throw new RequestError('not_found')
        expiresAt = Math.min(part.expiresAt, expiresAt)
        for (const page of part.rows) pages.set(page.urlId, page)
      }
      if (pages.size !== pagesChecked) throw new RequestError('proxy')
      return { pages: [...pages.values()], expiresAt }
    },
    !!summary,
  )
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  if (!summary) return { status: null }
  if (expired) return { status: <LoadProblem error={new RequestError('detail_expired')} /> }
  if (query.isError)
    return {
      status: (
        <LoadProblem
          error={query.error}
          retry={() => {
            query.refetch().catch(() => undefined)
          }}
        />
      ),
    }
  if (!query.data) return { status: <Loading label={t('loading')} /> }
  return { pages: query.data.pages }
}

// A null audit is the Google-only inventory. Undefined means that we cannot
// yet establish the selected audit (or its permission to use this source).
export function useSearchData(summary: AuditSummary | null | undefined) {
  const { client, site, path } = usePage()
  const enabled =
    summary !== undefined && summary?.source !== 'sample' && !!site.modules?.includes('googleSearch')
  const query = useSiteQuery(
    ['source', 'googleSearch'],
    async (signal) => {
      const state = await client.source('googleSearch', signal)
      if (state.workspaceId !== site.workspaceId || state.feature !== 'googleSearch')
        throw new RequestError('proxy')
      return state
    },
    enabled,
  )
  const state = enabled && query.isSuccess ? query.data : undefined
  const source = state?.source
  const native = searchSnapshot(state, site.workspaceId)
  const window = useSourceWindow(
    'googleSearch',
    native ? source : undefined,
    path === '/content' && state?.canRefresh === true,
  )
  const report = window.report?.kind === 'search' ? window.report : null
  const historical = !!summary && site.latest?.auditId !== summary.auditId
  const expired = useSearchWorkExpired(source?.fetchedAt)
  const stale = expired || window.stale || !!source?.failure || !!site.indicators?.search?.stale
  const { values, landings } = useMemo(
    () => searchIndex(report, site.domain, stale || historical, site.origin),
    [report, site.domain, stale, historical, site.origin],
  )
  return {
    query,
    enabled,
    report,
    saved: window.saved,
    loading: window.loading,
    controls: window.controls,
    alternate: window.alternate,
    compare: !!report && !stale && !historical && comparableClicks(report),
    historical,
    stale,
    values,
    landings,
    property: source?.target,
    fetchedAt: window.alternate && !window.local ? window.fetchedAt : source?.fetchedAt,
    previous: previousAccount(source) || !!source?.restored,
  }
}

export type SearchData = ReturnType<typeof useSearchData>

export function Sources({ summary, data }: { summary: AuditSummary | null; data: SearchData }) {
  const { t, site, openSite, locale } = usePage()
  const { report, query, enabled, stale, fetchedAt } = data
  const period = report && measuredWindow(report.current)
  return (
    <footer className="ct-sources">
      {summary && (
        <div className="feature-row">
          <Badge>{t(`${summary.source}Source`)}</Badge>
          <span>{displayDate(summary.checkedAt, locale)}</span>
          {summary.coverage === 'partial' && <Badge tone="amber">{t('partial')}</Badge>}
          <Button variant="link" onClick={() => openSite(site, '/audit', { report: summary.auditId })}>
            {t('goAudit')}
          </Button>
          {site.latest?.auditId !== summary.auditId && (
            <Button variant="link" onClick={() => openSite(site, '/content')}>
              {t('ctLatest')}
            </Button>
          )}
        </div>
      )}
      {enabled &&
        (query.isError ? (
          <LoadProblem
            error={query.error}
            retry={() => {
              query.refetch().catch(() => undefined)
            }}
          />
        ) : (
          <div className="feature-row">
            {query.isPending ? (
              t('loading')
            ) : report && period ? (
              <>
                <details className="ct-source-info">
                  <summary>
                    <span>
                      {t('msSearch')} · {range(t, locale, period)}
                    </span>
                    {(report.partial || report.current.availableFrom) && <Badge>{t('partial')}</Badge>}
                  </summary>
                  <span>
                    {t('ctSearchDates', {
                      from: formatDay(period.from, locale),
                      to: formatDay(period.to, locale),
                    })}{' '}
                    <bdi>{data.property}</bdi> · {t('doPacific')}{' '}
                    {fetchedAt && t('ctFetched', { date: displayDate(fetchedAt, locale) })}
                  </span>
                  <span>
                    {t('ctDailyCoverage', dayCoverage(report.current.period, report))}{' '}
                    {report.partial && t('ctPartial')}{' '}
                    {data.compare && report.previous
                      ? t('msPrevious') + ' · ' + range(t, locale, report.previous.period)
                      : t(report.previous ? 'msNoComparison' : 'msNoPrior')}
                  </span>
                </details>
                {report.current.availableFrom && (
                  <span>{t('gpAvailableFrom', { date: formatDay(period.from, locale) })}</span>
                )}
                {stale && <span>{t('ctStale')}</span>}
                {data.historical && <span>{t('ctHistorical')}</span>}
              </>
            ) : data.alternate ? null : (
              t(data.previous ? 'gcAwaitingReport' : 'ctNoClicks')
            )}
            <Button variant="link" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
              {t(report ? 'msOpenSource' : 'msSearch')}
            </Button>
          </div>
        ))}
      {enabled && data.controls}
    </footer>
  )
}
