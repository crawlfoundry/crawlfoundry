import { useQuery } from '@tanstack/react-query'
import { api } from './api.ts'
import { useConnect } from './connect-api.ts'
import { adminChecks } from './admin-checks.ts'
import { backupMoves } from './backup-state.ts'
import { useMailSettings } from './mail-store.ts'
import { useSessionPage } from './context.ts'
import { useProviderSettings } from './provider-store.ts'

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

function useBackup() {
  const { data, generation } = useSessionPage()
  const session = data.identity.session
  return useQuery({
    queryKey: ['operator-backup', session, generation],
    queryFn: ({ signal }) => api.backup(session, signal),
    refetchInterval: ({ state }) => (backupMoves(state.data) ? 4000 : 15000),
    retry: false,
    gcTime: 0,
  })
}

// An older answer never stands in for a check that just failed.
const fresh = <T>(query: { isError: boolean; fetchStatus: string; data: T | undefined }) =>
  query.isError || query.fetchStatus === 'paused' ? undefined : query.data

// The state every page of the operator shares: navigation, overview and details.
export function useAdmin() {
  const { data: page } = useSessionPage()
  const status = useOperatorStatus()
  const backup = useBackup()
  const providers = useProviderSettings(page.identity.session).settings
  const { settings: mail } = useMailSettings()
  // Only an installation of its own has this. Elsewhere it stays empty.
  const connect = useConnect()
  const sources = [status, backup, providers, mail]
  const data = {
    status: fresh(status),
    backup: fresh(backup),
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
    readBackup: () => backup.refetch(),
    refresh: () => Promise.all(sources.map((source) => source.refetch())),
  }
}
export type Admin = ReturnType<typeof useAdmin>
