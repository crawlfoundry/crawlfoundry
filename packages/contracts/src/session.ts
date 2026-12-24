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
export const SessionState = z.strictObject({ authenticated: z.boolean() })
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
})
export const Setup = z.strictObject({
  domain: WebsiteDomain.optional(),
  code: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  email: z
    .email()
    .max(254)
    .toLowerCase()
    .refine((mail) => mail.indexOf('@') <= 64),
  organization: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\p{Cc}]+$/u),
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
          'user_created',
          'update_started',
          'update_finished',
          'provider_saved',
          'provider_removed',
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
        ]),
        at: z.int().positive(),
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
