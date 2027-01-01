import { AiExtract } from './ai-payer.ts'
import { z } from 'zod'
import { ChatHistory } from './chat.ts'
import { SearchExtract } from './search.ts'
import { Cents, Identity } from './access.ts'
import { Credentials, Setup, Theme } from './session.ts'

export const Appearance = z.strictObject({
  locale: z.enum(['de', 'en']),
  theme: Theme,
})
export type Appearance = z.infer<typeof Appearance>
export const StoredAppearance = z.strictObject({ version: z.uuid(), choice: Appearance.optional() })
export type StoredAppearance = z.infer<typeof StoredAppearance>

// Small paid orders below limitCents start without a second question in the
// app. The server still requires the confirmation with the quoted maximum.
export const PurchasePreference = z.strictObject({
  quiet: z.boolean(),
  limitCents: z.int().min(0).max(1000),
})
export type PurchasePreference = z.infer<typeof PurchasePreference>

// Only the app's direct starts carry the total of the original selection.
// Each part still needs its own confirmed quote and unchanged price.
export const quietPurchaseHeader = 'X-Crawl-Quiet-Cents'
export const QuietPurchaseCents = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})$/)
  .transform(Number)
  .pipe(Cents)

// Only the signed-in person is addressed. No user ID or session token is accepted or returned.
export const AccountState = z.strictObject({
  name: Identity.shape.name,
  email: Credentials.shape.email,
  createdAt: z.int().positive(),
  expiresAt: z.int().positive(),
  otherSessions: z.int().nonnegative(),
  passwordEnabled: z.boolean(),
  appearance: StoredAppearance.optional(),
  alertsOff: z.literal(true).optional(),
  // Present only when this person hides the amount in the header.
  balanceHidden: z.literal(true).optional(),
  // Present only when this person hides what an AI writes or does for them.
  aiHidden: z.literal(true).optional(),
  purchases: PurchasePreference,
  // Whether this installation can send mail. Without it the address cannot change.
  mail: z.boolean(),
  // Only the session that requested the change may submit its code.
  pendingEmail: z
    .strictObject({
      email: Credentials.shape.email,
      expiresAt: z.int().positive(),
      code: z.boolean().optional(),
    })
    .optional(),
})
export type AccountState = z.infer<typeof AccountState>

export const PersonalExtract = z.strictObject({
  ai: AiExtract.optional(),
  account: AccountState.pick({
    name: true,
    email: true,
    createdAt: true,
    appearance: true,
    purchases: true,
    balanceHidden: true,
    aiHidden: true,
  }),
  alertsByEmail: z.boolean(),
  chats: z.array(ChatHistory),
  searches: z.array(SearchExtract),
  openings: z.array(
    z.strictObject({
      workspaceId: SearchExtract.shape.workspaceId,
      organizationId: SearchExtract.shape.organizationId,
      domain: z.string(),
      lastAt: z.int().positive(),
    }),
  ),
})
// Where the person is signed in. The ID is a hash that no request accepts as a
// sign-in. usedAt is exact to the hour. No network address is returned.
export const SessionHandle = z.string().regex(/^[0-9a-f]{64}$/)
export const AccountSession = z.strictObject({
  id: SessionHandle,
  current: z.boolean(),
  createdAt: z.int().positive(),
  usedAt: z.int().positive(),
  expiresAt: z.int().positive(),
  device: z.strictObject({
    browser: z.enum(['chrome', 'edge', 'firefox', 'opera', 'safari', 'samsung']).nullable(),
    system: z.enum(['android', 'chromeos', 'ios', 'linux', 'macos', 'windows']).nullable(),
  }),
})
export type AccountSession = z.infer<typeof AccountSession>
export const AccountSessions = z.strictObject({ sessions: z.array(AccountSession).min(1).max(100) })
export type AccountSessions = z.infer<typeof AccountSessions>

export const AccountChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('profile'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(150)
      .regex(/^[^\p{Cc}\p{Cs}]+$/u),
  }),
  z.strictObject({ action: z.literal('revoke') }),
  // One other session. The session in use ends by signing out.
  z.strictObject({ action: z.literal('endSession'), id: SessionHandle }),
  z.strictObject({
    action: z.literal('email'),
    email: Setup.shape.email,
    current: Credentials.shape.password,
  }),
  z.strictObject({ action: z.literal('confirmEmail'), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ action: z.literal('cancelEmail') }),
  z.strictObject({
    action: z.literal('appearance'),
    appearance: Appearance.nullable(),
    expected: z.uuid().nullable(),
  }),
  z.strictObject({ action: z.literal('alertMail'), enabled: z.boolean() }),
  z.strictObject({ action: z.literal('headerBalance'), visible: z.boolean() }),
  z.strictObject({ action: z.literal('aiDisplay'), visible: z.boolean() }),
  z.strictObject({
    action: z.literal('purchases'),
    purchases: PurchasePreference,
    expected: PurchasePreference.optional(),
  }),
  z.strictObject({
    action: z.literal('password'),
    current: Credentials.shape.password,
    password: Setup.shape.password,
  }),
])
export type AccountChange = z.infer<typeof AccountChange>
export const AccountResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), account: AccountState }),
  z.strictObject({ ok: z.literal(false), issue: z.enum(['current', 'same', 'conflict', 'code']) }),
])
export type AccountResult = z.infer<typeof AccountResult>
// The mailed link, without a session.
export const EmailConfirmation = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
export type EmailConfirmation = z.infer<typeof EmailConfirmation>
export const EmailConfirmed = z.strictObject({ email: Credentials.shape.email })
export type EmailConfirmed = z.infer<typeof EmailConfirmed>
