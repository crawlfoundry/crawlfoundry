import { z } from 'zod'
import { PublicPage, questionMeasures } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'

// Results of the AI tools. Every tool works for any domain or brand, so nothing
// here refers to a website of the organization.
const count = z.int().nonnegative()
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
const text = z.string().max(48000)

export const AiSource = z.strictObject({
  url: PublicPage,
  domain: WebsiteDomain,
  title: line(300).optional(),
  place: z.int().min(1).max(2000).optional(),
})
export type AiSource = z.infer<typeof AiSource>

// Answers the supplier has already collected, found by topic or by cited domain.
export const StoredAnswer = z.strictObject({
  question: line(700),
  engine: z.enum(['google', 'chatgpt']),
  aiRequests: questionMeasures.aiRequests,
  aiRequestsReason: questionMeasures.aiRequestsReason,
  volumeKind: z.enum(['google_searches', 'ai_estimate']).optional(),
  // Null means the supplier states no volume. It is never read as zero.
  volume: count.nullable(),
  months: z.array(count).max(24),
  // Parallel to months. No dates are inferred for earlier deliveries.
  monthKeys: z
    .array(
      z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .nullable(),
    )
    .max(24)
    .optional(),
  seen: z.int().positive().optional(),
  answer: text,
  answerTruncated: z.literal(true).optional(),
  sourcesTruncated: z.literal(true).optional(),
  sources: z
    .array(
      AiSource.or(
        z.strictObject({
          domain: WebsiteDomain,
          place: z.int().min(1).max(2000),
          url: z.never().optional(),
        }),
      ),
    )
    .max(2000),
})
export type StoredAnswer = z.infer<typeof StoredAnswer>
export const StoredAnswers = z.strictObject({
  type: z.literal('storedAnswers'),
  // Size of the whole list at the supplier. More than rows.length means an excerpt.
  total: count,
  rows: z.array(StoredAnswer).max(1000),
  skipped: count.optional(),
})
export type StoredAnswers = z.infer<typeof StoredAnswers>

// Derived at read time. The supplier's answer never contains website settings.
export const BrandStatus = z.enum(['with_link', 'without_link', 'not_mentioned', 'unknown'])
export const QuestionFinding = z.strictObject({
  brandStatus: BrandStatus,
  brandReason: z.enum(['no_answer', 'short_answer', 'no_site', 'no_brand', 'no_sources']).nullable(),
  mentioned: z.boolean().nullable(),
  competitors: z.array(WebsiteDomain).nullable(),
})
export type QuestionFinding = z.infer<typeof QuestionFinding>
export const questionFilters = {
  brandStatus: BrandStatus.optional(),
  competitor: WebsiteDomain.optional().describe('Domain of a watched competitor named in the answer.'),
}

export const aiEngines = ['chatgpt', 'gemini', 'perplexity', 'aiMode', 'aiOverview', 'claude'] as const
export const AiEngine = z.enum(aiEngines)
export type AiEngine = z.infer<typeof AiEngine>
export const LiveAnswer = z.strictObject({
  engine: AiEngine,
  model: line(120).optional(),
  at: z.int().positive().optional(),
  // Null: the engine gave no answer, for example no AI overview for this question.
  answer: text.nullable(),
  sources: z.array(AiSource).max(40),
  // Only some engines state what they searched for and which names they recognized.
  searches: z.array(line(300)).max(20),
  names: z.array(line(120)).max(40),
})
export type LiveAnswer = z.infer<typeof LiveAnswer>
// What the explorer shows. Older questions may come from an own model or another
// gateway, which brings its name along, and a request may have failed.
export type ShownAnswer = (
  | (LiveAnswer & { label?: undefined })
  | (Omit<LiveAnswer, 'engine'> & { engine: 'openrouter' | 'local'; label: string })
) & { failed?: true }

// Mentions are counted per mood on their own. One text may count twice or not at
// all, so shares refer to the sum of the three and never to the total.
export const WebMood = z.strictObject({
  type: z.literal('webMood'),
  total: count,
  positive: count,
  neutral: count,
  negative: count,
  sites: z.array(z.strictObject({ domain: WebsiteDomain, count })).max(20),
})
export type WebMood = z.infer<typeof WebMood>

// What a model read out of the answers. Every entry carries its quote, and
// `verifiedJudgement` drops each entry whose quote is not in the answer.
const quote = line(300)
const known = z.strictObject({
  engine: AiEngine,
  verdict: z.enum(['yes', 'confused', 'no']),
  note: line(120),
  quote: quote.nullable(),
})
const checked = z.strictObject({
  engine: AiEngine,
  fact: z.int().min(0).max(11),
  verdict: z.enum(['right', 'wrong', 'missing']),
  said: line(160).nullable(),
  quote: quote.nullable(),
})
const tone = z.strictObject({
  engine: AiEngine,
  verdict: z.enum(['positive', 'mixed', 'negative', 'neutral']),
  quote: quote.nullable(),
})
const theme = z.strictObject({
  name: line(60),
  voices: z
    .array(z.strictObject({ engine: AiEngine, praise: z.boolean(), quote }))
    .min(1)
    .max(40),
})
export const BrandJudgement = z.strictObject({
  known: z.array(known).max(aiEngines.length),
  facts: z.array(checked).max(12 * aiEngines.length),
  tone: z.array(tone).max(aiEngines.length),
  themes: z.array(theme).max(12),
})
export type BrandJudgement = z.infer<typeof BrandJudgement>
export const BrandFact = z.strictObject({ label: line(60), value: line(160) })
export type BrandFact = z.infer<typeof BrandFact>

export const brandQuestions = ['known', 'facts', 'tone', 'advice'] as const
export type BrandQuestion = (typeof brandQuestions)[number]
export const BrandAnswers = z.strictObject({
  engines: z.array(AiEngine).max(aiEngines.length).optional(),
  brand: line(120),
  domain: WebsiteDomain.nullable(),
  questions: z.strictObject({ known: line(300), facts: line(300), tone: line(300), advice: line(300) }),
  facts: z.array(BrandFact).max(12),
  answers: z.strictObject({
    known: z.array(LiveAnswer).max(aiEngines.length),
    facts: z.array(LiveAnswer).max(aiEngines.length),
    tone: z.array(LiveAnswer).max(aiEngines.length),
    advice: z.array(LiveAnswer).max(aiEngines.length),
  }),
  judgement: BrandJudgement.nullable(),
  mood: WebMood.nullable(),
})
export type BrandAnswers = z.infer<typeof BrandAnswers>
