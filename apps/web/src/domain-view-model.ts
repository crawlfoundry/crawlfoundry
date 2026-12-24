import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import type {
  DomainStatus,
  FigureTrend,
  OverviewModule,
  TrendFigure,
} from '@crawlfoundry/contracts/domain-profile'
import type { PoolState } from '@crawlfoundry/contracts/competitors'
import { platformHosts, poolHost } from '@crawlfoundry/contracts/competitors'
import { belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useProfileApi } from './domain-profile-api.ts'
import {
  formats,
  linkRow,
  totalsRow as figureTotals,
  useFigures,
  usePoolApi,
} from './competitors-data.ts'
import {
  blockCard,
  blockNames,
  blockOf,
  emptyDocs,
  lineKey,
  linkSummary,
  moduleCard,
  presentParts,
  rankedRows,
  readDocs,
  rivalRows,
  showOverview,
  totalsRow,
  type Block,
  type CardStatus,
  type Docs,
  type FieldEntry,
} from './domain-view-data.ts'

// Everything a tab of the domain overview reads: the saved modules of the
// domain profile, the state of each block, prices, the compared competitors and
// the orders of this view. One place, so the tabs only draw.

export type Line = { module: OverviewModule; rival?: string | undefined }

export function useShared(domain: string, market: Market, span: number) {
  const { site, locale, generation } = usePage()
  const api = useProfileApi()
  const pool = usePoolApi()
  const own = domain === marketDomain(site.domain)
  const today = new Date().toISOString().slice(0, 10)
  const groups = (['keywords', 'backlinks'] as const).filter((g) => site.modules?.includes(g))
  const scope = [generation, site.workspaceId, site.accessRevision, domain, market]
  const modules = useQueries({
    queries: groups.map((group) => ({
      queryKey: ['dv-modules', ...scope, group],
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const answer = await api.modules({ domains: [domain], group, market }, signal)
        if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return answer.documents
      },
    })),
  })
  const documents = modules.flatMap((q) => q.data ?? [])
  const docs: Docs = useMemo(
    () => (documents.length ? readDocs(documents, domain, market) : emptyDocs()),
    // The documents change only with a new answer.
    [modules.map((q) => q.dataUpdatedAt).join(), domain],
  )
  const ranked = useMemo(() => rankedRows(docs.ranked), [docs])

  // The compared domains: confirmed pool, else the strongest organic competitors
  // the pool does not hide. The profile decides, also for foreign domains.
  const comparison = useQuery({
    queryKey: ['dv-comparison', ...scope],
    retry: false,
    enabled: !!site.modules?.includes('keywords'),
    queryFn: ({ signal }) => api.comparison({ domain, market, size: 7 }, signal),
  })
  const compared = comparison.data?.domains.map((d) => d.domain) ?? []
  // Hidden hosts, so the dialog can show them again.
  const hidden = useQuery({
    queryKey: ['dv-pool-hidden', generation, site.workspaceId, site.accessRevision],
    retry: false,
    enabled: !!site.modules?.includes('keywords'),
    queryFn: ({ signal }) => pool.list({ state: 'hidden', page: 1 }, signal),
  })
  const hiddenHosts = new Set(hidden.data?.items.map((i) => poolHost(i.host)) ?? [])
  const poolOf = (host: string): PoolState | undefined =>
    hiddenHosts.has(poolHost(host))
      ? 'hidden'
      : (comparison.data?.domains.find((d) => poolHost(d.domain) === poolHost(host))?.pool ?? undefined)
  const canManagePool = !!comparison.data?.canManage
  const rivals = rivalRows(docs)
    .filter((r) => !platformHosts.some((p) => belongsTo(r.domain, p)) && !belongsTo(r.domain, domain))
    .sort((a, b) => (b.intersections ?? 0) - (a.intersections ?? 0))

  // State of every module: ready, running, failed with its reason or missing
  // with its price. Polled only while something runs.
  const chosen = compared.slice(0, 3)
  const statuses = useQueries({
    queries: groups.map((group) => ({
      queryKey: ['dv-status', ...scope, group, group === 'keywords' ? chosen : []],
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const answer = await api.status(
          { domain, group, market, rivals: group === 'keywords' ? chosen : [] },
          signal,
        )
        if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return answer
      },
      refetchInterval: (q: { state: { data?: DomainStatus | undefined } }) =>
        q.state.data?.running ? 5000 : false,
    })),
  })
  const statusList = statuses.flatMap((q): DomainStatus[] => (q.data ? [q.data] : []))
  const moduleList = statusList.flatMap((s) => s.modules)
  const byKey = new Map(moduleList.map((m) => [lineKey(m), m]))
  const running = statusList.some((s) => s.running)
  // While something runs, the saved modules follow the status.
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) refetch()
    wasRunning.current = running
  }, [running])
  const opened = statusList[0]?.opened
  const keywordStatus = statusList.find((s) => s.group === 'keywords')
  const gapRivals = keywordStatus?.comparison.domains ?? []
  const states = Object.fromEntries(
    blockNames.map((block) => [block, blockCard(moduleList, block)]),
  ) as Record<Block, CardStatus>
  // The operator rate for values in US dollars.
  const rate = useQuery({
    queryKey: ['dv-rate', ...scope],
    retry: false,
    enabled: site.canStart && groups.length > 0,
    staleTime: 3600000,
    queryFn: ({ signal }) => api.prices({ domain, group: groups[0]!, market, rivals: [] }, signal),
  })
  const eurPerUsd = rate.data?.eurPerUsd ?? null

  // Courses of the key figures over the period: daily where the profile holds
  // days, otherwise months or single fetches.
  const { from } = periodWindow(span, Date.parse(today)).current
  const figureGroups = [
    ...(site.modules?.includes('keywords')
      ? [['keywords', 'traffic', 'trafficValue'] as const satisfies readonly TrendFigure[]]
      : []),
    ...(site.modules?.includes('backlinks')
      ? [['authority', 'domains', 'backlinks'] as const satisfies readonly TrendFigure[]]
      : []),
  ]
  const trendQueries = useQueries({
    queries: figureGroups.map((figures) => ({
      queryKey: ['dv-trends', ...scope, from, today, figures],
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trends({ domain, figures: [...figures], market, from, to: today }, signal),
    })),
  })
  const trends = new Map<TrendFigure, FigureTrend>(
    trendQueries.flatMap((q) => q.data?.trends.map((t) => [t.figure, t] as const) ?? []),
  )

  // Field: the domain and the compared competitors, with their own saved figures.
  const figures = useFigures(compared, market, { from: today }, compared.length > 0, undefined)
  const self = totalsRow(docs)?.organic
  const links = linkSummary(docs)
  const field: FieldEntry[] = [
    {
      domain,
      self: true,
      keywords: self?.keywords ?? docs.ranked?.total ?? null,
      traffic: self?.traffic ?? docs.ranked?.traffic ?? null,
      authority: links?.rank === undefined ? null : Math.round(links.rank / 10),
      domains: links?.domains ?? null,
    },
    ...compared.map((host) => {
      const r = rivals.find((x) => x.domain === host)
      const f = figures.figures.get(host)
      const own = figureTotals(f)?.organic
      const l = linkRow(f)
      return {
        domain: host,
        self: false,
        keywords: own?.keywords ?? r?.full?.organic?.keywords ?? null,
        traffic: own?.traffic ?? r?.full?.organic?.traffic ?? null,
        authority: l?.rank === undefined ? null : Math.round(l.rank / 10),
        domains: l?.domains ?? null,
      }
    }),
  ]

  const [order, setOrder] = useState<Line[]>()
  const refetch = () => {
    for (const q of modules) q.refetch().catch(() => undefined)
    for (const q of trendQueries) q.refetch().catch(() => undefined)
    figures.refetch().catch(() => undefined)
  }
  const refetchStatus = () => {
    for (const q of statuses) q.refetch().catch(() => undefined)
  }
  const price = (line: Line) => byKey.get(lineKey(line))?.price?.maximumCents
  const priceOf = (list: readonly OverviewModule[], rival?: string) => {
    if (!list.length) return undefined
    let sum = 0
    for (const module of list) {
      const cents = price({ module, rival })
      if (cents === undefined) return undefined
      sum += cents
    }
    return sum
  }
  // Everything the head button renews: stale, failed or missing modules and gaps.
  // Daily links are fresh only on their day, so they are bought on request.
  const allLines: Line[] = moduleList
    .filter(
      (m) => blockOf(m.module) !== 'daily' && m.price !== null && m.state !== 'running' && !m.fresh,
    )
    .map((m) => ({ module: m.module, ...(m.rival && { rival: m.rival }) }))
  const dueCents = allLines.reduce((sum, line) => sum + (price(line) ?? 0), 0)
  const savedCents = statusList.reduce((sum, s) => sum + (s.reuse.savedCents ?? 0), 0)
  const parts = opened ? presentParts(moduleList, opened) : []
  const gapStatus = (rival: string): CardStatus =>
    moduleCard(moduleList.filter((m) => m.module === 'gap' && m.rival === rival))
  return {
    domain,
    locale,
    own,
    market,
    span,
    from,
    today,
    docs,
    ranked,
    rivals,
    compared,
    states,
    fetched: showOverview(moduleList, docs, opened),
    parts,
    // The oldest saved part: what a refresh renews first.
    stand: parts.map((p) => p.date).sort()[0],
    // What the first fetch would cost without the parts already saved.
    fullCents: dueCents + savedCents,
    status: (block: Block) => states[block],
    gapStatus,
    trends,
    loading:
      modules.some((q) => q.isPending && q.fetchStatus !== 'idle') ||
      statuses.some((q) => q.isPending && q.fetchStatus !== 'idle'),
    failed: modules.find((q) => q.isError)?.error ?? statuses.find((q) => q.isError)?.error,
    groups,
    canBuy: statusList.some((s) => s.canBuy),
    // Why the person cannot fetch: no data provider or no right to buy.
    blocked: statusList.find((s) => s.blocked)?.blocked ?? null,
    // Raw module states, such as what a failed fetch charged.
    modules: moduleList,
    // Something ordered is still on its way.
    busy: running,
    due: allLines,
    dueCents,
    buyAll: () => setOrder(allLines),
    priceOf,
    price,
    rowsOf: (line: Line) => byKey.get(lineKey(line))?.price?.rows,
    isDue: (line: Line) =>
      allLines.some((l) => lineKey(l) === lineKey(line)) || !byKey.has(lineKey(line)),
    gapRivals,
    buy: (list: readonly OverviewModule[], rival?: string) =>
      setOrder(list.map((module) => ({ module, ...(rival && { rival }) }))),
    buyGaps: (list: string[]) => setOrder(list.map((rival) => ({ module: 'gap' as const, rival }))),
    order,
    closeOrder: () => setOrder(undefined),
    ordered: () => {
      setOrder(undefined)
      refetchStatus()
      refetch()
    },
    // The status and saved modules again, such as after a partial order.
    refresh: () => {
      refetchStatus()
      refetch()
    },
    // Open saved parts without requesting an offer for the rest.
    open: async () => {
      await api.opened({ domain, surface: 'domainOverview' })
      refetchStatus()
    },
    fmt: formats(locale, eurPerUsd),
    // Small amounts such as the value per visit, with cents.
    cents: (usd: number | null | undefined) =>
      usd == null
        ? '–'
        : new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: eurPerUsd === null ? 'USD' : 'EUR',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(usd * (eurPerUsd === null ? 1 : Number(eurPerUsd))),
    field,
    poolOf,
    canManagePool,
    refreshPool: () => {
      comparison.refetch().catch(() => undefined)
      hidden.refetch().catch(() => undefined)
      refetchStatus()
    },
  }
}
export type Shared = ReturnType<typeof useShared>

// Month names for chart axes and tooltips.
export function useDayText() {
  const { locale } = usePage()
  return useMemo(() => {
    const short = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
    const long = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    const year = new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
    return (day: string, full = false) => {
      const time = Date.parse(day)
      if (full) return long.format(time)
      return day.slice(5, 7) === '01' ? year.format(time) : short.format(time)
    }
  }, [locale])
}
