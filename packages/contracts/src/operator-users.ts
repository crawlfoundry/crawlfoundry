import { z } from 'zod'
import { OrganizationId, Identity, Revision } from './access.ts'
import { Permission, Spending } from './organization.ts'
import { Setup } from './session.ts'

// User administration of the installation operator. Nothing here carries a
// password, a session key, an IP address or a link that signs someone in.
const Person = Identity.shape.subject
const Time = z.int().positive()
const Cents = z.int().min(0)
const Page = z.int().min(1).max(10000)
const Term = z.string().trim().max(120)
const State = z.enum(['active', 'blocked'])
export const OperatorReason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)

export const OperatorUserSearch = z.strictObject({
  term: Term.optional(),
  state: State.optional(),
  // By name, ascending, when left out. Rows without a value come last.
  sort: z.enum(['name', 'lastLoginAt', 'monthCents']).optional(),
  descending: z.boolean().optional(),
  page: Page,
})
export type OperatorUserSearch = z.infer<typeof OperatorUserSearch>
export const OperatorUsers = z.strictObject({
  invitation: z.enum(['copy', 'connect']).optional(),
  users: z
    .array(
      z.strictObject({
        id: Person,
        name: z.string(),
        email: z.string(),
        state: State,
        operator: z.boolean(),
        organizations: z.int().min(0),
        lastLoginAt: Time.nullable(),
        // Reservations and charges of this month in all organizations.
        monthCents: Cents,
        // Cloud only. Settled wallet spending over the lifetime of the account.
        // On Connect this is the approver of the installation, not its local user.
        cloudUsed: z.boolean().optional(),
        connectLinks: z.int().min(0).optional(),
        cloudCents: Cents.optional(),
        connectCents: Cents.optional(),
      }),
    )
    .max(50),
  total: z.int().min(0),
  more: z.boolean(),
})
export type OperatorUsers = z.infer<typeof OperatorUsers>

// operator: the operator's own account. owner: the person still owns an
// organization. mail: no mail server is set up. blocked: unblock first.
export const OperatorObstacle = z.enum(['operator', 'owner', 'mail', 'blocked']).nullable()
export const OperatorUser = z.strictObject({
  id: Person,
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  state: State,
  operator: z.boolean(),
  revision: Revision,
  createdAt: Time,
  lastLoginAt: Time.nullable(),
  sessions: z.int().min(0),
  blocked: z.strictObject({ at: Time, by: z.string(), reason: z.string() }).nullable(),
  organizations: z.array(
    z.strictObject({
      id: OrganizationId,
      name: z.string(),
      role: z.enum(['owner', 'admin', 'member']),
      level: z.enum(['manage', 'edit', 'read', 'customer']),
      scope: z.enum(['all', 'customer', 'site', 'none']),
      spending: Spending,
      monthCents: Cents,
      totalCents: Cents,
      availableCents: Cents,
    }),
  ),
  events: z.array(
    z.strictObject({
      id: z.uuid(),
      at: Time,
      action: z.enum([
        'block',
        'unblock',
        'endSessions',
        'resetPassword',
        'passwordSet',
        'delete',
        'endSession',
        'changeEmail',
        'approveSignup',
        'giftAllow',
        'giftDeny',
        'resetFactor',
      ]),
      actor: z.string(),
      reason: z.string().nullable(),
    }),
  ),
  mail: z.boolean(),
  // Signs in with a second step.
  factor: z.boolean(),
  obstacles: z.strictObject({
    block: OperatorObstacle,
    delete: OperatorObstacle,
    resetPassword: OperatorObstacle,
  }),
})
export type OperatorUser = z.infer<typeof OperatorUser>

export const OperatorUserChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('block'), reason: OperatorReason }),
  z.strictObject({ action: z.literal('unblock'), reason: OperatorReason }),
  z.strictObject({ action: z.literal('endSessions') }),
  z.strictObject({ action: z.literal('resetPassword') }),
  // Somebody lost the device and the spare codes.
  z.strictObject({ action: z.literal('resetFactor'), reason: OperatorReason }),
  // The address repeats which account is meant. Deleting cannot be undone.
  z.strictObject({
    action: z.literal('delete'),
    reason: OperatorReason,
    email: z.string().trim().max(254),
  }),
])
export type OperatorUserChange = z.infer<typeof OperatorUserChange>
export const OperatorUserCommand = z.strictObject({ revision: Revision, change: OperatorUserChange })
export type OperatorUserCommand = z.infer<typeof OperatorUserCommand>
// The new state, null once the account is deleted.
export const OperatorUserResult = z.strictObject({ user: OperatorUser.nullable() })
export type OperatorUserResult = z.infer<typeof OperatorUserResult>

export const OperatorInvite = z.strictObject({
  copy: z.literal(true).optional(),
  organizationId: OrganizationId,
  email: Setup.shape.email,
  permission: Permission,
  spending: Spending.optional(),
})
export type OperatorInvite = z.infer<typeof OperatorInvite>
export const OperatorInvited = z.strictObject({
  expiresAt: Time,
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
})
export type OperatorInvited = z.infer<typeof OperatorInvited>

export const OperatorOrganizationSearch = z.strictObject({
  term: Term.optional(),
  sort: z.enum(['name', 'members', 'monthCents', 'availableCents']).optional(),
  descending: z.boolean().optional(),
  page: Page,
})
export type OperatorOrganizationSearch = z.infer<typeof OperatorOrganizationSearch>
export const OperatorOrganizations = z.strictObject({
  organizations: z
    .array(
      z.strictObject({
        id: OrganizationId,
        name: z.string(),
        owner: z.string().nullable(),
        ownerId: Person.nullable(),
        members: z.int().min(0),
        // Reservations and charges of this month.
        monthCents: Cents,
        availableCents: Cents,
      }),
    )
    .max(50),
  total: z.int().min(0),
  more: z.boolean(),
  // The operator can book credit. False until billing is released.
  credit: z.boolean(),
})
export type OperatorOrganizations = z.infer<typeof OperatorOrganizations>

export const operatorCreditMaximumCents = 50000
// requestId is created once per dialog. Sending it again books nothing twice.
export const OperatorCredit = z.strictObject({
  requestId: z.uuid().toLowerCase(),
  cents: z.int().min(1).max(operatorCreditMaximumCents),
  reason: OperatorReason,
})
export type OperatorCredit = z.infer<typeof OperatorCredit>
export const OperatorCredited = z.strictObject({ availableCents: Cents })
export type OperatorCredited = z.infer<typeof OperatorCredited>

export const PasswordReset = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: Setup.shape.password,
})
export type PasswordReset = z.infer<typeof PasswordReset>
export const PasswordResetResult = z.strictObject({ ok: z.literal(true) })
