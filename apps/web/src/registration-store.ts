import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { SignupApi } from '@crawlfoundry/server/signup'
import type { WelcomeApi } from '@crawlfoundry/server/welcome'
import { SignupRequests, WelcomeOverview } from '@crawlfoundry/contracts/signup'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

const registration = hc<SignupApi>('/').api.v1.operator.registration
const welcome = hc<WelcomeApi>('/').api.v1.operator.welcome

// One request at a time. Its answer is the new state of the page.
function useStored<T>(name: string, load: (init: RequestInit) => Promise<T>, enabled: boolean) {
  const { session } = useSessionPage().data.identity
  const queryKey = [name, session]
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => load({ signal }),
    enabled,
    retry: false,
    gcTime: 0,
  })
  const store = async (request: Promise<T>) => {
    queries.setQueryData(queryKey, await request)
    // The entry pages read whether an account can be created.
    await queries.invalidateQueries({ queryKey: ['capabilities'] })
  }
  return {
    query,
    store,
    busy,
    error,
    clear: () => setError(undefined),
    again: () => {
      query.refetch().catch(() => undefined)
    },
    save: (request: Promise<T>, done?: () => void) => {
      setBusy(true)
      setError(undefined)
      store(request)
        .then(() => done?.())
        .catch((e: unknown) => setError(errorLabel(e)))
        .finally(() => setBusy(false))
    },
  }
}
const useHeaders = () => ({
  headers: { 'X-Crawl-Session': useSessionPage().data.identity.session },
})

export function useSignups(enabled = true) {
  const auth = useHeaders()
  const stored = useStored(
    'operator-registration',
    (init) => read(registration.$get({}, { ...auth, init }), SignupRequests),
    enabled,
  )
  return {
    ...stored,
    allow: (allowed: boolean) => read(registration.$post({ json: { allowed } }, auth), SignupRequests),
    link: (json: Parameters<typeof registration.links.$post>[0]['json']) =>
      read(registration.links.$post({ json }, auth), SignupRequests),
    decide: (id: string, approve: boolean) =>
      read(registration[':id'].$post({ param: { id }, json: { approve } }, auth), SignupRequests),
  }
}

export function useWelcome(enabled = true) {
  const auth = useHeaders()
  const stored = useStored(
    'operator-welcome',
    (init) => read(welcome.$get({}, { ...auth, init }), WelcomeOverview),
    enabled,
  )
  return {
    ...stored,
    set: (json: Parameters<typeof welcome.$post>[0]['json']) =>
      read(welcome.$post({ json }, auth), WelcomeOverview),
    decide: (userId: string, json: Parameters<(typeof welcome)[':userId']['$post']>[0]['json']) =>
      read(welcome[':userId'].$post({ param: { userId }, json }, auth), WelcomeOverview),
  }
}
