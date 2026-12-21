import { z } from 'zod'
import { Cents, Identity } from './access.ts'
import { Credentials, Setup } from './session.ts'

export const Appearance = z.strictObject({
  locale: z.enum(['de', 'en']),
  theme: z.enum(['light', 'dark']),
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
  purchases: PurchasePreference,
})
export type AccountState = z.infer<typeof AccountState>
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
  z.strictObject({
    action: z.literal('appearance'),
    appearance: Appearance.nullable(),
    expected: z.uuid().nullable(),
  }),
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
  z.strictObject({ ok: z.literal(false), issue: z.enum(['current', 'same', 'conflict']) }),
])
export type AccountResult = z.infer<typeof AccountResult>
