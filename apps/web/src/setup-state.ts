import { useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import type { SignupRequests } from '@crawlfoundry/contracts/signup'
import { api, RequestError } from './api.ts'
import { useConnect } from './connect-api.ts'
import { useSessionPage } from './context.ts'
import { useGithubSetup } from './repository-api.ts'
import { keepStep } from './setup-progress.ts'
import { setupApi } from './setup-api.ts'

const plain = { retry: false } as const

// How far the first setup is. Finished installations never see it again.
export function useSetupProgress(enabled = true) {
  const { session } = useSessionPage().data.identity
  const queries = useQueryClient()
  const client = useMemo(() => setupApi(session), [session])
  const queryKey = ['operator-setup', session]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.progress(signal),
    enabled,
    ...plain,
  })
  return {
    query,
    async save(change: (progress: SetupProgress) => SetupProgress) {
      const known = queries.getQueryData<SetupProgress>(queryKey) ?? (await client.progress())
      const next = await keepStep(known, change, { keep: client.keep, progress: client.progress })
      queries.setQueryData(queryKey, next)
      return next
    },
  }
}

// Everything the pages and the tiles tell about this installation.
export function useSetupData(mode: SetupProgress['mode'] | undefined) {
  const { data, feed } = useSessionPage()
  const { session } = data.identity
  const queries = useQueryClient()
  const client = useMemo(() => setupApi(session), [session])
  const keys = {
    modules: ['operator-setup-modules', session],
    services: ['operator-setup-services', session],
    sources: ['operator-setup-sources', session],
    registration: ['operator-registration', session],
  }
  const modules = useQuery({
    queryKey: keys.modules,
    queryFn: ({ signal }) => client.modules(signal),
    ...plain,
  })
  const services = useQuery({
    queryKey: keys.services,
    queryFn: ({ signal }) => client.services(signal),
    ...plain,
  })
  const sources = useQuery({
    queryKey: keys.sources,
    queryFn: ({ signal }) => client.sources(signal),
    ...plain,
  })
  const registration = useQuery({
    queryKey: keys.registration,
    queryFn: ({ signal }) => client.registration(signal),
    ...plain,
  })
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const connect = useConnect()
  const github = useGithubSetup()
  const stored = async (next: SignupRequests) => {
    queries.setQueryData(keys.registration, next)
    // The entry pages read who may create an account and which links stand there.
    await queries.invalidateQueries({ queryKey: ['capabilities'] })
  }
  return {
    mode,
    modules,
    services,
    sources,
    registration,
    capabilities,
    connect,
    github,
    // Switches only what was switched here, whatever somebody else changed meanwhile.
    async setModules(wanted: readonly Feature[], applyExisting: boolean) {
      const first = modules.data
      if (!first) throw new RequestError('unavailable')
      const on = (list: readonly Feature[], feature: Feature) => list.includes(feature)
      const send = async () => {
        for (let now = first, attempt = 1; ; attempt++) {
          const { version, available, enabled } = now
          const next = available.filter((feature) =>
            on(wanted, feature) === on(first.enabled, feature)
              ? on(enabled, feature)
              : on(wanted, feature),
          )
          try {
            return await client.setModules({ version, enabled: next, applyExisting })
          } catch (error) {
            if (!(error instanceof RequestError) || error.code !== 'conflict' || attempt === 3)
              throw error
            now = await client.modules()
          }
        }
      }
      // A module that goes away takes its pages along, so the access is read again.
      const next = await (applyExisting && data.sites.length ? feed.own(send) : send())
      queries.setQueryData(keys.modules, next)
    },
    async register(chosen: SignupRequests['way']) {
      await stored(await client.register(chosen))
    },
    async link(links: SignupRequests['links']) {
      await stored(await client.link(links))
    },
    async suggest(enabled: boolean) {
      await client.suggest(enabled)
      await services.refetch()
    },
    // After a window has stored an access.
    async changed() {
      await Promise.all([sources.refetch(), capabilities.refetch(), connect.query.refetch()])
    },
  }
}
export type SetupData = ReturnType<typeof useSetupData>
