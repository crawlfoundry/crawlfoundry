import { useQuery } from '@tanstack/react-query'
import { api } from './api.ts'
import { useConnect } from './connect-api.ts'
import { adminChecks } from './admin-checks.ts'
import { useMailSettings } from './admin-mail.tsx'
import { useSessionPage } from './context.ts'
import { useProviderSettings } from './instance-providers.tsx'

export function useOperatorStatus() {
  const { data, generation } = useSessionPage()
  const session = data.identity.session
  return useQuery({
    queryKey: ['operator', session, generation],
    queryFn: ({ signal }) => api.status(session, signal),
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
  })
}

// An older answer never stands in for a check that just failed.
const fresh = <T>(query: { isError: boolean; fetchStatus: string; data: T | undefined }) =>
  query.isError || query.fetchStatus === 'paused' ? undefined : query.data

// The state every page of the admin area shares: navigation, overview and details.
export function useAdmin() {
  const { data: page } = useSessionPage()
  const status = useOperatorStatus()
  const providers = useProviderSettings(page.identity.session).settings
  const { settings: mail } = useMailSettings()
  // Only an installation of its own has this. Elsewhere it stays empty.
  const connect = useConnect()
  const sources = [status, providers, mail]
  const data = {
    status: fresh(status),
    providers: fresh(providers),
    mail: fresh(mail),
    connect: connect.view,
  }
  return {
    ...data,
    connect,
    now: status.dataUpdatedAt,
    checks: adminChecks(data, status.dataUpdatedAt),
    loading:
      sources.some((source) => source.isLoading && source.fetchStatus !== 'paused') ||
      connect.query.isLoading,
    busy: sources.some((source) => source.isFetching),
    refresh: () => Promise.all(sources.map((source) => source.refetch())),
  }
}
export type Admin = ReturnType<typeof useAdmin>
