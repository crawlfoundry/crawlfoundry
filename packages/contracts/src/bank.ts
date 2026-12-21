import { z } from 'zod'

export const bankHash = z.string().regex(/^[0-9a-f]{64}$/)
const id = z.uuid().toLowerCase()
export const bankScope = {
  organization: id,
  workspace: id,
  epoch: id,
  channel: z.enum(['cloud', 'connect']),
  accountHash: bankHash,
  mode: z.literal('live'),
  currency: z.literal('EUR'),
}
const amount = z.int().nonnegative().max(2147483647)
const movement = z.enum(['payment', 'refund', 'chargeback', 'reinstate'])
export const bankLine = {
  kind: movement,
  grossCents: amount.positive(),
  feeCents: amount,
  bookedAtMs: z.int().positive(),
}
export const bankReceipt = {
  ...bankScope,
  ...bankLine,
  kind: movement.or(z.enum(['hold', 'release'])),
  basis: z.enum(['payment', 'voluntary', 'mandatory', 'dispute']),
  id,
  paymentId: id,
  linked: id.nullable(),
  netCents: amount.positive(),
  taxCents: amount,
  taxVersion: z.string().regex(/^[a-zA-Z0-9_.:/-]{1,100}$/),
  cumulativeGrossCents: amount.optional(),
}
export const statementPeriod = { fromMs: z.int().nonnegative(), untilMs: z.int().positive() }
export const validPeriod = (v: { fromMs: number; untilMs: number }) =>
  v.fromMs < v.untilMs && v.untilMs - v.fromMs <= 31 * 86400000
function validBankReceipt(v: z.infer<typeof BankEntry>) {
  return (
    v.grossCents === v.netCents + v.taxCents &&
    (v.kind === 'payment') === (v.paymentId === v.id) &&
    (v.kind === 'payment') === (v.basis === 'payment') &&
    !(v.channel === 'connect' && v.kind === 'payment') &&
    (v.kind === 'refund' || v.kind === 'chargeback') === (v.cumulativeGrossCents !== undefined)
  )
}

const BankEntry = z.strictObject(bankReceipt)
const confirmed = { email: z.email().toLowerCase(), confirmed: z.literal(true) }
const signedEntry = BankEntry.extend({ bankReference: bankHash, evidenceHash: bankHash })
export const BankCommand = z.strictObject({
  action: z.literal('record-payment'),
  ...confirmed,
  entry: signedEntry.refine(validBankReceipt),
})
export const cloudApproval = z.strictObject({
  ...bankScope,
  channel: z.literal('cloud'),
  id,
  accountId: id,
  priceVersion: amount.positive(),
  taxVersion: bankReceipt.taxVersion,
  agreementHash: bankHash,
  legalHash: bankHash,
  taxHash: bankHash,
  expiresAtMs: z.int().positive(),
})
export const ApproveCloud = z.strictObject({
  action: z.literal('approve-cloud-funding'),
  ...confirmed,
  approval: cloudApproval.extend({ evidenceHash: bankHash }),
})
export const RevokeCloud = z.strictObject({
  action: z.literal('revoke-cloud-funding'),
  ...confirmed,
  organization: id,
  workspace: id,
  grant: id,
})
export const CreditCloud = z.strictObject({
  action: z.literal('credit-cloud-payment'),
  ...confirmed,
  grant: id,
  entry: signedEntry
    .extend({ channel: z.literal('cloud'), kind: z.literal('payment') })
    .refine(validBankReceipt),
})
export const StatementCommand = z
  .strictObject({
    action: z.literal('check-statement'),
    email: z.email().toLowerCase(),
    ...bankScope,
    ...statementPeriod,
  })
  .refine(validPeriod)

// Original evidence stays with the operator. Both sides canonicalize the
// same settled movements; only their digest travels through the controller.
export const connectMovement = z.strictObject({
  ...bankLine,
  id,
  paymentId: id,
  netCents: bankReceipt.netCents,
  taxCents: bankReceipt.taxCents,
  taxVersion: bankReceipt.taxVersion,
  bankReference: bankHash,
  evidenceHash: bankHash,
})
export function connectStatement(entries: unknown) {
  const rows = z.array(connectMovement).min(1).max(5000).parse(entries)
  return JSON.stringify(rows.sort((a, b) => a.id.localeCompare(b.id, 'en')))
}

export const continuedBook = {
  ...bankScope,
  channel: z.literal('connect'),
  sourceEpoch: id,
  agreement: id,
  ...statementPeriod,
}
export const ContinueConnectBook = z
  .strictObject({
    action: z.literal('continue-connect-book'),
    ...confirmed,
    ...continuedBook,
    grant: id,
    statementHash: bankHash,
    evidenceHash: bankHash,
  })
  .refine((v) => v.epoch !== v.sourceEpoch && v.untilMs > v.fromMs)
