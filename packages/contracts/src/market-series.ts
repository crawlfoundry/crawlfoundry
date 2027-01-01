import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { MarketSelection, MarketPlan, RequestedSelection } from './market-library.ts'
import { Payer } from './order-money.ts'
import { MarketOrder, MarketPricing } from './market-orders.ts'
import { DecimalAmount } from './order-money.ts'

const instant = z.int().positive()
const target = z.strictObject({ id: z.uuid(), version: Revision })
const cadence = z.enum(['weekly', 'monthly'])
const count = z.int().min(2).max(12)
const domainOnly = (s: MarketSelection) => s.kind === 'domainSnapshot'
const selection = MarketSelection.refine(domainOnly)
const ceiling = {
  totalCents: z.int().positive().max(12000000),
  totalExternalUsd: DecimalAmount.nullable(),
}

export const QuoteMarketSeries = z.strictObject({
  selection: RequestedSelection.refine(domainOnly),
  rows: MarketPlan.shape.rows.optional(),
  cadence,
  maximumRuns: count,
  firstAt: instant.nullable(),
  replace: target.optional(),
})
export type QuoteMarketSeries = z.infer<typeof QuoteMarketSeries>

export const MarketSeriesCommand = z.discriminatedUnion('action', [
  target.extend({ action: z.enum(['pause', 'end']) }),
  target.extend({ action: z.enum(['start', 'resume']), confirmed: z.literal(true), ...ceiling }),
])
export type MarketSeriesCommand = z.infer<typeof MarketSeriesCommand>

export const MarketSeries = target.extend({
  workspaceId: WorkspaceId,
  replace: target.optional(),
  selection,
  cadence,
  firstAt: instant,
  slots: z.array(instant).min(2).max(12),
  nextAt: instant.nullable(),
  maximumRuns: count,
  admitted: z.int().min(0).max(12),
  state: z.enum(['quoted', 'active', 'paused', 'blocked', 'ended', 'complete']),
  reason: z.enum(['permission', 'rates', 'budget', 'overlap']).nullable(),
  canResume: z.boolean(),
  host: MarketPlan.shape.host,
  simulated: z.boolean(),
  payer: Payer.optional(),
  rows: MarketPlan.shape.rows,
  priceVersion: MarketPlan.shape.priceVersion,
  maximumCents: MarketPlan.shape.maximumCents,
  pricing: MarketPricing.optional(),
  availableCents: z.int().nonnegative(),
  ...ceiling,
  validUntil: instant,
  expiresAt: instant,
  runs: z.array(z.strictObject({ scheduledAt: instant, order: MarketOrder })).max(12),
})
export type MarketSeries = z.infer<typeof MarketSeries>
export const MarketSeriesPage = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(MarketSeries).max(30),
  total: z.int().nonnegative(),
})
export type MarketSeriesPage = z.infer<typeof MarketSeriesPage>
