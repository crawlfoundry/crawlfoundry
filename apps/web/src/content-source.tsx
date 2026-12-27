import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Loading } from '@crawlfoundry/ui'
import { useMemo } from 'react'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { useSearchWorkExpired } from './search-work.tsx'
import { previousAccount, searchSnapshot } from './source-measurement.ts'
import { useSourceWindow } from './window-report.tsx'
import { comparableClicks, searchIndex } from '@crawlfoundry/contracts/content-signals'

// Only the audit's link suggestions and the backlinks need every page of the audit.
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
      status: <LoadProblem query={query} />,
    }
  if (!query.data) return { status: <Loading label={t('loading')} /> }
  return { pages: query.data.pages }
}

// A null audit is the Google-only inventory. Undefined means that we cannot
// yet establish the selected audit (or its permission to use this source).
export function useSearchData(summary: AuditSummary | null | undefined) {
  const { client, site, path } = usePage()
  const sample = summary?.source === 'sample'
  const enabled = summary !== undefined && !sample && !!site.modules?.includes('googleSearch')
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
  const stale =
    expired || window.stale || window.savedStale || !!source?.failure || !!site.indicators?.search?.stale
  const { values, landings } = useMemo(
    () => searchIndex(report, site.domain, stale || historical, site.origin),
    [report, site.domain, stale, historical, site.origin],
  )
  return {
    query,
    enabled,
    // Why there are no queries when nothing was read.
    unread: sample ? ('coNoSample' as const) : ('coNoConnected' as const),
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
