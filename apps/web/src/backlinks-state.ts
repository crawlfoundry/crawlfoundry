import type {
  BacklinkMergedQuery,
  BacklinkQuery,
  BacklinkTableName,
} from '@crawlfoundry/contracts/backlinks'
import { useMemo } from 'react'
import type { DashboardSpan } from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { resolveSearchPeriod, storedSearchPeriodRequest } from './backlinks-search-gap-data.ts'
import { backlinkApi } from './backlinks-api.ts'
import { defaultStep, periodStep } from './period.ts'
import type { Locale } from './messages.ts'

// The domain, period and day the backlink page reads, all from the address.
export function useBacklinkTarget() {
  const { site, search } = usePage()
  const foreign = search.blDomain
    ? WebsiteDomain.safeParse(search.blDomain.trim().toLowerCase())
    : undefined
  const domain = foreign?.success ? foreign.data : site.domain
  const span = Number(periodStep(search.zeit) ?? defaultStep) as BacklinkQuery['span']
  return { domain, own: domain === site.domain, span, at: search.blAt }
}
export type BacklinkTarget = ReturnType<typeof useBacklinkTarget>

export function useBacklinks() {
  const { data, site } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  return useMemo(
    () => backlinkApi(session, { workspaceId, accessRevision }),
    [session, workspaceId, accessRevision],
  )
}

export function useBacklinkView(target: BacklinkTarget) {
  const api = useBacklinks()
  const { domain, span, at } = target
  return useSiteQuery(['backlinks-view', domain, span, at ?? null], (signal) =>
    api.view({ domain, span, ...(at && { at }) }, signal),
  )
}

export function useBacklinkPrices(domain: string, enabled: boolean) {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-prices', domain], (signal) => api.prices(domain, signal), enabled)
}

// Earlier fetches across every checked domain and the merged own sources (entry).
export function useBacklinkChecks() {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-checks'], (signal) => api.checks(signal))
}
export function useBacklinkMerged(query: Required<BacklinkMergedQuery>) {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-merged', query], (signal) => api.merged(query, signal))
}

// Address of the page, one of its lists or an earlier day, keeping domain and period.
export function backlinkSearch(search: Search, patch: Partial<Search>): Search {
  const { blDomain, zeit, blAt } = search
  return { blDomain, zeit, blAt, ...patch }
}
export function tableSearch(search: Search, table: BacklinkTableName, patch: Partial<Search> = {}) {
  return backlinkSearch(search, { blTable: table, ...patch })
}

export const number = (value: number, locale: Locale) => value.toLocaleString(locale)
export const percent = (part: number, whole: number, locale: Locale) =>
  whole > 0
    ? (part / whole).toLocaleString(locale, {
        style: 'percent',
        maximumFractionDigits: part / whole < 0.1 ? 1 : 0,
      })
    : '–'
export const shortDay = (day: string, locale: Locale) =>
  new Date(day + 'T00:00:00Z').toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
export const longDay = (day: string, locale: Locale) =>
  new Date(day + 'T00:00:00Z').toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
export const monthName = (day: string, locale: Locale) =>
  new Date(day + 'T00:00:00Z').toLocaleDateString(locale, { month: 'short', timeZone: 'UTC' })

// A score of 0 to 100 reads as strong, middling or weak. Authority uses the same words.
export type Tone = 'good' | 'warn' | 'bad'
export const scoreTone = (value: number): Tone => (value >= 70 ? 'good' : value >= 40 ? 'warn' : 'bad')
export const authorityTone = (value: number): Tone =>
  value >= 60 ? 'good' : value >= 30 ? 'warn' : 'bad'
export const spamTone = (value: number): Tone => (value >= 60 ? 'bad' : value >= 30 ? 'warn' : 'good')
export const toneWord = { good: 'b2Strong', warn: 'b2Middle', bad: 'b2Weak' } as const

// Address key of a page as the server builds it: host without www and path.
export function pageKey(url: string) {
  const parsed = URL.parse(url)
  if (!parsed) return undefined
  const path = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/u, '') || '/'
  return parsed.hostname.toLowerCase().replace(/^www\./u, '') + path
}

// Clicks and position of the own pages from the Search Console in the period.
export type SearchPage = { url: string; clicks: number; position: number | null }
export function useSearchPages(span: DashboardSpan, enabled: boolean) {
  const { site, client } = usePage()
  const on = enabled && site.modules?.includes('googleSearch') === true
  const state = useSiteQuery(
    ['source', 'googleSearch'],
    async (signal) => {
      const value = await client.source('googleSearch', signal)
      if (value.workspaceId !== site.workspaceId || value.feature !== 'googleSearch')
        throw new RequestError('proxy')
      return value
    },
    on,
  )
  const ready = on && state.isSuccess ? state.data : undefined
  const request = storedSearchPeriodRequest({
    enabled: on,
    state: ready,
    workspaceId: site.workspaceId,
    span: span,
    indicator: site.indicators?.search,
  })
  const period = useSiteQuery(
    ['measurement-period', request],
    async (signal) => {
      if (!request) return null
      const result = await client.sourcePeriod(request, signal)
      if (
        result.workspaceId !== site.workspaceId ||
        result.feature !== 'googleSearch' ||
        result.key !== request.key
      )
        throw new RequestError('proxy')
      return result
    },
    !!request,
  )
  if (!on || state.isError || (request && period.isError)) return undefined
  if (state.isPending || (request && period.isPending)) return 'loading' as const
  const pages = resolveSearchPeriod({
    enabled: on,
    state: ready,
    workspaceId: site.workspaceId,
    span: span,
    indicator: site.indicators?.search,
    periodResult: request ? period.data : undefined,
  })
  if (pages.status !== 'ready') return undefined
  const map = new Map<string, SearchPage>()
  for (const page of pages.pages) {
    const key = pageKey(page.name)
    if (key) map.set(key, { url: page.name, clicks: page.clicks, position: page.position })
  }
  return map
}
