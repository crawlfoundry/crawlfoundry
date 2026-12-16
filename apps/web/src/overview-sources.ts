import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { Filter } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { useLatestBacklinks } from './backlinks-source.ts'

function scoped<T extends { workspaceId: string }>(record: T, workspace: string) {
  if (record.workspaceId !== workspace) throw new RequestError('proxy')
  return record
}

export function useSource(feature: SourceFeature) {
  const { site, client } = usePage()
  return useSiteQuery(
    ['source', feature],
    async (signal) => {
      const state = scoped(await client.source(feature, signal), site.workspaceId)
      if (state.feature !== feature) throw new RequestError('proxy')
      return state
    },
    site.modules?.includes(feature) === true,
  )
}

const library: Filter = { page: 1, order: 'changed', desc: true }
const tracking: Filter = { page: 1, order: 'position', desc: false, tracked: true }
const prompts = { page: 1 }
const competitors = { kind: 'competitor', page: 1 } as const

// Only read the active workspace's stored reports. No refresh, suggestions or provider calls.
export function useOverviewData() {
  const { site, client } = usePage()
  const enabled = (module: Feature) => site.modules?.includes(module) === true
  const workspace = site.workspaceId
  const traffic = useSource('monitoring')
  const search = useSource('googleSearch')
  const keywords = useSiteQuery(
    ['library', library],
    async (signal) => scoped(await client.library(library, signal), workspace),
    enabled('keywords'),
  )
  const rankings = useSiteQuery(
    ['library', tracking],
    async (signal) => scoped(await client.library(tracking, signal), workspace),
    enabled('keywords') && Boolean(keywords.data?.tracked),
  )
  const rivals = useSiteQuery(
    ['documents', competitors],
    async (signal) => {
      const index = scoped(await client.browse(competitors, signal), workspace)
      if (index.items.some((item) => item.kind !== 'competitor' || item.workspaceId !== workspace))
        throw new RequestError('proxy')
      return index
    },
    enabled('competition'),
  )
  const visibility = useSiteQuery(
    ['visibility', prompts],
    async (signal) => {
      const result = scoped(await client.visibility(prompts, signal), workspace)
      if (result.questions.some((item) => item.workspaceId !== workspace))
        throw new RequestError('proxy')
      return result
    },
    enabled('visibility'),
  )
  const links = useLatestBacklinks()

  const checks = [
    ['monitoring', traffic],
    ['googleSearch', search],
    ['keywords', keywords],
    ['rankings', rankings],
    ['competition', rivals],
    ['visibility', visibility],
    ['backlinks', links],
  ] as const
  const queries = checks.filter(([, query]) => query.isEnabled)
  const errors = queries.filter(([, query]) => query.isError)
  const loading = queries.some(([, query]) => query.isLoading)
  // Never substitute example figures for a configured, pending or failed measurement.
  const sample =
    queries.every(([, query]) => query.isSuccess) &&
    !site.latest &&
    !site.operations.length &&
    !site.indicators?.traffic &&
    !site.indicators?.search &&
    !traffic.data?.source &&
    !search.data?.source &&
    !keywords.data?.total &&
    !rivals.data?.total &&
    !visibility.data?.total &&
    !links.data

  return {
    loading,
    problem: errors[0]?.[1],
    unavailable: errors.map(([area]) => area),
    retry: () => {
      for (const [, query] of errors) query.refetch().catch(() => undefined)
    },
    sample,
    traffic: traffic.data?.source,
    search: search.data?.source,
    keywords: keywords.data,
    rankings: rankings.data,
    rivals: rivals.data,
    visibility: visibility.data,
    links: links.data?.body,
  }
}
