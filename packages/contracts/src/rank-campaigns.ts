import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { Description, KeywordId, Market, KeywordRow, Position } from './keywords.ts'
import {
  ConfirmOrder,
  QuoteRequest,
  KeywordOrder,
  KeywordQuote,
  MeasurementDepth,
  OrderId,
} from './keyword-orders.ts'

// The consent cap is the maximum number of paid attempts, including partial
// deliveries. Skipped dates are never backfilled. USD is an exact decimal.
export const Cadence = z.enum(['daily', 'weekly', 'monthly'])
export type Cadence = z.infer<typeof Cadence>
const instant = z.int().positive()
const count = z.int().min(1).max(366)
const charge = z.strictObject({
  maximumRuns: count,
  totalCents: Cents,
  totalExternalUsd: ConfirmOrder.shape.externalUsd,
})
export function campaignBudget(terms: Pick<ConfirmOrder, 'maximumCents' | 'externalUsd'>, runs: number) {
  count.parse(runs)
  const amount = terms.externalUsd
  let totalExternalUsd: string | null = null
  if (amount !== null) {
    const [whole, fraction = ''] = amount.split('.')
    const digits = (BigInt(whole + fraction) * BigInt(runs))
      .toString()
      .padStart(fraction.length + 1, '0')
    const boundary = digits.length - fraction.length
    const remainder = digits.slice(boundary).replace(/0+$/, '')
    totalExternalUsd = digits.slice(0, boundary) + (remainder ? '.' + remainder : '')
  }
  return { maximumRuns: runs, totalCents: Cents.parse(runs * terms.maximumCents), totalExternalUsd }
}
const consent = charge.extend({
  offer: ConfirmOrder,
  confirmed: z.literal(true),
})
export const ScheduleRankings = consent.extend({
  action: z.literal('schedule'),
  targets: QuoteRequest.shape.targets,
  title: Description,
  cadence: Cadence,
  firstAt: instant.nullable(), // null means immediately
})
export type ScheduleRankings = z.infer<typeof ScheduleRankings>
const target = z.strictObject({ id: OrderId, version: Revision })
// Replace the selection from the next check that is not yet admitted. The
// offer prices the complete new selection and maximumRuns counts the
// remaining checks. A new paid lookup requires explicit consent.
export const EditCampaign = target.extend({
  action: z.literal('edit'),
  targets: QuoteRequest.shape.targets,
  offer: ConfirmOrder.omit({ confirmed: true }),
  confirmed: z.boolean(),
  ...charge.shape,
})
export type EditCampaign = z.infer<typeof EditCampaign>
export const CampaignCommand = z.discriminatedUnion('action', [
  ScheduleRankings,
  target.extend({ action: z.enum(['pause', 'end']) }),
  target.extend({ action: z.literal('resume'), resumeAt: instant, ...consent.shape }),
  EditCampaign,
])
export type CampaignCommand = z.infer<typeof CampaignCommand>

export const RankCampaign = target.extend({
  workspaceId: WorkspaceId,
  title: Description,
  cadence: Cadence,
  firstAt: instant,
  nextAt: instant.nullable(),
  resumeAt: instant.nullable(),
  validUntil: instant,
  state: z.enum(['active', 'paused', 'complete', 'ended', 'blocked']),
  reason: z.enum(['permission', 'selection', 'rates', 'budget', 'overlap']).nullable(),
  maximumRuns: count,
  admitted: z.int().min(0).max(366),
  maximumCents: Cents,
  externalUsd: ConfirmOrder.shape.externalUsd,
  channel: KeywordQuote.shape.channel,
  simulated: z.boolean(),
  priceVersion: ConfirmOrder.shape.priceVersion,
  breakdown: KeywordQuote.shape.breakdown,
  availability: KeywordQuote.shape.availability,
  depth: MeasurementDepth,
  market: Market,
  keywords: z.array(KeywordId).min(1).max(100),
  canResume: z.boolean(),
  canEdit: z.boolean(),
  latest: KeywordOrder.nullable(),
})
export type RankCampaign = z.infer<typeof RankCampaign>
export const RankCampaigns = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(RankCampaign).max(30),
  total: z.int().nonnegative(),
})
export type RankCampaigns = z.infer<typeof RankCampaigns>
// Current targets come first, followed by removed keywords with history.
export const historyKeywords = 300
export const RankHistory = z
  .strictObject({
    id: OrderId,
    workspaceId: WorkspaceId,
    keywords: z.array(KeywordId).min(1).max(historyKeywords),
    versions: z.array(Revision.nullable()).max(historyKeywords),
    phrases: z.array(z.string().max(180).nullable()).max(historyKeywords),
    runs: z.array(z.strictObject({ scheduledAt: instant, order: KeywordOrder })).max(366),
  })
  .refine(
    (v) =>
      v.versions.length === v.keywords.length &&
      v.phrases.length === v.keywords.length &&
      new Set(v.keywords).size === v.keywords.length,
  )
export type RankHistory = z.infer<typeof RankHistory>

// A single page of the campaign history. Positions follow the requested
// order IDs, including an explicit gap for a check with no visible reading.
export const CampaignWindow = z
  .array(OrderId)
  .min(1)
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length)
export type CampaignWindow = z.infer<typeof CampaignWindow>
export const CampaignMatrix = z
  .strictObject({
    workspaceId: WorkspaceId,
    id: OrderId,
    orders: CampaignWindow,
    items: z
      .array(z.strictObject({ row: KeywordRow, points: z.array(Position.nullable()).max(12) }))
      .max(historyKeywords),
  })
  .refine((data) => data.items.every((item) => item.points.length === data.orders.length))
export type CampaignMatrix = z.infer<typeof CampaignMatrix>
