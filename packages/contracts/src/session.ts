import { z } from 'zod'
import { WebsiteDomain } from './settings.ts'
import { UpdateNotice } from './update-notice.ts'
export const Credentials = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
})
export const DemoProfile = z.enum(['owner', 'editor', 'reader'])
export type DemoProfile = z.infer<typeof DemoProfile>
export const DemoInput = z.strictObject({ profile: DemoProfile })
export const SessionState = z.strictObject({
  authenticated: z.boolean(),
  // The password was right, the second step is still open (factor.ts).
  factor: z.literal(true).optional(),
})
const LinkUrl = z
  .url({ protocol: /^https$/ })
  .max(508)
  .regex(/^[^\s<>"]+$/)
// What the operator links beside the registration.
export const RegistrationLinks = z.strictObject({
  terms: LinkUrl.nullable(),
  privacy: LinkUrl.nullable(),
})
export type RegistrationLinks = z.infer<typeof RegistrationLinks>
export const Capabilities = z.strictObject({
  // A demo instance: sign-in picks a demo role instead of a password.
  demo: z.boolean(),
  /** @deprecated Same value as demo, kept for older clients. Read demo. */
  sample: z.boolean(),
  release: z.string().min(1),
  setup: z.boolean(),
  // This service sells to self-hosted installations. Absent everywhere else.
  connect: z.literal(true).optional(),
  // This installation still buys through a former pairing. Absent everywhere else.
  formerConnect: z.literal(true).optional(),
  // How a visitor gets an account. Missing on servers before self-service sign-up.
  signup: z.enum(['closed', 'code', 'approval']).optional(),
  // What a new account gets right now: the gift, a free first audit or neither.
  welcome: z.enum(['none', 'gift', 'audit']).optional(),
  // How a new person accepts an invitation: at once or with a mailed code.
  invitation: z.enum(['direct', 'code']).optional(),
  // This installation can mail a new password link.
  mail: z.boolean().optional(),
  // Which picture the entry pages show: the hosted service or an own server.
  hosted: z.boolean().optional(),
  links: RegistrationLinks.optional(),
})
export type Capabilities = z.infer<typeof Capabilities>
export const Setup = z.strictObject({
  domain: WebsiteDomain.optional(),
  code: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  email: z
    .email()
    .max(254)
    .toLowerCase()
    .refine((mail) => mail.indexOf('@') <= 64),
  // Without it only the account is created, the first website follows in the app.
  organization: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
  password: z.string().min(12).max(128),
})
export type SetupInput = z.input<typeof Setup>
export const OperatorStatus = z.strictObject({
  backupAt: z.int().positive().nullable(),
  verifiedAt: z.int().positive().nullable(),
  worker: z.boolean(),
  browser: z.boolean(),
  events: z
    .array(
      z.strictObject({
        event: z.enum([
          'setup_issued',
          'owner_created',
          'sample_created',
          'site_created',
          'https_approved',
          'https_revoked',
          'public_https_approved',
          'public_https_revoked',
          'package_erased',
          'password_reset',
          'backup_created',
          'backup_failed',
          'backup_verified',
          'restore_paused',
          'restore_approved',
          'module_enabled',
          'module_disabled',
          'grant_created',
          'grant_revoked',
          'grant_changed',
          'grant_budget_confirmed',
          'grant_budget_lowered',
          'grant_budget_paused',
          'grant_budget_resumed',
          'grant_budget_ended',
          'user_created',
          'update_started',
          'update_finished',
          'provider_saved',
          'provider_removed',
          'program_consent_given',
          'program_consent_withdrawn',
          'program_consent_lapsed',
          'sales_approved',
          'sales_stopped',
          'payment_account_saved',
          'payment_account_approve',
          'payment_account_enable',
          'payment_account_disable',
          'payment_account_retire',
          'payment_account_forget',
          'payment_bank',
          'refund_approved',
          'refund_declined',
          'refund_bank',
          'refund_checked',
          'registration_opened',
          'registration_closed',
          'signup_declined',
          'welcome_changed',
        ]),
        at: z.int().positive(),
        // Who gave or withdrew the consent for programs. Other events name nobody.
        by: z.string().nullable(),
      }),
    )
    .max(10),
})

export const OperatorDiagnostics = OperatorStatus.extend({
  update: UpdateNotice.optional(),
  diagnostics: z
    .strictObject({
      observedAt: z.int().positive(),
      heartbeatAt: z.int().nonnegative().nullable(),
      http: z.boolean(),
      recoveredAt: z.int().positive().nullable(),
      sourceBackupAt: z.int().positive().nullable(),
    })
    .optional(),
})

export function backupHealth(
  {
    backupAt,
    verifiedAt,
    failedAt,
  }: {
    backupAt: number | null
    verifiedAt: number | null
    failedAt: number | null
  },
  now: number,
) {
  const age = backupAt === null ? null : Math.max(0, now - backupAt)
  const status =
    (failedAt ?? 0) > (verifiedAt ?? 0)
      ? 'failed'
      : age === null
        ? 'missing'
        : age > 86_400_000
          ? 'older_than_a_day'
          : (verifiedAt ?? 0) < (backupAt ?? 0)
            ? 'unverified'
            : 'verified'
  return { status, ageHours: age === null ? null : Math.floor(age / 3_600_000) } as const
}
