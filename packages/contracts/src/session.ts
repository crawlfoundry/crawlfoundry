import { z } from 'zod'
import { WebsiteDomain } from './settings.ts'
import { UpdateNotice } from './update-notice.ts'
import { reasonEnum } from './errors.ts'
export const backupFailureFamily = {
  space: 'operator',
  key: 'operator',
  export: 'operator',
  restore: 'operator',
  check_start: 'operator',
  copy: 'operator',
  interrupted: 'operator',
  pending: 'operator',
  connect: 'operator',
  connect_sent: 'operator',
  too_large: 'operator',
  operation: 'operator',
  archive: 'operator',
  future: 'operator',
  overdue: 'operator',
} as const
export const BackupFailure = reasonEnum(backupFailureFamily)
export type BackupFailure = z.infer<typeof BackupFailure>
const instant = z.int().positive().nullable()
export const FutureArchive = z.string().regex(/^cf[a-f0-9]{16}-auto-\d{13}\.cfb$/)
export const AutomaticBackup = z.strictObject({
  state: z.enum(['unavailable', 'off', 'waiting', 'running', 'ok', 'overdue', 'failed']),
  reason: BackupFailure.nullable(),
  futureFile: FutureArchive.nullable().optional(),
  backupAt: instant,
  verifiedAt: instant,
  nextAt: instant,
  count: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
  second: z.boolean(),
  copyState: z.enum(['off', 'waiting', 'ok', 'failed']).optional(),
  copyReason: z.literal('copy').nullable().optional(),
  copiedAt: instant.optional(),
  copyNextAt: instant.optional(),
  requested: z.boolean(),
})
export type AutomaticBackup = z.infer<typeof AutomaticBackup>
export const backupLabels = {
  de: {
    unavailable: 'In dieser Version nicht verfügbar',
    off: 'Aus',
    waiting: 'Wartet',
    running: 'Läuft',
    ok: 'In Ordnung',
    overdue: 'Überfällig',
    failed: 'Fehlgeschlagen',
    request: 'Jetzt sichern',
  },
  en: {
    unavailable: 'Unavailable in this version',
    off: 'Off',
    waiting: 'Waiting',
    running: 'Running',
    ok: 'Up to date',
    overdue: 'Overdue',
    failed: 'Failed',
    request: 'Back up now',
  },
} satisfies Record<'en' | 'de', Record<AutomaticBackup['state'] | 'request', string>>
export const backupMessages = {
  de: {
    space: 'Zu wenig Platz. Gib Speicherplatz frei.',
    key: 'Prüfe den Wiederherstellungsschlüssel.',
    export: 'Die Sicherung ist fehlgeschlagen. Prüfe den Zugriff auf die Daten.',
    restore: 'Die neue Sicherung ließ sich nicht wiederherstellen. Sichere erneut.',
    check_start:
      'Die Prüfung konnte nicht starten. Die Installation ist möglicherweise beschädigt. Lade das Abbild neu oder aktualisiere es.',
    copy: 'Prüfe, ob du am zweiten Ort speichern kannst.',
    interrupted: 'Die Sicherung wurde unterbrochen. Versuche es erneut.',
    pending: 'Offene Aufträge verhindern die Sicherung seit sechs Stunden. Prüfe die Aufträge.',
    connect:
      'Ungeklärte Connect-Verkäufe blockieren die Sicherung. Starte check-recovery auf der ursprünglichen Installation. https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/public/de/connect.md#offene-verkäufe',
    connect_sent:
      'Connect-Verkäufe laufen noch. Warte auf die Belege. Die Sicherung startet danach automatisch.',
    too_large:
      'Die Sicherung braucht mehr als 19 Stunden. Richte eine eigene Sicherung ein. https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/public/de/installation.md#sichern-und-aktualisieren',
    operation:
      'Offene Website-Prüfungen verhindern die Sicherung seit sechs Stunden. Prüfe die Aufträge.',
    archive: 'Die neue Sicherung ist geprüft. Prüfe die beschädigte ältere Sicherung und den Schlüssel.',
    future:
      'Das Archiv trägt ein Datum in der Zukunft. Prüfe die Uhrzeit und lege die Datei getrennt ab.',
    overdue: 'Seit 36 Stunden fehlt eine geprüfte Sicherung. Prüfe den Sicherungsdienst.',
  },
  en: {
    space: 'Free up disk space.',
    key: 'Check the recovery key.',
    export: 'Backup failed. Check access to the data.',
    restore: 'The new backup could not be restored. Back up again.',
    check_start:
      'Verification could not start. The installation may be damaged. Download the image again or update it.',
    copy: 'Check write access to the second location.',
    interrupted: 'Backup interrupted. Try again.',
    pending: 'Open orders have blocked backups for six hours. Review outstanding orders.',
    connect:
      'Unresolved Connect sales block backups. Run check-recovery on the original installation. https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/public/connect.md#open-sales',
    connect_sent:
      'Connect sales are still running. Wait for receipts. Backups will retry automatically.',
    too_large:
      'The backup needs more than 19 hours. Set up your own backups. https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/public/installation.md#back-up-and-update',
    operation: 'Open website crawls have blocked backups for six hours. Review the orders.',
    archive: 'New backup verified. Check the damaged earlier archive and recovery key.',
    future:
      'This archive is dated in the future. Check the clock and move the file to separate storage.',
    overdue: 'No verified backup for 36 hours. Check the backup service.',
  },
} satisfies Record<'en' | 'de', Record<BackupFailure, string>>
export const BackupRequested = z.strictObject({ requested: z.literal(true) })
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
  imprint: LinkUrl.nullable().optional(),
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
  sharedNetwork: z.literal(true).optional(),
  // This installation can mail a password reset code.
  mail: z.boolean().optional(),
  // Which picture the entry pages show: the hosted service or an own server.
  hosted: z.boolean().optional(),
  links: RegistrationLinks.optional(),
})
export type Capabilities = z.infer<typeof Capabilities>
export const Language = z.enum(['de', 'en'])
export type Language = z.infer<typeof Language>
export const Theme = z.enum(['light', 'dark', 'system'])
export type Theme = z.infer<typeof Theme>
const Name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}]+$/u)
export const Setup = z.strictObject({
  name: Name.optional(),
  language: Language.optional(),
  theme: Theme.optional(),
  domain: WebsiteDomain.optional(),
  code: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  email: z
    .email()
    .max(254)
    .toLowerCase()
    .refine((mail) => mail.indexOf('@') <= 64),
  // Without a domain or organization the first website follows in the app.
  organization: Name.optional(),
  password: z.string().min(12).max(128),
})
export const SetupCode = Setup.pick({ code: true })
export const SetupChecked = z.strictObject({ valid: z.literal(true) })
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
          'registration_approval',
          'registration_code',
          'module_defaults_changed',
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
      crawl: z.boolean(),
      preview: z.boolean().nullable(),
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

const GuideStep = z.enum([
  'language',
  'code',
  'account',
  'mode',
  'services',
  'modules',
  'registration',
  'legal',
  'sources',
  'providers',
  'mail',
  'payments',
  'website',
  'finish',
])
const Steps = z
  .array(GuideStep)
  .max(GuideStep.options.length)
  .refine((items) => new Set(items).size === items.length)
export const SetupProgress = z
  .strictObject({
    version: z.int().nonnegative().max(2147483647),
    mode: z.enum(['team', 'agency', 'platform']).nullable(),
    done: Steps,
    skipped: Steps,
    last: GuideStep.nullable(),
    finished: z.boolean(),
  })
  .refine((value) => !value.skipped.some((step) => value.done.includes(step)))
export type SetupProgress = z.infer<typeof SetupProgress>

const Service = z.strictObject({
  ready: z.boolean(),
  reason: z
    .enum([
      'disabled',
      'missing',
      'paused',
      'worker',
      'unavailable',
      'waiting',
      'overdue',
      'failed',
      'older_than_a_day',
      'unverified',
    ])
    .nullable(),
  retryAfter: z.int().positive().optional(),
})
export const SetupServices = z.strictObject({
  observedAt: z.int().positive(),
  crawls: Service,
  suggestions: Service,
  backup: Service,
  worker: Service,
})
export type SetupServices = z.infer<typeof SetupServices>
