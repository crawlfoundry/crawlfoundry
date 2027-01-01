import { z } from 'zod'
import { reasonEnum } from './errors.ts'
import { Setup, SetupStep } from './setup.ts'

// Header values never carry control characters, so CR/LF cannot start a new header.
const control = /\p{Cc}/u
const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !control.test(value))
// 30 symbols, just under 59 bits per code.
export const resetLetters = '23456789ABCDEFGHJKMNPQRTUVWXYZ'
export const ResetCode = z.string().regex(new RegExp('^[' + resetLetters + ']{12}$'))
export const cleanResetCode = (value: string) => value.replace(/[\s\p{Pd}]/gu, '').toUpperCase()
export const groupResetCode = (value: string) => value.match(/.{1,4}/g)?.join(' ') ?? ''

export const InvitationReceipt = z
  .string()
  .regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[0-9a-f]{64}$/)
export const ReportConsent = z.enum(['new', 'asked', 'confirmed', 'declined', 'blocked'])
export const LinkDelivery = z.enum(['pending', 'sent', 'failed'])
export const MailAddress = z
  .email()
  .max(254)
  .refine((value) => !control.test(value) && !/[<>"]/.test(value))
export const MailHost = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/)
export const MailSecurity = z.enum(['tls', 'starttls'])
// SQL checks: app.mail_outbox and the automation delivery copy.
export const mailFailureFamily = {
  connection: 'transient',
  timeout: 'transient',
  tls: 'operator',
  auth: 'operator',
  rejected: 'user',
  unavailable: 'transient',
  setup: 'operator',
} as const
export const MailFailure = reasonEnum(mailFailureFamily)
export type MailFailure = z.infer<typeof MailFailure>
export const MailDelivery = z.enum(['pending', 'sent', 'failed'])

// Only plain structure and links. No scripts, styles, images, forms or event handlers.
const htmlTags = new Set(
  'p br strong em b i u ul ol li a h1 h2 h3 h4 table thead tbody tr th td hr code pre blockquote span div'.split(
    ' ',
  ),
)
const tag = /<\/?([a-zA-Z0-9]+)([^<>]*)>/g
export function simpleHtml(value: string) {
  for (const [, name = '', attributes = ''] of value.matchAll(tag)) {
    if (!htmlTags.has(name.toLowerCase())) return false
    if (!/^(\s+href="(https:\/\/|mailto:)[^"<>\s]*")?\s*\/?$/.test(attributes)) return false
  }
  return !value.replace(tag, '').includes('<')
}
export const MailMessage = z.strictObject({
  // Callers choose a stable key per logical message, for example a delivery and recipient.
  key: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[!-~]+$/),
  to: MailAddress,
  subject: line(200),
  text: z.string().min(1).max(100_000),
  html: z.string().min(1).max(200_000).refine(simpleHtml).optional(),
  // Shown as the sender's name beside the installation's address, for example an agency.
  senderName: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[^<>"\p{Cc}]+$/u)
    .optional(),
  replyTo: MailAddress.optional(),
})
export type MailMessage = z.infer<typeof MailMessage>

export const MailSettingsInput = z.strictObject({
  version: z.int().min(0),
  host: MailHost,
  port: z.int().min(1).max(65535),
  security: MailSecurity,
  username: line(254).nullable(),
  // Omitted keeps the stored password. It is never returned.
  password: line(1024).optional(),
  sender: MailAddress,
})
export type MailSettingsInput = z.infer<typeof MailSettingsInput>
export const MailCheckReason = z.enum(['dns', 'connect', 'tls', 'auth', 'sender', 'timeout'])
export type MailCheckReason = z.infer<typeof MailCheckReason>
export const MailSetup = Setup.extend({
  provider: z.literal('mail'),
  steps: z.array(
    SetupStep.extend({
      id: z.enum(['server', 'login', 'sender', 'attempt']),
      reason: MailCheckReason.nullable(),
    }),
  ),
})
export type MailSetup = z.infer<typeof MailSetup>
export const RemoveMailSettings = z.strictObject({
  version: z.int().min(0),
  confirmed: z.literal(true),
})
export type RemoveMailSettings = z.infer<typeof RemoveMailSettings>
export const MailTest = z.strictObject({
  id: z.uuid(),
  state: MailDelivery,
  failure: MailFailure.nullable(),
  attempts: z.int().min(0),
  createdAt: z.int(),
  finishedAt: z.int().nullable(),
})
export const MailKind = z.enum(['codes', 'notices', 'invitations', 'alerts', 'reports'])
export const MailKindStatus = z.strictObject({
  kind: MailKind,
  way: z.enum(['smtp', 'connect', 'link', 'off']),
  today: z.int().nonnegative(),
  limit: z.int().nonnegative().nullable(),
  shared: z.literal(true).optional(),
  sharedWith: z.array(MailKind).optional(),
  poolUsed: z.int().nonnegative().optional(),
  codesFull: z.literal(true).optional(),
  ownUsed: z.int().nonnegative().optional(),
  reason: z.literal('mail_unavailable').optional(),
})
export const MailSettings = z.strictObject({
  kinds: z
    .array(MailKindStatus)
    .length(MailKind.options.length)
    .refine(
      (rows) =>
        new Set(rows.map(({ kind }) => kind)).size === rows.length &&
        rows.every(({ way, reason }) => (way === 'off') === !!reason),
    ),
  connect: z.literal(true).optional(),
  connectTest: z.boolean().optional(),
  configured: z.boolean(),
  version: z.int().min(0),
  host: z.string().nullable(),
  port: z.int().nullable(),
  security: MailSecurity.nullable(),
  username: z.string().nullable(),
  sender: z.string().nullable(),
  passwordSet: z.boolean(),
  test: MailTest.nullable(),
})
export type MailSettings = z.infer<typeof MailSettings>
export const MailResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), settings: MailSettings }),
  z.strictObject({
    ok: z.literal(false),
    issue: z.enum(['conflict', 'password_required', 'not_configured']),
  }),
])
export type MailResult = z.infer<typeof MailResult>
export const MailJob = z.strictObject({ v: z.literal(1), id: z.uuid() })
