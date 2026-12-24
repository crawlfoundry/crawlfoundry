import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import {
  dashboardStart,
  type DashboardSpan,
  type PeriodSeries,
  type SearchResult,
} from '@crawlfoundry/contracts/monitoring'
import type { PeriodRequest, PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import { belongsTo, linksFor, type LinkInventory } from './backlinks-data.ts'
import type { Translate } from './messages.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { searchSnapshot } from './source-measurement.ts'

export type SearchGapRow = {
  id: string
  page: string
  clicks: number
  impressions: number
  referringDomains: 0
}

export type SearchGapSortColumn = 'page' | 'clicks' | 'impressions' | 'referringDomains'
export type SearchGapSort = { column: SearchGapSortColumn; descending: boolean }

export function normalizeGapUrl(raw: string, domain: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return
  const parsed = PublicPage.safeParse(trimmed)
  if (!parsed.success) return
  const url = new URL(parsed.data)
  const host = url.hostname.toLowerCase()
  if (!belongsTo(host, domain.toLowerCase())) return
  const path = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/'
  return host + path
}

export function referringDomainsByPage(inventories: readonly LinkInventory[], domain: string) {
  const referrers = new Map<string, Set<string>>()
  const targetDomain = domain.toLowerCase()
  for (const list of inventories) {
    if (marketDomain(list.domain.toLowerCase()) !== targetDomain) continue
    for (const row of linksFor(list, { host: list.domain, path: '' })) {
      if (row.lost) continue
      const key = normalizeGapUrl(row.to, targetDomain)
      if (!key) continue
      const domains = referrers.get(key)
      if (domains) domains.add(row.domain.toLowerCase())
      else referrers.set(key, new Set([row.domain.toLowerCase()]))
    }
  }
  return referrers
}

type AggregatedPage = {
  id: string
  page: string
  https: boolean
  bestClicks: number
  bestImpressions: number
  clicks: number
  impressions: number
}

export function searchGapRows(
  pages: readonly SearchResult[],
  inventories: readonly LinkInventory[],
  domain: string,
): SearchGapRow[] {
  const targetDomain = domain.toLowerCase()
  const referrers = referringDomainsByPage(inventories, targetDomain)
  const grouped = new Map<string, AggregatedPage>()
  for (const row of pages) {
    const key = normalizeGapUrl(row.name, targetDomain)
    if (!key) continue
    const canonical = new URL(row.name.trim()).href
    const https = canonical.startsWith('https://')
    const existing = grouped.get(key)
    if (!existing) {
      grouped.set(key, {
        id: key,
        page: canonical,
        https,
        bestClicks: row.clicks,
        bestImpressions: row.impressions,
        clicks: row.clicks,
        impressions: row.impressions,
      })
      continue
    }
    existing.clicks += row.clicks
    existing.impressions += row.impressions
    const better =
      (https && !existing.https) ||
      (https === existing.https &&
        (row.clicks > existing.bestClicks ||
          (row.clicks === existing.bestClicks &&
            (row.impressions > existing.bestImpressions ||
              (row.impressions === existing.bestImpressions && canonical < existing.page)))))
    if (better) {
      existing.page = canonical
      existing.https = https
      existing.bestClicks = row.clicks
      existing.bestImpressions = row.impressions
    }
  }
  const result: SearchGapRow[] = []
  for (const entry of grouped.values()) {
    if (entry.clicks <= 0) continue
    if ((referrers.get(entry.id)?.size ?? 0) > 0) continue
    result.push({
      id: entry.id,
      page: entry.page,
      clicks: entry.clicks,
      impressions: entry.impressions,
      referringDomains: 0,
    })
  }
  return result
}

export function sortSearchGapRows(
  rows: readonly SearchGapRow[],
  sort: SearchGapSort,
  locale: string,
): SearchGapRow[] {
  const collator = new Intl.Collator(locale, { numeric: true })
  const direction = sort.descending ? -1 : 1
  return rows.toSorted((a, b) => {
    let delta = 0
    switch (sort.column) {
      case 'page':
        delta = collator.compare(a.page, b.page)
        break
      case 'clicks':
        delta = a.clicks - b.clicks
        break
      case 'impressions':
        delta = a.impressions - b.impressions
        break
      case 'referringDomains':
        delta = a.referringDomains - b.referringDomains
        break
    }
    if (delta !== 0) return delta * direction
    return b.clicks - a.clicks || b.impressions - a.impressions || collator.compare(a.page, b.page)
  })
}

export function pickLatestMarketLinks(items: readonly DocumentInfo[], domain: string) {
  const targetDomain = domain.toLowerCase()
  const candidates = items.filter(
    (item) => item.kind === 'marketLinks' && item.snapshot?.domain.toLowerCase() === targetDomain,
  )
  const latestDate = candidates.reduce((max, item) => {
    const date = item.snapshot?.date ?? ''
    return date > max ? date : max
  }, '')
  if (!latestDate) return undefined
  const onDate = candidates.filter((item) => item.snapshot?.date === latestDate)
  return (
    onDate.find((item) => !item.snapshot?.partial && item.snapshot?.globalLinks) ??
    onDate.find((item) => !item.snapshot?.partial) ??
    onDate.find((item) => item.snapshot?.globalLinks) ??
    onDate[0]
  )
}

type SearchIndicator = NonNullable<WorkspaceOverview['indicators']>['search']

export function storedSearchPeriodRequest({
  enabled,
  state,
  workspaceId,
  span,
  indicator,
}: {
  enabled: boolean
  state: SourceState | undefined
  workspaceId: WorkspaceId
  span: DashboardSpan
  indicator: SearchIndicator
}): PeriodRequest | undefined {
  if (!enabled) return
  const native = searchSnapshot(state, workspaceId)
  if (!native) return
  const nativeMatches =
    Date.parse(native.current.period.from) === dashboardStart(Date.parse(native.current.period.to), span)
  if (nativeMatches) return
  const history = indicator?.history
  if (
    !history ||
    history.previousAccount ||
    state?.source?.fetchedAt !== indicator?.fetchedAt ||
    !history.saved.some((entry) => entry.span === span)
  )
    return
  return { feature: 'googleSearch', key: history.key, span, refresh: false }
}

function searchPagesFromSeries(series: PeriodSeries | null | undefined) {
  if (series?.kind !== 'search' || series.breakdown?.groups.page === undefined) return
  return {
    pages: series.breakdown.groups.page,
    period: measuredWindow(series.current),
  }
}

export function resolveSearchPeriod({
  enabled,
  state,
  workspaceId,
  span,
  indicator,
  periodResult,
}: {
  enabled: boolean
  state: SourceState | undefined
  workspaceId: WorkspaceId
  span: DashboardSpan
  indicator: SearchIndicator
  periodResult: PeriodResult | null | undefined
}): { status: 'missing' } | { status: 'ready'; pages: readonly SearchResult[]; period: Window } {
  if (!enabled) return { status: 'missing' }
  const native = searchSnapshot(state, workspaceId)
  if (!native) return { status: 'missing' }
  const nativeMatches =
    Date.parse(native.current.period.from) === dashboardStart(Date.parse(native.current.period.to), span)
  if (nativeMatches) {
    if (native.groups.page === undefined) return { status: 'missing' }
    return {
      status: 'ready',
      pages: native.groups.page,
      period: measuredWindow(native.current),
    }
  }
  const request = storedSearchPeriodRequest({ enabled, state, workspaceId, span, indicator })
  if (
    !request ||
    !periodResult ||
    periodResult.workspaceId !== workspaceId ||
    periodResult.feature !== 'googleSearch' ||
    periodResult.span !== span ||
    periodResult.key !== request.key
  )
    return { status: 'missing' }
  const resolved = searchPagesFromSeries(periodResult.series)
  if (!resolved) return { status: 'missing' }
  return { status: 'ready', ...resolved }
}

export function gapCsvRows(
  rows: readonly SearchGapRow[],
  period: Window | undefined,
  t: Translate,
): (string | number | null)[][] {
  return [
    [
      t('msPageOne'),
      t('msClicks'),
      t('msImpressions'),
      t('blDomains'),
      ...(period ? [t('gpFrom'), t('gpTo')] : []),
    ],
    ...rows.map((row) => [
      row.page,
      row.clicks,
      row.impressions,
      row.referringDomains,
      ...(period ? [period.from, period.to] : []),
    ]),
  ]
}
