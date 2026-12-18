import type { Filter } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export function useLibrary(filter: Filter, enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    // The part keeps the shown rows while another page, sort, size or filter loads.
    ['library', { part: 'library', ...filter }],
    async (signal) => {
      const data = await client.library(filter, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      if (data.page !== filter.page) throw new RequestError('conflict')
      return data
    },
    enabled,
  )
}
