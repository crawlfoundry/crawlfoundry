import { useMemo } from 'react'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { checkResult } from '@crawlfoundry/contracts/domain-check-result'
import type { CheckEntry, CheckKind, CheckPage } from '@crawlfoundry/contracts/domain-checks'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { checksApi } from './checks-api.ts'
import { useSessionPage } from './context.ts'

const pollMs = 3000
type Session = Pick<ReturnType<typeof useSessionPage>, 'data' | 'generation'>
const scopeOf = ({ data, generation }: Session, team: Organization) => ({
  api: checksApi(data.identity.session, team),
  key: ['checks', generation, team.organizationId, team.accessRevision],
})
const useScope = (team: Organization) => scopeOf(useSessionPage(), team)
export const useChecksApi = (team: Organization) => useScope(team).api

const termsOf = ({ api, key }: ReturnType<typeof scopeOf>, kind: CheckKind) =>
  queryOptions({
    queryKey: [...key, 'terms', kind],
    queryFn: ({ signal }) => api.terms(kind, signal),
    retry: false,
  })
export const useCheckTerms = (team: Organization, kind: CheckKind, enabled = true) =>
  useQuery({ ...termsOf(useScope(team), kind), enabled })
// The first of these organizations that may buy right now, asked one after the other.
// null: none of them. undefined: not known yet.
export function useBuyer(teams: Organization[], kind: CheckKind, enabled: boolean) {
  const page = useSessionPage()
  const queries = useQueryClient()
  return useQuery({
    queryKey: ['check-buyer', page.generation, kind, teams.map((team) => team.organizationId)],
    queryFn: async ({ signal }) => {
      for (const team of teams) {
        if (signal.aborted) break
        const terms = await queries.fetchQuery(termsOf(scopeOf(page, team), kind)).catch(() => undefined)
        if (terms?.mayBuy && terms.blocked === null) return team.organizationId
      }
      return null
    },
    enabled,
    staleTime: Infinity,
    gcTime: 0,
  }).data
}
// `site` keeps the list to the checks of one website.
export function useCheckList(
  team: Organization,
  kind: CheckKind,
  page: number,
  site: WorkspaceId | null,
  enabled = true,
) {
  const { api, key } = useScope(team)
  return useQuery({
    enabled,
    queryKey: [...key, 'list', kind, site, page],
    queryFn: ({ signal }) => api.list({ kind, page, site }, signal),
    placeholderData: (before) => before,
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => item.state === 'running') ? pollMs : false,
    retry: false,
    gcTime: 0,
  })
}
export function useCheckEntry(team: Organization, number: number, site: WorkspaceId | null) {
  const { api, key } = useScope(team)
  return useQuery({
    queryKey: [...key, 'entry', number, site],
    queryFn: ({ signal }) => api.entry({ number, site }, signal),
    refetchInterval: ({ state }) => (state.data?.state === 'running' ? pollMs : false),
    retry: false,
    gcTime: 0,
  })
}

// The first page of every part shows at once, the long lists follow a few at a time.
const parallel = 4
export function useCheckResult(team: Organization, entry: CheckEntry) {
  const { api, key } = useScope(team)
  const parts = Object.entries(entry.modules ?? {})
  const wanted = (first: boolean) =>
    parts.flatMap(([module, { pages }]) =>
      Array.from({ length: first ? 1 : pages - 1 }, (_, i) => ({ module, page: i + (first ? 1 : 2) })),
    )
  const load = async (first: boolean, signal: AbortSignal) => {
    const open = wanted(first)
    const pages: CheckPage[] = []
    const next = async (): Promise<void> => {
      const item = open.shift()
      if (!item) return
      pages.push(await api.page({ number: entry.number, ...item }, signal))
      return next()
    }
    await Promise.all(Array.from({ length: parallel }, next))
    return pages
  }
  // A longer list is another state of the check, so it loads again.
  const stamp = parts.map(([module, { pages, rows, day }]) => [module, pages, rows, day].join(':'))
  const settled = entry.state !== 'running' && parts.length > 0
  const options = { staleTime: Infinity, retry: false, gcTime: 0 } as const
  const first = useQuery({
    ...options,
    queryKey: [...key, 'result', entry.number, stamp, 'first'],
    queryFn: ({ signal }) => load(true, signal),
    enabled: settled,
  })
  const long = settled && wanted(false).length > 0
  const rest = useQuery({
    ...options,
    queryKey: [...key, 'result', entry.number, stamp, 'rest'],
    queryFn: ({ signal }) => load(false, signal),
    enabled: long && first.isSuccess,
  })
  const failed = first.isError ? first : rest.isError ? rest : undefined
  const result = useMemo(
    // Null when nothing is left to show.
    () => (first.data ? checkResult(entry, [...first.data, ...(rest.data ?? [])]) : undefined),
    [entry, first.data, rest.data],
  )
  // The raw rows leave after 183 days. The totals of the links stay longer.
  const gone = [first.data, rest.data].some((pages) => pages?.some((page) => page.body === null))
  const loadingRest = long && !rest.data && !rest.isError
  const ready = loadingRest || failed || gone ? undefined : result
  return { result, gone, loadingRest, failed, ready }
}
