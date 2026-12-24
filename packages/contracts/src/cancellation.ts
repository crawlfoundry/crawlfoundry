import { z } from 'zod'
import { reasonEnum } from './errors.ts'

// Stopping a paid fetch (paid_cancel.sql). The person who started it or a
// manager may stop it at any time. Only what was already delivered and stored
// is charged, the rest of the reservation is released. A repeated cancellation
// answers the same settlement. An order that had already ended answers its own
// final state with cancelled false.
export const CancelKind = z.enum(['market', 'keywords', 'discovery', 'localVolume'])
export type CancelKind = z.infer<typeof CancelKind>
export const Cancellation = z.strictObject({
  kind: CancelKind,
  id: z.uuid(),
  state: z.enum(['completed', 'partial', 'blocked', 'failed', 'unresolved', 'cancelled']),
  cancelled: z.boolean(),
  // Null for a free task without a price.
  chargedCents: z.int().nonnegative().nullable(),
  releasedCents: z.int().nonnegative(),
  // An unresolved order keeps its maximum until the supplier's receipt is checked.
  heldCents: z.int().nonnegative(),
})
export type Cancellation = z.infer<typeof Cancellation>

// Why the person cannot fetch here. provider: no data provider is set up, only
// the operator of the installation can fix it. rights: the person may not buy
// on this website and can ask a manager.
export const blockedFamily = {
  provider: 'operator',
  rights: 'user',
} as const
export const BlockedReason = reasonEnum(blockedFamily)
export type BlockedReason = z.infer<typeof BlockedReason>
export const Blocked = z.strictObject({
  reason: BlockedReason,
  // provider: the person is the operator and may set the provider up here (modal).
  canSetUp: z.boolean(),
  // Whom to ask, for signed-in members of the organization only, never with an
  // address. provider: the operator of the installation when it is a member.
  // rights: a person of the organization who may grant the right to buy.
  // Null when nobody fits, for the operator itself, keys and agents.
  contact: z
    .strictObject({ name: z.string().min(1).max(150), kind: z.enum(['operator', 'admin']) })
    .nullable(),
})
export type Blocked = z.infer<typeof Blocked>
