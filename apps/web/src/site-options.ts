import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage } from './context.ts'

function useOptionsKey() {
  const { site, generation } = usePage()
  return ['preferences', generation, site.workspaceId, site.accessRevision]
}
// The answer of a saved change is the newest state, so the page shows it at once.
export function useKeepOptions() {
  const queries = useQueryClient()
  const key = useOptionsKey()
  return (settings: Settings) => {
    queries.setQueryData(key, settings)
  }
}

export function useSiteOptions(enabled = true) {
  const { client, site } = usePage()
  const query = useQuery({
    enabled,
    queryKey: useOptionsKey(),
    queryFn: ({ signal }) => client.settings(signal),
    retry: false,
    gcTime: 0,
    staleTime: 15000,
  })
  const { refetch } = query
  const revision = useRef(site.revision)
  useEffect(() => {
    if (revision.current !== site.revision) {
      revision.current = site.revision
      if (enabled) refetch().catch(() => undefined)
    }
  }, [site.revision, refetch, enabled])
  return query
}
