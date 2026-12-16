import { useQueryClient } from '@tanstack/react-query'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'

// Keep addresses in this tab's short-lived query cache. A copied route or a
// change of access or Google account must never restore the selection.
export function useInspectionDraft() {
  const { generation, site, openSite, search } = usePage()
  const queries = useQueryClient()
  const key = (source: Connection, entry: string) => [
    'inspection-draft',
    generation,
    site.workspaceId,
    site.accessRevision,
    source.id,
    source.createdAt,
    source.target,
    entry,
  ]
  return {
    open(source: Connection, addresses: string) {
      const entry = crypto.randomUUID()
      queries.setQueryData(key(source, entry), addresses)
      openSite(site, '/audit', { ansicht: 'index', entry })
    },
    initial(source: Connection | undefined) {
      if (!source) return
      return search.entry ? queries.getQueryData<string>(key(source, search.entry)) : search.term
    },
  }
}
