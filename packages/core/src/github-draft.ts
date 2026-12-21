import { digest as sha256 } from './digest.ts'
import { z } from 'zod'
import { OrganizationId, Site, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ChangeProposal, TaskDetail } from '@crawlfoundry/contracts/agents'
import type { Principal, Scope } from '@crawlfoundry/database'

const id = z.int().positive()
const commit = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine((value) => !/^0+$/.test(value))
const Repository = z.strictObject({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  installationId: id,
  repositoryId: id,
  baseBranch: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  base: commit,
  head: commit,
  diffDigest: z.string().regex(/^[a-f0-9]{64}$/),
})
const Task = TaskDetail.pick({
  workspaceId: true,
  packageId: true,
  revision: true,
  briefVersion: true,
}).extend({
  proposal: ChangeProposal,
  dismissal: z.null(),
  decision: z.null(),
})

// Only local fixtures. The reviewed digest must come from an independent prior
// inspection, never from a caller's assertion of access or the live snapshot.
export function simulateGithubDraft(
  scope: Pick<Scope, 'org' | 'site' | 'revision' | 'stamp' | 'actor' | 'writable'>,
  principal: Principal['kind'],
  task: unknown,
  repository: unknown,
  permission: {
    installationId: number
    repositoryId: number
    canManage: boolean
    pullRequests: 'read' | 'write'
    isolated: boolean
  },
  reviewed?: string,
) {
  const denied = { status: 'denied' } as const
  if (
    principal !== 'session' ||
    scope.writable !== true ||
    permission.canManage !== true ||
    permission.pullRequests !== 'write' ||
    permission.isolated !== true ||
    !Site.shape.accessRevision.safeParse(scope.stamp).success ||
    !z.string().min(1).max(200).safeParse(scope.actor).success
  )
    return denied

  const work = Task.safeParse(task)
  const repo = Repository.safeParse(repository)
  if (!work.success || !repo.success) return denied
  const { workspaceId, packageId, revision, briefVersion, proposal } = work.data
  const target = repo.data
  if (
    permission.installationId !== target.installationId ||
    permission.repositoryId !== target.repositoryId ||
    scope.org !== target.organizationId ||
    scope.site !== target.workspaceId ||
    scope.site !== workspaceId ||
    scope.revision !== revision ||
    target.base === target.head ||
    proposal.state !== 'approved' ||
    proposal.approvedAt === null ||
    proposal.approvedAt < proposal.createdAt ||
    proposal.briefVersion !== briefVersion
  )
    return denied

  // Parsed objects have fixed field order. Bind even edits under an unchanged proposal ID.
  const digest = sha256(
    JSON.stringify(['github-draft-simulation-v1', scope.actor, scope.stamp, work.data, target]),
  )
  const review = {
    ...target,
    packageId,
    revision,
    briefVersion,
    proposalId: proposal.proposalId,
    runId: proposal.runId,
    digest,
  }
  if (reviewed === undefined) return { status: 'review', review } as const
  if (reviewed !== digest) return denied
  return {
    status: 'simulated',
    draft: true,
    id: 'local-' + digest,
    headBranch: 'cf/' + digest,
    review,
    executionAllowed: false,
  } as const
}
