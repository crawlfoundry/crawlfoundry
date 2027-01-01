import { useMemo } from 'react'
import { hc } from 'hono/client'
import type { z } from 'zod'
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query'
import type { Site } from '@crawlfoundry/contracts/access'
import type { RankingApi } from '@crawlfoundry/server/rankings'
import {
  CannibalQuery,
  CompetitorHeatmap,
  CompetitorHeatmapQuery,
  CompetitorOverlap,
  GroupQuery,
  HeatmapQuery,
  OrderKeywords,
  OverlapQuery,
  RankingCannibalization,
  RankingGroups,
  RankingHeatmap,
  RankingScatter,
  ScatterQuery,
  SerpKeywords,
  SerpKeywordsQuery,
  SerpOverview,
  SerpQuery,
  type GroupBy,
  type KeywordTableQuery,
  type Relation,
  type SerpType,
} from '@crawlfoundry/contracts/rankings'
import { read } from './api.ts'
import { usePage } from './context.ts'
import type { Rankings } from './rankings-data.ts'

// Client of the data depth endpoints (API.md "Datentiefe"). Same selection as
// the keyword table, every list paged and sorted on the server.
function depthApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<RankingApi>('/', { headers }).api.v1.workspaces[':workspaceId'].rankings
  const param = { workspaceId }
  const init = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
  return {
    heatmap: (json: z.input<typeof HeatmapQuery>, signal?: AbortSignal) =>
      read(route.heatmap.$post({ param, json: HeatmapQuery.parse(json) }, init(signal)), RankingHeatmap),
    scatter: (json: z.input<typeof ScatterQuery>, signal?: AbortSignal) =>
      read(route.scatter.$post({ param, json: ScatterQuery.parse(json) }, init(signal)), RankingScatter),
    groups: (json: z.input<typeof GroupQuery>, signal?: AbortSignal) =>
      read(route.groups.$post({ param, json: GroupQuery.parse(json) }, init(signal)), RankingGroups),
    cannibalization: (json: z.input<typeof CannibalQuery>, signal?: AbortSignal) =>
      read(
        route.cannibalization.$post({ param, json: CannibalQuery.parse(json) }, init(signal)),
        RankingCannibalization,
      ),
    overlap: (json: z.input<typeof OverlapQuery>, signal?: AbortSignal) =>
      read(
        route.competitors.overlap.$post({ param, json: OverlapQuery.parse(json) }, init(signal)),
        CompetitorOverlap,
      ),
    competitorHeatmap: (json: z.input<typeof CompetitorHeatmapQuery>, signal?: AbortSignal) =>
      read(
        route.competitors.heatmap.$post(
          { param, json: CompetitorHeatmapQuery.parse(json) },
          init(signal),
        ),
        CompetitorHeatmap,
      ),
    serp: (json: z.input<typeof SerpQuery>, signal?: AbortSignal) =>
      read(route.serp.$post({ param, json: SerpQuery.parse(json) }, init(signal)), SerpOverview),
    serpKeywords: (json: z.input<typeof SerpKeywordsQuery>, signal?: AbortSignal) =>
      read(
        route.serp.keywords.$post({ param, json: SerpKeywordsQuery.parse(json) }, init(signal)),
        SerpKeywords,
      ),
    orderKeywords: (orderId: string, signal?: AbortSignal) =>
      read(
        route.orders[':orderId'].keywords.$get({ param: { workspaceId, orderId } }, init(signal)),
        OrderKeywords,
      ),
  }
}
export type DepthClient = ReturnType<typeof depthApi>

export function useDepthApi() {
  const { data, site } = usePage()
  const session = data.identity.session
  return useMemo(() => depthApi(session, site), [session, site.workspaceId, site.accessRevision])
}

const options = { retry: false, placeholderData: keepPreviousData } as const
// The depth endpoints page by 10, 25, 50 or 100 rows. A fixed size loads its
// page, the size that fills the window is cut from one or two server pages of
// 100, so paging stays on the server.
type Paged = { page: number; pageSize: number; total: number }
const sizes = [10, 25, 50, 100] as const
function usePaged<T extends Paged, K extends keyof T>(
  key: readonly unknown[],
  load: (paging: { page: number; pageSize: (typeof sizes)[number] }, signal: AbortSignal) => Promise<T>,
  list: K,
  page: number,
  size: number,
  enabled = true,
) {
  const server = sizes.find((s) => s === size) ?? 100
  const first = (page - 1) * size
  const from = Math.floor(first / server) + 1
  const to = Math.floor((first + size - 1) / server) + 1
  const offset = first - (from - 1) * server
  return useQueries({
    queries: (from === to ? [from] : [from, to]).map((n) => ({
      queryKey: [...key, { page: n, pageSize: server }],
      queryFn: ({ signal }: { signal: AbortSignal }) => load({ page: n, pageSize: server }, signal),
      enabled,
      ...options,
    })),
    combine: (results) => {
      const data = results.every((q) => q.data)
        ? ({
            ...results[0]!.data!,
            page,
            pageSize: size,
            [list]: results.flatMap((q) => q.data![list] as unknown[]).slice(offset, offset + size),
          } as T)
        : undefined
      const failed = results.find((q) => q.isError)
      return {
        data,
        isError: !!failed,
        error: failed?.error ?? null,
        // The rows still belong to the selection before.
        isPlaceholderData: results.some((q) => q.isPlaceholderData),
        refetch: () => Promise.all(results.map((q) => q.refetch())),
      }
    },
  })
}
// The table selection without its own paging and facets.
export function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<
    T,
    K
  >
}
const selection = (query: KeywordTableQuery) => omit(query, 'facets', 'page', 'pageSize', 'sort', 'desc')

export function useHeatmap(r: Rankings, query: KeywordTableQuery, enabled: boolean) {
  const api = useDepthApi()
  const json = { ...omit(query, 'facets', 'page', 'pageSize'), columns: 30 }
  return usePaged<RankingHeatmap, 'rows'>(
    [...r.scope, 'heatmap', json],
    (paging, signal) => api.heatmap({ ...json, ...paging }, signal),
    'rows',
    query.page,
    query.pageSize,
    enabled,
  )
}
export function useScatter(r: Rankings, query: KeywordTableQuery, enabled: boolean) {
  const api = useDepthApi()
  const json = selection(query)
  return useQuery({
    queryKey: [...r.scope, 'scatter', json],
    queryFn: ({ signal }) => api.scatter(json, signal),
    enabled,
    ...options,
  })
}
export type GroupSort = z.infer<typeof GroupQuery>['sort']
export function useGroups(
  r: Rankings,
  query: KeywordTableQuery,
  by: GroupBy,
  paging: { page: number; pageSize: number; sort: GroupSort; desc: boolean; conflicted?: boolean },
) {
  const api = useDepthApi()
  const json = {
    ...selection(query),
    by,
    sort: paging.sort,
    desc: paging.desc,
    ...(paging.conflicted ? { conflicted: true } : {}),
  }
  return usePaged<RankingGroups, 'items'>(
    [...r.scope, 'groups', json],
    (server, signal) => api.groups({ ...json, ...server }, signal),
    'items',
    paging.page,
    paging.pageSize,
  )
}
// Every keyword with competing own pages, up to five pages of 100, for the
// shared keywords of two pages in the pages table.
export function useConflicts(r: Rankings, query: KeywordTableQuery) {
  const api = useDepthApi()
  const base = { ...selection(query), pageSize: 100 as const }
  const key = (page: number) => [...r.scope, 'cannibalization', { ...base, page }]
  const first = useQuery({
    queryKey: key(1),
    queryFn: ({ signal }) => api.cannibalization({ ...base, page: 1 }, signal),
    ...options,
  })
  const more = Math.min(4, Math.max(0, Math.ceil((first.data?.total ?? 0) / 100) - 1))
  const rest = useQueries({
    queries: Array.from({ length: more }, (_, i) => ({
      queryKey: key(i + 2),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.cannibalization({ ...base, page: i + 2 }, signal),
      retry: false,
    })),
  })
  return {
    first,
    items: [...(first.data?.items ?? []), ...rest.flatMap((q) => q.data?.items ?? [])],
  }
}
export function useOverlap(r: Rankings) {
  const api = useDepthApi()
  const json = { period: r.period, filter: r.filter, pageSize: 100 as const }
  return useQuery({
    queryKey: [...r.scope, 'overlap', json],
    queryFn: ({ signal }) => api.overlap(json, signal),
    ...options,
  })
}
export function useCompetitorHeatmap(
  r: Rankings,
  query: KeywordTableQuery,
  relation: Relation | 'shared' | undefined,
  gap?: 'behind' | 'ahead',
  enabled = true,
) {
  const api = useDepthApi()
  const json = {
    ...omit(query, 'facets', 'page', 'pageSize'),
    ...(relation ? { relation } : {}),
    ...(gap ? { gap } : {}),
  }
  return usePaged<CompetitorHeatmap, 'rows'>(
    [...r.scope, 'competitor-heatmap', json],
    (paging, signal) => api.competitorHeatmap({ ...json, ...paging }, signal),
    'rows',
    query.page,
    query.pageSize,
    enabled,
  )
}
export function useSerp(r: Rankings, query: KeywordTableQuery) {
  const api = useDepthApi()
  const json = selection(query)
  return useQuery({
    queryKey: [...r.scope, 'serp', json],
    queryFn: ({ signal }) => api.serp(json, signal),
    ...options,
  })
}
export function useSerpKeywords(
  r: Rankings,
  query: KeywordTableQuery,
  pick: { type?: SerpType | undefined; changed?: boolean | undefined; pageSize?: number },
) {
  const api = useDepthApi()
  const json = {
    ...omit(query, 'facets', 'page', 'pageSize'),
    ...(pick.type ? { type: pick.type } : {}),
    ...(pick.changed ? { changed: true } : {}),
  }
  return usePaged<SerpKeywords, 'items'>(
    [...r.scope, 'serp-keywords', json],
    (paging, signal) => api.serpKeywords({ ...json, ...paging }, signal),
    'items',
    query.page,
    pick.pageSize ?? query.pageSize,
  )
}
export function useOrderKeywords(r: Rankings, orderId: string | undefined) {
  const api = useDepthApi()
  return useQuery({
    queryKey: [...r.scope, 'order-keywords', orderId],
    queryFn: ({ signal }) => api.orderKeywords(orderId!, signal),
    enabled: orderId !== undefined,
    retry: false,
  })
}
