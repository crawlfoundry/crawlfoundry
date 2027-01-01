import { z } from 'zod'
import { cleanResetCode, ResetCode } from './mail.ts'
import { reasonEnum } from './errors.ts'
import { InvitationSignup } from './organization.ts'
import { RegistrationLinks, Setup } from './session.ts'

const Time = z.int().positive()
export const SignupTicket = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const SignupCode = z.string().regex(/^[0-9]{6}$/)
// ALTCHA payload. The server verifies and spends it once.
export const HumanProof = z.string().min(1).max(4096)

export const SignupInput = z.strictObject({
  email: Setup.shape.email,
  password: Setup.shape.password,
  proof: HumanProof,
  language: Setup.shape.language,
})
export const SignupStep = z.enum(['code', 'approval', 'approved'])
export type SignupStarted = z.infer<typeof SignupStarted>
export type SignupState = z.infer<typeof SignupState>
export type WelcomeState = z.infer<typeof WelcomeState>
export type WelcomeOverview = z.infer<typeof WelcomeOverview>
export type SignupRequests = z.infer<typeof SignupRequests>
// The same shape and the same answer whether or not the address has an account.
export const codeDeliveryFamily = { code_undelivered: 'transient' } as const
export const CodeDeliveryReason = reasonEnum(codeDeliveryFamily)
export const CodeState = z.strictObject({ reason: CodeDeliveryReason.optional() })
export const SignupState = CodeState.extend({
  email: Setup.shape.email,
  step: SignupStep,
  codeUntil: Time.nullable(),
})
export const SignupStarted = SignupState.extend({ ticket: SignupTicket })
// A new person with an invitation to a hosted installation. The code goes to the invited address.
export const InvitedSignup = InvitationSignup.extend({ language: Setup.shape.language })
export const SignupTicketInput = z.strictObject({ ticket: SignupTicket })
export const SignupRenew = SignupTicketInput.extend({ language: Setup.shape.language })
export const SignupConfirm = z.strictObject({ ticket: SignupTicket, code: SignupCode })
// done also signs in. gone: start again. spent: ask for a new code.
export const SignupResult = z.strictObject({ result: z.enum(['done', 'wrong', 'spent', 'gone']) })

// The task of the browser (ALTCHA). The server signs it and checks its own signature.
export const HumanTask = z.looseObject({ parameters: z.looseObject({}), signature: z.string() })
export const ForgotPassword = z.strictObject({ email: Setup.shape.email, proof: HumanProof })
export const Accepted = SignupTicketInput.extend({ accepted: z.literal(true) })
export const ResetByCode = z.strictObject({
  email: Setup.shape.email,
  code: z.string().max(128).transform(cleanResetCode).pipe(ResetCode),
  password: Setup.shape.password,
})
export const ResetResult = z.strictObject({ result: z.enum(['done', 'wrong']) })

// Part of GET /capabilities. reset: the installation can send a password code.
export const Registration = z.enum(['closed', 'code', 'approval'])

// RegistrationLinks lives in session.ts, the entry pages read it from there.
export const SignupRequests = z.strictObject({
  allowed: z.boolean(),
  way: Registration,
  chosen: Registration.optional(),
  links: RegistrationLinks,
  requests: z
    .array(
      z.strictObject({
        id: z.uuid(),
        email: z.string(),
        createdAt: Time,
        expiresAt: Time,
        known: z.boolean(),
      }),
    )
    .max(200),
})
export const RegistrationSetting = z.union([
  z.strictObject({ allowed: z.boolean() }),
  z.strictObject({ chosen: Registration }),
])
export type RegistrationSetting = z.infer<typeof RegistrationSetting>
export const SignupDecision = z.strictObject({ approve: z.boolean() })

// The size of the first audit after signing up. Bigger ones start in Site Audit.
export const firstAuditPages = 2000
// The gift of a hosted installation. The database books it (welcome_gifts.sql).
export const welcomeGift = {
  firstCents: 500,
  secondCents: 500,
  dailyCents: 200,
  topUpCents: 1000,
} as const
const WelcomeStatus = z.enum(['off', 'total', 'day', 'month', 'open'])
export const WelcomeState = z.strictObject({
  state: WelcomeStatus.or(z.enum(['claimed', 'used', 'review', 'deny'])),
  // The first audit costs nothing because the gift budget is used up.
  freeAudit: z.boolean(),
  // The most a first audit of that size can cost. Null: audits are free here.
  auditCents: z.int().nonnegative().nullable(),
  firstUntil: Time.nullable(),
  secondUntil: Time.nullable(),
  qualifyUntil: Time.nullable(),
})
export const WelcomeSetting = z.strictObject({
  // Null: no ceiling over the whole campaign.
  total: z.int().min(1000).max(100_000_000).nullable(),
  daily: z.int().min(1000).max(100_000_000),
  monthly: z.int().min(1000).max(100_000_000),
  active: z.boolean(),
  addressDays: z.int().min(0).max(3650),
  freeAudit: z.boolean(),
})
export const WelcomeOffer = z.enum(['none', 'gift', 'audit'])
export const WelcomeDecision = z.strictObject({
  allowed: z.boolean(),
  reason: z.string().trim().min(1).max(500),
})
export const WelcomeOutcome = WelcomeStatus.exclude(['open']).or(
  z.enum(['claimed', 'used', 'review', 'deny', 'unverified', 'challenge', 'limited']),
)
const Cents = z.int().nonnegative()
export const WelcomeOverview = z.strictObject({
  available: z.boolean(),
  active: z.boolean(),
  total: Cents.nullable(),
  daily: Cents,
  monthly: Cents,
  freeAudit: z.boolean(),
  addressDays: z.int().min(0).max(3650),
  budget: z.strictObject({
    status: WelcomeStatus,
    committedCents: Cents,
    promisedCents: Cents,
    reservedCents: Cents,
    riskCents: Cents,
    pendingCents: Cents,
    actualCents: Cents,
    todayCents: Cents,
    monthCents: Cents,
    remainingCents: z.int().nullable(),
  }),
  reviews: z
    .array(
      z.strictObject({
        userId: z.string(),
        email: z.string(),
        organizationId: z.uuid(),
        at: Time,
        claimed: z.boolean(),
        reason: z.enum(['address', 'refund']),
      }),
    )
    .max(200),
})
