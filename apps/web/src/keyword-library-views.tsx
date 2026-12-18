import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export function useKeywordViews(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-views'],
    async (signal) => {
      const res = await client.keywordViews(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}
