import { z } from 'zod'
import { PackageId } from './access.ts'
import { DataSuggestion, Rule, openWorkLimit } from './evidence.ts'

const count = z.int().nonnegative()
const at = z.int().positive()
export const ReviewRef = DataSuggestion.shape.ref
export const ReviewReason = z.enum(['not_relevant', 'wrong_finding', 'later'])
export type ReviewReason = z.infer<typeof ReviewReason>
export const ReviewSource = z.enum([
  'crawl',
  'search',
  'rankings',
  'competition',
  'backlinks',
  'content',
])
export const ReviewAction = z.enum([
  'fix',
  'improve',
  'recover',
  'write',
  'redirect',
  'checkLinks',
  'earnLinks',
  'answer',
  'compare',
])
export const ReviewHold = z.enum([
  'stale',
  'unverified',
  'small_sample',
  'foreign',
  'navigation',
  'place',
  'platform',
  'topic',
  'wrong_action',
  'overlap',
  'duplicate',
  'search_unknown',
  'already_visible',
  'unconfirmed',
  'no_clicks',
  'known',
  'excepted',
  ...ReviewReason.options,
])
export const ReviewFact = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('reviewIssue'), rule: Rule, pages: at }),
  z.strictObject({ code: z.literal('reviewPosition'), term: z.string(), position: at }),
  z.strictObject({
    code: z.literal('reviewLoss'),
    clicks: count,
    before: at,
    ...DataSuggestion.shape.loss.unwrap().pick({
      from: true,
      to: true,
      previousFrom: true,
      previousTo: true,
    }).shape,
  }),
  z.strictObject({ code: z.literal('reviewGap'), term: z.string(), volume: at }),
  z.strictObject({ code: z.literal('reviewBroken'), links: at, status: z.int() }),
  z.strictObject({ code: z.literal('reviewSpam'), links: at, domain: z.string() }),
  z.strictObject({ code: z.literal('reviewAnswer'), question: z.string(), passages: at }),
  z.strictObject({ code: z.literal('reviewExample'), rival: z.string(), examples: at }),
  z.strictObject({ code: z.literal('reviewStrength'), own: z.number(), average: z.number() }),
])
const step = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('reviewFix'), rule: Rule }),
  z.strictObject({ code: z.enum(['reviewCover', 'reviewImprove']), term: z.string() }),
  z.strictObject({ code: z.literal('reviewReply'), question: z.string() }),
  z.strictObject({ code: z.literal('reviewInspect'), domain: z.string() }),
  z.strictObject({ code: z.literal('reviewCompare'), rival: z.string() }),
  z.strictObject({ code: z.enum(['reviewForward', 'reviewFindLinks', 'reviewRecheck']) }),
])
const proof = z.strictObject({ source: ReviewSource, checkedAt: at, fact: ReviewFact })
export const ReviewChart = z.strictObject({
  pageWeeks: z
    .array(z.strictObject({ week: z.iso.date(), clicks: count }))
    .min(1)
    .max(8)
    .optional(),
  weeks: z
    .array(z.strictObject({ week: z.iso.date(), page: z.string(), position: at }))
    .min(1)
    .max(8)
    .optional(),
  clicksPerHundred: z.strictObject({ page: z.number(), others: z.number(), pages: at }).optional(),
  websites: z
    .array(z.strictObject({ domain: z.string(), links: at }))
    .min(1)
    .max(10)
    .optional(),
})
export const ReviewCard = z.strictObject({
  ref: ReviewRef,
  action: ReviewAction,
  pages: z.array(z.string()).max(5),
  statement: ReviewFact,
  steps: z.array(step).min(1).max(3),
  benefit: DataSuggestion.shape.benefit.unwrap(),
  reason: z.strictObject({
    code: z.enum([
      'reviewFixWhy',
      'reviewImproveWhy',
      'reviewRecoverWhy',
      'reviewWriteWhy',
      'reviewRedirectWhy',
      'reviewCheckWhy',
      'reviewEarnWhy',
      'reviewAnswerWhy',
      'reviewCompareWhy',
    ]),
  }),
  evidence: z.array(proof).min(1).max(3),
  chart: ReviewChart.optional(),
})
export type ReviewCard = z.infer<typeof ReviewCard>
export const ReviewStatus = z.strictObject({
  source: ReviewSource,
  connected: z.boolean(),
  quantity: count,
  checkedAt: at.nullable(),
})
export const ReviewList = z.strictObject({
  needsAudit: z.boolean().optional(),
  items: z.array(ReviewCard),
  sources: z.array(ReviewStatus).length(6),
  held: z.array(z.strictObject({ reason: ReviewHold, count: at })),
})
export type ReviewList = z.infer<typeof ReviewList>
export const ReviewCount = z.strictObject({ count: count.nullable(), asOf: at.nullable() })
export const ReviewChoice = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('plan'),
    refs: z
      .array(ReviewRef)
      .min(1)
      .max(openWorkLimit)
      .refine((refs) => new Set(refs).size === refs.length),
  }),
  z.strictObject({ kind: z.literal('reject'), ref: ReviewRef, reason: ReviewReason }),
  z.strictObject({ kind: z.literal('undo'), decisionId: z.uuid() }),
])
export type ReviewChoice = z.infer<typeof ReviewChoice>
export const ReviewEntry = z.strictObject({
  pageCount: at.optional(),
  subject: z
    .strictObject({ path: z.string().optional(), term: z.string().optional(), rule: Rule.optional() })
    .optional(),
  ref: ReviewRef.optional(),
  decisionId: z.uuid().optional(),
  action: ReviewAction.optional(),
  packageId: PackageId.optional(),
  number: at.optional(),
  reason: z.enum([
    ...ReviewReason.options,
    'planned',
    'obsolete',
    'declined',
    'already_done',
    'not_now',
  ]),
  detail: z
    .enum([...ReviewHold.options, 'page_changed', 'new_report', 'rank_changed', 'source_changed'])
    .optional(),
  actor: z.string().optional(),
  at,
  until: at.optional(),
})
export type ReviewEntry = z.infer<typeof ReviewEntry>
export const ReviewResult = z.strictObject({
  status: z.enum(['saved', 'current', 'worked', 'undone']),
  items: z.array(ReviewEntry),
})
export const ReviewArchive = z.strictObject({
  items: z.array(ReviewEntry),
  total: count,
})
