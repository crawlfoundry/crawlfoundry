import { z } from 'zod'
import { Identity, OrganizationId, Revision, WorkspaceId } from './access.ts'
import { Permission } from './organization.ts'

// A member asks for more access from a locked view. The server names the
// person who decides, merges repeated asks and lets them expire after 30 days.
const Id = z.uuid().toLowerCase()
const Time = z.int().positive()
const Name = Identity.shape.name
const Note = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .regex(/^[^\p{Cc}]*$/u)
export const RequestLevel = z.enum(['customer', 'read', 'edit', 'manage'])
export type RequestLevel = z.infer<typeof RequestLevel>
export const AccessTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('site'), workspaceId: WorkspaceId }),
  z.strictObject({ kind: z.literal('customer'), customerId: Id }),
  z.strictObject({ kind: z.literal('all') }),
])
export type AccessTarget = z.infer<typeof AccessTarget>
export const AccessAsk = z.strictObject({ target: AccessTarget, level: RequestLevel })
export type AccessAsk = z.infer<typeof AccessAsk>
export const AccessRequestInput = AccessAsk.extend({ reason: Note.optional() })
export type AccessRequestInput = z.infer<typeof AccessRequestInput>
// Who decides. pending is the caller's own open request for the same target.
export const AccessContact = z.strictObject({
  name: Name,
  role: z.enum(['owner', 'admin', 'manager']),
  pending: z
    .strictObject({ requestId: Id, level: RequestLevel, createdAt: Time, expiresAt: Time })
    .nullable(),
})
export type AccessContact = z.infer<typeof AccessContact>
export const AccessReceipt = z.strictObject({
  requestId: Id,
  merged: z.boolean(),
  approver: Name,
  expiresAt: Time,
})
export type AccessReceipt = z.infer<typeof AccessReceipt>
// The requester's membership when the list was read. memberRevision guards
// the approval against a concurrent change of the same member.
export const RequesterAccess = z.strictObject({
  scope: Permission.shape.scope,
  level: Permission.shape.level,
  targets: z.array(Id).max(100),
  billing: z.boolean(),
})
export const AccessRequest = z.strictObject({
  id: Id,
  requester: z.strictObject({ id: Identity.shape.subject, name: Name, email: z.email().max(254) }),
  target: AccessTarget,
  // Domain or client name. null for all websites.
  label: z.string().min(1).max(253).nullable(),
  level: RequestLevel,
  reason: Note.nullable(),
  approver: Name,
  mine: z.boolean(),
  current: RequesterAccess,
  memberRevision: z.int().positive(),
  createdAt: Time,
  expiresAt: Time,
})
export type AccessRequest = z.infer<typeof AccessRequest>
export const AccessRequestList = z.strictObject({ requests: z.array(AccessRequest).max(200) })
export type AccessRequestList = z.infer<typeof AccessRequestList>
export const AccessDecision = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('approve'),
    revision: Revision,
    memberRevision: z.int().positive(),
    permission: Permission,
  }),
  z.strictObject({ decision: z.literal('decline'), reason: Note.optional() }),
])
export type AccessDecision = z.infer<typeof AccessDecision>
export const AccessDecisionResult = z.strictObject({
  organizationId: OrganizationId,
  requestId: Id,
  state: z.enum(['approved', 'declined']),
})
export type AccessDecisionResult = z.infer<typeof AccessDecisionResult>
// asked: someone asks the reader. approved and declined: the reader's own ask
// was decided. person is the requester or the deciding person.
export const AccessNotice = z.strictObject({
  id: Id,
  organizationId: OrganizationId,
  organization: z.string().min(1).max(150),
  kind: z.enum(['asked', 'approved', 'declined']),
  person: Name,
  target: AccessTarget,
  label: z.string().min(1).max(253).nullable(),
  level: RequestLevel,
  reason: Note.nullable(),
  at: Time,
  read: z.boolean(),
})
export type AccessNotice = z.infer<typeof AccessNotice>
export const AccessNotices = z.strictObject({
  items: z.array(AccessNotice).max(50),
  unread: z.int().min(0),
})
export type AccessNotices = z.infer<typeof AccessNotices>
export const AccessNoticeRead = z.strictObject({ ids: z.array(Id).min(1).max(50) })
export const AccessNoticeReadResult = z.strictObject({ marked: z.int().min(0).max(50) })
