import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  hashKey,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import type {
  CandidatePage,
  CandidateQuery,
  DiscoveryOrder,
  DiscoveryOrders,
  QuoteDiscovery,
  StartMarket,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import { keywordDiscoveryApi } from './keyword-discovery-api.ts'
import { active } from './keyword-discovery-result.ts'

// Queries of one workspace's keyword research. Every key starts with the session
// generation and the workspace, so another workspace never reuses rows.
export function useDiscovery() {
  const { data, site, generation } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  const api = useMemo(() => keywordDiscoveryApi(session, site), [session, workspaceId, accessRevision])
  const scope = useMemo(
    () => ['discovery', generation, workspaceId, accessRevision] as const,
    [generation, workspaceId, accessRevision],
  )
  return { api, scope }
}
export type Discovery = ReturnType<typeof useDiscovery>

// A late reply can refresh the data, but must not close a newer window or navigate away.
export function useResearchOpen() {
  const open = useRef(true)
  useLayoutEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  return open
}

export function useRuns({ api, scope }: Discovery) {
  return useQuery({
    queryKey: [...scope, 'runs'],
    queryFn: ({ signal }) => api.list(signal),
    retry: false,
    staleTime: 10000,
  })
}

// One page of the run list, newest first, paged on the server.
export function useRunPage({ api, scope }: Discovery, page: number, pageSize: number) {
  return useQuery({
    queryKey: [...scope, 'runs', 'page', page, pageSize],
    queryFn: ({ signal }) => api.listPage({ page, pageSize }, signal),
    retry: false,
    staleTime: 10000,
    placeholderData: (last, before) =>
      scope.every((part, i) => before?.queryKey[i] === part) ? last : undefined,
    refetchInterval: (query) =>
      query.state.data?.runs.some((r) => r.state === 'collecting') ? 3000 : false,
  })
}

const collecting = (run: RunSummary | undefined) =>
  run?.state === 'collecting' ||
  !!run?.sources.some((s) => s.state === 'queued' || s.state === 'running')
export function useRun({ api, scope }: Discovery, number: number | undefined) {
  return useQuery({
    queryKey: [...scope, 'run', number],
    queryFn: ({ signal }) => api.get(number ?? 0, signal),
    enabled: number !== undefined,
    retry: false,
    // Free sources keep arriving for a few seconds after the start.
    refetchInterval: (query) => (collecting(query.state.data) ? 1500 : false),
  })
}
export const isCollecting = collecting

// Counts can change during collection. Never offer rows from another run or access scope.
function sameRun(scope: Discovery['scope'], run: RunSummary | undefined, key?: readonly unknown[]) {
  return !!run && !!key && key[scope.length + 1] === run.number && scope.every((v, i) => key[i] === v)
}

const candidateOptions = (
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  query: CandidateQuery,
) => {
  const { sort, desc, ...filter } = query
  return queryOptions({
    // The run's counts are part of the key: new candidates or readings reload the page.
    queryKey: [...scope, 'candidates', run?.number, run?.candidates, run?.measured, sort, desc, filter],
    queryFn: ({ signal }) => api.candidates(run?.number ?? 0, query, signal),
    enabled: !!run,
    retry: false,
  })
}
export function useCandidates(discovery: Discovery, run: RunSummary | undefined, query: CandidateQuery) {
  const options = candidateOptions(discovery, run, query)
  return useQuery({
    ...options,
    // Keep the table in place while sorting, but never show another selection.
    placeholderData: (last, before) =>
      sameRun(discovery.scope, run, before?.queryKey) &&
      hashKey([before?.queryKey.at(-1)]) === hashKey([options.queryKey.at(-1)])
        ? last
        : undefined,
  })
}
// Several pages at once. A page that is not here yet is undefined.
export function useCandidatePages(
  discovery: Discovery,
  run: RunSummary | undefined,
  queries: CandidateQuery[],
) {
  return useQueries({
    queries: queries.map((query) => candidateOptions(discovery, run, query)),
    combine: allPages,
  })
}
const allPages = (results: UseQueryResult<CandidatePage>[]) => ({
  pages: results.map((result) => result.data),
  failed: results.find((result) => result.isError),
})
export function useTopics({ api, scope }: Discovery, run: RunSummary | undefined, enabled = true) {
  return useQuery({
    queryKey: [...scope, 'topics', run?.number, run?.state, run?.candidates, run?.measured],
    queryFn: ({ signal }) => api.topics(run?.number ?? 0, signal),
    enabled: !!run && enabled,
    retry: false,
    placeholderData: (last, before) => (sameRun(scope, run, before?.queryKey) ? last : undefined),
  })
}
export function useModels({ api, scope }: Discovery, enabled: boolean) {
  return useQuery({
    queryKey: [...scope, 'models'],
    queryFn: ({ signal }) => api.models(signal),
    enabled,
    retry: false,
    staleTime: 60000,
  })
}
// Countries and languages with stored answers of AI systems.
export function useQuestionSources({ api, scope }: Discovery, enabled: boolean) {
  return useQuery({
    queryKey: [...scope, 'question-sources'],
    queryFn: ({ signal }) => api.questionSources(signal),
    enabled,
    retry: false,
    staleTime: 300000,
  })
}
// Known only after the answer. While it loads or fails, nothing is ruled out.
export const withoutModels = (list: { models: unknown[] } | undefined) => list?.models.length === 0
// Known competitors of the website, free, for the competitor purchase.
export function useCompetitors({ api, scope }: Discovery, enabled: boolean) {
  return useQuery({
    queryKey: [...scope, 'competitors'],
    queryFn: ({ signal }) => api.competitors(signal),
    enabled,
    retry: false,
    staleTime: 300000,
  })
}
// Search Console queries of the website as starting points, free.
export function useStarts({ api, scope }: Discovery, enabled: boolean, region?: StartMarket) {
  return useQuery({
    queryKey: [...scope, 'starts', region],
    queryFn: ({ signal }) => api.starts(signal, region),
    enabled,
    retry: false,
    staleTime: 300000,
  })
}
// Reading a button or dialog never creates an offer or imports stored data.
export function usePrice(
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  request: QuoteDiscovery | undefined,
) {
  const query = useQuery({
    queryKey: [...scope, 'price', run?.number, run?.id, run?.candidates, run?.measured, request],
    queryFn: ({ signal }) => api.preview(run?.number ?? 0, request ?? { kind: 'metrics' }, signal),
    enabled: !!run && run.state === 'ready' && !!request,
    retry: false,
    refetchInterval: (query) => (query.state.data?.blocked === 'pending' ? 10000 : false),
    staleTime: 8 * 60000,
  })
  const pending = query.data?.blocked === 'pending'
  return { ...query, data: query.isError || (query.isFetching && !pending) ? undefined : query.data }
}
// The highest competitor price before a domain is chosen. Creates no offer.
export function useCompetitorPrice(
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  enabled: boolean,
  gapOnly = false,
) {
  return useQuery({
    queryKey: [...scope, 'competitor-price', run?.number, run?.candidates, run?.hidden, gapOnly],
    queryFn: ({ signal }) => api.price(run?.number ?? 0, { kind: 'competitor', gapOnly }, signal),
    enabled: !!run && run.state === 'ready' && enabled,
    retry: false,
    staleTime: 8 * 60000,
  })
}
// Position history, related keywords and questions of one candidate. Free.
export function useDetail({ api, scope }: Discovery, run: number, key: string) {
  return useQuery({
    queryKey: [...scope, 'detail', run, key],
    queryFn: ({ signal }) => api.detail(run, key, signal),
    retry: false,
    staleTime: 60000,
  })
}
// The purchases of a run. While one is running, the list follows its progress.
export function useOrders({ api, scope }: Discovery, run: number | undefined) {
  return useQuery({
    queryKey: [...scope, 'orders', run],
    queryFn: ({ signal }) => api.orders(run ?? 0, signal),
    enabled: run !== undefined,
    retry: false,
    refetchInterval: (query) => (query.state.data?.orders.some(active) ? 1500 : false),
  })
}
// A placed purchase is in the list at once, before the next answer of the server.
export function usePlaced({ scope }: Discovery) {
  const client = useQueryClient()
  return (order: DiscoveryOrder) => {
    const key = [...scope, 'orders', order.run]
    client.setQueryData<DiscoveryOrders>(key, (last) => ({
      run: order.run,
      orders: [order, ...(last?.orders ?? []).filter((o) => o.id !== order.id)],
    }))
    client.invalidateQueries({ queryKey: key }).catch(() => undefined)
  }
}
// After a purchase or a save: reload what the run shows.
export function useRefresh({ scope }: Discovery) {
  const client = useQueryClient()
  return () => {
    client.invalidateQueries({ queryKey: [...scope] }).catch(() => undefined)
  }
}
