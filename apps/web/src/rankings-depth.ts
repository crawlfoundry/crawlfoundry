import { useMemo } from 'react'
import { hc } from 'hono/client'
import type { z } from 'zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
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
const pageSize = (value: number): 25 | 50 | 100 => (value === 25 || value === 100 ? value : 50)
// The table selection without its own paging and facets.
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<
    T,
    K
  >
}
const selection = (query: KeywordTableQuery) => omit(query, 'facets', 'page', 'pageSize', 'sort', 'desc')

export function useHeatmap(r: Rankings, query: KeywordTableQuery, enabled: boolean) {
  const api = useDepthApi()
  const json = { ...omit(query, 'facets'), pageSize: pageSize(query.pageSize), columns: 30 }
  return useQuery({
    queryKey: [...r.scope, 'heatmap', json],
    queryFn: ({ signal }) => api.heatmap(json, signal),
    enabled,
    ...options,
  })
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
  paging: { page: number; pageSize: number; sort: GroupSort; desc: boolean },
) {
  const api = useDepthApi()
  const json = { ...selection(query), by, ...paging, pageSize: pageSize(paging.pageSize) }
  return useQuery({
    queryKey: [...r.scope, 'groups', json],
    queryFn: ({ signal }) => api.groups(json, signal),
    ...options,
  })
}
export function useCannibalization(r: Rankings, query: KeywordTableQuery, page: number) {
  const api = useDepthApi()
  const json = { ...selection(query), page, pageSize: 25 as const }
  return useQuery({
    queryKey: [...r.scope, 'cannibalization', json],
    queryFn: ({ signal }) => api.cannibalization(json, signal),
    ...options,
  })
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
export function useCompetitorHeatmap(r: Rankings, query: KeywordTableQuery) {
  const api = useDepthApi()
  const json = { ...omit(query, 'facets'), pageSize: pageSize(query.pageSize) }
  return useQuery({
    queryKey: [...r.scope, 'competitor-heatmap', json],
    queryFn: ({ signal }) => api.competitorHeatmap(json, signal),
    ...options,
  })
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
    ...omit(query, 'facets'),
    pageSize: pageSize(pick.pageSize ?? query.pageSize),
    ...(pick.type ? { type: pick.type } : {}),
    ...(pick.changed ? { changed: true } : {}),
  }
  return useQuery({
    queryKey: [...r.scope, 'serp-keywords', json],
    queryFn: ({ signal }) => api.serpKeywords(json, signal),
    ...options,
  })
}
