import { useMemo } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  CandidateQuery,
  DiscoveryOrder,
  QuoteDiscovery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { keywordDiscoveryApi } from './keyword-discovery-api.ts'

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
    placeholderData: (last) => last,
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

export function useCandidates(
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  query: CandidateQuery,
) {
  return useQuery({
    // The run's counts are part of the key: new candidates or readings reload the page.
    queryKey: [...scope, 'candidates', run?.number, run?.candidates, run?.measured, query],
    queryFn: ({ signal }) => api.candidates(run?.number ?? 0, query, signal),
    enabled: !!run,
    retry: false,
    placeholderData: keepPreviousData,
  })
}
export function useTopics({ api, scope }: Discovery, run: RunSummary | undefined, enabled = true) {
  return useQuery({
    queryKey: [...scope, 'topics', run?.number, run?.candidates, run?.measured],
    queryFn: ({ signal }) => api.topics(run?.number ?? 0, signal),
    enabled: !!run && enabled,
    retry: false,
    placeholderData: keepPreviousData,
  })
}
export function useFanout({ api, scope }: Discovery, run: RunSummary | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...scope, 'fanout', run?.number, run?.candidates],
    queryFn: ({ signal }) => api.fanout(run?.number ?? 0, signal),
    enabled: !!run && enabled,
    retry: false,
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
export function useStarts({ api, scope }: Discovery, enabled: boolean) {
  return useQuery({
    queryKey: [...scope, 'starts'],
    queryFn: ({ signal }) => api.starts(signal),
    enabled,
    retry: false,
    staleTime: 300000,
  })
}
// A price for a button. Quotes are free and valid ten minutes, a fresh one is
// fetched again right before a purchase.
export function usePrice(
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  request: QuoteDiscovery | undefined,
) {
  return useQuery({
    queryKey: [...scope, 'price', run?.number, run?.candidates, run?.measured, request],
    queryFn: () => api.quote(run?.number ?? 0, request ?? { kind: 'metrics' }),
    enabled: !!run && run.state === 'ready' && !!request,
    retry: false,
    staleTime: 8 * 60000,
  })
}
// The highest competitor price before a domain is chosen. Creates no offer.
export function useCompetitorPrice(
  { api, scope }: Discovery,
  run: RunSummary | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...scope, 'competitor-price', run?.number],
    queryFn: ({ signal }) => api.price(run?.number ?? 0, { kind: 'competitor' }, signal),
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
export const unavailable = (error: unknown) =>
  error instanceof RequestError && error.code === 'unavailable'

export const finished = (order: DiscoveryOrder) =>
  ['completed', 'partial', 'failed', 'unresolved', 'expired'].includes(order.state)
export function useOrders({ api, scope }: Discovery, run: number | undefined, watching: boolean) {
  return useQuery({
    queryKey: [...scope, 'orders', run],
    queryFn: ({ signal }) => api.orders(run ?? 0, signal),
    enabled: run !== undefined,
    retry: false,
    refetchInterval: watching ? 1500 : false,
  })
}
// After a purchase or a save: reload what the run shows.
export function useRefresh({ scope }: Discovery) {
  const client = useQueryClient()
  return () => {
    client.invalidateQueries({ queryKey: [...scope] }).catch(() => undefined)
  }
}
