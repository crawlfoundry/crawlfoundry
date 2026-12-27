import { useState, useSyncExternalStore } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { ClosureApi } from '@crawlfoundry/server/closures'
import {
  AccountClosureResult,
  ClosurePreview,
  ClosureResult,
  Closures,
  HeldClosures,
  OwnClosures,
  type AccountClosure,
  type Closure,
  type ClosureChange,
  type ClosureKind,
  type ReleaseClosure,
} from '@crawlfoundry/contracts/closure'
import { canAdminister, canWork, type Organization } from '@crawlfoundry/contracts/organization'
import { errorLabel, read, RequestError } from './api.ts'
import { useSessionPage, type Search } from './context.ts'
import type { Label, Locale } from './messages.ts'
import type { Binning } from './trash-api.ts'

// What a command needs of an organization. One in the trash has no more than this.
export type Team = Pick<Organization, 'organizationId' | 'name' | 'accessRevision' | 'revision'>
export type Target = { kind: ClosureKind; id: string; name: string }

const endpoint = hc<ClosureApi>('/').api.v1
const team = endpoint.organizations[':organizationId'].closures
const signed = (session: string) => ({ 'X-Crawl-Session': session })
const within = (session: string, org: Team) => ({
  ...signed(session),
  'X-Crawl-Access': org.accessRevision,
})
export const closureApi = {
  list: (session: string, org: Team, signal: AbortSignal) =>
    read(
      team.$get(
        { param: { organizationId: org.organizationId } },
        { headers: within(session, org), init: { signal } },
      ),
      Closures,
    ),
  preview: (session: string, org: Team, { kind, id }: Target, signal: AbortSignal) =>
    read(
      team.preview.$post(
        { param: { organizationId: org.organizationId }, json: { kind, target: id } },
        { headers: within(session, org), init: { signal } },
      ),
      ClosurePreview,
    ),
  change: (session: string, org: Team, change: ClosureChange) =>
    read(
      team.$post(
        { param: { organizationId: org.organizationId }, json: { revision: org.revision, change } },
        { headers: within(session, org) },
      ),
      ClosureResult,
    ),
  // Needs no session header: the page of an account in its period learns its session here.
  own: (signal?: AbortSignal) =>
    read(endpoint.account.closure.$get({}, signal ? { init: { signal } } : {}), OwnClosures),
  account: (session: string, json: AccountClosure) =>
    read(endpoint.account.closure.$post({ json }, { headers: signed(session) }), AccountClosureResult),
  held: (session: string, signal: AbortSignal) =>
    read(
      endpoint.operator.closures.$get({}, { headers: signed(session), init: { signal } }),
      HeldClosures,
    ),
  release: (session: string, json: ReleaseClosure) =>
    read(endpoint.operator.closures.$post({ json }, { headers: signed(session) }), HeldClosures),
}

export const day = (time: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(time)
// A deletion that starts now ends its period in thirty days.
export const period = 30 * 86400000

// One short confirmation. It outlives the page, because closing a website changes the
// access of the session and the pages around it load again.
export type Announcement =
  | {
      text: string
      org?: string
      place?: 'archive' | 'trash'
      undo?: Target
      site?: string
      // The one step that follows, for example the way back. The note stays until a promise is
      // kept, and whoever offers it announces what came of it.
      act?: { text: string; run: () => unknown }
    }
  // Something inside a website or organization went into its trash (trash-undo.tsx).
  | { bin: Binning }
let current: Announcement | undefined
let leaving: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
// It leaves on its own, wherever the person goes meanwhile.
export function announce(next?: Announcement) {
  current = next
  clearTimeout(leaving)
  if (next) leaving = setTimeout(announce, 15_000)
  for (const listener of listeners) listener()
}
export const useAnnouncement = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )

const issues = {
  confirm: 'arcWrongConfirm',
  password: 'arcWrongPassword',
  transfer: 'arcTransferAsk',
  sites: 'arcIssueSites',
  closed: 'arcIssueClosed',
} as const satisfies Record<Extract<ClosureResult, { ok: false }>['issue'], Label>
export const issueLabel = (issue: keyof typeof issues): Label => issues[issue]

const done = {
  archive: 'arcDoneArchive',
  delete: 'arcDoneDelete',
  restore: 'arcDoneRestore',
  purge: 'arcDonePurge',
} as const satisfies Record<ClosureChange['action'], Label>

export const placeSearch = (org: string, place: 'archive' | 'trash'): Search => ({
  org,
  s: 'archive',
  ...(place === 'trash' && { ansicht: 'papierkorb' }),
})

// One command with its confirmation. The server decides again about every right.
export function useClosureChange(org: Team) {
  const { data, feed, t, locale } = useSessionPage()
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  async function run(change: ClosureChange, target: Target, after?: () => void) {
    setBusy(true)
    setProblem(undefined)
    try {
      await feed.own(() => send(change, target, after))
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
      else setProblem(errorLabel(error))
    } finally {
      setBusy(false)
    }
  }
  // The page moves on (`after`) before what was closed disappears from it.
  async function send(change: ClosureChange, target: Target, after?: () => void) {
    const result = await closureApi.change(data.identity.session, org, change)
    if (!result.ok) {
      setProblem(issues[result.issue])
      return
    }
    const { action } = result
    const closes = action === 'archive' || action === 'delete'
    announce({
      text: t(action === 'delete' && !result.dueAt ? 'arcDoneTrash' : done[action], {
        name: target.name,
        date: day(result.dueAt ?? Date.now(), locale),
      }),
      ...(closes && { org: org.organizationId, undo: target }),
      // An organization in the trash has no settings any more.
      ...(closes &&
        !(action === 'delete' && target.kind === 'organization') && {
          place: action === 'delete' ? ('trash' as const) : ('archive' as const),
        }),
    })
    after?.()
    queries.invalidateQueries({ queryKey: ['closures'] }).catch(() => undefined)
    queries.invalidateQueries({ queryKey: ['own-closures'] }).catch(() => undefined)
  }
  return { busy, problem, run }
}

const closuresKey = (generation: number, org: Organization) => [
  'closures',
  generation,
  org.organizationId,
  org.accessRevision,
  org.revision,
]
export function useClosures(org: Organization | undefined) {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: org ? closuresKey(generation, org) : ['closures', 'none'],
    queryFn: ({ signal }) => {
      if (!org) throw new RequestError('not_found')
      return closureApi.list(data.identity.session, org, signal)
    },
    enabled: !!org && canWork(org),
    placeholderData: (before) => before,
    retry: false,
    gcTime: 0,
    // The worker ends periods and deletions without a change of the organization.
    refetchInterval: 60000,
  })
}

export type Away = Closure & { org: Organization }
// Everything this person finds in the archive and the trash of the organizations.
export function useAway(only?: string): Away[] {
  const { data, generation } = useSessionPage()
  const orgs = (data.directory?.organizations ?? []).filter(
    (o) => canWork(o) && (!only || o.organizationId === only),
  )
  return useQueries({
    queries: orgs.map((org) => ({
      queryKey: closuresKey(generation, org),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        closureApi.list(data.identity.session, org, signal),
      retry: false,
      gcTime: 0,
    })),
    combine: (results) =>
      results.flatMap((result, i) =>
        (result.data?.items ?? []).flatMap((item) => (orgs[i] ? [{ ...item, org: orgs[i] }] : [])),
      ),
  })
}

export const placesLabel = (org: Organization): Label =>
  canAdminister(org) ? 'arcPlaces' : 'arcArchive'
