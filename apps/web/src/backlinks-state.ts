import {
  pageKey,
  searchPageMap,
  type BacklinkMergedQuery,
  type BacklinkPrices,
  type BacklinkQuery,
  type SearchPage,
} from '@crawlfoundry/contracts/backlinks'
import { useEffect, useMemo, useState } from 'react'
import type { DashboardSpan } from '@crawlfoundry/contracts/monitoring'
import { MarketDomain, marketDomain } from '@crawlfoundry/contracts/market-domain'
import { searchSchema, usePage, type Search } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { resolveSearchPeriod, storedSearchPeriodRequest } from './backlinks-search-gap-data.ts'
import { backlinkApi } from './backlinks-api.ts'
import { defaultStep, periodStep } from './period.ts'
import { foundDomain } from './domain-input.ts'
import { searchTarget } from './target-search.ts'
import type { Locale } from './messages.ts'

// The domain, its chosen part, period and day the backlink page reads, all from the address.
export function useBacklinkTarget() {
  const { site, search } = usePage()
  const home = marketDomain(site.domain)
  const foreign = search.blDomain
    ? MarketDomain.safeParse(search.blDomain.trim().toLowerCase())
    : undefined
  const domain = foreign?.success ? foreign.data : home
  const span = Number(periodStep(search.zeit) ?? defaultStep) as BacklinkQuery['span']
  return { domain, own: domain === home, span, at: search.blAt, part: searchTarget(search) }
}
// Backlinks count per website, so www is left out.
export function backlinkDomain(value: string) {
  const domain = foundDomain(value)
  return domain && marketDomain(domain)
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

export function useBacklinkView(target: BacklinkTarget, pages?: Map<string, SearchPage> | 'loading') {
  const api = useBacklinks()
  const { domain, span, at } = target
  const stored = pages instanceof Map
  return useSiteQuery(
    ['backlinks-view', domain, span, at ?? null, stored],
    (signal) =>
      api.view({ domain, span, ...(at && { at }), clicked: stored ? 'stored' : undefined }, signal),
    pages !== 'loading',
  )
}

// A list that is saved but may not be shown costs again, so it is fetched on purpose only.
function setApart(prices: BacklinkPrices): BacklinkPrices {
  const { packages, withheld, domain } = prices
  if (!packages || !withheld.length) return prices
  return {
    ...prices,
    packages: packages.map((pack) =>
      !pack.running &&
      pack.parts.some(
        (part) =>
          part.domain === domain &&
          !part.rival &&
          part.state !== 'fresh' &&
          withheld.some((module) => module === part.module),
      )
        ? { ...pack, state: 'withheld', selected: false }
        : pack,
    ),
  }
}

export function useBacklinkPrices(domain: string, enabled: boolean) {
  const api = useBacklinks()
  // A running fetch is read again until it ends, so its results appear by themselves.
  return useSiteQuery(
    ['backlinks-prices', domain],
    async (signal) => setApart(await api.prices(domain, signal)),
    enabled,
    ({ packages }) => !!packages?.some(({ running }) => running),
  )
}

// Earlier fetches across every checked domain and the merged own sources (entry).
export function useBacklinkChecks(enabled = true) {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-checks'], (signal) => api.checks(signal), enabled)
}
// Only the counts and days of the own sources, without their rows.
export const ownSources = {
  filter: 'all',
  sort: 'links',
  descending: true,
  text: '',
  page: 1,
  size: 10,
} as const
export function useBacklinkMerged(query: Required<BacklinkMergedQuery>, enabled = true) {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-merged', query], (signal) => api.merged(query, signal), enabled)
}

// Address of the page, one of its lists or an earlier day, keeping domain, its part and
// period. Another domain drops the part.
export function backlinkSearch(search: Search, patch: Partial<Search>): Search {
  const { blDomain, zeit, blAt, tgScope, tgPath } = search
  return { blDomain, zeit, blAt, ...(!('blDomain' in patch) && { tgScope, tgPath }), ...patch }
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

export { pageKey, type SearchPage }

// Clicks and position of the own pages from the Search Console in the period.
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
  return pages.status === 'ready' ? searchPageMap(pages.pages) : undefined
}

const backlinkText = searchSchema.shape.blText.unwrap().unwrap()

export function useLinkSearch(current: string, change: (patch: Partial<Search>) => void) {
  const [text, setText] = useState(current)
  const invalid = !backlinkText.safeParse(text).success
  useEffect(() => setText(current), [current])
  useEffect(() => {
    if (invalid || text === current) return
    const timer = window.setTimeout(() => change({ blText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  return { text, setText, invalid }
}
