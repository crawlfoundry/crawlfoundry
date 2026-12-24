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
