import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetKey, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import type { TargetLinkReportType, TargetReportType } from '@crawlfoundry/contracts/target-report'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import type {
  DomainStatus,
  FigureTrend,
  OverviewModule,
  TrendFigure,
} from '@crawlfoundry/contracts/domain-profile'
import type { PoolState } from '@crawlfoundry/contracts/competitors'
import { poolHost } from '@crawlfoundry/contracts/competitors'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { useTargetLists, type TargetLists } from './target-lists.ts'
import { targetDocs, targetRanked } from '@crawlfoundry/contracts/domain-view-target'
import { formats, useFigures, usePoolApi } from './competitors-data.ts'
import { useSecondDomain } from './domain-second.ts'
import { fieldOf, rivalCandidates } from '@crawlfoundry/contracts/domain-field'
import {
  blockCard,
  blockNames,
  blockOf,
  emptyDocs,
  kpis,
  lineKey,
  moduleCard,
  presentParts,
  pageHost,
  pageRows,
  rankedRows,
  readDocs,
  showOverview,
  withTrends,
  type Block,
  type CardStatus,
  type Docs,
} from '@crawlfoundry/contracts/domain-view'

// Everything a tab of the domain overview reads: the saved modules of the
// domain profile, the state of each block, prices, the compared competitors and
// the orders of this view. One place, so the tabs only draw.

export type Line = { module: OverviewModule; rival?: string | undefined }
// A list of one folder, page or host name. It has a price only in its own offer. A first
// fetch takes over a list that is already saved, only an explicit renewal buys it again.
export type TargetLine = {
  module: TargetReportType | TargetLinkReportType
  target: MarketTarget
  renew?: boolean | undefined
  // Listed in the dialog, but only bought when a person ticks it.
  unticked?: boolean | undefined
  rival?: undefined
}
export type OrderLine = Line | TargetLine

// Whether an answer is still on its way, and the first one that failed.
type Answer = Pick<UseQueryResult, 'isPending' | 'fetchStatus' | 'isError' | 'error'>
function progress(modules: Answer[], statuses: Answer[], aimed: TargetLists) {
  const all = [...modules, ...statuses]
  return {
    loading: all.some((q) => q.isPending && q.fetchStatus !== 'idle') || aimed.loading,
    failed: all.find((q) => q.isError)?.error ?? aimed.error ?? undefined,
  }
}

export function useShared(
  domain: string,
  market: Market,
  span: number,
  choose: () => void,
  target?: MarketTarget,
) {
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
  const aimed = useTargetLists({
    domain,
    market,
    target,
    group: 'keywords',
    enabled: !!site.modules?.includes('keywords'),
  })
  const documents = modules.flatMap((q) => q.data ?? [])
  const docs: Docs = useMemo(
    () => {
      const whole = documents.length ? readDocs(documents, domain, market) : emptyDocs()
      return target ? targetDocs(whole, domain, target, aimed.documents) : whole
    },
    // The documents change only with a new answer.
    [modules.map((q) => q.dataUpdatedAt).join(), domain, target && targetKey(target), aimed.updated],
  )
  const ranked = useMemo(() => targetRanked(docs), [docs])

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
  const rivals = rivalCandidates(docs, domain)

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

  // Values of the second supplier, once one is connected.
  const extra = useSecondDomain(domain, market, { span, from }, !!target)
  const supplied = extra && { ...extra, ...extra.view(docs) }

  // Field: the domain and the compared competitors, with their own saved figures.
  const figures = useFigures(compared, market, { from: today }, compared.length > 0, undefined)
  const field = fieldOf(domain, docs, compared, figures.figures)

  const [order, setOrder] = useState<OrderLine[]>()
  const refetch = () => {
    for (const q of modules) q.refetch().catch(() => undefined)
    for (const q of trendQueries) q.refetch().catch(() => undefined)
    figures.refetch().catch(() => undefined)
  }
  const refetchStatus = () => {
    for (const q of statuses) q.refetch().catch(() => undefined)
    if (target) aimed.refresh()
  }
  const price = (line: OrderLine) => byKey.get(lineKey(line))?.price?.maximumCents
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
  const state = progress(modules, statuses, aimed)
  const mixed = useMemo(() => multipleHosts(docs, ranked), [docs, ranked])
  return {
    domain,
    // One folder or page of the domain. Cards of the whole domain say so in their title.
    target,
    locale,
    own,
    market,
    span,
    from,
    today,
    docs,
    ranked,
    multipleHosts: mixed,
    rivals,
    compared,
    states,
    fetched: showOverview(moduleList, docs, opened) || aimed.documents.length > 0 || !!extra?.has,
    // The key figures of the first supplier with their course.
    figures: withTrends(kpis(docs, span, from), trends),
    supplied,
    // The lists on display are those of the second supplier, which has no pages of its own.
    foreign: false,
    parts,
    // The oldest saved part: what a refresh renews first.
    stand: parts.map((p) => p.date).sort()[0],
    // What the first fetch would cost without the parts already saved.
    fullCents: dueCents + savedCents,
    status: (block: Block) => states[block],
    // The lists of the chosen part, and the one behind the cards of a block.
    aimed,
    aim: (block: Block) =>
      aimed.aim(block === 'rankings' ? 'targetKeywords' : block === 'pages' ? 'targetPages' : undefined),
    gapStatus,
    trends,
    ...{ failed: state.failed, loading: state.loading || !!extra?.loading },
    groups,
    choose,
    statusList,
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
    rowsOf: (line: OrderLine) => byKey.get(lineKey(line))?.price?.rows,
    isDue: (line: OrderLine) =>
      allLines.some((l) => lineKey(l) === lineKey(line)) || !byKey.has(lineKey(line)),
    gapRivals,
    buy: (list: readonly OverviewModule[], rival?: string) =>
      setOrder(list.map((module) => ({ module, ...(rival && { rival }) }))),
    buyGaps: (list: string[]) => setOrder(list.map((rival) => ({ module: 'gap' as const, rival }))),
    buyTarget: (list: TargetLine[]) => setOrder(list),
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
function multipleHosts(docs: Docs, rows: ReturnType<typeof rankedRows>) {
  const hosts = new Set(rows.map((row) => row.host.replace(/^www\./, '')))
  for (const page of pageRows(docs)) hosts.add(pageHost(page.url))
  return hosts.size > 1
}
export type Shared = ReturnType<typeof useShared>

// The same page with the lists of the chosen supplier. Everything it does not deliver stays.
export function shownOf(shared: Shared, overview: boolean): Shared {
  const { supplied, domain } = shared
  if (!supplied) return shared
  if (supplied.main !== 'seranking' || (supplied.held && !overview)) {
    const history = supplied.main === 'seranking' ? supplied.docs.history : supplied.beside.history
    return !shared.docs.history && history ? { ...shared, docs: { ...shared.docs, history } } : shared
  }
  const { docs, data } = supplied
  const ranked = rankedRows(docs.ranked)
  return {
    ...shared,
    ...{ docs, foreign: !!data?.keywords },
    ranked,
    multipleHosts: multipleHosts(docs, ranked),
    rivals: rivalCandidates(docs, domain),
  }
}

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
