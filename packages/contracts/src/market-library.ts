import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { MarketOrder, MarketPreviewId, MarketPricing, MarketPriceSource } from './market-orders.ts'
import { Window } from './analytics.ts'
import { WalletTerms } from './order-money.ts'
import { DocumentId, DomainSnapshot, MarketLinks, SnapshotInfo, documentPage } from './documents.ts'
import { MarketDomain } from './market-domain.ts'
import { MarketReport, RequestedReport, reportFits } from './market-reports.ts'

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
// The selection of a request. Saved plans keep the domain they were bought for.
export const RequestedSelection = MarketSelection.safeExtend({ domain: MarketDomain })

// What a purchase does not cover, whoever asks: keyword data exists for whole countries
// on desktop, and a remaining www name is no website (market-domain.ts). The server
// refuses these selections, the page names the reason instead of a missing right.
export type MarketObstacle = 'domain' | 'area' | 'device'
export function marketObstacle({
  kind,
  domain,
  market,
}: Pick<MarketSelection, 'kind' | 'domain' | 'market'>): MarketObstacle | undefined {
  if (domain.startsWith('www.')) return 'domain'
  if (kind !== 'domainSnapshot') return undefined
  if (market.location !== null) return 'area'
  return market.device === 'desktop' ? undefined : 'device'
}

// Where a list continues. The offset counts the rows already received. A token of the
// supplier continues the same query beyond the reach of an offset.
export const ListPosition = z.strictObject({
  offset: z.int().positive().max(100_000_000),
  token: z.string().min(1).max(4096).optional(),
})
export type ListPosition = z.infer<typeof ListPosition>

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
    position: ListPosition.optional(),
    // Links the supplier no longer finds, a list of its own beside the live ones.
    lost: z.literal(true).optional(),
    rows: z.int().min(1).max(2000),
    maximumCents: z.int().positive().max(1000000),
    priceVersion: z.int().positive(),
    dailyBudgetCents: z.int().positive(),
    validUntil: z.int().positive(),
    // Paid from the balance. `pricing` is then our own purchase price and never
    // leaves the server, `maximumCents` is what the customer pays at most.
    wallet: WalletTerms.optional(),
  })
  .refine((plan) => reportFits(plan.selection.kind, plan.report))
  .refine((plan) => !plan.wallet || (!!plan.pricing && !plan.simulated))
export type MarketPlan = z.infer<typeof MarketPlan>

// Counts on an internal supplier receipt, independent of the public link document.
export const BacklinkRows = z
  .strictObject({
    index: z.int().nonnegative(),
    received: z.int().min(0).max(1000),
    valid: z.int().nonnegative(),
  })
  .refine((r) => r.valid <= r.received && r.received <= r.index)
export type BacklinkRows = z.infer<typeof BacklinkRows>

export const QuoteMarket = z
  .strictObject({
    selection: RequestedSelection,
    refresh: z.boolean(),
    rows: MarketPlan.shape.rows.optional(),
    previewId: MarketPreviewId.optional(),
    report: RequestedReport.optional(),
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
  selection: RequestedSelection,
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
