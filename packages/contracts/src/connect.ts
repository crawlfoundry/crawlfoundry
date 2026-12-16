import { z } from 'zod'
import { Market, Phrase, Statistics, normalize } from './keywords.ts'
import { OrderId } from './keyword-orders.ts'

const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const instant = z.int().positive()
const cents = z.int().min(1).max(500)

// The only supported capability is the isolated, synthetic metrics example.
export const Challenge = z.strictObject({
  id,
  installation: id,
  keyHash: hash,
  issuedAt: instant,
  expiresAt: instant,
  service: z.literal('keyword-metrics-test'),
  priceVersion: z.literal(1),
})
export type Challenge = z.infer<typeof Challenge>
export const Consent = Challenge.extend({ dailyLimit: cents })
export type Consent = z.infer<typeof Consent>
const confirmed = z.literal(true)
export const ConnectAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('begin') }),
  z.strictObject({ action: z.literal('approve'), terms: Consent, confirmed }),
  z.strictObject({ action: z.literal('activate'), terms: Consent, confirmed }),
  z.strictObject({ action: z.literal('rotate'), id, confirmed }),
  z.strictObject({ action: z.literal('revoke'), id, confirmed }),
  z.strictObject({ action: z.literal('balance'), id }),
])
export type ConnectAction = z.infer<typeof ConnectAction>

export const MetricsRequest = Market.pick({ language: true, market: true }).extend({
  action: z.literal('metrics'),
  operation: OrderId,
  maximumCents: cents,
  priceVersion: z.literal(1),
  phrases: z
    .array(Phrase)
    .min(1)
    .max(100)
    .refine((xs) => new Set(xs.map(normalize)).size === xs.length),
})
export type MetricsRequest = z.infer<typeof MetricsRequest>
export const ConnectCall = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('redeem'), dailyLimit: cents }),
  z.strictObject({ action: z.literal('rotate'), next: hash }),
  z.strictObject({ action: z.literal('revoke') }),
  z.strictObject({ action: z.literal('balance') }),
  z.strictObject({ action: z.literal('status'), operation: OrderId }),
  MetricsRequest,
])
export type ConnectCall = z.infer<typeof ConnectCall>
export const RelayRequest = z.strictObject({
  grant: id,
  installation: id,
  nonce: id,
  at: instant,
  call: ConnectCall,
})
export type RelayRequest = z.infer<typeof RelayRequest>

export const ConnectProof = z.strictObject({
  saleId: id,
  grantId: id,
  operation: OrderId,
  fingerprint: hash,
  settledAt: instant,
  chargedCents: z.int().min(0).max(500),
  state: z.enum(['completed', 'denied', 'failed', 'unresolved']),
  costUsd: z.enum(['0', '0.1']),
})
export type ConnectProof = z.infer<typeof ConnectProof>
export const Values = z.array(Statistics.nullable()).min(1).max(100)
const balance = z.strictObject({ kind: z.literal('balance'), availableCents: z.int().nonnegative() })
export const ConnectReply = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approved'), terms: Consent }),
  balance,
  z.strictObject({ kind: z.literal('revoked') }),
  z.strictObject({ kind: z.literal('pending') }),
  z.strictObject({ kind: z.literal('settled'), receipt: ConnectProof, values: Values.nullable() }),
])
export type ConnectReply = z.infer<typeof ConnectReply>
export const ConnectEnvelope = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{59}$/),
  request: RelayRequest,
})
export const SignedReply = z.strictObject({
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  reply: ConnectReply,
})
export const ConnectResult = z.union([
  Challenge,
  Consent,
  z.strictObject({ revoked: z.literal(true), cloudConfirmed: z.boolean() }),
  balance,
])
export type ConnectResult = z.infer<typeof ConnectResult>
