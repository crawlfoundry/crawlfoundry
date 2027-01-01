import { z } from 'zod'
import { Cents, ErrorCode, WorkspaceId } from './access.ts'
import { MarketDomain } from './market-domain.ts'
import { Preferences, WebsiteDomain } from './settings.ts'
import { reasonEnum } from './errors.ts'
import { BatchOrders, BatchQuote, ConfirmBatch } from './keyword-orders.ts'
import { KeywordSelection, PublicPage, Statistics } from './keywords.ts'
import { PurchaseLimit, DecimalAmount } from './order-money.ts'
import { DataSupplier } from './supplier-names.ts'

export { DataSupplier, supplierNames } from './supplier-names.ts'

// The kinds of data more than one supplier can deliver. The names are those of the agreements.
export const SuppliedData = z.enum([
  'keywordMetrics',
  'keywordDiscovery',
  'domainSnapshot',
  'marketLinks',
])
export type SuppliedData = z.infer<typeof SuppliedData>
// What the second supplier already delivers here. A kind is added together with its purchase.
export const secondSupplies: readonly SuppliedData[] = [
  'keywordMetrics',
  'keywordDiscovery',
  'domainSnapshot',
  'marketLinks',
]

// Who delivers first, for each kind of data. own: the choice of this website, null while it
// follows the installation. second: an account of the second supplier is connected.
export const DataSources = z.strictObject({
  second: z.boolean(),
  metricsOnly: z.literal(true).optional(),
  kinds: z
    .array(z.strictObject({ kind: SuppliedData, leading: DataSupplier, own: DataSupplier.nullable() }))
    .length(SuppliedData.options.length),
})
export type DataSources = z.infer<typeof DataSources>
// supplier null: the website follows the installation again.
export const ChooseDataSource = z.strictObject({
  kind: SuppliedData,
  supplier: DataSupplier.nullable(),
})
export type ChooseDataSource = z.infer<typeof ChooseDataSource>

// Known values stay this long. A supplier that has no data for a keyword is asked again after 90 days.
export const suppliedLasts = { known: 30, unknown: 90 } as const

const count = z.int().min(0)
const instant = z.int().positive()
// A missing channel means the supplier bills the own account directly.
export const SupplierOffer = z.strictObject({
  id: z.uuid(),
  supplier: DataSupplier,
  // Keywords it may be asked for. When it only fills gaps, fewer are asked or none.
  keywords: z.int().min(1),
  // The supplier bills credits. units is the most this purchase uses.
  units: z.int().min(1),
  eurPer1000Units: DecimalAmount,
  channel: z.enum(['cloud', 'connect']).optional(),
  markupPercent: z.int().optional(),
  maximumCents: Cents,
  priceVersion: z.int().positive(),
  expiresAt: instant,
})
export type SupplierOffer = z.infer<typeof SupplierOffer>

// source leading: whoever leads for this website. fillGaps: the other supplier is asked once for
// what the first one has no search volume for, inside the same price.
export const KeywordDataQuoteRequest = z.strictObject({
  selection: KeywordSelection,
  source: z.union([z.literal('leading'), DataSupplier]),
  fillGaps: z.boolean(),
  fresh: z.boolean(),
})
export type KeywordDataQuoteRequest = z.infer<typeof KeywordDataQuoteRequest>
export const KeywordDataQuote = z.strictObject({
  workspaceId: WorkspaceId,
  supplier: DataSupplier,
  // first: ordinary orders of the first supplier. second: the purchase from the second one, alone
  // or for the gaps. Both null: nothing has to be bought.
  first: BatchQuote.nullable(),
  second: SupplierOffer.nullable(),
  // Of the second supplier: stored and current, on their way, not orderable, beyond this purchase.
  // unknown: it had no data for them lately, so they are not asked again yet.
  counts: z.strictObject({
    reused: count,
    unknown: count,
    pending: count,
    unsuited: count,
    left: count,
  }),
  // The binding maximum of everything together in euro cents, whoever bills it.
  maximumCents: Cents,
  // Why the second supplier cannot be paid now. The first one is not affected by it.
  limit: PurchaseLimit.nullable().optional(),
  blocked: z.literal('limit').nullable(),
  // What the tightest money limit still allows for the second supplier. Null: there is no limit.
  remainingCents: Cents.nullable(),
  expiresAt: instant.nullable(),
})
export type KeywordDataQuote = z.infer<typeof KeywordDataQuote>
export const ConfirmKeywordData = z
  .strictObject({
    first: ConfirmBatch.nullable(),
    second: z
      .strictObject({ id: z.uuid(), priceVersion: z.int().positive(), maximumCents: Cents })
      .nullable(),
    maximumCents: Cents,
    confirmed: z.literal(true),
  })
  .refine((v) => v.first !== null || v.second !== null)
export type ConfirmKeywordData = z.infer<typeof ConfirmKeywordData>
// open: the part of the second supplier was refused after the first one was ordered. Nothing
// was charged for it.
export const KeywordDataOrders = z.strictObject({
  workspaceId: WorkspaceId,
  first: BatchOrders.nullable(),
  second: z.uuid().nullable(),
  open: ErrorCode.nullable(),
})
export type KeywordDataOrders = z.infer<typeof KeywordDataOrders>
// Why a purchase from the second supplier brought nothing or only a part. first_failed: the first
// supplier delivered nothing, so there was no gap to fill. lost_answer: the balance shows that the
// request was carried out, but its answer never arrived. revoked: the right to buy ended.
export const supplierFailureFamily = {
  unavailable: 'transient',
  busy: 'transient',
  refused: 'operator',
  balance: 'operator',
  lost_answer: 'transient',
  first_failed: 'transient',
  revoked: 'user',
} as const
export const SupplierFailure = reasonEnum(supplierFailureFamily)
export type SupplierFailure = z.infer<typeof SupplierFailure>
// How a purchase from the second supplier went, for the person who follows it.
export const SupplierOrder = z.strictObject({
  id: z.uuid(),
  supplier: DataSupplier,
  // Paid from a balance. Missing: the supplier bills the own account directly.
  channel: SupplierOffer.shape.channel,
  state: z.enum(['queued', 'running', 'completed', 'partial', 'failed', 'unresolved', 'cancelled']),
  gaps: z.boolean(),
  keywords: count,
  // Keywords it was really asked for and those it had data for.
  asked: count,
  delivered: count,
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  // Reserved until it is clear whether a request without an answer cost anything.
  heldCents: Cents,
  canCancel: z.boolean(),
  reason: SupplierFailure.nullable(),
  acceptedAt: instant,
  finishedAt: instant.nullable(),
})
export type SupplierOrder = z.infer<typeof SupplierOrder>
export const SupplierOrders = z.strictObject({ items: z.array(SupplierOrder).max(100) })

// Each part is one regional request, in purchase order.
export const DomainPart = z.enum(['overview', 'keywords', 'competitors', 'history'])
export type DomainPart = z.infer<typeof DomainPart>
export const DomainDataQuery = z.strictObject({ domain: MarketDomain, market: Preferences.shape.market })
export const DomainDataQuoteRequest = DomainDataQuery.extend({
  parts: z
    .array(DomainPart)
    .min(1)
    .max(4)
    .refine((parts) => new Set(parts).size === parts.length),
})
// Current observations cost zero. No offer is needed if all parts are current.
export const DomainDataQuote = DomainDataQuery.extend({
  parts: z.array(z.strictObject({ part: DomainPart, units: count })),
  second: SupplierOffer.omit({ keywords: true }).nullable(),
  maximumCents: Cents,
  ...KeywordDataQuote.pick({ blocked: true, remainingCents: true, limit: true }).shape,
})
export type DomainDataQuote = z.infer<typeof DomainDataQuote>
export const ConfirmDomainData = ConfirmKeywordData.shape.second.unwrap().extend({
  confirmed: z.literal(true),
})
export const DomainDataOrder = z.strictObject({ id: z.uuid() })
// too_large: the supplier does not serve websites of this size.
export const PartFailure = z.enum([...SupplierFailure.options, 'too_large'])
// Asked and delivered count requests. Parts identify the purchase instead of a keyword count.
export const DomainDataOrders = z.strictObject({
  items: z
    .array(
      SupplierOrder.omit({ keywords: true, gaps: true }).extend({
        ...DomainDataQuoteRequest.shape,
        reason: PartFailure.nullable(),
      }),
    )
    .max(100),
})

// Monthly estimates of this supplier alone. A missing month has no measured figures.
const estimates = z.strictObject({ keywords: count, traffic: count })
const rank = z.int().min(1)
export const DomainValues = {
  overview: z.strictObject({ organic: estimates, paid: estimates.nullable() }),
  // Null: the supplier did not deliver this figure in a readable form.
  keywords: z
    .array(
      z.strictObject({
        keyword: z.string().min(1).max(1024),
        position: rank,
        previousPosition: rank.nullable(),
        // The supplier had no earlier position. Null: it did not say.
        newlyRanked: z.boolean().nullable(),
        url: PublicPage.nullable(),
        volume: count.nullable(),
        // 0 to 100 on this supplier's own scale.
        difficulty: z.int().min(0).max(100).nullable(),
        // Estimated visits a month through this keyword.
        traffic: count.nullable(),
        cpc: Statistics.shape.cpc,
      }),
    )
    .max(1000),
  competitors: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        commonKeywords: count,
        // Estimated visits a month of the competitor.
        traffic: count.nullable(),
      }),
    )
    .max(500),
  history: z.array(
    z.strictObject({
      month: z.iso.date(),
      keywords: count.nullable(),
      traffic: count.nullable(),
      missing: z.literal('unavailable').nullable(),
    }),
  ),
}
const measured = { supplier: z.literal('seranking'), observedAt: instant }
// Latest regional overview with its own observation time.
export const SecondDomainOverview = z.strictObject({
  ...measured,
  market: DomainDataQuery.shape.market,
  overview: DomainValues.overview,
})
// skipped: rows of the answer that were left out, unreadable or repeated.
const domainPart = <T extends z.ZodType>(value: T) =>
  z.strictObject({ observedAt: instant, skipped: count, value }).nullable()
// Each part keeps the date of the request that delivered it. Missing names the unavailable parts.
export const DomainData = DomainDataQuery.extend({
  supplier: measured.supplier,
  overview: domainPart(DomainValues.overview),
  keywords: domainPart(DomainValues.keywords),
  competitors: domainPart(DomainValues.competitors),
  history: domainPart(DomainValues.history),
  missing: z.partialRecord(DomainPart, z.literal('unavailable')),
})
export type DomainData = z.infer<typeof DomainData>

// Each selected part is one request. The limit caps rows per list and days of history.
export const LinkPart = z.enum(['summary', 'links', 'domains', 'anchors', 'history'])
export type LinkPart = z.infer<typeof LinkPart>
export const LinkDataQuoteRequest = z.strictObject({
  domain: MarketDomain,
  parts: z
    .array(LinkPart)
    .min(1)
    .max(5)
    .refine((parts) => new Set(parts).size === parts.length),
  limit: z.literal([100, 1000, 5000, 10000]),
})
export const LinkDataQuote = SupplierOffer.omit({ keywords: true }).extend({
  supplier: z.literal('seranking'),
  ...LinkDataQuoteRequest.pick({ domain: true, limit: true }).shape,
  // The numeric limit already names the number of rows.
  purchase: z.strictObject({ limit: PurchaseLimit.nullable() }).optional(),
  // Maximum credits per part, in dispatch order.
  parts: z
    .array(z.strictObject({ part: LinkPart, units: count }))
    .min(1)
    .max(5),
  ...KeywordDataQuote.pick({ blocked: true, remainingCents: true }).shape,
})
export type LinkDataQuote = z.infer<typeof LinkDataQuote>
export const ConfirmLinkData = ConfirmKeywordData.shape.second.unwrap().extend({
  confirmed: z.literal(true),
})
export const LinkDataOrder = z.strictObject({ id: z.uuid() })
// Asked and delivered count parts, including readable empty lists.
export const LinkDataOrders = z.strictObject({
  items: z
    .array(
      SupplierOrder.omit({ keywords: true, gaps: true, canCancel: true }).extend({
        ...LinkDataQuoteRequest.shape,
        reason: PartFailure.nullable(),
      }),
    )
    .max(100),
})
