import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { Connection, SourceFeature } from '@crawlfoundry/contracts/sources'
import { api } from './api.ts'
import type { ConnectVisit } from './connect-visit.ts'
import { usePage } from './context.ts'
import { googleRow, returnedAccount, type GoogleRow, type GoogleService } from './google-rows.ts'

export const googleProviders = ['gsc', 'ga4'] as const satisfies GoogleProvider[]
export const googleFeatures = {
  gsc: 'googleSearch',
  ga4: 'monitoring',
} as const satisfies Record<GoogleProvider, SourceFeature>
export type GoogleShown = GoogleService & { row: GoogleRow }
// What somebody just connected or read again, before the next answer of the server names it.
export type GoogleJoined = Partial<Record<GoogleProvider, Connection>>

// What this website has connected so far, and what the Google accounts offer for it.
export function useGoogleServices({ provider, answer }: ConnectVisit, joined: GoogleJoined) {
  const { site, client, generation } = usePage()
  const [round, turn] = useState({ n: 0, fresh: false })
  const scope = ['google-window', generation, site.workspaceId] as const
  const lasting = { staleTime: Infinity, gcTime: 0, retry: false } as const
  const start = useQuery({
    queryKey: [...scope, 'start', provider],
    queryFn: async ({ signal, client: cache }) => {
      const { hosted } = await cache.ensureQueryData({
        queryKey: ['capabilities'],
        queryFn: api.capabilities,
      })
      // In Cloud each connection asks only for the service the customer selected.
      const services = hosted ? [provider] : googleProviders
      return Promise.all(
        services
          .filter((service) => site.modules?.includes(googleFeatures[service]))
          .map(async (service): Promise<GoogleService> => {
            const [list, { source }] = await Promise.all([
              client.googleAccounts(service, signal),
              client.source(googleFeatures[service], signal),
            ])
            return { provider: service, list, source }
          }),
      )
    },
    ...lasting,
  })
  const services = start.data?.map((service) => ({
    ...service,
    source: joined[service.provider] ?? service.source,
  }))
  const configured = services?.[0]?.list.configured === true
  const known = configured && services.some(({ list }) => list.accounts.length > 0)
  const choices = useQuery({
    queryKey: [...scope, 'choices', round],
    queryFn: ({ signal }) => client.googleChoices({ fresh: round.fresh }, signal),
    enabled: known,
    placeholderData: keepPreviousData,
    ...lasting,
  })
  const read = (service: GoogleService): GoogleShown => {
    const returned = returnedAccount(services ?? [], service.provider, answer?.google)
    // Nobody has to be asked while there is no account.
    if (!known && !service.source) return { ...service, row: { state: 'missing' } }
    const row = googleRow(service, choices.data?.[service.provider], returned)
    const again = choices.isPlaceholderData && row.state !== 'linked' && row.state !== 'taken'
    return { ...service, row: again ? { state: 'searching' } : row }
  }
  const rows = services?.map(read) ?? []
  return {
    start,
    choices,
    configured,
    // Whether it is known what the next step is.
    settled: !!start.data && (!known || !choices.isPending),
    // The service somebody came for stands first.
    rows: rows.toSorted((a, b) => Number(b.provider === provider) - Number(a.provider === provider)),
    // Accounts of both services share their names.
    accounts: services?.flatMap(({ list }) => list.accounts) ?? [],
    current: (service: GoogleProvider) => {
      const choice = choices.data?.[service]
      return choice?.ok ? (choice.found.current ?? undefined) : undefined
    },
    search: (fresh: boolean) => turn(({ n }) => ({ n: n + 1, fresh })),
  }
}
