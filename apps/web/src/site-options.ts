import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePage } from './context.ts'

export function useSiteOptions() {
  const { client, site, generation } = usePage()
  const query = useQuery({
    queryKey: ['preferences', generation, site.workspaceId, site.accessRevision],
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
      refetch().catch(() => undefined)
    }
  }, [site.revision, refetch])
  return query
}
