import { useEffect, useMemo, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type {
  OverviewModule,
  ProfileObservation,
  ProfilePrices,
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
  blockNames,
  blockOf,
  blockState,
  emptyDocs,
  rankedRows,
  readDocs,
  rivalRows,
  totalsRow,
  linkSummary,
  type Block,
  type BlockState,
  type Docs,
  type FieldEntry,
} from './domain-view-data.ts'

// Everything a tab of the domain overview reads: the saved modules of the
// domain profile, the stands of each block, prices, the field of competitors
// and the purchase state. One place, so the tabs only draw.

export type Line = { module: OverviewModule; rival?: string | undefined }
const keyOf = (line: Line) => line.module + (line.rival ? ':' + line.rival : '')

export function useShared(domain: string, market: Market, span: number) {
  const { site, locale, generation } = usePage()
  const api = useProfileApi()
  const pool = usePoolApi()
  const own = domain === site.domain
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
  const observations = useQueries({
    queries: groups.map((group) => ({
      queryKey: ['dv-observations', ...scope, group],
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const answer = await api.observations({ domain, group }, signal)
        if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return answer.observations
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
  // Organic competitors without platforms, strongest overlap first.
  const rivals = rivalRows(docs)
    .filter((r) => !platformHosts.some((p) => belongsTo(r.domain, p)) && !belongsTo(r.domain, domain))
    .sort((a, b) => (b.intersections ?? 0) - (a.intersections ?? 0))
  const gapRivals = rivals.slice(0, 3).map((r) => r.domain)
  const prices = useQueries({
    queries: groups.map((group) => ({
      queryKey: ['dv-prices', ...scope, group, group === 'keywords' ? gapRivals : []],
      retry: false,
      enabled: site.canStart,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.prices({ domain, group, market, rivals: group === 'keywords' ? gapRivals : [] }, signal),
    })),
  })
  const priceList = prices.flatMap((q): ProfilePrices[] => (q.data ? [q.data] : []))
  const priceMap = new Map(
    priceList.flatMap((p) => p.items.map((i) => [keyOf(i), i.maximumCents] as const)),
  )
  const rowMap = new Map(priceList.flatMap((p) => p.items.map((i) => [keyOf(i), i.rows] as const)))
  const canBuy = priceList.some((p) => p.canBuy)
  const eurPerUsd = priceList.find((p) => p.eurPerUsd)?.eurPerUsd ?? null
  const states = Object.fromEntries(
    blockNames.map((block) => [block, blockState(docs, block, own, today)]),
  ) as Record<Block, BlockState>

  // Field: the domain and its strongest competitors, with their own saved figures.
  const fieldHosts = rivals.slice(0, 7).map((r) => r.domain)
  const figures = useFigures(fieldHosts, market, { from: today }, fieldHosts.length > 0, undefined)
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
    ...rivals.slice(0, 7).map((r) => {
      const f = figures.figures.get(r.domain)
      const own = figureTotals(f)?.organic
      const l = linkRow(f)
      return {
        domain: r.domain,
        self: false,
        keywords: own?.keywords ?? r.full?.organic?.keywords ?? null,
        traffic: own?.traffic ?? r.full?.organic?.traffic ?? null,
        authority: l?.rank === undefined ? null : Math.round(l.rank / 10),
        domains: l?.domains ?? null,
      }
    }),
  ]

  // Pool of the competitor analysis: confirmed and suggested hosts.
  const poolStates = useQueries({
    queries: (['confirmed', 'suggested'] as const).map((state) => ({
      queryKey: ['dv-pool', generation, site.workspaceId, site.accessRevision, state],
      retry: false,
      enabled: !!site.modules?.includes('keywords'),
      queryFn: ({ signal }: { signal: AbortSignal }) => pool.list({ state, page: 1 }, signal),
    })),
  })
  const poolOf = new Map<string, PoolState>()
  for (const q of poolStates) for (const item of q.data?.items ?? []) poolOf.set(item.host, item.state)
  const canManagePool = poolStates.some((q) => q.data?.canManage)

  // Ordered modules until they are stored. Look again every six seconds.
  const [pending, setPending] = useState<{ at: number; lines: Line[] }>()
  const [order, setOrder] = useState<Line[]>()
  const stored = (line: Line) =>
    line.module === 'gap'
      ? docs.gaps.has(line.rival ?? '')
      : !states[blockOf(line.module) ?? 'figures'].due.includes(line.module)
  const open = pending?.lines.filter((l) => !stored(l)) ?? []
  const waiting = !!pending && open.length > 0 && Date.now() - pending.at < 600000
  const refetch = () => {
    for (const q of [...modules, ...observations]) q.refetch().catch(() => undefined)
    figures.refetch().catch(() => undefined)
  }
  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(refetch, 6000)
    return () => window.clearInterval(timer)
  }, [pending])
  useEffect(() => {
    if (pending && !waiting) setPending(undefined)
  }, [pending, waiting])

  const priceOf = (modules: readonly OverviewModule[], rival?: string) => {
    let sum = 0
    for (const module of modules) {
      const cents = priceMap.get(keyOf({ module, rival }))
      if (cents === undefined) return undefined
      sum += cents
    }
    return sum
  }
  const due = blockNames.filter((b) => b !== 'daily').flatMap((b) => states[b].due)
  // Everything the head button renews: stale or missing modules and missing gaps.
  const allLines: Line[] = [
    ...due.filter((m) => priceMap.has(m)).map((module) => ({ module })),
    ...gapRivals
      .filter((rival) => !docs.gaps.has(rival) && priceMap.has('gap:' + rival))
      .map((rival) => ({ module: 'gap' as const, rival })),
  ]
  return {
    domain,
    own,
    market,
    span,
    today,
    docs,
    ranked,
    rivals,
    states,
    observations: observations.flatMap((q): ProfileObservation[] => q.data ?? []),
    loading: modules.some((q) => q.isPending && q.fetchStatus !== 'idle'),
    failed: modules.find((q) => q.isError)?.error,
    groups,
    canBuy,
    busy: waiting,
    due: allLines,
    dueCents: allLines.reduce((sum, line) => sum + (priceMap.get(keyOf(line)) ?? 0), 0),
    buyAll: () => setOrder(allLines),
    priceOf,
    price: (line: Line) => priceMap.get(keyOf(line)),
    rowsOf: (line: Line) => rowMap.get(keyOf(line)),
    gapRivals,
    buy: (modules: readonly OverviewModule[], rival?: string) =>
      setOrder(modules.map((module) => ({ module, ...(rival && { rival }) }))),
    buyGaps: (rivals: string[]) => setOrder(rivals.map((rival) => ({ module: 'gap' as const, rival }))),
    order,
    closeOrder: () => setOrder(undefined),
    ordered: (lines: Line[]) => {
      setOrder(undefined)
      if (lines.length) setPending({ at: Date.now(), lines })
      refetch()
    },
    stored,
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
    poolOf: (host: string) => poolOf.get(poolHost(host)),
    canManagePool,
    refreshPool: () => {
      for (const q of poolStates) q.refetch().catch(() => undefined)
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
