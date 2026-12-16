import type { Index } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { latestBacklinks } from './domain-overview-data.ts'
import { useSiteQuery } from './feature-state.tsx'

// Imports are listed by save time. A later import can contain older evidence.
export function useLatestBacklinks(enabled = true, first?: Index) {
  const { site, client } = usePage()
  return useSiteQuery(
    ['latest-backlinks'],
    async (signal) => {
      const snapshot = await latestBacklinks(
        site,
        (page) =>
          page === 1 && first ? Promise.resolve(first) : client.browse({ kind: 'links', page }, signal),
        (id) => client.document('links', id, signal),
      )
      if (snapshot === undefined) throw new RequestError('proxy')
      return snapshot
    },
    enabled && site.modules?.includes('backlinks') === true,
  )
}
