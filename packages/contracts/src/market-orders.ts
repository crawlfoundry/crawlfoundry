import { z } from 'zod'
import { Payer, PurchaseLimit, BudgetUsage, DecimalAmount as usd } from './order-money.ts'
import { DocumentId, SnapshotInfo } from './documents.ts'
import { MarketReport, reportFits } from './market-reports.ts'

// Price lists opt in so older strict response readers retain their original shape.
export const marketPreviewHeader = 'X-Crawl-Preview'
export const MarketPreviewId = z.string().regex(/^[a-f0-9]{64}$/)

export const MarketPricing = z.strictObject({
  baseUsd: usd,
  rowUsd: usd,
  externalUsd: usd,
  eurPerUsd: usd,
})
const key = {
  id: z.uuid(),
  priceVersion: z.int().positive(),
  maximumCents: z.int().nonnegative().max(1000000),
}
const context = {
  kind: z.enum(['domainSnapshot', 'marketLinks']),
  payer: Payer.optional(),
  domain: SnapshotInfo.shape.domain,
  simulated: z.boolean(),
}
export const MarketPriceSource = z.strictObject({
  host: z.hostname().max(253),
  simulated: z.boolean(),
  direct: z.literal(true).optional(),
  unavailable: z.enum(['period', 'device', 'area', 'domain']).optional(),
  // The operator's row limit for list modules. Only a direct account or simulation can vary it.
  maxRows: z.int().min(1).max(2000).optional(),
})
export const MarketQuote = z
  .strictObject({
    ...key,
    ...context,
    host: MarketPriceSource.shape.host,
    expiresAt: z.int().positive(),
    rows: z.int().min(1).max(2000),
    pricing: MarketPricing.optional(),
    matchesPreview: z.boolean().optional(),
    availableCents: z.int().nonnegative(),
    blocked: z.literal('limit').nullable().optional(),
    limit: PurchaseLimit.nullable().optional(),
    documentId: DocumentId.nullable(),
    pending: z.boolean(),
    globalLinks: z.literal(true).optional(),
    report: MarketReport.optional(),
  })
  .refine((q) => !q.globalLinks || (q.kind === 'marketLinks' && !!q.documentId))
  .refine((q) => (q.documentId !== null || q.pending) === (q.maximumCents === 0))
  .refine((q) => reportFits(q.kind, q.report))
export type MarketQuote = z.infer<typeof MarketQuote>
// Everything one click orders. The order list shows it as one entry.
export const OrderBundle = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['domain', 'links', 'competitors', 'missing']),
})
export type OrderBundle = z.infer<typeof OrderBundle>
export const ConfirmMarket = z.strictObject({
  ...key,
  maximumCents: key.maximumCents.positive(),
  externalUsd: usd.optional(),
  confirmed: z.literal(true),
  bundle: OrderBundle.optional(),
})
export type ConfirmMarket = z.infer<typeof ConfirmMarket>
export const MarketOrder = z
  .strictObject({
    id: key.id,
    ...context,
    state: z.enum(['queued', 'checking', 'failed', 'complete', 'unresolved', 'cancelled']),
    maximumCents: key.maximumCents.positive(),
    chargedCents: key.maximumCents.nullable(),
    externalUsd: usd.optional(),
    actualUsd: usd.nullish(),
    budget: BudgetUsage.optional(),
    documentDate: z.iso.date().nullish(),
    documentId: DocumentId.nullable(),
    acceptedAt: z.int().positive(),
    report: MarketReport.optional(),
    // True while the request has not gone to the supplier and this person may stop it.
    canCancel: z.boolean().optional(),
  })
  .refine(
    (o) =>
      (o.chargedCents === null) ===
        (o.state === 'checking' || o.state === 'queued' || (o.state === 'unresolved' && !o.simulated)) &&
      (o.chargedCents ?? 0) <= o.maximumCents &&
      (!o.documentId || o.state === 'complete') &&
      reportFits(o.kind, o.report),
  )
export type MarketOrder = z.infer<typeof MarketOrder>
