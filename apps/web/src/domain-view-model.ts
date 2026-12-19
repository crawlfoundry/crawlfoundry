import { useEffect, useMemo, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { OverviewModule, ProfilePrices } from '@crawlfoundry/contracts/domain-profile'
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
  blocks,
  overviewFetched,
  presentParts,
  blockOf,
  blockState,
  cardStatus,
  comparedHosts,
  emptyDocs,
  rankedRows,
  readDocs,
  rivalRows,
  runKey,
  totalsRow,
  linkSummary,
  type Block,
  type BlockState,
  type CardStatus,
  type Docs,
  type FieldEntry,
  type Run,
} from './domain-view-data.ts'

// Everything a tab of the domain overview reads: the saved modules of the
// domain profile, the state of each block, prices, the compared competitors and
// the orders of this view. One place, so the tabs only draw.

export type Line = { module: OverviewModule; rival?: string | undefined }
const keyOf = runKey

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
  const documents = modules.flatMap((q) => q.data ?? [])
  const docs: Docs = useMemo(
    () => (documents.length ? readDocs(documents, domain, market) : emptyDocs()),
    // The documents change only with a new answer.
    [modules.map((q) => q.dataUpdatedAt).join(), domain],
  )
  const ranked = useMemo(() => rankedRows(docs.ranked), [docs])

  // Pool of the competitor analysis: confirmed, suggested and hidden hosts.
  const poolStates = useQueries({
    queries: (['confirmed', 'suggested', 'hidden'] as const).map((state) => ({
      queryKey: ['dv-pool', generation, site.workspaceId, site.accessRevision, state],
      retry: false,
      enabled: !!site.modules?.includes('keywords'),
      queryFn: ({ signal }: { signal: AbortSignal }) => pool.list({ state, page: 1 }, signal),
    })),
  })
  const poolMap = new Map<string, PoolState>()
  for (const q of poolStates) for (const item of q.data?.items ?? []) poolMap.set(item.host, item.state)
  const poolOf = (host: string) => poolMap.get(poolHost(host))
  const confirmed = poolStates[0]?.data?.items.map((i) => i.host) ?? []
  const canManagePool = poolStates.some((q) => q.data?.canManage)

  // Organic competitors without platforms, strongest overlap first, and the
  // compared ones among them.
  const rivals = rivalRows(docs)
    .filter((r) => !platformHosts.some((p) => belongsTo(r.domain, p)) && !belongsTo(r.domain, domain))
    .sort((a, b) => (b.intersections ?? 0) - (a.intersections ?? 0))
  const compared = comparedHosts(
    rivals.map((r) => r.domain),
    poolOf,
    own ? confirmed.filter((h) => !belongsTo(h, domain)) : [],
    own,
  )
  const gapRivals = compared.slice(0, 3)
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

  // Orders of this view until their modules are stored. A run that takes longer
  // than the limit turns into a failure the card offers to repeat.
  const [runs, setRuns] = useState<Run[]>([])
  const [order, setOrder] = useState<Line[]>()
  const stored = (line: Line) =>
    line.module === 'gap'
      ? docs.gaps.has(line.rival ?? '')
      : !states[blockOf(line.module) ?? 'figures'].due.includes(line.module)
  const now = Date.now()
  const open = runs.filter((r) => !r.reason && now - r.at < 600000 && !stored(r))
  const refetch = () => {
    for (const q of modules) q.refetch().catch(() => undefined)
    figures.refetch().catch(() => undefined)
  }
  useEffect(() => {
    if (!open.length) return
    const timer = window.setInterval(refetch, 6000)
    return () => window.clearInterval(timer)
  }, [open.length > 0])
  // Stored modules leave the list of runs.
  useEffect(() => {
    if (runs.some(stored)) setRuns((list) => list.filter((r) => !stored(r)))
  }, [docs])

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
  // Everything the domain overview buys, before fresh parts are reused.
  const fullCents = [
    ...blockNames.filter((b) => b !== 'daily').flatMap((b) => blocks[b]),
    ...gapRivals.map((rival) => 'gap:' + rival),
  ].reduce((sum, key) => sum + (priceMap.get(key) ?? 0), 0)
  const parts = presentParts(states)
  const status = (block: Block): CardStatus => cardStatus(states[block], runs, now)
  const gapStatus = (rival: string): CardStatus =>
    cardStatus(
      docs.gaps.has(rival)
        ? { state: 'fresh', date: docs.gaps.get(rival)?.date, due: [] }
        : { state: 'missing', date: undefined, due: ['gap'] },
      runs.filter((r) => r.module !== 'gap' || r.rival === rival),
      now,
    )
  return {
    domain,
    locale,
    own,
    market,
    span,
    today,
    docs,
    ranked,
    rivals,
    compared,
    states,
    // The full view starts with the first own fetch or an order in this view.
    fetched: overviewFetched(docs) || runs.length > 0,
    parts,
    // The oldest saved part: what a refresh renews first.
    stand: parts.map((p) => p.date).sort()[0],
    fullCents,
    status,
    gapStatus,
    loading: modules.some((q) => q.isPending && q.fetchStatus !== 'idle'),
    failed: modules.find((q) => q.isError)?.error,
    groups,
    canBuy,
    // Something ordered in this view is still on its way.
    busy: open.length > 0,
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
      const at = Date.now()
      if (lines.length)
        setRuns((list) => [
          ...list.filter((r) => !lines.some((l) => keyOf(l) === keyOf(r))),
          ...lines.map((l) => ({ ...l, at })),
        ])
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
    poolOf,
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
