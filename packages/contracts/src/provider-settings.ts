import { z } from 'zod'
import { DecimalAmount } from './order-money.ts'
import { DataSupplier, supplierNames } from './data-suppliers.ts'

export const ServiceMode = z.enum(['selfhost', 'cloud', 'connect-local', 'connect-cloud'])
export type ServiceMode = z.infer<typeof ServiceMode>

// Installation-wide external providers. Only the installation operator reads
// or changes them. Secrets are sealed by the application before they reach
// the database and never return to a browser. See docs/providers.md.
export const ProviderKind = z.enum([
  'dataforseo',
  'seranking',
  'autocomplete',
  'openai',
  'gemini',
  'anthropic',
  'perplexity',
  'openrouter',
  'crux',
  'bing',
])
export type ProviderKind = z.infer<typeof ProviderKind>
// Free services with a key of the operator. They have no models, prices or limits.
export const FreeProviderKind = z.enum(['crux', 'bing'])
export type FreeProviderKind = z.infer<typeof FreeProviderKind>
export const AiProviderKind = z.enum(['openai', 'gemini', 'anthropic', 'perplexity', 'openrouter'])
export type AiProviderKind = z.infer<typeof AiProviderKind>
export type ProviderReceipt = {
  provider: AiProviderKind | 'dataforseo'
  hash: string | null
  usd: string | null
}

const control = /\p{Cc}/u
const secret = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[!-~]+$/)
// Limits in whole euro cents. 0 blocks every paid request.
const limit = z.int().min(0).max(100_000_000)
// Euro per US dollar, as the supplier invoices in USD.
export const ExchangeRate = DecimalAmount.refine((value) => /[1-9]/.test(value) && !/^\d{3}/.test(value))
export const ModelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/)
// Row cap per order. The supplier returns at most 1000 rows per request.
const rows = z.int().min(1).max(1000).nullable()

// Public part of the DataForSEO profile. The API login is stored in clear like
// an SMTP user name. The API password is the sealed secret.
export const DataForSeoSettings = z.strictObject({
  login: z
    .string()
    .min(1)
    .max(320)
    .regex(/^[!-9;-~]+$/),
  eurPerUsd: ExchangeRate,
  // Keyword metrics, search results, ranking checks and local results.
  keywords: z.boolean(),
  // Domain overview and competition. Rows per order, null keeps it off.
  domainRows: rows,
  // Backlinks. Rows per order, null keeps it off.
  linkRows: rows,
  // Google AI Overview and AI Mode answers in AI visibility.
  aiSearch: z.boolean(),
  dailyLimitCents: limit,
  monthlyLimitCents: limit,
})
export type DataForSeoSettings = z.infer<typeof DataForSeoSettings>

// The second supplier of SEO data. It bills credits and publishes no price for each account, so
// the operator enters what 1,000 credits cost. Its only secret is the key.
export const SeRankingSettings = z.strictObject({
  eurPer1000Units: ExchangeRate,
  dailyLimitCents: limit,
  monthlyLimitCents: limit,
})
export type SeRankingSettings = z.infer<typeof SeRankingSettings>
// Its public list price for a one-time top-up: 45 EUR for 250,000 credits.
export const standardEurPer1000Units = '0.18'

export const AutocompleteSettings = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('direct') }),
  z.strictObject({
    mode: z.literal('gateway'),
    address: z
      .string()
      .min(8)
      .max(512)
      .refine((value) => !control.test(value)),
  }),
])
export type AutocompleteSettings = z.infer<typeof AutocompleteSettings>

export const AiSettings = z.strictObject({
  // The first model is the standard model for new prompts and the explorer.
  models: z
    .array(ModelName)
    .min(1)
    .max(8)
    .refine((list) => new Set(list).size === list.length),
  // Only for AI visibility (Explorer and tracking). Discovery and agents
  // have independent tool policies. Legacy profiles use the model default.
  webSearch: z.boolean().optional(),
  eurPerUsd: ExchangeRate,
  monthlyLimitCents: limit,
})
export type AiSettings = z.infer<typeof AiSettings>

// The public name of the sign-in client. Its secret is the sealed part.
export const BingSettings = z.strictObject({
  clientId: z
    .string()
    .min(8)
    .max(200)
    .regex(/^[!-~]+$/),
})
export type BingSettings = z.infer<typeof BingSettings>

const version = z.int().min(0)
// Omitting the secret keeps the stored one. Changing the login, client or gateway needs it again.
export const ProviderSettingsInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('dataforseo'),
    version,
    settings: DataForSeoSettings,
    secret: secret(1, 1024).optional(),
  }),
  z.strictObject({
    kind: z.literal('seranking'),
    version,
    settings: SeRankingSettings,
    secret: secret(16, 512).optional(),
  }),
  z.strictObject({
    kind: z.literal('autocomplete'),
    version,
    settings: AutocompleteSettings,
    secret: secret(32, 4096).optional(),
  }),
  ai('openai'),
  ai('gemini'),
  ai('anthropic'),
  ai('perplexity'),
  // Models of other makers through OpenRouter count as provider openrouter.
  ai('openrouter'),
  // The Chrome UX Report takes nothing but a key.
  z.strictObject({
    kind: z.literal('crux'),
    version,
    settings: z.strictObject({}),
    secret: secret(16, 512).optional(),
  }),
  z.strictObject({
    kind: z.literal('bing'),
    version,
    settings: BingSettings,
    secret: secret(8, 1024).optional(),
  }),
])
function ai<K extends AiProviderKind>(kind: K) {
  return z.strictObject({
    kind: z.literal(kind),
    version,
    settings: AiSettings,
    secret: secret(16, 512).optional(),
  })
}
export type ProviderSettingsInput = z.infer<typeof ProviderSettingsInput>
export const RemoveProviderSettings = z.strictObject({
  kind: ProviderKind,
  version: z.int().min(1),
  confirmed: z.literal(true),
})
export const TestProviderSettings = z.strictObject({ kind: ProviderKind, version: z.int().min(1) })

export const ProviderTestOutcome = z.enum(['ok', 'auth', 'unavailable', 'invalid'])
export type ProviderTestOutcome = z.infer<typeof ProviderTestOutcome>
// What the administrator confirms once for one own account of the installation. The window shows
// this sentence and the agreement keeps it word for word (program_consent.sql, supplier_consent.sql).
export function consentWording(language: 'de' | 'en', supplier: DataSupplier = 'dataforseo') {
  const name = supplierNames[supplier]
  return language === 'de'
    ? {
        allow: 'Verbundene Programme dürfen gekaufte Daten lesen und einkaufen',
        confirm: `Damit bestätigst du, dass dein Vertrag mit ${name} das erlaubt.`,
      }
    : {
        allow: 'Connected programs may read purchased data and buy more',
        confirm: `This confirms that your contract with ${name} allows it.`,
      }
}
// version: the stored account the administrator saw. Only a person in the browser sends this.
export const ProgramConsentInput = z.strictObject({
  // DataForSEO if left out. Each supplier has a consent of its own.
  supplier: DataSupplier.optional(),
  version: z.int().min(1),
  allowed: z.boolean(),
  language: z.enum(['de', 'en']),
  confirmed: z.literal(true),
})
export type ProgramConsentInput = z.infer<typeof ProgramConsentInput>
const Usage = z.strictObject({ dayCents: z.int().min(0), monthCents: z.int().min(0) })
export const ProviderSetting = z.strictObject({
  kind: ProviderKind,
  version: z.int().min(1),
  settings: z.record(z.string(), z.unknown()),
  secretSet: z.boolean(),
  // At most the last four characters of the secret.
  hint: z.string().max(4).nullable(),
  updatedAt: z.int().positive(),
  // Tariff identity of a supplier of SEO data for quotes and schedules.
  priceVersion: z.int().positive().nullable(),
  validUntil: z.int().positive().nullable(),
  testedAt: z.int().positive().nullable(),
  testOutcome: ProviderTestOutcome.nullable(),
  usage: Usage,
})
export type ProviderSetting = z.infer<typeof ProviderSetting>
export const ProviderSettings = z.strictObject({
  directMarket: z.literal(false).optional(),
  items: z.array(ProviderSetting).max(ProviderKind.options.length),
  // A file profile from an earlier setup is used while no setting exists here.
  fallback: z.array(ProviderKind).max(ProviderKind.options.length),
  // The service that buys SEO data, only for installations that run it separately.
  // stopped: configured but not running. missing: not part of this installation yet.
  market: z.enum(['ready', 'stopped', 'missing']).optional(),
  // Whether connected programs may read and buy with the own account. Missing where the
  // administrator has none to decide about: Cloud and Connect.
  programs: z.boolean().optional(),
  // The same for the second supplier. Missing while it is not connected.
  secondPrograms: z.boolean().optional(),
})
export type ProviderSettings = z.infer<typeof ProviderSettings>
export const ProviderResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), settings: ProviderSettings }),
  z.strictObject({
    ok: z.literal(false),
    issue: z.enum(['conflict', 'secret_required', 'not_configured', 'invalid']),
  }),
])
export type ProviderResult = z.infer<typeof ProviderResult>
export const ProviderTest = z.strictObject({
  outcome: ProviderTestOutcome,
  settings: ProviderSettings,
})
export type ProviderTest = z.infer<typeof ProviderTest>
