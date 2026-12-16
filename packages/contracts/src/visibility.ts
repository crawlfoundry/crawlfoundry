import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { DocumentInfo, DocumentId, Prompt, Answer, shortText } from './documents.ts'

export const VisibilityQuery = z.strictObject({
  prompt: DocumentId.optional(),
  brand: Prompt.shape.brand.optional(),
  includeSources: z.boolean().optional(),
  model: Answer.shape.model.optional(),
  text: shortText(200).optional(),
  tracked: z.boolean().optional(),
  page: z.int().min(1).max(5000),
  historyPage: z.int().min(1).max(5000).optional(),
})
export type VisibilityQuery = z.infer<typeof VisibilityQuery>
export const promptLimit = 100
export const observationLimit = 200
export const Question = DocumentInfo.extend({ kind: z.literal('prompt'), body: Prompt })
export type Question = z.infer<typeof Question>
export const Observation = z.strictObject({
  id: DocumentId,
  localRun: z.enum(['once', 'scheduled']).optional(),
  prompt: DocumentId,
  model: Answer.shape.model,
  observedAt: z.int().positive(),
  mentioned: z.boolean(),
  citationUrls: Answer.shape.citations.optional(),
  sourceUrls: Answer.shape.sources.optional(),
  mentionRank: Answer.shape.mentionRank,
  cited: z.boolean(),
  citations: z.int().nonnegative(),
  sources: z.int().nonnegative(),
  followUps: z.int().nonnegative(),
})
export type Observation = z.infer<typeof Observation>
export const Visibility = z.strictObject({
  workspaceId: WorkspaceId,
  total: z.int().nonnegative(),
  questions: z.array(Question).max(promptLimit),
  observations: z.array(Observation).max(observationLimit),
  observationsTotal: z.int().nonnegative(),
})
export type Visibility = z.infer<typeof Visibility>

const profile = z.string().regex(/^[0-9a-f]{64}$/)
const intervalDays = z.union([z.literal(1), z.literal(7)])
const confirmation = {
  prompt: DocumentId,
  version: Revision,
  profile,
  maximumCents: z.literal(0),
  confirmed: z.literal(true),
}
export const VisibilityAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), prompt: DocumentId }),
  z.strictObject({ action: z.literal('run'), ...confirmation, request: z.uuid() }),
  z.strictObject({
    action: z.literal('schedule'),
    ...confirmation,
    previous: z.uuid().nullable(),
    days: intervalDays,
    runs: z.int().min(1).max(30),
  }),
  z.strictObject({
    action: z.literal('pause'),
    prompt: DocumentId,
    version: Revision,
    previous: z.uuid(),
  }),
])
export type VisibilityAction = z.infer<typeof VisibilityAction>
export const VisibilityOffer = z.strictObject({
  model: Answer.shape.model,
  profile,
  maximumCents: z.literal(0),
  outputTokens: z.literal(512),
})
export type VisibilityOffer = z.infer<typeof VisibilityOffer>
export const VisibilityState = z.strictObject({
  workspaceId: WorkspaceId,
  prompt: DocumentId,
  version: Revision,
  canManage: z.boolean(),
  offer: VisibilityOffer.nullable(),
  remainingToday: z.int().min(0).max(10),
  issue: z.enum(['busy', 'quota']).optional(),
  plan: z
    .strictObject({
      version: z.uuid(),
      model: Answer.shape.model,
      active: z.boolean(),
      nextAt: z.int().positive().nullable(),
      days: intervalDays,
      remaining: z.int().min(0).max(30),
    })
    .nullable(),
  runs: z
    .array(
      z.strictObject({
        at: z.int().positive(),
        model: Answer.shape.model,
        scheduled: z.boolean(),
        state: z.enum([
          'completed',
          'running',
          'removed',
          'unavailable',
          'invalid',
          'interrupted',
          'revoked',
        ]),
        answer: DocumentId.nullable(),
      }),
    )
    .max(10),
})
export type VisibilityState = z.infer<typeof VisibilityState>

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
// Match a whole name. A link or source list is evidence of a citation,
// not necessarily a mention in the text of the answer.
export function mentions(text: string, brand: string) {
  const needle = normalized(brand)
  if (!needle) return false
  const words = normalized(text).replace(/https?:\/\/\S+/gu, ' ')
  const unicode = /[\p{L}\p{N}\p{M}]/u
  for (let at = words.indexOf(needle); at >= 0; at = words.indexOf(needle, at + 1)) {
    if (!unicode.test(words[at - 1] ?? '') && !unicode.test(words[at + needle.length] ?? '')) return true
  }
  return false
}
export function answerLinks(response: Answer) {
  const citations = new Set(response.citations.map((url) => new URL(url).href))
  const sources = new Set(
    response.sources.map((url) => new URL(url).href).filter((url) => !citations.has(url)),
  )
  return { citationUrls: [...citations], sourceUrls: [...sources] }
}
export function evidence(
  response: Answer,
  brand: string,
  domain: string,
  links = answerLinks(response),
) {
  return {
    mentioned: mentions(response.response, brand),
    cited: links.citationUrls.some((url) => {
      const host = new URL(url).hostname
      return host === domain || host.endsWith('.' + domain)
    }),
    citations: links.citationUrls.length,
    sources: links.sourceUrls.length,
    followUps: new Set(response.followUps).size,
  }
}

export const SaveCheck = z
  .strictObject({
    kind: z.literal('visibility-check'),
    id: DocumentId,
    maximumCents: z.literal(0),
    prompt: Prompt,
    results: z
      .array(z.strictObject({ id: DocumentId, answer: Answer.omit({ prompt: true }) }))
      .min(1)
      .max(8),
  })
  .refine(
    (value) => new Set([value.id, ...value.results.map((r) => r.id)]).size === value.results.length + 1,
  )
  .refine(
    (value) =>
      new Set(value.results.map((r) => r.answer.model.toLowerCase())).size === value.results.length,
  )
export type SaveCheck = z.infer<typeof SaveCheck>
