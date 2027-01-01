import { z } from 'zod'
import { ExchangeRate } from './provider-settings.ts'

export const purchaseProducts = [
  'keywordMetrics',
  'localKeywordMetrics',
  'organic',
  'keywordDiscovery',
  'area',
  'areaMaps',
  'domainSnapshot',
  'marketLinks',
  'businessProfiles',
  'visibility',
  'visibility_app',
  'agent',
  'chat',
  'text',
] as const
// Private operator protocol. Contract text, login and file paths stay local.
const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
export const SupplierScope = z.strictObject({
  epoch: id,
  mode: z.enum(['selfhost', 'cloud', 'connect-local', 'connect-cloud']),
  organizationId: id,
  workspaceId: id.nullable(),
  supplier: z.literal('dataforseo'),
  accountHash: hash,
  product: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{1,63}$/),
  channel: z.enum(['app', 'api', 'mcp', 'report', 'export', 'reuse', 'wallet', 'connect']),
  recipient: id,
  reference: id,
  expiresAt: z.int().positive(),
})
export const SupplierApproval = z.strictObject({
  action: z.literal('approve-supplier'),
  confirmed: z.literal(true),
  scope: SupplierScope,
  evidenceHash: hash,
})
export const SupplierRevocation = z.strictObject({
  action: z.literal('revoke-supplier'),
  confirmed: z.literal(true),
  id,
})

// What a supplier confirmed in writing for one account. It lasts as long as the
// contract. The 24-hour window of single approvals does not apply here.
const agreement = {
  supplier: z.enum(['dataforseo', 'seranking', 'openrouter']),
  accountHash: hash,
  products: z.array(z.enum(purchaseProducts)).min(1),
  uses: z.array(z.enum(['api', 'mcp', 'report', 'export', 'reuse', 'wallet', 'connect', 'app'])).min(1),
  reference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$/),
}
const sellable = (a: { channel: string; uses: readonly string[] }) =>
  a.channel !== 'connect' || (a.uses.includes('connect') && a.uses.includes('wallet'))
export const SupplierAgreement = z
  .strictObject({
    ...agreement,
    epoch: id,
    channel: z.enum(['selfhost', 'cloud', 'connect']),
    startsAt: z.int().positive(),
    endsAt: z.int().positive().nullable(),
  })
  .refine((a) => a.endsAt === null || a.endsAt > a.startsAt)
  .refine(sellable)
export type SupplierAgreement = z.infer<typeof SupplierAgreement>
// What the operator writes. The installation is filled in, never typed.
const sales = { channel: z.enum(['cloud', 'connect']), supplier: agreement.supplier }
export const AgreementTerms = z
  .strictObject({
    ...agreement,
    channel: sales.channel,
    startsAt: z.iso.date(),
    endsAt: z.iso.date().nullable(),
  })
  .refine((a) => a.endsAt === null || a.endsAt >= a.startsAt)
  .refine(sellable)
const confirmed = z.literal(true)
// An export is priced either per answered request or per returned keyword.
export const CreditPrice = z.strictObject({
  basis: z.enum(['export', 'row']),
  credits: z.int().positive().max(5000),
  eurPer1000Units: ExchangeRate.refine((v) => (v.split('.')[1]?.length ?? 0) <= 7),
})
export type CreditPrice = z.infer<typeof CreditPrice>
export const CreditTariff = CreditPrice.extend({
  priceVersion: z.int().positive(),
  validUntil: z.int().positive(),
})
export type CreditTariff = z.infer<typeof CreditTariff>
export const RankingAccess = z.strictObject({
  account: z.string().trim().min(1).max(200),
  apiKey: z.string().regex(/^[!-~]{16,512}$/),
})
export const RankingProbe = CreditPrice.extend({
  action: z.literal('probe-seranking'),
  confirmed,
  channel: sales.channel,
  epoch: id,
  accountHash: hash,
  keyHash: hash,
  sealed: z.base64url().min(50).max(2048).nullable(),
  consumed: z.int().positive(),
  proof: hash,
})
// No secret, rate or supplier response is needed to check the installation.
export const CheckRankingProbe = RankingProbe.pick({
  epoch: true,
  channel: true,
  accountHash: true,
  keyHash: true,
}).extend({ action: z.literal('check-ranking-probe') })
export type CheckRankingProbe = z.infer<typeof CheckRankingProbe>
export const RecordAgreement = z.strictObject({
  action: z.literal('record-agreement'),
  confirmed,
  agreement: SupplierAgreement,
  evidenceHash: hash,
})
export const EndAgreement = z.strictObject({ action: z.literal('end-agreement'), confirmed, id })
export const OpenSales = z.strictObject({ action: z.literal('open-sales'), confirmed, ...sales })
export const CloseSales = z.strictObject({ action: z.literal('close-sales'), confirmed, ...sales })
// Our own purchases for Connect in one month. There is no default.
export const LimitConnect = z.strictObject({
  action: z.literal('limit-connect'),
  confirmed,
  cents: z.int().min(100).max(100_000_000),
})
