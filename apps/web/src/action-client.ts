import { z } from 'zod'
import type { PackageId, Site } from '@crawlfoundry/contracts/access'
import {
  AgentEnvironment,
  AgentResult,
  AgentSchedule,
  AgentsView,
  type AssignTask,
  type IssueProposer,
  ProposerGrants,
  ProposerIssued,
  ProposerRevoked,
  StartQuote,
  type StartTask,
  TaskAssigned,
  TaskDetail,
  type AddInstruction,
  type AgentId,
  type ApproveTask,
  type ReviewTask,
  TaskReview,
  type ConfigureAgent,
  type RemoveAgent,
  type RemoveTask,
  type SetAgentSchedule,
  type SetEnvironment,
  type SetSiteCap,
  SiteCap,
} from '@crawlfoundry/contracts/agents'
import {
  StopResult,
  TaskApproved,
  TaskChanged,
  type UpdateTask,
} from '@crawlfoundry/contracts/task-work'
import { read, write, RequestError } from './api-response.ts'

// Action Center routes of the agents work (plan, ADR 0012). Each one may still be
// missing on an older server. A read then returns null and the page shows its
// regular empty state. A command throws Missing, so nothing reloads the session.
export class Missing extends Error {
  constructor() {
    super('missing')
  }
}
const Accepted = z.unknown()
// What the page needs of an accepted start. `same`: this start was already confirmed.
const Started = z.object({ status: z.string().optional(), reason: z.string().nullish() }).nullish()
export type Started = z.infer<typeof Started>
export async function optional<T>(pending: Promise<T>) {
  try {
    return await pending
  } catch (e) {
    if (e instanceof RequestError && e.code === 'not_found') return null
    throw e
  }
}
async function required<T>(pending: Promise<T>) {
  try {
    return await pending
  } catch (e) {
    // With a reason only the task is gone, not the route.
    if (e instanceof RequestError && e.code === 'not_found' && !e.reason) throw new Missing()
    throw e
  }
}

// Keep every request and retry bound to the session that opened the website.
export function actionClient(
  session: string,
  site: Pick<Site, 'organizationId' | 'workspaceId' | 'accessRevision'>,
  organizationAccess: string | undefined,
  refresh: () => Promise<void>,
) {
  const send = (
    path: string,
    {
      method = 'GET',
      body,
      key,
      organization = false,
      signal,
    }: {
      method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
      body?: unknown
      key?: string
      organization?: boolean
      signal?: AbortSignal
    } = {},
  ) =>
    fetch('/api/v1' + path, {
      method,
      ...(signal ? { signal } : {}),
      headers: {
        'X-Crawl-Session': session,
        'X-Crawl-Access': organization && organizationAccess ? organizationAccess : site.accessRevision,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const org = '/organizations/' + site.organizationId
  const workspace = '/workspaces/' + site.workspaceId
  const task = (packageId: PackageId) => workspace + '/tasks/' + packageId
  const proposers = workspace + '/proposers'
  async function done<T>(pending: Promise<T>) {
    const value = await required(pending)
    await refresh()
    return value
  }
  const inSite = (row: { workspaceId: string }) => row.workspaceId === site.workspaceId
  const changed = (packageId: PackageId) => TaskChanged.refine((row) => row.packageId === packageId)
  const result = (agentId: AgentId) =>
    AgentResult.refine(
      ({ agent }) => agent.organizationId === site.organizationId && agent.agentId === agentId,
    )
  const commands = {
    configure: (agent: ConfigureAgent) =>
      done(
        write(
          agent.revision === undefined
            ? send(org + '/agents', { method: 'POST', body: agent, organization: true })
            : send(org + '/agents/' + agent.agentId, {
                method: 'PATCH',
                body: agent,
                organization: true,
              }),
          result(agent.agentId),
        ),
      ),
    setState: (agentId: AgentId, body: { state: 'active' | 'paused'; revision: number }) =>
      done(
        write(
          send(org + '/agents/' + agentId + '/state', { method: 'PUT', body, organization: true }),
          result(agentId),
        ),
      ),
    removeAgent: (agentId: AgentId, body: RemoveAgent) =>
      done(
        write(
          send(org + '/agents/' + agentId, { method: 'DELETE', body, organization: true }),
          result(agentId),
        ),
      ),
    environment: (body: SetEnvironment) =>
      done(
        write(
          send(org + '/agent-environment', { method: 'PUT', body, organization: true }),
          AgentEnvironment.refine(
            (value) => value.organizationId === site.organizationId && value.kind === body.kind,
          ),
        ),
      ),

    // The one-time key only returns to the caller. Never put it in a query.
    issueProposer: (body: IssueProposer) =>
      done(
        write(
          send(proposers, { method: 'POST', body }),
          ProposerIssued.refine((row) => inSite(row) && row.client === body.client),
        ),
      ),
    revokeProposer: (grantId: string) =>
      done(
        write(
          send(proposers + '/revoke', { method: 'POST', body: { grantId } }),
          ProposerRevoked.refine((row) => inSite(row) && row.grantId === grantId),
        ),
      ),
    assign: (packageId: PackageId, body: AssignTask) =>
      done(
        write(
          send(task(packageId) + '/assignment', { method: 'POST', body, key: body.key }),
          TaskAssigned.refine(
            (row) =>
              inSite(row) &&
              row.packageId === packageId &&
              row.briefVersion === body.briefVersion + 1 &&
              (row.status === 'same' ||
                row.status === (body.agentId === null ? 'withdrawn' : 'assigned')),
          ),
        ),
      ),
    quote: (packageId: PackageId) =>
      required(
        read(send(task(packageId) + '/start', { method: 'POST', body: { quote: true } }), StartQuote),
      ),
    start: (packageId: PackageId, key: string, { maximumCents, direct, connect, wallet }: StartQuote) =>
      done(
        read(
          send(task(packageId) + '/start', {
            method: 'POST',
            body: {
              maximumCents,
              key,
              ...(direct && { direct: { proof: direct.proof, expiresAt: direct.expiresAt } }),
              ...(connect && { connect: { proof: connect.proof, expiresAt: connect.expiresAt } }),
              ...(wallet && { wallet: { proof: wallet.proof, expiresAt: wallet.expiresAt } }),
            } satisfies StartTask,
            key,
          }),
          Started,
        ),
      ),
    remove: (packageId: PackageId, body: RemoveTask) =>
      done(write(send(task(packageId) + '/remove', { method: 'POST', body, key: body.key }), Accepted)),
    instruct: (packageId: PackageId, body: AddInstruction) =>
      done(
        write(
          send(task(packageId) + '/instructions', { method: 'POST', body, key: body.key }),
          Accepted,
        ),
      ),
    stop: (packageId: PackageId) =>
      done(
        write(
          send(task(packageId) + '/stop', { method: 'POST', body: {} }),
          StopResult.refine((row) => inSite(row) && row.packageId === packageId),
        ),
      ),
    change: (packageId: PackageId, body: UpdateTask) =>
      done(write(send(task(packageId), { method: 'PATCH', body }), changed(packageId))),
    restore: (packageId: PackageId) =>
      done(write(send(task(packageId) + '/restore', { method: 'POST', body: {} }), changed(packageId))),
    finish: (packageId: PackageId, finished: boolean) =>
      done(
        write(
          send(task(packageId) + '/finish', { method: 'POST', body: { done: finished } }),
          changed(packageId),
        ),
      ),
    setCap: (body: SetSiteCap) =>
      done(write(send(workspace + '/agent-cap', { method: 'PUT', body }), SiteCap.refine(inSite))),
    setSchedule: (body: SetAgentSchedule) =>
      done(
        write(
          send(org + '/agents/schedule', { method: 'PUT', body, organization: true }),
          AgentSchedule.refine((row) => row.organizationId === site.organizationId),
        ),
      ),
    review: (packageId: PackageId, body: ReviewTask) =>
      required(read(send(task(packageId) + '/review', { method: 'POST', body }), TaskReview)),
    approve: (packageId: PackageId, body: ApproveTask) =>
      done(
        write(
          send(task(packageId) + '/approve', { method: 'POST', body, key: body.key }),
          TaskApproved.refine(
            (row) => inSite(row) && row.packageId === packageId && row.target === body.target,
          ),
        ),
      ),
  }
  return {
    send,
    commands,
    agents: (signal: AbortSignal) =>
      optional(
        read(
          send(org + '/agents', { organization: true, signal }),
          AgentsView.refine((view) => view.organizationId === site.organizationId),
        ),
      ),
    schedule: (signal: AbortSignal) =>
      read(
        send(org + '/agents/schedule', { organization: true, signal }),
        AgentSchedule.refine((row) => row.organizationId === site.organizationId),
      ),
    detail: (packageId: PackageId, signal: AbortSignal) =>
      optional(
        read(
          send(task(packageId), { signal }),
          TaskDetail.refine((row) => inSite(row) && row.packageId === packageId),
        ),
      ),
    proposers: (signal: AbortSignal) =>
      optional(read(send(proposers, { signal }), ProposerGrants.refine(inSite))),
  }
}
