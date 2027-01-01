import { metricUsd, supplierAmount } from './supplier-money.ts'
import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import {
  profileBodies,
  readFigures,
  readGaps,
  type GapReport,
  type SavedGap,
} from '@crawlfoundry/contracts/competitor-figures'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type {
  AnalysisModule,
  CompetitorAnalysis,
  HostStanding,
} from '@crawlfoundry/contracts/competitors'
import type { RankingFilter } from '@crawlfoundry/contracts/rankings'
import { RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import { competitorPoolApi } from './competitor-pool-api.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { periodOf, previousOf, type Range } from './period-range.ts'
import { periodStep } from './period.ts'
import { rankingsApi } from './rankings-api.ts'
import type { Rankings } from './rankings-data.ts'

export * from '@crawlfoundry/contracts/competitor-figures'

// The competitor analysis (W4): one period for every figure, the own website
// first, then the confirmed pool in the order hosts joined.

const ranges = { '7': '7d', '30': '1m', '90': '3m', '180': '6m', '365': '12m', '480': '16m' } as const
export function rangeOf(zeit: Search['zeit']): Range {
  return ranges[periodStep(zeit) ?? '30']
}

// The rankings selection of the page: tracked keywords of one device.
export function useAnalysisScope(market: Market): Rankings {
  const { data, site, generation, search } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  const api = useMemo(() => rankingsApi(session, site), [session, workspaceId, accessRevision])
  const range = rangeOf(search.zeit)
  const today = new Date().toISOString().slice(0, 10)
  const period = useMemo(() => periodOf(range), [range, today])
  const previous = useMemo(() => previousOf(period), [period])
  const { device, location } = market
  const filter: RankingFilter = {
    device,
    tracked: true,
    market: market.market,
    language: market.language,
    ...(location !== null && { location }),
  }
  return {
    api,
    scope: ['rankings', generation, workspaceId, accessRevision] as const,
    range,
    period,
    previous,
    device,
    filter,
    baseline: 'start',
    against: 'none',
  }
}

export function usePoolApi() {
  const { data, site } = usePage()
  const session = data.identity.session
  return useMemo(
    () => competitorPoolApi(session, site),
    [session, site.workspaceId, site.accessRevision],
  )
}

const read = { retry: false } as const
export function useAnalysis(r: Rankings) {
  const api = usePoolApi()
  return useQuery({
    queryKey: [...r.scope, 'competitor-analysis', r.period, r.filter],
    queryFn: ({ signal }) => api.analysis({ period: r.period, filter: r.filter }, signal),
    ...read,
  })
}

export function useDuel(r: Rankings, a: string, b: string) {
  const api = usePoolApi()
  return useQuery({
    queryKey: [...r.scope, 'competitor-duel', r.period, r.filter, a, b],
    queryFn: ({ signal }) => api.duel({ period: r.period, filter: r.filter, a, b }, signal),
    ...read,
  })
}

// One colour and one shape per side. The own website keeps the strongest colour.
export const shapes = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'plus',
  'ring',
  'cross',
  'star',
  'hexagon',
  'bar',
  'chevron',
] as const
export type Shape = (typeof shapes)[number]
export type Side = {
  host: string
  label: string | null
  own: boolean
  // 0 for the own website, then 1 … 10 in pool order.
  index: number
  color: string
  // Class that sets --c to the colour, for CSS that cannot take an attribute.
  tone: string
  shape: Shape
}
export function sideOf(host: Pick<HostStanding, 'host' | 'label' | 'own'>, index: number): Side {
  return {
    host: host.host,
    label: host.label,
    own: host.own,
    index,
    color: host.own ? 'var(--viz-self)' : `var(--viz-domain-${index})`,
    tone: 'ca-c' + index,
    shape: shapes[index] ?? 'circle',
  }
}
export function sidesOf(data: CompetitorAnalysis | undefined): Side[] {
  return (data?.hosts ?? []).map((host, i) => sideOf(host, i))
}
// Round steps through the values for an axis that names each of them. least: the finest step
// its labels can show.
export function roundTicks(values: number[], least: number) {
  if (!values.length) return [0, least]
  const [low, high] = [Math.min(...values), Math.max(...values)]
  for (let power = least; ; power *= 10)
    for (const step of [power, power * 2, power * 5]) {
      const from = Math.floor(low / step)
      const to = Math.max(from + 1, Math.ceil(high / step))
      if (to - from <= 5) return Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step)
    }
}

// The shorter name of a host for dense cards: without the public suffix and never longer than a
// card is wide. Where it stands alone, its title says the whole one.
const longestHost = 24
export function shortHost(host: string) {
  const parts = host.split('.')
  const name = parts.length > 1 ? parts.slice(0, -1).join('.') : host
  return name.length > longestHost ? name.slice(0, longestHost - 1) + '…' : name
}

export function marketWindow(period: { from: string }) {
  return { from: period.from, to: new Date().toISOString().slice(0, 10) }
}
export function useFigures(
  domains: string[],
  market: Market,
  period: { from: string },
  enabled = true,
  own?: string,
  watch: Line[] = [],
) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const { to } = marketWindow(period)
  const groups = ['keywords', 'backlinks'] as const
  const jobs = domains.flatMap((domain) => groups.map((group) => ({ domain, group })))
  const results = useQueries({
    queries: jobs.map(({ domain, group }) => ({
      queryKey: [
        'competitor-figures',
        generation,
        site.workspaceId,
        site.accessRevision,
        domain,
        market,
        group,
        to,
      ],
      enabled: enabled && !!site.modules?.includes(group),
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const ids = watch.flatMap((l) => (l.domain === domain && l.orderId ? [l.orderId] : []))
        const answer = await api.modules({ domains: [domain], group, market, watch: ids }, signal)
        if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return { bodies: profileBodies(answer.documents, domain, market), failures: answer.failures }
      },
    })),
  })
  const figures = new Map(
    domains.map((domain) => [
      domain,
      readFigures(
        jobs.flatMap((job, i) => (job.domain === domain ? (results[i]?.data?.bodies ?? []) : [])),
        domain === own,
      ),
    ]),
  )
  return {
    figures,
    failures: results.flatMap((r) => r.data?.failures ?? []),
    problem: results.find((r) => r.isError),
    loading: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    refetch: () => Promise.all(results.filter((r) => r.isEnabled).map((r) => r.refetch())),
  }
}

// One market module to buy. A link gap also names the rival whose links the domain lacks.
export type Line = {
  orderId?: string
  domain: string
  module: AnalysisModule
  rival?: string | undefined
}
export type Gap = { domain: string; rival: string; module: 'gap' | 'linkGap' }

// Binding maximum per module, previewed without an offer.
export function usePrices(
  domains: string[],
  gaps: Gap[],
  refresh: Line[],
  market: Market,
  period: { from: string },
  enabled = true,
) {
  const api = usePoolApi()
  const { site, generation } = usePage()
  const { from, to } = marketWindow(period)
  return useQuery({
    queryKey: [
      'competitor-prices',
      generation,
      site.workspaceId,
      site.accessRevision,
      domains,
      gaps,
      refresh,
      market,
      from,
      to,
    ],
    queryFn: async ({ signal }) => {
      const prices = await api.prices({ domains, gaps, refresh, market, from, to }, signal)
      if (prices.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return prices
    },
    enabled: enabled && domains.length > 0 && site.canStart,
    // Never present a different market's preview while its replacement is loading.
    retry: false,
  })
}
export function priceOf(
  prices:
    | {
        items: {
          domain: string
          module: AnalysisModule
          rival?: string | undefined
          maximumCents: number
        }[]
      }
    | undefined,
  lines: Line[],
) {
  let sum = 0
  for (const line of lines) {
    const item = prices?.items.find(
      (p) => p.domain === line.domain && p.module === line.module && p.rival === line.rival,
    )
    if (!item) return undefined
    sum += item.maximumCents
  }
  return sum
}

export function useGaps<T extends 'gap' | 'linkGap'>(
  type: T,
  rivals: string[],
  domain: string | undefined,
  market: Market,
  period: { from: string },
  enabled = true,
) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const { from, to } = marketWindow(period)
  const query = useQuery({
    queryKey: [
      'competitor-gaps',
      type,
      generation,
      site.workspaceId,
      site.accessRevision,
      domain,
      market,
      from,
      to,
    ],
    enabled: enabled && !!domain && !!site.modules?.includes(type === 'gap' ? 'keywords' : 'backlinks'),
    retry: false,
    queryFn: async ({ signal }) => {
      if (!domain) return new Map<string, SavedGap<GapReport<T>>>()
      const answer = await api.modules(
        {
          competitionGaps: true,
          domains: [domain],
          group: type === 'gap' ? 'keywords' : 'backlinks',
          market,
        },
        signal,
      )
      if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return readGaps(profileBodies(answer.documents, domain, market), type)
    },
  })
  const gaps = new Map(query.data)
  for (const host of gaps.keys()) if (!rivals.includes(host)) gaps.delete(host)
  return { gaps, query }
}

// Numbers in the language of the interface.
export function formats(locale: string, eurPerUsd: string | null) {
  const int = (v: number | null | undefined) => (v == null ? '–' : Math.round(v).toLocaleString(locale))
  const dec = (v: number | null | undefined, digits = 1) =>
    v == null
      ? '–'
      : v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  // From ten thousand in thousands with the unit of the language, as "27,2 Tsd.".
  const thousand = locale.startsWith('de') ? '\u00a0Tsd.' : 'k'
  const short = (v: number, options: Intl.NumberFormatOptions = {}) => {
    if (Math.abs(v) < 1e4)
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0, ...options }).format(v)
    const huge = Math.abs(v) >= 1e6
    const parts = new Intl.NumberFormat(locale, {
      ...options,
      maximumFractionDigits: 1,
      minimumFractionDigits: 0,
    }).formatToParts(huge ? v / 1e6 : v / 1e3)
    const last = parts.findLastIndex((p) => p.type === 'integer' || p.type === 'fraction')
    const unit = huge ? (locale.startsWith('de') ? '\u00a0Mio.' : 'M') : thousand
    return parts.map((p, i) => p.value + (i === last ? unit : '')).join('')
  }
  const big = (v: number | null | undefined) => (v == null ? '–' : short(v))
  const money = (usd: number | null | undefined) =>
    usd == null ? '–' : supplierAmount(metricUsd(usd), locale.startsWith('de') ? 'de' : 'en', eurPerUsd)
  const pct = (v: number | null | undefined) => (v == null ? '–' : dec(v) + ' %')
  const signed = (v: number, digits = 0) =>
    (v > 0 ? '+' : v < 0 ? '−' : '') + (digits ? dec(Math.abs(v), digits) : int(Math.abs(v)))
  return { int, dec, big, money, pct, signed, eurPerUsd, currency: eurPerUsd === null ? 'USD' : 'EUR' }
}
