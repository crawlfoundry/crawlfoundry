import { ComparisonOffer } from './content-comparison.ts'
export { comparisonKind } from './content-comparison.ts'
import { AgentStartReason } from '../reasons.ts'
import { DiscoveryQuote } from '../keyword-discovery.ts'
import { z } from 'zod'
import { AgentArea, Id, Instant } from './common.ts'
import { Cents } from '../access.ts'
import { AreaGridSize } from '../area-measurement.ts'
import { Answer, Prompt } from '../documents.ts'
import { explorerEngineLimit } from '../visibility.ts'
import { Cadence } from '../rank-campaigns.ts'
import { ScheduleId } from '../automation.ts'
import { Payer, PurchaseLimit, DecimalAmount } from '../order-money.ts'
import { AnalysisPreview } from '../website-knowledge.ts'

// Purchases of programs (docs/adr/0020-agent-access.md). An area offers a price, one
// tool confirms it, and an owner's budget decides whether a person is asked first.

// The areas that sell something. An owner allows them one by one in a budget.
export const PurchaseGroup = AgentArea.extract([
  'keywords',
  'research',
  'domains',
  'competitors',
  'backlinks',
  'rankings',
  'local',
  'ai_visibility',
  'audit',
  'content',
  'knowledge',
  'actions',
  'automation',
])
export type PurchaseGroup = z.infer<typeof PurchaseGroup>
// What is bought, below its area: 'keywords.data'. One entry in the list of sources.
export const PurchaseKind = z.string().regex(/^[a-z_]{2,40}\.[a-z][a-z_]{1,39}$/)
export type PurchaseKind = `${PurchaseGroup}.${string}`

export { Payer }

// Lines that their name does not explain. Pages for people have words of their own.
export const lineNotes = {
  second_measurement:
    'Held back, not spent yet. A keyword that suddenly loses its place is measured once more before it counts as lost. If none does, this amount is released. Keywords without an earlier place never need it.',
  second_source:
    'Data of a second supplier on an account of its own, with an invoice of its own. This line is in euros and no part of supplierUsd. While the other supplier leads, only keywords without a search volume there are asked for, so it often costs less or nothing.',
  complete_results:
    'Search engines sometimes deliver a shortened list. This pays for one more page of results, so a keyword behind it does not count as lost.',
  scheduled_run:
    'Paid run by run. In the budget of this connection every run counts like one purchase, perMonthCents against its 30 days and totalCents against its total. Within them no person is asked again.',
  longer_answers:
    'Held back, not spent yet. The other lines show the usual price of an answer. A longer answer costs more, all of them together never more than this amount on top. What is not needed is released.',
  // Any line with a fee.
  fee: 'fee counts once for this line, not per unit. cents = quantity x unitPrice + fee, rounded up.',
  check_fee: 'fee counts once per line. cents is the line’s share of the rounded total.',
} as const
export const PurchaseLine = z.strictObject({
  // A neutral name such as 'keyword_metrics'. Never a supplier.
  item: z.string().regex(/^[a-z][a-z_]{1,39}$/),
  quantity: z.int().min(1),
  // Unrounded, in euros or with payer supplier in US dollars, second_source always in euros. Runs of a schedule are always
  // in euros, at the price expected today.
  unitPrice: DecimalAmount,
  // Unrounded EUR equivalent for a direct supplier invoice.
  unitEur: DecimalAmount.optional(),
  // A fixed part on top of the units, once for the whole line. Included in cents.
  fee: DecimalAmount.nullable(),
  cents: Cents,
  note: z.enum(lineNotes).optional(),
})
export type PurchaseLine = z.infer<typeof PurchaseLine>

// ready: purchases_confirm buys it at once. needs_approval: a person has to allow it.
// insufficient_funds: the balance is too low. limit_reached: a limit of the organization,
// client, website or person is used up, which no approval lifts. nothing_to_buy: everything
// is there or on its way.
export const PreviewState = z.enum([
  'ready',
  'needs_approval',
  'insufficient_funds',
  'limit_reached',
  'nothing_to_buy',
  'check_unavailable',
])
export type PreviewState = z.infer<typeof PreviewState>
// Why the budget of the connection does not cover it.
export const ApprovalReason = z.enum([
  // The connection has no budget, or it ended.
  'no_budget',
  'ended',
  'paused',
  // Somebody else pays now than when the budget was confirmed.
  'payer_changed',
  // The website or the area is no part of the budget.
  'not_included',
  'per_purchase',
  'per_period',
  'total',
  'per_day',
  // Fresh data although current data is there.
  'fresh',
  // A schedule that could cost more than the budget has left.
  'schedule',
])
export type ApprovalReason = z.infer<typeof ApprovalReason>

export const purchasesPerDay = 50
export const budgetPeriodDays = 30
// What this connection may still spend without asking.
export const BudgetLeft = z.strictObject({
  perPurchaseCents: Cents,
  periodLeftCents: Cents,
  periodEndsAt: Instant,
  totalLeftCents: Cents,
  endsAt: Instant,
  paused: z.boolean(),
})
export type BudgetLeft = z.infer<typeof BudgetLeft>

// The answer of every …_preview, in REST and as a tool. It costs nothing.
export const PurchasePreview = z.strictObject({
  // Null: nothing to buy, or impossible at the moment.
  previewId: Id.nullable(),
  state: PreviewState,
  unavailable: AgentStartReason.or(z.enum(['closed', 'setup', 'limit', 'account', 'little'])).optional(),
  existingCheck: z
    .strictObject({
      reason: z.enum(['not_shared', 'running']),
      number: z.int().positive().optional(),
    })
    .optional(),
  limit: PurchaseLimit.nullable().optional(),
  blocked: z.enum(['limit', 'balance']).nullable().optional(),
  reason: ApprovalReason.nullable(),
  kind: PurchaseKind,
  payer: Payer,
  currency: z.literal('EUR'),
  items: z.array(PurchaseLine).max(20),
  // Bought values that are current enough. They cost nothing. Figures a person or a program
  // entered do not count.
  omitted: DiscoveryQuote.shape.omitted,
  emptyCents: Cents.optional(),
  reused: z.strictObject({
    count: z.int().min(0),
    oldestAt: Instant.nullable(),
    newestAt: Instant.nullable(),
  }),
  // Runs that already fetch a part of it, also of other connections and people. See runs_get.
  running: z.array(Id).max(50),
  // Never more than this. Unused parts are released.
  maximumCents: Cents,
  // What it costs when nothing held back is needed. The items name what is held back and why.
  expectedCents: Cents,
  // Only with payer supplier: the most its invoice shows for this order.
  supplierUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.optional(),
  // What the payer has. Null when this person may not see it or the supplier bills later.
  availableCents: Cents.nullable(),
  // What the balance lacks for maximumCents. A schedule can still be ready: each run needs its
  // own money on its day and is skipped without it.
  missingCents: Cents.nullable(),
  budget: BudgetLeft.nullable(),
  exploration: Prompt.pick({ text: true, brand: true, market: true, language: true })
    .extend({ models: z.array(Answer.shape.model).min(1).max(explorerEngineLimit) })
    .optional(),
  // Limits of a schedule. Null for a single purchase.
  schedule: z
    .strictObject({
      perRunCents: Cents,
      perMonthCents: Cents,
      totalCents: Cents,
      endsAt: Instant,
      grid: z
        .strictObject({
          id: Id,
          location: z.string(),
          cadence: Cadence,
          firstAt: Instant.nullable(),
          perRunUsd: DecimalAmount.nullable(),
          maximumRuns: z.int().positive(),
          runs: z.int().positive(),
          resume: z.boolean(),
        })
        .optional(),
    })
    .nullable(),
  expiresAt: Instant.nullable(),
  // Where a person approves, tops up or changes the budget.
  link: z.url().nullable(),
  comparison: ComparisonOffer.optional(),
  analysis: z
    .strictObject({
      pages: z.int().nonnegative(),
      status: AnalysisPreview.shape.status,
      choices: AnalysisPreview.shape.choices,
      unchangedFree: z.literal(true),
    })
    .optional(),
  // Phrases that are saved as keywords together with the purchase.
  newKeywords: z.int().min(1).optional(),
  // Keywords or lists excluded from the order.
  unsuited: z
    .discriminatedUnion('reason', [
      z.strictObject({ count: z.int().positive(), reason: z.literal('invalid_request') }),
      z.strictObject({
        count: z.int().positive(),
        reason: z.literal('not_configured'),
        part: z.literal('lost_keywords'),
      }),
    ])
    .optional(),
  // Only with maxCents. The preview shows the largest choice that costs no more: count of the
  // things asked for. 0: not even one fits, so nothing can be confirmed.
  fitted: z
    .strictObject({
      maxCents: Cents,
      count: z.int().min(0),
      of: z.int().min(1),
      depth: z.int().optional(),
      grid: AreaGridSize.optional(),
    })
    .optional(),
})
export type PurchasePreview = z.infer<typeof PurchasePreview>

// The same limit in every preview that has a choice of size.
export const maxCents = z
  .int()
  .min(1)
  .optional()
  .describe(
    'The most it may cost. Shows the largest choice within it: fitted names what is left, maximumCents its price.',
  )

// Named in the examples of the documentation.
export const purchaseSample = 'a0000000-0000-4000-8000-0000000000f1'
// The only input of a purchase. No price and no quantity, both are part of the preview.
export const ConfirmPurchase = z.strictObject({ previewId: Id })
export type ConfirmPurchase = z.infer<typeof ConfirmPurchase>
export const PurchaseState = z.enum([
  // Ordered. runs says what is on its way.
  'accepted',
  // A person was asked. Nothing is bought before the answer.
  'waiting_approval',
  'declined',
  'withdrawn',
  // Nobody answered within a day, or the price was not confirmed in time.
  'expired',
])
export type PurchaseState = z.infer<typeof PurchaseState>
// What an ended purchase leaves open, in a sentence for the one who reads it.
export const endingNotes = {
  not_charged:
    'A part never arrived and waiting no longer helps. It costs nothing. A new preview can buy it again.',
  maybe_billed:
    'A part never arrived and waiting no longer helps. The supplier may still bill it, so its highest price counts as spent. A new preview can buy it again, at its full price.',
  replaced:
    'No schedule runs on this purchase any more, and none ran on it before. A person took the schedule over or a later purchase replaced this one. Nothing was charged. Do not wait for it, schedules_list shows the schedules.',
} as const
// What a program sees of an accepted purchase, so that it knows when the data is there.
export const PurchaseProgress = z.enum([
  ...PurchaseState.options,
  // Every run ended with its full result. It is stored and can be read now.
  'delivered',
  // Every run ended, at least one without its full result. runs_get names the reason.
  'incomplete',
])
export const Purchase = z.strictObject({
  previewId: Id,
  kind: PurchaseKind,
  // accepted: something is still on its way. The purchase of a schedule stays accepted.
  state: PurchaseProgress,
  // Seconds until asking again is worth it. Null: waiting changes nothing.
  afterSeconds: z.int().min(0).nullable(),
  // Why a person was asked. With incomplete: the reason of the run that fell short, such as cancelled.
  reason: z.string().max(80).nullable(),
  // For runs_get. The runs of a schedule appear as they start.
  runs: z.array(Id).max(50),
  // The schedule this purchase pays for.
  scheduleId: ScheduleId.nullable(),
  maximumCents: Cents,
  // Null while something is still running.
  chargedCents: Cents.nullable(),
  payer: Payer,
  // Only with incomplete, when nothing more can arrive although no run says why.
  note: z.enum(endingNotes).optional(),
  budget: BudgetLeft.nullable(),
  approval: z.strictObject({ number: z.int().positive(), url: z.url(), expiresAt: Instant }).nullable(),
})
export type Purchase = z.infer<typeof Purchase>

export const ApprovalText = z.string().trim().min(1).max(500)
export const RequestApproval = z.strictObject({
  previewId: Id,
  // Shown to the person as the words of the program.
  reason: ApprovalText,
})
export type RequestApproval = z.infer<typeof RequestApproval>
