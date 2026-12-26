import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'

// A saved profile bumps the site revision. Keep the dialog mounted during
// revalidation, but never carry choices across sites, identities or grants.
export function useAuditOptions<T>(
  kind: 'audit-preferences' | 'audit-exceptions' | 'public-https',
  read: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const { site, generation } = usePage()
  const scope = [
    'feature',
    generation,
    site.workspaceId,
    site.accessRevision,
    site.organizationId,
    site.domain,
    kind,
  ]
  const queryKey = [...scope, site.revision]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(signal),
    enabled,
    gcTime: 0,
    retry: false,
    placeholderData: (data, old) =>
      scope.every((value, i) => old?.queryKey[i] === value) ? data : undefined,
  })
  return { query, queryKey }
}

export function useAuditRules(enabled = true) {
  const { client } = usePage()
  const cache = useQueryClient()
  const { query, queryKey } = useAuditOptions('audit-preferences', client.auditPreferences, enabled)
  const { run, busy, error, dismiss } = useCommand()
  const settings = query.data?.canManage ? query.data.settings : undefined
  function save(input: SaveAuditPreferences, done: () => void) {
    if (busy || query.isPlaceholderData || !settings || settings.revision !== input.revision) return
    run(
      async () => {
        try {
          return await client.saveAuditPreferences(input)
        } catch (failure) {
          query.refetch().catch(() => undefined)
          throw failure
        }
      },
      (next) => {
        cache.setQueryData(queryKey, next)
        done()
      },
    )
  }
  return { query, settings, busy, error, dismiss, save }
}
