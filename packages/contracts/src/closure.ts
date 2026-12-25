import { z } from 'zod'
import { OrganizationId, Revision } from './access.ts'
import { Organization } from './organization.ts'

// Archive, trash and deletion of websites, customers, organizations and accounts
// (docs/adr/0019-closing.md). Archived stays readable. Deleted waits in the trash
// and can be restored. The final deletion is still switched off.
const Time = z.int().positive()
const Count = z.int().nonnegative()
const Name = z.string().min(1).max(254)
export const ClosureKind = z.enum(['site', 'customer', 'organization'])
export type ClosureKind = z.infer<typeof ClosureKind>

// Why the final deletion waits.
export const ClosureBlock = z.enum([
  'transfer',
  'jobs',
  'purchases',
  // A payment, a refund or a dispute is still open.
  'payment',
  // Purchased balance is neither refunded nor released by the operator.
  'balance',
  'invoice',
  // Accounts only: the operator of the installation, or still the owner of an organization.
  'operator',
  'owner',
])
export type ClosureBlock = z.infer<typeof ClosureBlock>

export const Closure = z.strictObject({
  kind: ClosureKind,
  id: z.uuid().toLowerCase(),
  name: Name,
  state: z.enum(['archived', 'scheduled']),
  at: Time,
  // The day of the final deletion. Null in the archive and while that deletion is switched off.
  dueAt: Time.nullable(),
  blocked: ClosureBlock.nullable(),
  // The final deletion has begun, nothing can be restored any more.
  erasing: z.boolean(),
  // What was stopped, counted by kind. Restoring does not start it again.
  paused: z.record(z.string().max(40), Count),
  by: z.string().nullable(),
  // Websites closed together with a customer.
  sites: Count,
  canRestore: z.boolean(),
  canErase: z.boolean(),
  // The final deletion by hand. Never while it is switched off (app.erasure_open).
  canPurge: z.boolean(),
})
export type Closure = z.infer<typeof Closure>
export const Closures = z.strictObject({ items: z.array(Closure) })
export type Closures = z.infer<typeof Closures>

const Target = z.strictObject({ kind: ClosureKind, target: z.uuid().toLowerCase() })
export const ClosureTarget = Target
export type ClosureTarget = z.infer<typeof ClosureTarget>
// What the dialog shows before anything happens.
export const ClosurePreview = z.strictObject({
  name: Name,
  sites: z.array(z.string().max(253)),
  audits: Count,
  pages: Count,
  keywords: Count,
  reports: Count,
  documents: Count,
  links: Count,
  tasks: Count,
  schedules: Count,
  agents: Count,
  // Already with the supplier. They are fetched and charged, at most this much.
  sentOrders: Count,
  sentMaximumCents: Count,
  customers: Count.nullable(),
  members: Count.nullable(),
  funds: z.strictObject({ paidCents: z.int(), giftCents: z.int() }).nullable(),
  // Whether the trash is ever emptied. Without it no date is promised.
  erases: z.boolean(),
  blocks: z.array(ClosureBlock),
  canErase: z.boolean(),
})
export type ClosurePreview = z.infer<typeof ClosurePreview>

const Secret = z.string().min(1).max(128)
export const ClosureChange = z.discriminatedUnion('action', [
  // withSites: false keeps the websites of a customer and removes only their assignment.
  Target.extend({ action: z.literal('archive'), withSites: z.boolean().optional() }),
  Target.extend({ action: z.literal('restore') }),
  Target.extend({
    action: z.enum(['delete', 'purge']),
    // The typed domain or name, and the password for an organization.
    confirm: Name,
    password: Secret.optional(),
    withSites: z.boolean().optional(),
  }),
])
export type ClosureChange = z.infer<typeof ClosureChange>
// Revision and access stamp come with the command, a scheduled organization has no page to read them.
export const ClosureCommand = z.strictObject({ revision: Revision, change: ClosureChange })
export type ClosureCommand = z.infer<typeof ClosureCommand>
export const ClosureResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    action: z.enum(['archive', 'delete', 'restore', 'purge']),
    dueAt: Time.nullable(),
  }),
  z.strictObject({
    ok: z.literal(false),
    // confirm and password: the entry was wrong. transfer: an offer is open.
    // closed: the customer or the organization has to be restored first.
    issue: z.enum(['confirm', 'password', 'transfer', 'sites', 'closed']),
  }),
])
export type ClosureResult = z.infer<typeof ClosureResult>

// Outside every page: the own account in its period and own organizations in the trash.
export const OwnClosures = z.strictObject({
  session: z.string().length(64),
  name: z.string().min(1).max(150),
  accountClosed: z.boolean(),
  accountDueAt: Time.nullable(),
  canPurge: z.boolean(),
  organizations: z.array(
    z.strictObject({
      id: OrganizationId,
      name: Organization.shape.name,
      accessRevision: Organization.shape.accessRevision,
      revision: Revision,
      dueAt: Time.nullable(),
      blocked: ClosureBlock.nullable(),
    }),
  ),
})
export type OwnClosures = z.infer<typeof OwnClosures>
export const AccountClosure = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('delete'), confirm: z.string().max(254), password: Secret }),
  z.strictObject({ action: z.literal('restore') }),
])
export type AccountClosure = z.infer<typeof AccountClosure>
export const AccountClosureResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), dueAt: Time.nullable() }),
  z.strictObject({
    ok: z.literal(false),
    issue: z.enum(['confirm', 'password', 'operator', 'owner']),
    // Own organizations to hand over or delete first.
    organizations: z.array(OrganizationId).optional(),
  }),
])
export type AccountClosureResult = z.infer<typeof AccountClosureResult>

// Deletions that wait for the decision of the operator about purchased balance.
export const HeldClosures = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      organizationId: OrganizationId,
      name: Name,
      at: Time,
      dueAt: Time.nullable(),
      paidCents: z.int().positive(),
      releasedCents: z.int().positive().nullable(),
      blocks: z.array(ClosureBlock),
    }),
  ),
})
export type HeldClosures = z.infer<typeof HeldClosures>
export const ReleaseClosure = z.strictObject({
  id: z.uuid().toLowerCase(),
  paidCents: z.int().positive().max(2147483647),
  reason: z.string().trim().min(1).max(480),
})
export type ReleaseClosure = z.infer<typeof ReleaseClosure>
