import { useMemo } from 'react'
import { useQueries, useQuery, keepPreviousData } from '@tanstack/react-query'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { DomainReport, DomainSegment } from '@crawlfoundry/contracts/domain-report'
import type { AnyLinkReport, LinkReport } from '@crawlfoundry/contracts/link-report'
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
import { documentKind, reportBody, type ReportBody } from './market-report-data.ts'
import { periodOf, previousOf, type Range } from './period-range.ts'
import { periodStep } from './period.ts'
import { rankingsApi } from './rankings-api.ts'
import type { Rankings } from './rankings-data.ts'

// The competitor analysis (W4): one period for every figure, the own website
// first, then the confirmed pool in the order hosts joined.

const ranges = { '7': '7d', '30': '1m', '90': '3m', '180': '6m', '365': '12m', '480': '16m' } as const
export function rangeOf(zeit: Search['zeit']): Range {
  return ranges[periodStep(zeit) ?? '30']
}

// The rankings selection of the page: tracked keywords of one device.
export function useAnalysisScope(): Rankings {
  const { data, site, generation, search } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  const api = useMemo(() => rankingsApi(session, site), [session, workspaceId, accessRevision])
  const range = rangeOf(search.zeit)
  const today = new Date().toISOString().slice(0, 10)
  const period = useMemo(() => periodOf(range), [range, today])
  const previous = useMemo(() => previousOf(period), [period])
  const device = search.kwDevice === 'mobile' ? 'mobile' : 'desktop'
  const filter: RankingFilter = { device, tracked: true }
  return {
    api,
    scope: ['rankings', generation, workspaceId, accessRevision] as const,
    range,
    period,
    previous,
    device,
    filter,
    baseline: 'start',
    compare: false,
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

const read = { retry: false, placeholderData: keepPreviousData } as const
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
// The shorter name of a host for dense cards: without the public suffix.
export function shortHost(host: string) {
  const parts = host.split('.')
  return parts.length > 1 ? parts.slice(0, -1).join('.') : host
}

// Market figures per domain: the newest saved module inside the period window.
export type Figures = {
  totals: Extract<ReportBody, { kind: 'domainReport' }> | null
  links: Extract<ReportBody, { kind: 'linkReport' }> | null
  pages: Extract<ReportBody, { kind: 'domainReport' }> | null
  // Organic competitors, read for the own website only.
  rivals: Extract<ReportBody, { kind: 'domainReport' }> | null
  // Monthly series of the market and of the link index.
  history: Extract<ReportBody, { kind: 'domainReport' }> | null
  linkHistory: Extract<ReportBody, { kind: 'linkReport' }> | null
}
export type DomainModule = 'totals' | 'linkTotals' | 'pages' | 'rivals' | 'history' | 'linkHistory'
export const reportModules = [
  'totals',
  'linkTotals',
  'pages',
  'history',
  'linkHistory',
] as const satisfies DomainModule[]
const emptyFigures = (): Figures => ({
  totals: null,
  links: null,
  pages: null,
  rivals: null,
  history: null,
  linkHistory: null,
})
export function marketWindow(period: { from: string }) {
  return { from: period.from, to: new Date().toISOString().slice(0, 10) }
}
// Newest saved module of a kind inside the window, or null.
async function newestModule(
  client: ReturnType<typeof usePage>['client'],
  workspaceId: string,
  type: AnalysisModule,
  scope: { domain: string; market: Market; from: string; to: string },
  signal: AbortSignal,
) {
  const kind = documentKind(type)
  if (kind === 'domainSnapshot') return null
  const index = await client.browse({ kind, ...scope, page: 1, reportType: type }, signal)
  if (index.workspaceId !== workspaceId) throw new RequestError('proxy')
  const newest = index.items
    .filter((item) => item.kind === kind && item.reportType === type)
    .toSorted(
      (x, y) =>
        (y.snapshot?.date ?? '').localeCompare(x.snapshot?.date ?? '') || y.updatedAt - x.updatedAt,
    )[0]
  if (!newest) return null
  const id = DocumentId.parse(newest.id)
  const doc = await client.document(kind, id, signal)
  const body = reportBody(doc, workspaceId, id, type, scope)
  if (!body) throw new RequestError('proxy')
  return body
}

export function useFigures(
  domains: string[],
  market: Market,
  period: { from: string },
  enabled = true,
  own?: string,
) {
  const { client, site, generation } = usePage()
  const { from, to } = marketWindow(period)
  const owner = {
    totals: 'keywords',
    linkTotals: 'backlinks',
    pages: 'keywords',
    rivals: 'keywords',
    history: 'keywords',
    linkHistory: 'backlinks',
  } as const
  const jobs = domains.flatMap((domain) =>
    [...reportModules, ...(domain === own ? (['rivals'] as const) : [])].map((type) => ({
      domain,
      type,
    })),
  )
  const results = useQueries({
    queries: jobs.map(({ domain, type }) => ({
      queryKey: [
        'competitor-figures',
        generation,
        site.workspaceId,
        site.accessRevision,
        domain,
        market,
        type,
        from,
        to,
      ],
      enabled: enabled && !!site.modules?.includes(owner[type]),
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        newestModule(client, site.workspaceId, type, { domain, market, from, to }, signal),
    })),
  })
  const figures = new Map<string, Figures>()
  jobs.forEach(({ domain, type }, i) => {
    const entry = figures.get(domain) ?? emptyFigures()
    const body = results[i]?.data ?? null
    if (type === 'totals' && body?.kind === 'domainReport') entry.totals = body
    if (type === 'linkTotals' && body?.kind === 'linkReport') entry.links = body
    if (type === 'pages' && body?.kind === 'domainReport') entry.pages = body
    if (type === 'rivals' && body?.kind === 'domainReport') entry.rivals = body
    if (type === 'history' && body?.kind === 'domainReport') entry.history = body
    if (type === 'linkHistory' && body?.kind === 'linkReport') entry.linkHistory = body
    figures.set(domain, entry)
  })
  return {
    figures,
    loading: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    refetch: () => Promise.all(results.map((r) => r.refetch())),
  }
}

type Only<R, T> = Extract<R, { type: T }>
export function totalsRow(figures: Figures | undefined) {
  const report = figures?.totals?.report as Only<DomainReport, 'totals'> | undefined
  return report?.rows[0]
}
export function linkRow(figures: Figures | undefined) {
  const report = figures?.links?.report as Only<LinkReport, 'linkTotals'> | undefined
  return report?.rows[0]
}
export function pageRows(figures: Figures | undefined) {
  const report = figures?.pages?.report as Only<DomainReport, 'pages'> | undefined
  return report?.rows ?? []
}
export function rivalRows(figures: Figures | undefined) {
  const report = figures?.rivals?.report as Only<DomainReport, 'rivals'> | undefined
  return report?.rows ?? []
}
// Rank bands 1–3, 4–10, 11–20, 21–50 and 51–100 of the organic market keywords.
export function marketBands(figures: Figures | undefined) {
  const o = totalsRow(figures)?.organic
  if (!o) return undefined
  const v = (x: number | undefined) => x ?? 0
  return [
    v(o.pos1) + v(o.pos2_3),
    v(o.pos4_10),
    v(o.pos11_20),
    v(o.pos21_30) + v(o.pos31_40) + v(o.pos41_50),
    v(o.pos51_100),
  ]
}

// One market module to buy. A link gap also names the rival whose links the domain lacks.
export type Line = { domain: string; module: AnalysisModule; rival?: string | undefined }
export type Gap = { domain: string; rival: string; module: 'gap' | 'linkGap' }

// Binding maximum per module, previewed without an offer.
export function usePrices(
  domains: string[],
  gaps: Gap[],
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
      market,
      from,
      to,
    ],
    queryFn: ({ signal }) => api.prices({ domains, gaps, market, from, to }, signal),
    enabled: enabled && domains.length > 0 && site.canStart,
    ...read,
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

// Saved keyword or link gaps of a domain: the newest module per rival inside the period window.
export type LinkGap = Extract<AnyLinkReport, { type: 'linkGap' }>
export type KeywordGap = Extract<DomainReport, { type: 'gap' }>
type GapReport<T> = T extends 'gap' ? KeywordGap : LinkGap
export function useGaps<T extends 'gap' | 'linkGap'>(
  type: T,
  domain: string | undefined,
  market: Market,
  period: { from: string },
  enabled = true,
) {
  const { client, site, generation } = usePage()
  const { from, to } = marketWindow(period)
  const kind = documentKind(type)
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
      if (kind === 'domainSnapshot') return new Map<string, { date: string; report: GapReport<T> }>()
      const index = await client.browse(
        { kind, domain, market, from, to, page: 1, reportType: type },
        signal,
      )
      if (index.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const newest = index.items
        .filter((item) => item.kind === kind && item.reportType === type)
        .toSorted(
          (x, y) =>
            (y.snapshot?.date ?? '').localeCompare(x.snapshot?.date ?? '') || y.updatedAt - x.updatedAt,
        )
        .slice(0, 20)
      const gaps = new Map<string, { date: string; report: GapReport<T> }>()
      for (const item of newest) {
        const id = DocumentId.parse(item.id)
        const doc = await client.document(kind, id, signal)
        const body = reportBody(doc, site.workspaceId, id, type, { domain: domain!, market, from, to })
        if (!body) throw new RequestError('proxy')
        const report = body.report
        if (report.type === type && 'rival' in report && !gaps.has(report.rival))
          gaps.set(report.rival, { date: body.date, report: report as GapReport<T> })
      }
      return gaps
    },
  })
  return { gaps: query.data ?? new Map<string, { date: string; report: GapReport<T> }>(), query }
}

// The stored module of a kind, or null.
export function moduleOf(figures: Figures | undefined, m: DomainModule) {
  if (!figures) return null
  return m === 'linkTotals' ? figures.links : figures[m]
}
// The modules a domain lacks in the period window.
export function missing(figures: Figures | undefined, modules: readonly DomainModule[]) {
  return modules.filter((m) => !moduleOf(figures, m))
}

// Market figures of one domain: the key figures module, else the full metrics
// of the organic competitors of the own website, else the newest history month.
export type MarketRow = {
  organic?: DomainSegment | undefined
  paid?: DomainSegment | undefined
  date: string
  source: 'totals' | 'rivals' | 'history'
}
export function marketRow(
  figures: Map<string, Figures>,
  host: string,
  own: string | undefined,
): MarketRow | undefined {
  const f = figures.get(host)
  const totals = totalsRow(f)
  if (totals && f?.totals) return { ...totals, date: f.totals.date, source: 'totals' }
  const history = historyRows(f)
  const last = history.at(-1)
  const rival =
    own && own !== host ? rivalRows(figures.get(own)).find((r) => r.domain === host) : undefined
  const rivalsDate = own ? figures.get(own)?.rivals?.date : undefined
  if (rival?.full && rivalsDate && (!last || !f?.history || rivalsDate >= f.history.date))
    return { ...rival.full, date: rivalsDate, source: 'rivals' }
  if (last && f?.history)
    return { organic: last.organic, paid: last.paid, date: f.history.date, source: 'history' }
  if (rival?.full && rivalsDate) return { ...rival.full, date: rivalsDate, source: 'rivals' }
  return undefined
}
export function historyRows(figures: Figures | undefined) {
  const report = figures?.history?.report as Only<DomainReport, 'history'> | undefined
  return report?.rows ?? []
}
export function linkHistoryRows(figures: Figures | undefined) {
  const report = figures?.linkHistory?.report as Only<LinkReport, 'linkHistory'> | undefined
  return report?.rows ?? []
}
// Monthly market series: one value per month of a metric, keyed by the month.
export type MonthMetric = 'traffic' | 'keywords' | 'paid' | 'domains'
export function monthSeries(figures: Figures | undefined, metric: MonthMetric) {
  const values = new Map<string, number>()
  if (metric === 'domains') {
    for (const row of linkHistoryRows(figures))
      if (row.domains != null) values.set(row.date.slice(0, 7), row.domains)
    return values
  }
  for (const row of historyRows(figures)) {
    const v =
      metric === 'traffic'
        ? row.organic?.traffic
        : metric === 'keywords'
          ? row.organic?.keywords
          : row.paid?.traffic
    if (v != null) values.set(row.month.slice(0, 7), v)
  }
  return values
}
// Rank bands 1–3, 4–10, 11–20, 21–50 and 51–100 of a market row.
export function bandsOf(row: MarketRow | undefined) {
  const o = row?.organic
  if (!o || o.keywords === undefined || o.pos1 === undefined) return undefined
  const v = (x: number | undefined) => x ?? 0
  return [
    v(o.pos1) + v(o.pos2_3),
    v(o.pos4_10),
    v(o.pos11_20),
    v(o.pos21_30) + v(o.pos31_40) + v(o.pos41_50),
    v(o.pos51_100),
  ]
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
  const rate = eurPerUsd === null ? null : Number(eurPerUsd)
  // Supplier values arrive in US dollars. The operator rate shows them in euros.
  const money = (usd: number | null | undefined) =>
    usd == null
      ? '–'
      : short(usd * (rate ?? 1), { style: 'currency', currency: rate === null ? 'USD' : 'EUR' })
  const pct = (v: number | null | undefined) => (v == null ? '–' : dec(v) + ' %')
  const signed = (v: number, digits = 0) =>
    (v > 0 ? '+' : v < 0 ? '−' : '') + (digits ? dec(Math.abs(v), digits) : int(Math.abs(v)))
  return { int, dec, big, money, pct, signed, currency: rate === null ? 'USD' : 'EUR' }
}

// Days of the period over the days of an average month: monthly supplier
// estimates become an estimated sum of the period.
export function monthsOf(period: { from: string; to: string }) {
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86400000 + 1
  return Math.max(1, days) / 30.4375
}

// Authority of the link index on 0 to 100 with a status, as on the backlinks page.
export function authorityOf(rank: number | null | undefined) {
  if (rank == null) return undefined
  const value = Math.round(rank / 10)
  const tone = value >= 60 ? 'good' : value >= 30 ? 'warn' : 'bad'
  return { value, tone } as const
}
