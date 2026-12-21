import { z } from 'zod'
import { OrganizationId, PackageId, Revision, WorkspaceId } from './access.ts'
import { ProposalId } from './agents.ts'

const ticket = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const id = z.int().positive()
const binding = z.strictObject({
  installationId: id,
  repositoryId: id,
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
  repo: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/),
  root: z
    .string()
    .max(240)
    .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}){0,6})?$/),
  baseBranch: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  access: z.enum(['read', 'pull_request', 'merge']),
})
export const RepositoryConnection = binding.extend({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  revision: id,
})
export type RepositoryConnection = z.infer<typeof RepositoryConnection>

export const RepositoryChange = z.discriminatedUnion('action', [
  binding.extend({ action: z.literal('connect'), revision: Revision }),
  z.strictObject({ action: z.literal('disconnect'), revision: id }),
])
export type RepositoryChange = z.infer<typeof RepositoryChange>
export const RepositorySettings = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  connection: RepositoryConnection.nullable(),
})

export const RepositoryAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('review'), proposalId: ProposalId }),
  z.strictObject({ action: z.literal('approve'), token: ticket, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('recover') }),
  z.strictObject({ action: z.literal('reconcile') }),
])
export type RepositoryAction = z.infer<typeof RepositoryAction>
export const PublicationState = z.enum([
  'review',
  'draft_pending',
  'draft',
  'merge_pending',
  'merged',
  'verified',
  'stale',
])
export type PublicationState = z.infer<typeof PublicationState>
// The user sees the outcome. Commit ids, digests and operation keys stay on the server.
export const RepositoryResult = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  proposalId: ProposalId,
  state: PublicationState,
  summary: z.string().max(4000),
  access: binding.shape.access,
  pullNumber: id.nullable(),
  review: z
    .strictObject({ token: ticket, expiresAt: id, checks: z.literal(true), preview: z.boolean() })
    .optional(),
  reason: z
    .enum(['revision', 'checks', 'preview', 'expired', 'deployment', 'recheck', 'unknown', 'rejected'])
    .optional(),
})
export type RepositoryResult = z.infer<typeof RepositoryResult>
