import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AccessContact,
  AccessReceipt,
  AccessTarget,
  RequestLevel,
} from '@crawlfoundry/contracts/access-requests'
import { errorLabel, RequestError } from './api.ts'
import { accessNoticeApi, accessRequestApi } from './access-request-api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

// The smallest access level that allows a kind of action. A locked view asks
// for exactly this level unless the person picks a higher one.
export const actionLevel = {
  view: 'read',
  start: 'edit',
  approve: 'manage',
  settings: 'manage',
} as const satisfies Record<string, RequestLevel>
export type LockedAction = keyof typeof actionLevel

// A website, a client of an organization or all of its websites.
export type AccessScope =
  | { workspaceId: WorkspaceId }
  | { organizationId: OrganizationId; customerId: string; label?: string }
  | { organizationId: OrganizationId }

export type AccessRequestState = {
  // loading: the server names the deciding person. ready: the person may ask.
  // pending: an open request for this target exists. unavailable: nobody to
  // ask, or the person already has this access.
  status: 'loading' | 'ready' | 'pending' | 'unavailable'
  contact: AccessContact | undefined
  // The own role there. Owners and admins never ask: only an owner can do what an admin cannot.
  role: 'owner' | 'admin' | 'member' | undefined
  // Domain or client name, when known.
  label: string | undefined
  level: RequestLevel
  setLevel: (level: RequestLevel) => void
  send: (reason?: string) => Promise<AccessReceipt | undefined>
  busy: boolean
  receipt: AccessReceipt | undefined
  problem: Label | undefined
}

const rank: Record<RequestLevel, number> = { customer: 0, read: 1, edit: 2, manage: 3 }
// Levels a person may ask for, starting at the smallest that unlocks the view.
export function askableLevels(minimum: RequestLevel): RequestLevel[] {
  return (['read', 'edit', 'manage'] as const).filter((level) => rank[level] >= rank[minimum])
}

function resolve(
  scope: AccessScope,
  sites: { workspaceId: WorkspaceId; organizationId: OrganizationId; domain: string }[],
) {
  if ('workspaceId' in scope) {
    const site = sites.find((s) => s.workspaceId === scope.workspaceId)
    if (!site) return undefined
    const target: AccessTarget = { kind: 'site', workspaceId: site.workspaceId }
    return { organizationId: site.organizationId, target, label: site.domain }
  }
  if ('customerId' in scope) {
    const target: AccessTarget = { kind: 'customer', customerId: scope.customerId }
    return { organizationId: scope.organizationId, target, label: scope.label }
  }
  const target: AccessTarget = { kind: 'all' }
  return { organizationId: scope.organizationId, target, label: undefined }
}

// Asks the responsible person for more access from a locked view. The server
// names that person, merges a repeated ask and decides who may answer.
export function useAccessRequest(scope: AccessScope, minimum: RequestLevel): AccessRequestState {
  const { data, generation } = useSessionPage()
  const queries = useQueryClient()
  const [level, setLevel] = useState<RequestLevel>(minimum)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<AccessReceipt>()
  const [problem, setProblem] = useState<Label>()
  const resolved = resolve(scope, data.sites)
  const org = data.directory?.organizations.find(
    (item) => item.organizationId === resolved?.organizationId,
  )
  const session = data.identity.session
  const key = [
    'access-contact',
    generation,
    org?.organizationId,
    org?.accessRevision,
    JSON.stringify(resolved?.target),
    level,
  ]
  const query = useQuery({
    queryKey: key,
    enabled: !!org && !!resolved && org.role === 'member',
    queryFn: ({ signal }) =>
      accessRequestApi(session, org!).contact({ target: resolved!.target, level }, signal),
    retry: (count, error) =>
      count < 2 &&
      !(error instanceof RequestError && ['conflict', 'not_found', 'forbidden'].includes(error.code)),
    staleTime: 30_000,
  })
  async function send(reason?: string) {
    if (!org || !resolved || busy) return undefined
    setBusy(true)
    setProblem(undefined)
    try {
      const text = reason?.trim()
      const result = await accessRequestApi(session, org).ask({
        target: resolved.target,
        level,
        ...(text ? { reason: text } : {}),
      })
      setReceipt(result)
      await queries.invalidateQueries({ queryKey: ['access-contact'] })
      return result
    } catch (error) {
      setProblem(
        error instanceof RequestError && error.code === 'rate_limited'
          ? 'rqTooOften'
          : error instanceof RequestError && error.code === 'conflict'
            ? 'rqHasAccess'
            : errorLabel(error),
      )
      return undefined
    } finally {
      setBusy(false)
    }
  }
  const unavailable = !org || !resolved || org.role !== 'member' || query.isError
  const status = unavailable
    ? 'unavailable'
    : query.isPending
      ? 'loading'
      : query.data.pending || receipt
        ? 'pending'
        : 'ready'
  return {
    status,
    contact: query.data,
    role: org?.role,
    label: resolved?.label,
    level,
    setLevel: (next) => {
      setReceipt(undefined)
      setProblem(undefined)
      setLevel(next)
    },
    send,
    busy,
    receipt,
    problem,
  }
}

// The reader's access notices across organizations for the bell.
export function useAccessNotices() {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: ['access-notices', generation],
    enabled: !!data.identity.session,
    queryFn: ({ signal }) => accessNoticeApi.list(data.identity.session, signal),
    staleTime: 10_000,
    refetchInterval: 60_000,
  })
}
