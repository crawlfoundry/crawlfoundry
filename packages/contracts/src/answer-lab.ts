import { z } from 'zod'
import { Id } from './agent/common.ts'
import { PurchasePreview } from './agent/purchases.ts'
import { LabReason } from './agent/answer-lab.ts'

export { LabCard, LabReason, answerLabFamily } from './agent/answer-lab.ts'
export { PurchasePreview }

export const labLimits = {
  question: 400,
  search: 200,
  searches: 12,
  pages: 10,
  pageText: 150_000,
  allText: 1_500_000,
  passages: 6000,
  selected: 24,
  readings: 2000,
  runs: 10,
  quote: 300,
  sentences: 20,
  sentence: 600,
  outputTokens: 900,
} as const

const number = z.int().positive().max(2147483647)
const count = z.int().nonnegative().max(2147483647)
const at = z.int().nonnegative()
const search = count.max(labLimits.searches)
const place = number.max(labLimits.passages).nullable()
const name = z.string().trim().min(1).max(200)
const page = z.string().min(1).max(4096)
const quote = z.string().min(1).max(labLimits.quote)
const offset = count.max(labLimits.pageText)
const text = z.string().min(1).max(labLimits.pageText)
const question = z.string().trim().min(1).max(labLimits.question)
const ratio = z.number().min(0).max(1)
const passages = z.array(name).max(labLimits.selected)

export const SubSearch = z.strictObject({
  text: name,
  origin: z.enum(['measured', 'template', 'own', 'example', 'stated', 'related']),
})
export type SubSearch = z.infer<typeof SubSearch>
export const Reading = z.strictObject({
  search,
  source: z.enum(['results', 'answer']),
  position: number.nullable(),
  depth: count,
  at,
})
export type Reading = z.infer<typeof Reading>
const state = z.enum(['found', 'behind', 'missing', 'unmeasured'])
export const Found = z.strictObject({
  state,
  measured: count,
  found: count,
  answers: z.strictObject({ cited: count, of: count }),
  searches: z
    .array(z.strictObject({ search, state, position: number.nullable(), depth: count }))
    .max(13),
  next: z.enum(['measure', 'rank', 'mention', 'keep']),
})
export type Found = z.infer<typeof Found>
export const Quoted = z.strictObject({ passage: name, page, text: quote, from: offset, to: offset })
export type Quoted = z.infer<typeof Quoted>
export const Gap = z
  .strictObject({
    kind: z.enum(['open', 'amount', 'duration', 'unclear', 'long', 'evidence', 'date']),
    search,
    here: Quoted.nullable(),
    there: Quoted.nullable(),
    words: count.optional(),
  })
  .refine((row) => row.here !== null || row.there !== null)
export type Gap = z.infer<typeof Gap>
export const Sentence = z.strictObject({
  text: z.string().min(1).max(labLimits.sentence),
  passages: passages.min(1),
})
export type Sentence = z.infer<typeof Sentence>
export const Share = z.strictObject({
  hits: count.max(10),
  runs: count.max(10),
  low: ratio,
  high: ratio,
})
export type Share = z.infer<typeof Share>
const sentences = z.strictObject({ own: count, all: count })
export const Comparison = z.strictObject({
  before: Share,
  after: Share,
  sentences: z.strictObject({ before: sentences, after: sentences }),
  change: z.number(),
  low: z.number(),
  high: z.number(),
  effect: z.enum(['better', 'worse', 'unclear']),
  searches: z.array(z.strictObject({ search, before: place, after: place })).max(13),
  newNumbers: z.array(name).max(6000),
  repeated: z.strictObject({ word: name, share: ratio }).nullable(),
})
export type Comparison = z.infer<typeof Comparison>
const accuracy = z.strictObject({ name, hitRate: ratio, pairs: ratio })
export const Calibration = z.strictObject({
  questions: count,
  cited: count,
  pages: count,
  needed: number,
  lab: accuracy,
  baselines: z.array(accuracy).max(10),
  leads: z
    .array(z.strictObject({ name, lead: z.number(), low: z.number(), high: z.number() }))
    .max(10)
    .nullable(),
  verdict: z.enum(['tooFew', 'notBetter', 'better']),
})
export type Calibration = z.infer<typeof Calibration>
export const LabCheck = z.strictObject({
  speaker: name,
  excluded: count,
  updating: z.boolean(),
  at: at.nullable(),
  result: z.discriminatedUnion('verdict', [
    Calibration.extend({ questions: count.min(30), verdict: z.enum(['better', 'notBetter']) }),
    z.strictObject({ questions: count.max(29), needed: z.literal(30), verdict: z.literal('tooFew') }),
  ]),
})
export type LabCheck = z.infer<typeof LabCheck>
export const LabStart = z.strictObject({
  request: Id,
  question: z.union([z.strictObject({ promptId: Id }), z.strictObject({ text: question })]),
  speaker: name.optional(),
  searches: z.array(name).max(labLimits.searches).optional(),
  target: page.optional(),
  own: z
    .union([
      z.strictObject({ kind: z.enum(['text', 'draft']), text }),
      z.strictObject({ kind: z.literal('page'), urlId: Id }),
    ])
    .optional(),
  before: Id.optional(),
})
export type LabStart = z.infer<typeof LabStart>
const revision = { id: Id, revision: number }
export const LabPick = z.strictObject({
  ...revision,
  passages: passages.refine((ids) => new Set(ids).size === ids.length),
})
export type LabPick = z.infer<typeof LabPick>
export const LabBuy = z
  .strictObject({
    ...revision,
    purpose: z.enum(['answers', 'rewrite']),
    count: number.max(labLimits.runs),
  })
  .refine((row) => (row.purpose === 'rewrite' ? row.count === 1 : row.count >= 3))
export type LabBuy = z.infer<typeof LabBuy>
export const LabProof = z.strictObject({
  id: name,
  page,
  version: name,
  own: z.boolean(),
  quote,
  from: offset,
  to: offset,
  at,
  search,
  rank: number.max(labLimits.passages),
  selected: z.boolean(),
})
export type LabProof = z.infer<typeof LabProof>
export const LabTrial = z.strictObject({
  part: count.max(10),
  sentences: z.array(Sentence).max(labLimits.sentences),
  reason: LabReason.nullable(),
})
export type LabTrial = z.infer<typeof LabTrial>
export const LabState = z.enum(['queued', 'running', 'ready', 'partial', 'stopped', 'failed'])
export type LabState = z.infer<typeof LabState>
export const LabRow = z.strictObject({
  ...revision,
  number,
  question,
  target: page.nullable(),
  state: LabState,
  reason: LabReason.nullable(),
  at,
})
export type LabRow = z.infer<typeof LabRow>
const checks = z.array(LabCheck)
export const LabView = LabRow.extend({
  before: Id.nullable(),
  orderId: Id.nullable(),
  market: name,
  language: name,
  device: name,
  model: name.nullable(),
  searches: z.array(SubSearch).max(labLimits.searches),
  found: Found,
  fit: z
    .array(
      z.strictObject({
        search,
        // Null without a passage of another page to choose from. The state still tells how far the
        // own passage answers the search.
        place,
        selected: z.boolean().nullable(),
        state: z.enum(['answered', 'partial', 'open']),
      }),
    )
    .max(13),
  proof: z.array(LabProof).max(labLimits.passages),
  gaps: z.array(Gap).max(100),
  skipped: z.array(z.strictObject({ page, reason: LabReason })).max(labLimits.pages),
  trials: z.array(LabTrial).max(10),
  shares: z.array(z.strictObject({ page, share: Share })).max(10),
  change: Comparison.nullable(),
  rewrite: text.nullable(),
  checks,
  done: count,
  total: count,
  chargedCents: count.nullable(),
})
export type LabView = z.infer<typeof LabView>

const id = z.strictObject({ id: Id })
export const labInput = {
  list: z.strictObject({ page: number.max(1_000_000) }),
  read: z.union([id, z.strictObject({ number })]),
  check: z.strictObject({ speaker: name.optional() }),
  start: LabStart,
  pick: LabPick,
  preview: LabBuy,
  confirm: z.strictObject({ previewId: Id, maximumCents: count }),
  stop: id,
  reconcile: z.strictObject({ orderId: Id }),
  task: z.strictObject({ ...revision, gap: count.max(99) }),
  draft: z.strictObject(revision),
  remove: id,
}
export type LabInput = { [K in keyof typeof labInput]: z.infer<(typeof labInput)[K]> }
export const labOutput = {
  list: z.strictObject({ rows: z.array(LabRow).max(25), total: count, checks }),
  read: LabView,
  check: z.strictObject({ checks }),
  start: LabView,
  pick: LabView,
  preview: PurchasePreview,
  confirm: LabView,
  stop: LabView,
  reconcile: LabView,
  task: z.strictObject({ packageId: Id }),
  draft: z.strictObject({ text, title: question, target: page.nullable() }),
  remove: z.strictObject({ removed: z.boolean() }),
} satisfies Record<keyof LabInput, z.ZodType>
export type LabOutput = { [K in keyof typeof labOutput]: z.infer<(typeof labOutput)[K]> }
