import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Operation, SiteCrawl } from './audit.ts'
import { QuoteMarket } from './market-library.ts'
import { OrderBundle } from './market-orders.ts'
import { DecimalAmount } from './order-money.ts'
import { QuoteRequest } from './keyword-orders.ts'
import type { MarketFailure } from './backlinks.ts'
import { OrderQuery } from './orders.ts'

// What was ordered and is still missing, one entry per cause. A later order for
// the same data settles an earlier failure, so nothing is listed twice.
export const attentionDays = 30
export const attentionItems = 200
export const AttentionCause = z.enum([
  // Never sent to the supplier.
  'unsent',
  // The supplier was unreachable three times or its answer came too late.
  'supplier',
  'rejected',
  // Answered, but not readable or not stored.
  'lost',
  // Only the operator of the installation can fix it.
  'operator',
  // Access, module or session ended first.
  'access',
  'rankings',
  'crawl',
])
export type AttentionCause = z.infer<typeof AttentionCause>
export const failureCause = {
  unfunded: 'unsent',
  expired: 'unsent',
  busy: 'supplier',
  late: 'supplier',
  rejected: 'rejected',
  unreadable: 'lost',
  oversized: 'lost',
  undelivered: 'lost',
  tariff: 'operator',
  balance: 'operator',
  rates: 'operator',
  account: 'operator',
  declined: 'operator',
  revoked: 'access',
} as const satisfies Record<MarketFailure, AttentionCause>

const count = z.int().nonnegative()
const instant = z.int().nonnegative()
// open: failed and not ordered again. running: ordered again. done: arrived while
// other parts of the same cause still run, so the progress can count it.
const state = z.enum(['open', 'running', 'done'])
export type AttentionState = z.infer<typeof state>
const place = { workspaceId: WorkspaceId, state, at: instant }
export const AttentionReport = z.strictObject({
  ...place,
  // Exactly the request a new order needs. The preview binds it to maximumCents.
  request: QuoteMarket,
  // The price of a new order, or the approved one while it runs. Null when it
  // cannot be bought right now, for example without a supplier.
  maximumCents: count.nullable(),
  // The click it belongs to. Ordering it again keeps it there.
  bundle: OrderBundle.optional(),
})
export type AttentionReport = z.infer<typeof AttentionReport>
export const AttentionRanking = z.strictObject({
  ...place,
  request: QuoteRequest,
  phrases: z.array(z.string().max(180)).min(1).max(100),
  // How many keywords the order had. What is not missing is there.
  ordered: count.optional(),
})
export type AttentionRanking = z.infer<typeof AttentionRanking>
export const AttentionCrawl = z.strictObject({
  ...place,
  reason: Operation.shape.reason,
  // The settings of the failed crawl. Null for a run that is not a free site crawl.
  request: SiteCrawl.nullable(),
})
export type AttentionCrawl = z.infer<typeof AttentionCrawl>
export const AttentionGroup = z.strictObject({
  cause: AttentionCause,
  reports: z.array(AttentionReport).max(attentionItems),
  rankings: z.array(AttentionRanking).max(attentionItems),
  crawls: z.array(AttentionCrawl).max(attentionItems),
  open: count,
  running: count,
  done: count,
  // What the failed orders cost. Null while an amount is still being clarified.
  // The dollars of an own supplier account carry their euros at the rate of each order,
  // unless one of the orders has no rate.
  charged: z.strictObject({ cents: count, usd: DecimalAmount, usdCents: count.optional() }).nullable(),
})
export type AttentionGroup = z.infer<typeof AttentionGroup>
export const AttentionQuery = OrderQuery.pick({ view: true, workspaceId: true, organizationId: true })
export type AttentionQuery = z.infer<typeof AttentionQuery>
export const OrderAttention = z.strictObject({
  // The supplier does not answer. All open orders wait and one asks again at nextAt.
  outage: z.strictObject({ since: instant, nextAt: instant }).nullable(),
  groups: z.array(AttentionGroup).max(AttentionCause.options.length),
})
export type OrderAttention = z.infer<typeof OrderAttention>
