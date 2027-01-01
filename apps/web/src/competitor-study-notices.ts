import { useQuery, useQueryClient } from '@tanstack/react-query'
import { competitorStudyApi } from './competitor-study-api.ts'
import { useSessionPage } from './context.ts'

// New winners of the watched competitors of the open website.
export function useStudyNotices() {
  const { t, data, site, generation, href, openSite } = useSessionPage()
  const cache = useQueryClient()
  const on = !!site && site.modules?.includes('keywords') === true
  const key = ['study-notices', generation, site?.workspaceId, site?.accessRevision]
  const query = useQuery({
    queryKey: key,
    enabled: on,
    queryFn: ({ signal }) => competitorStudyApi(data.identity.session, site!).notices(signal),
    staleTime: 10_000,
    refetchInterval: 60_000,
    retry: false,
  })
  if (!site || !on) return []
  const api = competitorStudyApi(data.identity.session, site)
  return (query.data?.items ?? []).map(({ id, number, host, count, day }) => {
    const view = { cpView: 'studies' as const, cpStudy: number }
    const title = t('cyNotice', { count, host })
    return {
      id,
      at: Date.parse(day),
      unread: true,
      title,
      hint: title,
      detail: site.domain,
      href: href('/domains', { site: site.workspaceId, ...view }),
      open: () => openSite(site, '/domains', view),
      mark: async () => {
        await api.seen(id)
        await cache.invalidateQueries({ queryKey: key })
      },
    }
  })
}
