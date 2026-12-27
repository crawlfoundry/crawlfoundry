import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { Answer, DocumentId, Prompt, shortText } from './documents.ts'
import { WebsiteDomain } from './settings.ts'
import { AnswerOrigin, VisibilityProvider } from './visibility.ts'

// Everything a period view needs, counted on the server from the stored rows of each answer.

export { AnswerOrigin }

// MCP describes its answers as a JSON schema, and that knows no transform. A stored domain is only checked.
const storedDomain = z
  .string()
  .min(3)
  .max(253)
  .refine((value) => WebsiteDomain.safeParse(value).data === value)

// A fixed window, or the days before today. Only the server knows the time zone of the organization
// and therefore which day is today.
export const AnswerPeriod = z.union([Window, z.strictObject({ days: z.int().min(1).max(540) })])
export type AnswerPeriod = z.infer<typeof AnswerPeriod>

export const VisibilitySummaryQuery = z.strictObject({
  period: AnswerPeriod,
  // Without one the origin with the most answers in the period.
  origin: AnswerOrigin.optional(),
  // Only the watched questions of one brand, market and language.
  campaign: Prompt.pick({ market: true, language: true, brand: true }).strict().optional(),
})
export type VisibilitySummaryQuery = z.infer<typeof VisibilitySummaryQuery>

export const summaryPointLimit = 120
export const summarySourceLimit = 20
// Own brand and at most this many competitors share the voice.
export const rivalLimit = 10

const count = z.int().nonnegative()
const percent = z.int().min(0).max(100)
const tally = { answers: count, mentioned: count, cited: count }

// The chosen period against the equally long one before it. Only pairs of question and assistant
// measured in both count, each with the same weight.
export const PeriodComparison = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready'), pairs: z.int().positive(), coverage: percent }),
  // Too few pairs were measured both times. A change would only show another sample.
  z.strictObject({ state: z.literal('partial'), coverage: percent }),
  z.strictObject({ state: z.literal('none') }),
])
export type PeriodComparison = z.infer<typeof PeriodComparison>
// The part of all pairs, in percent, that both periods must share.
export const comparableCoverage = 90

// What both period views start with.
export const periodHead = {
  workspaceId: WorkspaceId,
  period: Window,
  // The organization's time zone. It decides on the days and the times of the measurements.
  zone: z.string().min(1).max(100),
  questions: count,
  origins: z.array(z.strictObject({ origin: AnswerOrigin, answers: count })).max(4),
  // Null while the period holds no answer.
  origin: AnswerOrigin.nullable(),
  // The run on its way.
  running: z.strictObject({ answers: count, expected: count }).nullable(),
  // Stored answers whose names and links are not counted yet.
  waiting: count,
  // Some figures still change by themselves: answers of any origin, of this period or the one before,
  // are not counted yet. Read again a little later.
  counting: z.boolean(),
  // All measurements of the period. The points leave some out when there are too many.
  measurements: count,
  comparison: PeriodComparison,
}
export const measurementPoint = {
  // The day in the organization's time zone, and the moment of the run.
  day: Day,
  at: z.int().positive(),
  // Null: single answers without a shared run, grouped by day.
  run: z.uuid().nullable(),
}
export const VisibilityPoint = z.strictObject({ ...measurementPoint, ...tally })
export type VisibilityPoint = z.infer<typeof VisibilityPoint>

// Why competitors are missing. The server says so, the browser never guesses.
export const RivalReason = z.enum(['module', 'none'])
export type RivalReason = z.infer<typeof RivalReason>
export const rivalHead = {
  reason: RivalReason.nullable(),
  // Confirmed in the competitor analysis, but not tracked here yet.
  offer: z.array(storedDomain).max(rivalLimit),
}
export const ShareOfVoice = z.strictObject({
  ...rivalHead,
  // Questions that name the own brand are left out, because they provoke the mention.
  brandQuestions: count,
  brands: z
    .array(
      z.strictObject({
        // The stored competitor. Null for the own website.
        id: DocumentId.nullable(),
        domain: storedDomain,
        brand: shortText(120).nullable(),
        // Null while no brand name is stored. A domain alone cannot be found in a sentence.
        mentioned: count.nullable(),
        // Null as well without a single mention or without a competitor to share with.
        share: percent.nullable(),
      }),
    )
    .max(rivalLimit + 1),
  // Of the own share, in percentage points.
  change: z.int().nullable(),
})
export type ShareOfVoice = z.infer<typeof ShareOfVoice>

export const VisibilitySummary = z.strictObject({
  ...periodHead,
  points: z.array(VisibilityPoint).max(summaryPointLimit),
  total: z
    .strictObject({
      ...tally,
      questions: count,
      assistants: z.array(
        z.strictObject({ provider: VisibilityProvider.nullable(), model: Answer.shape.model, ...tally }),
      ),
      sources: z
        .array(z.strictObject({ domain: z.string().min(1).max(253), answers: count, own: z.boolean() }))
        .max(summarySourceLimit),
      sourcesTotal: count,
    })
    .nullable(),
  // In percentage points. Null unless the comparison is ready.
  change: z.strictObject({ mentioned: z.int(), cited: z.int() }).nullable(),
  share: ShareOfVoice,
})
export type VisibilitySummary = z.infer<typeof VisibilitySummary>

// Tracks confirmed domains of the competitor analysis here as well.
export const AdoptRivals = z.strictObject({ domains: z.array(WebsiteDomain).min(1).max(rivalLimit) })
export type AdoptRivals = z.infer<typeof AdoptRivals>
export const AdoptedRivals = z.strictObject({ workspaceId: WorkspaceId, added: count })
export type AdoptedRivals = z.infer<typeof AdoptedRivals>

export const AssistantChoice = z.strictObject({
  providers: z.array(VisibilityProvider).max(VisibilityProvider.options.length),
})
// unavailable: chosen, but nobody can ask it right now. The choice stays stored.
export const AssistantDefaults = AssistantChoice.extend({
  unavailable: AssistantChoice.shape.providers,
  custom: z.boolean(),
})

export const MeasurementQuery = z.strictObject({
  days: z.int().min(1).max(540).optional(),
  rowLimit: z.int().min(1).max(100).optional(),
  // The brands of each assistant are always part of the current measurement. all: of every one.
  split: z.enum(['current', 'all']).optional(),
})
export type MeasurementQuery = z.infer<typeof MeasurementQuery>

export const measurementLimit = 30
// The run, or the day in the organization's time zone before the first whole run.
export const MeasurementId = z.union([z.uuid(), Day])
export type MeasurementId = z.infer<typeof MeasurementId>
const speaker = {
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  origin: AnswerOrigin,
}
const rank = z.int().positive().nullable()
const NoRank = z.enum(['no_answers', 'not_mentioned', 'no_rank'])
const Brand = z.strictObject({
  domain: z.string(),
  own: z.boolean(),
  mentioned: count,
  cited: count,
  // Of the answers beside it. Null without one.
  mentionedPercent: percent.nullable(),
  citedPercent: percent.nullable(),
  bestRank: rank,
  // Why there is no best rank. no_rank: named, but the order is not known.
  reason: NoRank.nullable(),
})
const brands = z.array(Brand).max(rivalLimit + 1)
const moved = { mentioned: z.int(), cited: z.int() }
const Movement = z.strictObject({
  prompt: DocumentId,
  question: z.string(),
  ...speaker,
  // The two answers behind it.
  answer: DocumentId,
  earlier: DocumentId,
  before: rank,
  now: rank,
  beforeReason: NoRank.nullable(),
  nowReason: NoRank.nullable(),
  // 1 is new, -1 is gone. rank: how many places it rose.
  mention: z.int().min(-1).max(1),
  citation: z.int().min(-1).max(1),
  rank: z.int().nullable(),
})
const Movements = z.strictObject({ total: count, rows: z.array(Movement).max(100) })
// An answer counts once for each page and website, as cited when it links to it, else as read.
const used = { answers: z.int().positive(), cited: count, read: count }
const Sources = z.strictObject({
  total: count,
  rows: z
    .array(
      z.strictObject({
        key: z.string(),
        domain: z.string(),
        owner: z.enum(['own', 'rival', 'other']),
        ...used,
        questions: count,
        assistants: z.array(z.strictObject({ ...speaker, ...used })),
      }),
    )
    .max(100),
})
// All assistants together. For every question and assistant the newest answer of a measurement counts
// once, whatever its origin. A failed request is a gap, never an answer without the brand.
export const Measurements = z.strictObject({
  workspaceId: WorkspaceId,
  // Why there is no figure at all.
  reason: z.enum(['no_answers', 'running', 'counting']).nullable(),
  // The run on its way. Its answers join when it is finished, only those of the very first one before.
  running: z.strictObject({ answers: count, expected: count }).nullable(),
  // Some answers are not counted yet, so the figures still change by themselves.
  counting: z.boolean(),
  competition: z.boolean(),
  // Without a tracked competitor: those the competitor analysis has confirmed.
  offer: rivalHead.offer,
  // What the brands below are called. Null: no name is stored, so no answer can name it.
  names: z
    .array(z.strictObject({ domain: z.string(), own: z.boolean(), name: shortText(120).nullable() }))
    .max(rivalLimit + 1),
  points: z
    .array(
      z.strictObject({
        id: MeasurementId,
        at: z.int().positive(),
        // What was asked and what of it was answered.
        asked: count,
        answers: count,
        questions: count,
        questionsChanged: z.boolean().nullable(),
        assistantsChanged: z.boolean().nullable(),
        brands,
        assistants: z.array(
          z.strictObject({ ...speaker, asked: count, answers: count, brands: brands.optional() }),
        ),
      }),
    )
    .max(measurementLimit),
  // The last measurement with an answer. Everything below belongs to it.
  current: MeasurementId.nullable(),
  // Nothing was finished before, so the answers of the run on its way are shown as they come in.
  provisional: z.boolean(),
  // The one earlier measurement for all changes, wins and losses: the latest that shares at least
  // comparableCoverage percent of the questions and assistants. Only these pairs are compared.
  comparison: z.discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('ready'),
      id: MeasurementId,
      at: z.int().positive(),
      pairs: z.int().positive(),
      coverage: percent,
    }),
    z.strictObject({ state: z.literal('partial'), coverage: percent }),
    z.strictObject({ state: z.literal('none') }),
  ]),
  // In percentage points. Null unless the comparison is ready. assistants: of the own brand.
  change: z
    .strictObject({
      brands: z.array(z.strictObject({ domain: z.string(), own: z.boolean(), ...moved })),
      assistants: z.array(z.strictObject({ ...speaker, ...moved })),
    })
    .nullable(),
  won: Movements,
  lost: Movements,
  pages: Sources,
  domains: Sources,
})
export type Measurements = z.infer<typeof Measurements>
