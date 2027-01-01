import { GoogleInvoice, payWith, personal, textPayer } from './ai-payer.ts'
import { TextConsent, TextPreview } from './connect-installation.ts'
import { z } from 'zod'
import { Cents } from './access.ts'
import {
  BulkKind,
  bulkLimit,
  BulkPreview,
  bulkSorts,
  CandidateRow,
  CandidatesInput,
  CheckedFilter,
  CheckList,
  CheckedInput,
} from './agent/bulk-checks.ts'
import { sortBy } from './agent/common.ts'
import {
  comparedLimit,
  ListingFacts,
  ComparedAttributes,
  ProfileDetails,
  ListingStep,
  ProfilesPreview,
  ReviewsPreview,
  Stars,
  stepKinds,
  Weekday,
} from './agent/local-profiles.ts'
import { LocalBusinessId } from './local-business.ts'
import {
  MonthName,
  Season,
  SeasonAdvice,
  TrendMonth,
  TrendsInput,
  TrendsPreview,
} from './agent/search-trends.ts'
import { Payer, PurchaseLimit, DecimalAmount } from './order-money.ts'
import {
  DiscoveryIssue,
  DiscoveryOrder,
  DiscoveryOrderId,
  DiscoveryOrderState,
} from './keyword-discovery.ts'
import { KeywordId } from './keywords.ts'

// Market data people buy and read in the browser that belongs to no research: search trends,
// checks of many domains, listings and reviews. Programs use agent/search-trends.ts,
// agent/bulk-checks.ts and agent/local-profiles.ts for the same data.

const count = z.int().min(0)
const instant = z.int().min(0)
const evaluationKinds = ['research.trends', 'domains.check', 'local.profiles', 'local.reviews'] as const
export const EvaluationKind = z.enum(evaluationKinds)
export type EvaluationKind = z.infer<typeof EvaluationKind>

export const AskEvaluation = z.discriminatedUnion('kind', [
  TrendsPreview.extend({ kind: z.literal('research.trends') }),
  BulkPreview.extend({ kind: z.literal('domains.check') }),
  ProfilesPreview.extend({ kind: z.literal('local.profiles') }),
  ReviewsPreview.extend({ kind: z.literal('local.reviews') }),
])
export type AskEvaluation = z.infer<typeof AskEvaluation>

export const EvaluationItem = z.enum([
  'search_trend',
  'bulk_search',
  'bulk_authority',
  'bulk_domains',
  'bulk_links',
  'bulk_spam',
  'business_profile',
  'business_reviews',
])
export type EvaluationItem = z.infer<typeof EvaluationItem>
export const EvaluationQuote = z.strictObject({
  kind: EvaluationKind,
  // supplier: the installation pays its own account there.
  payer: Payer,
  // Left in the balance, or in the limits of this person with an own account.
  availableCents: Cents.nullable(),
  // Current values that cost nothing.
  reused: z.strictObject({ count, oldest: instant.nullable() }),
  // Orders on their way that already fetch a part of it.
  running: count,
  // Null: nothing has to be bought.
  offer: z
    .strictObject({
      id: DiscoveryOrderId,
      maximumCents: Cents,
      priceVersion: z.int().min(1),
      expiresAt: instant,
      // In US dollars with an own account, otherwise in euros. fee: once for the whole request.
      lines: z.array(
        z.strictObject({
          item: EvaluationItem,
          fee: z.boolean(),
          quantity: z.int().min(1),
          unitPrice: DecimalAmount,
          amount: DecimalAmount,
        }),
      ),
      usd: z.strictObject({ total: DecimalAmount, rate: DecimalAmount }).nullable(),
      limit: PurchaseLimit.nullable().optional(),
      blocked: z.enum(['limit', 'balance']).nullable(),
    })
    .nullable(),
})
export type EvaluationQuote = z.infer<typeof EvaluationQuote>
export const BuyEvaluation = z.strictObject({
  kind: EvaluationKind,
  id: DiscoveryOrderId,
  maximumCents: Cents,
  priceVersion: z.int().min(1),
  confirmed: z.literal(true),
})
export type BuyEvaluation = z.infer<typeof BuyEvaluation>
export const EvaluationOrdered = z.strictObject({ id: DiscoveryOrderId })
export const EvaluationOrder = z.strictObject({
  id: DiscoveryOrderId,
  kind: EvaluationKind,
  state: DiscoveryOrderState,
  // What it is about, such as its first phrase, and how many of them it asks for.
  subject: z.string().nullable(),
  asked: count,
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  heldCents: Cents,
  heldUntil: instant.nullable(),
  acceptedAt: instant,
  finishedAt: instant.nullable(),
  issue: DiscoveryIssue.nullable(),
  supplier: DiscoveryOrder.shape.supplier,
  reason: DiscoveryOrder.shape.reason,
  canCancel: z.boolean(),
})
export type EvaluationOrder = z.infer<typeof EvaluationOrder>
// Running ones and those of the last day, newest first.
export const EvaluationOrders = z.strictObject({ orders: z.array(EvaluationOrder).max(100) })
export type EvaluationOrders = z.infer<typeof EvaluationOrders>
export const evaluationRunning = ({ state }: Pick<EvaluationOrder, 'state'>) =>
  state === 'queued' || state === 'running'

// Into the trash and back from it, always several at once.
export const EvaluationTrash = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('research.trend'), items: z.array(z.uuid()).min(1).max(100) }),
  // A list by its name. The server knows its checks, the page can be behind by one.
  z.strictObject({ kind: z.literal('domains.check'), list: CheckList }),
])
export type EvaluationTrash = z.infer<typeof EvaluationTrash>
export const EvaluationTrashed = z.strictObject({ ids: z.array(z.uuid()) })
export const EvaluationBack = z.strictObject({ ids: z.array(z.uuid()).min(1).max(1000) })
export const EvaluationRestored = z.strictObject({ restored: count })

const pageSize = z.int().min(1).max(200)
// soon: to prepare now or from next month on.
export const TrendShow = z.enum(['soon', 'growing'])
export type TrendShow = z.infer<typeof TrendShow>
export const TrendQuery = z.strictObject({
  text: TrendsInput.shape.q,
  show: TrendShow.optional(),
  sort: TrendsInput.shape.sort,
  page: z.int().min(1).max(100000),
  pageSize,
  // For a file. The server refuses if one of these purchases may not leave the website.
  file: z.literal(true).optional(),
})
export type TrendQuery = z.infer<typeof TrendQuery>
const number = z.number().nullable()
const calendarMonth = z.int().min(1).max(12)
export const Trend = z.strictObject({
  id: z.uuid(),
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  at: instant,
  average: number,
  averageMonths: z.int().min(0).max(12).optional(),
  monthCount: count.optional(),
  seasonGap: z.boolean().optional(),
  yearChange: number,
  season: Season,
  strong: z.array(calendarMonth),
  advice: SeasonAdvice.nullable(),
  soon: z.boolean(),
  prepareFrom: MonthName.nullable(),
  onlineBy: MonthName.nullable(),
  startsIn: MonthName.nullable(),
  peaksIn: MonthName.nullable(),
  plan: z.array(z.strictObject({ kind: z.enum(['prepare', 'season']), from: MonthName, to: MonthName })),
  // January to December against the average month of 100. Empty without two whole years.
  index: z.array(z.int()),
  keywordId: KeywordId.nullable(),
})
export type Trend = z.infer<typeof Trend>
export const TrendPage = z.strictObject({
  // The current month. The schedule begins with it.
  month: MonthName,
  total: count,
  counts: z.strictObject({ all: count, soon: count, growing: count }),
  measuredAt: instant.nullable(),
  oldestAt: instant.nullable().optional(),
  oldestThrough: MonthName.nullable().optional(),
  // The newest month with figures.
  through: MonthName.nullable(),
  places: z.array(z.strictObject({ market: z.string(), language: z.string() })),
  rows: z.array(Trend),
})
export type TrendPage = z.infer<typeof TrendPage>
export const TrendCourse = Trend.extend({ months: z.array(TrendMonth) })
export type TrendCourse = z.infer<typeof TrendCourse>

// Domains and pages of all bulk checks, each one once with its newest figures.
export const checkedSorts = [...bulkSorts, 'list'] as const
export const CheckQuery = CheckedInput.extend({
  sort: sortBy(...checkedSorts).optional(),
  page: z.int().min(1).max(100000),
  pageSize,
  // For a file. The server refuses if one of these purchases may not leave the website.
  file: z.literal(true).optional(),
})
export type CheckQuery = z.infer<typeof CheckQuery>
export const CheckTarget = z.strictObject({
  target: z.string(),
  kind: z.enum(['domain', 'page']),
  traffic: number,
  keywords: number,
  authority: number,
  referringDomains: number,
  backlinks: number,
  spamScore: number,
  lists: z.array(z.string()),
  // One of its checks is still on its way.
  waiting: z.boolean(),
  // Remembered for link building.
  marked: z.boolean(),
  market: z.string(),
  language: z.string(),
  // When its oldest shown figure was measured. Null: nothing arrived yet.
  at: instant.nullable(),
})
export type CheckTarget = z.infer<typeof CheckTarget>
export const CheckPage = z.strictObject({
  total: count,
  // Without the filter.
  all: count,
  measuredAt: instant.nullable(),
  // Checks of the same name, newest first. Use the returned key for filtering and removal.
  lists: z.array(
    z.strictObject({
      name: z.string(),
      targets: count,
      // What its newest check asked for.
      figures: z.array(BulkKind),
      market: z.string(),
      language: z.string(),
    }),
  ),
  rows: z.array(CheckTarget),
})
export type CheckPage = z.infer<typeof CheckPage>
export { CheckedFilter }
// Where they stand between authority and visitors. The most visited ones if there are more.
export const CheckPoints = z.strictObject({
  total: count,
  points: z
    .array(
      CheckTarget.pick({ target: true, spamScore: true, marked: true }).extend({
        traffic: z.number(),
        authority: z.number(),
      }),
    )
    .max(bulkLimit),
})
export type CheckPoints = z.infer<typeof CheckPoints>
// All that a filter leaves, to check them again.
export const CheckTargets = z.strictObject({ total: count, targets: z.array(z.string()).max(bulkLimit) })
export const CheckCandidates = z.strictObject({
  total: count,
  rows: z.array(CandidateRow).max(bulkLimit),
})
export type CheckCandidates = z.infer<typeof CheckCandidates>
export { CandidatesInput }
export const CheckSaved = z.strictObject({ number: z.int(), missing: count })
export const CheckMarks = z.strictObject({
  domains: z.array(z.string().min(3).max(253)).min(1).max(100),
  marked: z.boolean(),
})
export type CheckMarks = z.infer<typeof CheckMarks>
export const CheckMarked = z.strictObject({ changed: count })

// Listings on Google Maps: one business beside up to four others. An address names them by
// their CID or Place ID (listingKey).
export const ListingKey = z.string().regex(/^(?:c[1-9]\d{0,19}|p[A-Za-z0-9_-]{10,255})$/)
export const ProfileQuery = z.strictObject({
  business: ListingKey.optional(),
  against: z.array(ListingKey).max(comparedLimit).optional(),
})
export type ProfileQuery = z.infer<typeof ProfileQuery>
const ComparedProfile = z.strictObject({
  ratingAt: instant.nullable().optional(),
  votesAt: instant.nullable().optional(),
  id: LocalBusinessId,
  name: z.string(),
  // Null: nothing was measured yet.
  measuredAt: instant.nullable(),
  // False: Google Maps does not know this listing.
  known: z.boolean(),
  rating: number,
  votes: count.nullable(),
  photos: count.nullable(),
  category: z.string().nullable(),
  // Beside the main one.
  otherCategories: z.array(z.string()),
  openDays: z.array(Weekday),
  ...ProfileDetails.shape,
  described: z.boolean(),
  website: z.string().nullable(),
})
export type ComparedProfile = z.infer<typeof ComparedProfile>
export const ProfileBoard = z.strictObject({
  comparedAttributes: ComparedAttributes,
  // Every saved business, for the choice.
  businesses: z.array(
    z.strictObject({
      id: LocalBusinessId,
      key: ListingKey.nullable(),
      name: z.string(),
      address: z.string().nullable(),
      own: z.boolean(),
      measuredAt: instant.nullable(),
    }),
  ),
  chosen: ComparedProfile.extend({
    key: ListingKey.nullable(),
    // Somebody here can answer its reviews: it is the own one, or nobody knows which one is.
    ours: z.boolean(),
    stars: Stars.nullable(),
    topics: ListingFacts.shape.topics,
    // The rating on every day it was measured, oldest first.
    history: z.array(z.strictObject({ at: instant, rating: z.number() })),
    reviews: z
      .strictObject({ stored: count, unanswered: count, critical: count, low: count })
      .nullable(),
  }).nullable(),
  against: z.array(ComparedProfile).max(comparedLimit),
  steps: z.array(ListingStep).max(stepKinds.length),
  measuredAt: instant.nullable(),
})
export type ProfileBoard = z.infer<typeof ProfileBoard>
export const ReviewShow = z.enum(['open', 'low', 'all'])
export type ReviewShow = z.infer<typeof ReviewShow>
export const ReviewQuery = z.strictObject({
  businessId: LocalBusinessId,
  show: ReviewShow,
  text: z.string().trim().min(1).max(64).optional(),
  page: z.int().min(1).max(100000),
  pageSize,
  file: z.literal(true).optional(),
})
export type ReviewQuery = z.infer<typeof ReviewQuery>
export const BusinessReviewRow = z.strictObject({
  id: z.uuid(),
  at: instant,
  rating: number,
  // Null: stars only.
  text: z.string().nullable(),
  answer: z.string().nullable(),
  answeredAt: instant.nullable(),
})
export type BusinessReviewRow = z.infer<typeof BusinessReviewRow>
export const ReviewPage = z.strictObject({ total: count, rows: z.array(BusinessReviewRow) })
export type ReviewPage = z.infer<typeof ReviewPage>

// The longest answer Google accepts.
export const longestAnswer = 4096
// A suggested answer of the company to one review.
export const AnswerOffer = z.strictObject({
  // The last suggestion. Using it again is free.
  text: z.string().min(1).max(longestAnswer).nullable(),
  // One is written right now, here or in another tab.
  open: z.boolean(),
  offer: z
    .strictObject({
      ...textPayer,
      google: GoogleInvoice.optional(),
      maximumCents: z.int().nonnegative(),
      connect: TextPreview.optional(),
      // The balance of the organization or the provider account of the installation.
      payer: z.enum(['balance', 'account']),
      // The balance does not cover it.
      short: z.boolean(),
    })
    .refine(
      ({ way, planStamp, maximumCents, connect, google }) =>
        (way === 'gemini_key') === !!google &&
        (personal(way) ? maximumCents === 0 && !!planStamp && !connect : !planStamp),
    )
    .nullable(),
  // Why there is no offer. right: this person may not buy. setup: nobody set up a model.
  // limit: a limit is used up. account: the provider account of the installation takes no request
  // now. closed: there are no suggestions here at the moment.
  missing: z.enum(['right', 'setup', 'limit', 'account', 'closed']).nullable(),
})
export type AnswerOffer = z.infer<typeof AnswerOffer>
export const WriteAnswer = z
  .strictObject({
    ...textPayer,
    payWith,
    connect: TextConsent.optional(),
    // The same request never pays twice.
    request: z.uuid().toLowerCase(),
    // The price the person saw. A higher one is refused.
    maximumCents: z.int().nonnegative().max(100),
  })
  .refine((v) =>
    personal(v.way)
      ? !v.payWith && !v.connect && !!v.planStamp && v.maximumCents === 0
      : !v.planStamp && v.maximumCents > 0,
  )
export type WriteAnswer = z.infer<typeof WriteAnswer>
export const WrittenAnswer = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), text: AnswerOffer.shape.text.unwrap() }),
  // little: no text that keeps to the rules. free: nothing was charged.
  z.strictObject({ status: z.enum(['little', 'failed']), free: z.boolean() }),
  z.strictObject({ status: z.literal('model_price'), free: z.literal(true) }),
  z.strictObject({ status: z.literal('open') }),
])
export type WrittenAnswer = z.infer<typeof WrittenAnswer>
