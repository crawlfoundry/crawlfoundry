import { z } from 'zod'
import { Cents, OrganizationId, Revision, WorkspaceId } from './access.ts'
import { Budget, BudgetUsage, DecimalAmount as decimal } from './order-money.ts'
import { KeywordId } from './keywords.ts'
import { reasonEnum } from './errors.ts'

const instant = z.int().positive()
const stamp = z.string().regex(/^[a-f0-9]{64}$/)
export const OrderId = z.uuid().toLowerCase().brand<'KeywordOrder'>()
export type OrderId = z.infer<typeof OrderId>
export const RedeliveryOrder = z.union([OrderId, stamp])
export const Measurement = z.enum(['metrics', 'serp', 'tracking'])
export type Measurement = z.infer<typeof Measurement>
// Results per search in pages of ten. The supplier charges each page.
export const rankDepths = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const
export const RankDepth = z.literal(rankDepths)
export type RankDepth = z.infer<typeof RankDepth>
const target = z.strictObject({ id: KeywordId, version: Revision })
export const QuoteRequest = z
  .strictObject({
    kind: Measurement,
    depth: RankDepth.nullable(),
    targets: z.array(target).min(1).max(100),
    fresh: z.boolean(),
  })
  .refine(
    (v) =>
      (v.kind === 'metrics') === (v.depth === null) &&
      (v.kind !== 'tracking' || v.fresh) &&
      new Set(v.targets.map((t) => t.id)).size === v.targets.length,
  )
export type QuoteRequest = z.infer<typeof QuoteRequest>

// Only cached rows and work already in progress have no new unit. A
// pending row can still have an older reading, even on a fresh request.
export const QuoteItem = target
  .extend({
    measuredAt: instant.nullable(),
    unit: KeywordId.nullable(),
    pending: z.literal(true).optional(),
  })
  .refine((item) => (item.pending ? item.unit === null : item.unit !== null || item.measuredAt !== null))
export type QuoteItem = z.infer<typeof QuoteItem>
const channel = z.enum(['cloud', 'connect', 'selfhost'])
// Unrounded customer prices in EUR, or estimated USD for the caller's own account.
const amount = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,42})?$/)
const quantity = z.int().min(1).max(100)
// One line per paid item. The amounts are rounded so that they add up to the
// ceiling of the order: maximumCents, or its exposure on the caller's own account.
export const QuoteLine = z.strictObject({
  id: z.enum(['measurement', 'protection', 'recheck']),
  quantity,
  unit: amount,
  cents: Cents,
  externalUsd: decimal.nullable(),
})
export type QuoteLine = z.infer<typeof QuoteLine>
const storedQuote = z.strictObject({
  id: OrderId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  kind: Measurement,
  depth: RankDepth.nullable(),
  channel,
  simulated: z.boolean(),
  priceVersion: z.int().positive(),
  maximumCents: Cents,
  externalUsd: decimal.nullable(),
  createdAt: instant,
  expiresAt: instant,
  fresh: z.boolean(),
  items: z.array(QuoteItem).min(1).max(100),
  // Result lists are ordered with protection against shortened lists. An order
  // without it keeps the terms it was confirmed with.
  protect: z.literal(true).optional(),
  // The one second measurement this order may trigger, included in the maximum.
  recheck: z
    .strictObject({
      quantity,
      maximumCents: Cents,
      exposureCents: Cents,
      externalUsd: decimal.nullable(),
    })
    .optional(),
  lines: z.array(QuoteLine).min(2).max(3).optional(),
})
// The display breakdown is derived at read time and never becomes part of a stored order.
export const KeywordAvailability = z.strictObject({
  checkedAt: instant,
  budget: Budget.optional(),
  availableCents: Cents.nullable(),
  giftCents: Cents.nullable(),
  reason: z.enum(['balance', 'limit', 'capacity', 'overlap']).nullable(),
})
export const KeywordQuote = storedQuote.extend({
  breakdown: z
    .strictObject({ request: amount, lookup: amount, protection: amount.optional() })
    .optional(),
  availability: KeywordAvailability.optional(),
})
export type KeywordQuote = z.infer<typeof KeywordQuote>
export const ConfirmOrder = z.strictObject({
  id: OrderId,
  priceVersion: z.int().positive(),
  maximumCents: Cents,
  externalUsd: decimal.nullable(),
  confirmed: z.literal(true),
})
export type ConfirmOrder = z.infer<typeof ConfirmOrder>
// Why an order ended before it was sent (jobs.keyword_order.failure). Nothing was bought.
export const keywordFailureFamily = {
  tariff: 'operator',
  balance: 'operator',
  rates: 'operator',
  account: 'operator',
  busy: 'transient',
  expired: 'transient',
  revoked: 'user',
  declined: 'transient',
} as const
export const KeywordFailure = reasonEnum(keywordFailureFamily)
export type KeywordFailure = z.infer<typeof KeywordFailure>
export const OrderState = z.enum([
  'queued',
  'running',
  'waiting',
  'acceptance_unknown',
  'completed',
  'partial',
  'blocked',
  'failed',
  'unresolved',
  // A person stopped it (paid_cancel.sql). Nothing was published, nothing charged.
  'cancelled',
])
export type OrderState = z.infer<typeof OrderState>
export const KeywordOrder = z.strictObject({
  id: OrderId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  kind: Measurement,
  depth: RankDepth.nullable(),
  channel,
  simulated: z.boolean(),
  priceVersion: z.int().positive(),
  state: OrderState,
  requested: z.int().min(1).max(100),
  cached: z.int().min(0).max(100),
  delivered: z.int().min(0).max(100),
  // While the order runs: keywords whose check has ended. Their results follow at its end.
  measured: z.int().min(0).max(100).optional(),
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  externalUsd: decimal.nullish(),
  actualUsd: decimal.nullish(),
  budget: BudgetUsage.optional(),
  createdAt: instant,
  finishedAt: instant.nullable(),
  nextCheckAt: instant.nullable(),
  reducedUrls: z.boolean(),
  // True while the request has not gone to the supplier and this person may stop it.
  canCancel: z.boolean().optional(),
})
export type KeywordOrder = z.infer<typeof KeywordOrder>
export const KeywordOrders = z.strictObject({
  workspaceId: WorkspaceId,
  canOrder: z.boolean(),
  rateValidUntil: instant.optional(),
  enabled: z.boolean(),
  simulated: z.boolean(),
  orders: z.array(KeywordOrder).max(30),
})
export type KeywordOrders = z.infer<typeof KeywordOrders>

// Private operator policy. Never return rates, technical identities or
// evidence of supplier acceptance in a workspace response.
export const RateCard = z.strictObject({
  accountId: z.uuid().toLowerCase(),
  direct: z
    .strictObject({
      organizationId: OrganizationId,
      workspaceId: WorkspaceId,
      customerId: z.uuid(),
      grantId: z.uuid(),
    })
    .optional(),
  connectTest: z.literal(true).optional(),
  channel,
  simulated: z.boolean(),
  priceVersion: z.int().min(1).max(2147483647),
  validUntil: instant,
  riskLimitCents: z.int().min(1).max(2147483647),
  eurPerUsd: decimal,
  metricsBase: decimal,
  metricsEach: decimal,
  serp10: decimal,
  serp100: decimal,
})
export type RateCard = z.infer<typeof RateCard>
export const OrderPlan = z.strictObject({
  quote: storedQuote,
  rates: RateCard,
  scope: stamp,
  purchases: z.array(stamp).max(100),
  charges: z.array(Cents).min(1).max(101),
  // The ceiling of a second measurement for each possible number of keywords.
  recheckCharges: z.array(Cents).min(2).max(101).optional(),
  exposureCents: Cents,
})
export type OrderPlan = z.infer<typeof OrderPlan>
export const KeywordDelivery = z.strictObject({
  v: z.literal(1),
  id: OrderId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
})
export type KeywordDelivery = z.infer<typeof KeywordDelivery>
