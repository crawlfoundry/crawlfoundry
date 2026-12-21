import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { MarketOrder, MarketPreviewId, MarketPricing, MarketPriceSource } from './market-orders.ts'
import { Window } from './analytics.ts'
import { DocumentId, DomainSnapshot, MarketLinks, SnapshotInfo, documentPage } from './documents.ts'
import { MarketReport, reportFits } from './market-reports.ts'

const kind = z.enum(['domainSnapshot', 'marketLinks'])
const token = z.string().regex(/^[0-9a-f]{64}$/)
const target = {
  kind,
  domain: SnapshotInfo.shape.domain,
  market: SnapshotInfo.shape.market,
}
export const MarketLookup = Window.safeExtend({ ...target, maximumCents: z.literal(0) })
export type MarketLookup = z.infer<typeof MarketLookup>
export const MarketDelivery = z.strictObject({
  maximumCents: z.literal(0),
  body: z.discriminatedUnion('kind', [DomainSnapshot, MarketLinks]).nullable(),
})
export type MarketDelivery = z.infer<typeof MarketDelivery>
export const MarketSelection = Window.safeExtend({
  ...target,
  page: z.int().min(1).max(5000),
})
export type MarketSelection = z.infer<typeof MarketSelection>

// The server and worker independently validate the same order terms before dispatch.
// Without a report the plan describes the standard snapshot of the selected kind.
export const MarketPlan = z
  .strictObject({
    selection: MarketSelection,
    refresh: z.boolean(),
    host: z.hostname(),
    simulated: z.boolean(),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    key: z.string().regex(/^[a-f0-9]{64}$/),
    grantId: z.uuid(),
    pricing: MarketPricing.optional(),
    report: MarketReport.optional(),
    rows: z.int().min(1).max(2000),
    maximumCents: z.int().positive().max(1000000),
    priceVersion: z.int().positive(),
    dailyBudgetCents: z.int().positive(),
    validUntil: z.int().positive(),
  })
  .refine((plan) => reportFits(plan.selection.kind, plan.report))
export type MarketPlan = z.infer<typeof MarketPlan>

export const QuoteMarket = z
  .strictObject({
    selection: MarketSelection,
    refresh: z.boolean(),
    rows: MarketPlan.shape.rows.optional(),
    previewId: MarketPreviewId.optional(),
    report: MarketReport.optional(),
  })
  .refine((quote) => reportFits(quote.selection.kind, quote.report))
export type QuoteMarket = z.infer<typeof QuoteMarket>
export const MarketOffer = z.strictObject({
  token,
  info: SnapshotInfo,
  count: z.int().min(0).max(2000),
  documentId: DocumentId.nullable(),
  maximumCents: z.literal(0),
})
export type MarketOffer = z.infer<typeof MarketOffer>
export const MarketOffers = z
  .strictObject({
    workspaceId: WorkspaceId,
    enabled: z.boolean(),
    purchase: MarketPriceSource.optional(),
    order: MarketOrder.optional(),
    gateway: z
      .strictObject({ host: z.hostname().max(253), token, maximumCents: z.literal(0) })
      .optional(),
    items: z.array(MarketOffer).max(documentPage),
    total: z.int().nonnegative(),
  })
  .refine(
    ({ enabled, items, total, gateway, purchase, order }) =>
      items.length <= total && (enabled || (total === 0 && !gateway && !purchase && !order)),
  )
export type MarketOffers = z.infer<typeof MarketOffers>
export const TakeMarket = z.strictObject({
  selection: MarketSelection,
  token,
  confirmed: z.literal(true),
  maximumCents: z.literal(0),
})
export type TakeMarket = z.infer<typeof TakeMarket>
export const MarketReceipt = z.strictObject({
  workspaceId: WorkspaceId,
  kind,
  documentId: DocumentId,
  reused: z.boolean(),
})
export type MarketReceipt = z.infer<typeof MarketReceipt>
