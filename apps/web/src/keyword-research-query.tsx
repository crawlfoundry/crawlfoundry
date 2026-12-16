import { useSourceWindow } from './window-report.tsx'
import { periodStart } from './period.ts'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { UrlId } from '@crawlfoundry/contracts/access'
import { useExpired } from './evidence.tsx'
import { candidateQueries } from './keyword-page-data.ts'
import { comparableClicks } from './content-data.ts'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { usePage, type Page } from './context.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useLibrary } from './keyword-library-query.ts'
import { libraryDefaults } from './keyword-library-data.ts'
import { matchesComparison } from './domains-data.ts'
import { previousAccount, searchSnapshot } from './source-measurement.ts'
import { savedIdeas, type Idea } from './keyword-research-data.ts'
import {
  compareIdeas,
  queryIdeas,
  relatedIdeas,
  type Selection,
} from './keyword-research-opportunities.ts'

export type Query = { selection: Selection; rivals: string[] }

async function matches({ site, client }: Page, phrase: string, scope: Selection, signal: AbortSignal) {
  const { market, language, device, size } = scope
  const page = (page: number) =>
    client.library(
      { order: 'volume', desc: true, market, language, device, page, ...(phrase && { text: phrase }) },
      signal,
    )
  const first = await page(1)
  const rows: KeywordRow[] = []
  const seen = new Set<string>()
  const max = Math.min(first.total, size)
  for (let n = 1; n === 1 || rows.length < max; n++) {
    signal.throwIfAborted()
    const result = n === 1 ? first : await page(n)
    if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    if (
      result.revision !== first.revision ||
      result.page !== n ||
      result.total !== first.total ||
      (!result.items.length && rows.length < max)
    )
      throw new RequestError('conflict')
    for (const item of result.items) {
      if (
        seen.has(item.id) ||
        item.market !== market ||
        item.language !== language ||
        item.device !== device ||
        !normalize(item.phrase).includes(normalize(phrase))
      )
        throw new RequestError('conflict')
      seen.add(item.id)
      rows.push(item)
    }
  }
  return { rows: savedIdeas(rows), total: first.total }
}

function useLandingPage({ site, client, search }: Page, enabled: boolean) {
  const summary = site.latest
  const url = UrlId.safeParse(search.url).data
  const audit =
    summary &&
    summary.source !== 'sample' &&
    summary.workspaceId === site.workspaceId &&
    summary.domain === site.domain &&
    summary.auditId === search.report
      ? summary.auditId
      : undefined
  const active = enabled && !!url && !!audit
  const query = useSiteQuery(
    ['research-page', audit, url],
    async (signal) => {
      if (!audit || !url) throw new RequestError('not_found')
      const result = await client.insights(audit, { part: 'page', focus: url }, signal)
      if (
        result.workspaceId !== site.workspaceId ||
        result.auditId !== audit ||
        result.part !== 'page' ||
        result.page.urlId !== url
      )
        throw new RequestError('not_found')
      return { path: result.page.path, expiresAt: result.expiresAt }
    },
    active,
  )
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  return {
    path: active && !expired && !query.isError ? query.data?.path : undefined,
    pending: active && query.isPending,
    unavailable: enabled && search.url !== undefined && (!active || expired || query.isError),
  }
}

export function useResearchSnapshot() {
  const { site, client } = usePage()
  const allowed = site.modules?.includes('googleSearch') === true
  const google = useSiteQuery(
    ['source', 'googleSearch'],
    async (signal) => {
      const state = await client.source('googleSearch', signal)
      if (state.workspaceId !== site.workspaceId || state.feature !== 'googleSearch')
        throw new RequestError('forbidden')
      return state
    },
    allowed,
  )
  const source = allowed && !google.isError ? google.data : undefined
  const native = searchSnapshot(source, site.workspaceId)
  const { report, controls: periodTools } = useSourceWindow(
    'googleSearch',
    native ? source?.source : undefined,
    source?.canRefresh === true,
  )
  const snapshot = report?.kind === 'search' ? report : undefined
  return { allowed, google, snapshot, periodTools, stale: !!snapshot && !!google.data?.source?.failure }
}

export function useResearch(phrase: string, { selection, rivals }: Query) {
  const page = usePage()
  const { site, client, t } = page
  const { market, language, device, related, size, compare } = selection
  const library = useSiteQuery(['research', phrase, market, language, device, size], (signal) =>
    matches(page, phrase, selection, signal),
  )
  // An empty filtered market is not an empty website. Do not silently substitute a sample.
  const checkOther = !phrase && library.data?.total === 0 && !library.isError
  const all = useLibrary(libraryDefaults, checkOther)
  const { allowed, google, snapshot, stale, periodTools } = useResearchSnapshot()
  const landing = useLandingPage(page, !!snapshot && !!phrase)
  const since = periodStart(page.search.zeit ?? '30') || undefined
  const input = { market, language, device, location: null, domains: rivals, page: 1, since }
  const comparing = compare && rivals.length > 0 && site.modules?.includes('competition') === true
  const comparison = useSiteQuery(
    ['comparison', input],
    async (signal) => {
      const data = await client.compare(input, signal)
      if (!matchesComparison(data, site, rivals, since)) throw new RequestError('proxy')
      return data
    },
    comparing,
  )
  const report = comparing && !comparison.isError ? comparison.data : undefined
  const needle = normalize(phrase)
  const include = (row: Idea) => !needle || related || normalize(row.phrase) === needle
  const saved = (!library.isError && library.data?.rows) || []
  const keywords = compareIdeas(saved.filter(include), report, selection)
  const raw = queryIdeas(snapshot, phrase, saved, site.domain, t, site.origin)
  const queries = raw.filter(include).slice(0, size)
  const associated = related ? relatedIdeas(snapshot, phrase, site.domain, site.origin) : []
  const targetPath = landing.path
  const pageRows: Idea[] =
    snapshot && targetPath
      ? candidateQueries(snapshot, site, targetPath, false)
          .filter((row) =>
            related ? normalize(row.name).includes(needle) : normalize(row.name) === needle,
          )
          .map((query, index) => ({
            source: 'landing',
            id: 'p' + index,
            phrase: query.name,
            topic: targetPath,
            pages: 1,
            query: comparableClicks(snapshot) ? query : { ...query, previous: null },
          }))
      : []
  const loading =
    landing.pending ||
    (!library.data && library.isPending) ||
    (allowed && !google.data && google.isPending) ||
    (checkOther && all.isPending) ||
    (comparing && comparison.isPending)
  const error =
    library.isError ||
    (allowed && google.isError) ||
    (checkOther && all.isError) ||
    (comparing && comparison.isError)
  const previous = allowed && !google.isError && previousAccount(google.data?.source)
  const problems =
    error || previous || landing.unavailable ? (
      <>
        {landing.unavailable && <p role="status">{t('krPageMismatch')}</p>}
        {previous && (
          <p role="status" className="sub">
            {t('gcAwaitingReport')}
          </p>
        )}
        {library.isError && <ResultPanel query={library}>{() => null}</ResultPanel>}
        {allowed && google.isError && <ResultPanel query={google}>{() => null}</ResultPanel>}
        {checkOther && all.isError && <ResultPanel query={all}>{() => null}</ResultPanel>}
        {comparing && comparison.isError && <ResultPanel query={comparison}>{() => null}</ResultPanel>}
      </>
    ) : null
  const example =
    !loading &&
    !error &&
    checkOther &&
    all.data?.total === 0 &&
    (!allowed || google.data?.source === null)
  return {
    keywords,
    queries,
    pageRows: pageRows.slice(0, size),
    targetPath,
    pageCount: pageRows.length,
    associated: associated.slice(0, size),
    associatedCount: associated.length,
    snapshot,
    report,
    example,
    limited: !!library.data && library.data.total > saved.length,
    loaded: saved.length,
    total: library.data?.total ?? 0,
    queryCount: raw.filter(include).length,
    periodTools,
    stale,
    allowed,
    loading,
    problems,
  }
}
