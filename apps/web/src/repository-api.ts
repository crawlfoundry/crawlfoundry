import { useContext } from 'react'
import { hc } from 'hono/client'
import { z } from 'zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PackageId, Site } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { GithubSetup } from '@crawlfoundry/contracts/provider-settings'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import {
  GithubAccounts,
  GithubInviteLink,
  GithubManifest,
  GithubRemoved,
  type GithubRegistration,
  RepositoryProbe,
  RepositoryPublications,
  RepositoryResult,
  RepositorySettings,
  RepositoryView,
  type PublicationStage,
  type RepositoryAction,
  type RepositoryConnection,
} from '@crawlfoundry/contracts/repository'
import { read, RequestError } from './api.ts'
import { actionClient, optional } from './action-client.ts'
import { PageContext, usePage, useSessionPage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

const Address = z.object({ url: z.url() })

export type Place = Pick<Site, 'organizationId' | 'workspaceId' | 'accessRevision' | 'domain'>

// The open website, or in the settings of an organization the one named there.
function useRepositoryRoute(target?: Place) {
  const { data } = useSessionPage()
  const website = useContext(PageContext)
  const site = target ?? website?.site
  if (!site) throw new Error('Missing page context')
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  const base = '/workspaces/' + site.workspaceId
  // Every answer names its website. A foreign one never reaches the page.
  const own = <T extends { workspaceId: string }>(value: T) => {
    if (value.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return value
  }
  const post = (path: string, body: unknown) => send(base + path, { method: 'POST', body })
  return { send, base, own, post, site }
}

// Stored progress of every website change by task. Null from a server without
// the route. A task without an entry has no change that could go live.
export function usePublications(enabled = true) {
  const { send, base, own } = useRepositoryRoute()
  return useSiteQuery(
    ['publications'],
    async (signal) => {
      const view = await optional(read(send(base + '/publications', { signal }), RepositoryPublications))
      return view && new Map(own(view).publications.map((row) => [row.packageId as string, row]))
    },
    enabled,
  )
}
export type Publication = RepositoryPublications['publications'][number]

// Only a manager may read the connection. Null for everyone else and from a
// server without the route.
export function useRepository(enabled = true) {
  const { send, base, own } = useRepositoryRoute()
  return useSiteQuery(
    ['repository'],
    async (signal) => {
      try {
        const view = await optional(read(send(base + '/repository', { signal }), RepositoryView))
        return view && own(view)
      } catch (error) {
        if (error instanceof RequestError && error.code === 'forbidden') return null
        throw error
      }
    },
    enabled,
  )
}

// The connection of one website of an organization, for its settings.
export function useRepositoryOf(place: Place) {
  const { generation } = useSessionPage()
  const { send, base, own } = useRepositoryRoute(place)
  return useQuery({
    queryKey: ['feature', generation, place.workspaceId, place.accessRevision, 'repository-of'],
    queryFn: async ({ signal }) =>
      own(await read(send(base + '/repository', { signal }), RepositoryView)),
  })
}

// The app of the installation belongs to its operator and to no website.
const githubSetupApi = hc<ProvidersApi>('/').api.v1.operator.github.setup
// How far GitHub is, as its own service says.
export function useGithubSetup() {
  const { data } = useSessionPage()
  const { session } = data.identity
  const queries = useQueryClient()
  const queryKey = ['operator-github-setup', session]
  const load = () =>
    read(githubSetupApi.$get({}, { headers: { 'X-Crawl-Session': session } }), GithubSetup)
  const query = useQuery({ queryKey, queryFn: load, retry: false, gcTime: 0 })
  return {
    data: query.data,
    waits: query.isPending,
    saveHook: (version: number, secret: string | null) =>
      read(
        githubSetupApi.$post({ json: { version, secret } }, { headers: { 'X-Crawl-Session': session } }),
        GithubSetup,
      ),
    on: !!query.data?.steps.some(({ id, state }) => id === 'app' && state === 'done'),
    load,
    put: (next: GithubSetup) => queries.setQueryData(queryKey, next),
  }
}
// GitHub takes the description of the app only as a form of the browser.
export async function registerGithubApp(session: string, body: z.input<typeof GithubRegistration>) {
  const request = fetch('/api/v1/operator/github', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Crawl-Session': session },
    body: JSON.stringify(body),
  })
  const prepared = await read(request, GithubManifest)
  // A page that is older than the service may not post to GitHub yet. Loaded again it may.
  document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) => {
    if (effectiveDirective === 'form-action') location.reload()
  })
  const form = document.createElement('form')
  form.method = 'post'
  form.action = prepared.url
  const field = document.createElement('input')
  field.type = 'hidden'
  field.name = 'manifest'
  field.value = prepared.manifest
  form.append(field)
  document.body.append(form)
  form.submit()
  form.remove()
}

type Team = Pick<Organization, 'organizationId' | 'accessRevision'>
function useTeamRoute(team: Team | undefined) {
  const { data } = useSessionPage()
  const { send } = actionClient(
    data.identity.session,
    // Requests of the organization carry no website.
    {
      organizationId: team?.organizationId ?? ('' as Site['organizationId']),
      workspaceId: '' as Site['workspaceId'],
      accessRevision: '',
    },
    team?.accessRevision,
    () => Promise.resolve(),
  )
  const base = '/organizations/' + (team?.organizationId ?? '') + '/github'
  return (path: string, options: Parameters<typeof send>[1] = {}) =>
    send(base + path, { ...options, organization: true })
}

// All GitHub accounts of an organization with the projects a person may choose.
// Null for people without a website to manage and from a server without the route.
export function useGithubAccounts(team: Team | undefined, enabled = true) {
  const { generation } = useSessionPage()
  const send = useTeamRoute(team)
  return useQuery({
    queryKey: ['feature', generation, 'github', team?.organizationId, team?.accessRevision],
    queryFn: async ({ signal }) => {
      try {
        const view = await optional(read(send('', { signal }), GithubAccounts))
        if (view && view.organizationId !== team?.organizationId) throw new RequestError('proxy')
        return view
      } catch (error) {
        if (error instanceof RequestError && error.code === 'forbidden') return null
        throw error
      }
    },
    enabled: enabled && team !== undefined,
  })
}
export type Account = GithubAccounts['accounts'][number]
export type Choice = GithubAccounts['projects'][number]

export function useAccountCommands(team: Organization) {
  const cache = useQueryClient()
  const { data } = useSessionPage()
  const send = useTeamRoute(team)
  return {
    // Ends the open link to the customer of one website.
    withdraw: async (place: Place) => {
      const { send: ask } = actionClient(data.identity.session, place, undefined, () =>
        Promise.resolve(),
      )
      const path = '/workspaces/' + place.workspaceId + '/repository/invite'
      await read(ask(path, { method: 'POST', body: { action: 'withdraw' } }), GithubInviteLink)
      cache.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
    },
    // The person saw exactly these websites. Another one stops the removal.
    remove: async ({ installationId, sites }: Account) => {
      const body = { revision: team.revision, sites: sites.map((row) => row.workspaceId) }
      const pending = send('/' + installationId + '/remove', { method: 'POST', body })
      const result = await read(pending, GithubRemoved)
      cache.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
      return result
    },
  }
}

// What an approval may do on GitHub. The person chooses it while connecting.
export type LiveAccess = Exclude<RepositoryConnection['access'], 'read'>

export function useRepositoryCommands(place?: Place, from?: 'settings') {
  const cache = useQueryClient()
  const { send, base, own, post } = useRepositoryRoute(place)
  const refresh = () => cache.invalidateQueries({ queryKey: ['feature'] })
  // Never waits for the refresh: it changes the open dialog, which first has to close.
  const change = async (body: unknown) => {
    const settings = own(await read(post('/repository', body), RepositorySettings))
    refresh().catch(() => undefined)
    return settings
  }
  return {
    // False: the project was withdrawn in the meantime.
    choose: ({ installationId, repositoryId }: Choice, access: LiveAccess, revision: number) =>
      change({ action: 'choose', installationId, repositoryId, access, revision }).then(
        () => true,
        (error: unknown) => {
          if (error instanceof RequestError && error.code === 'not_found') return false
          throw error
        },
      ),
    disconnect: (revision: number) => change({ action: 'disconnect', revision }),
    // Opens the protected preview of exactly the project on the screen. Null removes
    // the key. The answer says what the service saw with it.
    protect: async (repositoryId: number, secret: string | null) => {
      const look = async () => own(await read(send(base + '/repository'), RepositoryView))
      const { revision, connection } = await look()
      if (connection?.repositoryId !== repositoryId) throw new RequestError('conflict')
      own(await read(post('/repository', { action: 'protect', revision, secret }), RepositorySettings))
      const { preview } = await look().catch(() => ({ preview: undefined }))
      refresh().catch(() => undefined)
      return preview?.state ?? null
    },
    check: () => read(post('/repository/check', {}), RepositoryProbe),
    // `add`: choose more projects at GitHub first.
    authorize: async (add = false) => {
      const body = { action: 'start', ...(add && { add }), ...(from && { from }) }
      location.assign((await read(post('/repository/authorize', body), Address)).url)
    },
    // The secret of the link exists only in this answer.
    invite: async () => {
      const { url } = await read(post('/repository/invite', { action: 'create' }), GithubInviteLink)
      refresh().catch(() => undefined)
      return url
    },
  }
}

const moving: PublicationStage[] = ['in_progress', 'merged']
const outside: PublicationStage[] = [...moving, 'on_github', 'not_live']

// One change while its dialog is open. Opening asks GitHub once. After that the
// server carries it on by itself, so waiting only reads the stored state.
export function useChange(packageId: PackageId, enabled: boolean) {
  const { site, generation } = usePage()
  const cache = useQueryClient()
  const { own, post } = useRepositoryRoute()
  const queryKey = ['repository-change', generation, site.workspaceId, site.accessRevision, packageId]
  const send = async (body: RepositoryAction) => {
    const result = own(await read(post('/tasks/' + packageId + '/repository', body), RepositoryResult))
    if (result.packageId !== packageId) throw new RequestError('proxy')
    return result
  }
  const review = (proposalId: RepositoryResult['proposalId']) => send({ action: 'review', proposalId })
  // The approver carries it on. For everybody else the stored state is the answer.
  const ask = (stored: RepositoryResult) =>
    send({ action: 'reconcile' }).catch((error: unknown) => {
      if (error instanceof RequestError && error.code === 'conflict') return stored
      throw error
    })
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const waiting = cache.getQueryData(queryKey) !== undefined
      const stored = await send({ action: 'status' })
      if (stored.stage === 'ready') return review(stored.proposalId)
      return !waiting && outside.includes(stored.stage) ? ask(stored) : stored
    },
    enabled,
    // Never replace what a person is reading right before the approval.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) => (state.data && moving.includes(state.data.stage) ? 15_000 : false),
    gcTime: 0,
    retry: false,
  })
  const keep = async (pending: Promise<RepositoryResult>) => {
    const result = await pending
    cache.setQueryData(queryKey, result)
    await cache.invalidateQueries({ queryKey: ['feature'] })
    return result
  }
  return {
    query,
    approve: (token: string, override = false) =>
      keep(
        send({
          action: 'approve',
          token,
          confirmed: true,
          ...(override && { override: true as const }),
        }),
      ),
    again: () =>
      keep(
        send({ action: 'status' }).then((stored) =>
          stored.stage === 'ready' || stored.stage === 'stopped'
            ? review(stored.proposalId)
            : ask(stored),
        ),
      ),
  }
}
