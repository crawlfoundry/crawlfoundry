import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { DecimalAmount } from './order-money.ts'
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
// Legacy contract sizes (aiVisibility/contract.ts): 200 tracked prompts per
// workspace, 3,000 answers per run, 6 explorer engines.
export const promptLimit = 200
export const observationLimit = 200
export const answersPerRunLimit = 3000
export const explorerEngineLimit = 6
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

export const VisibilityProvider = z.enum([
  'openai',
  'gemini',
  'perplexity',
  'anthropic',
  'openrouter',
  'google_ai_overview',
  'google_ai_mode',
  'local',
])
export type VisibilityProvider = z.infer<typeof VisibilityProvider>

const cents = z.int().nonnegative().max(1000000)
const priceVersion = z.int().positive()
const profile = z.string().regex(/^[0-9a-f]{64}$/)
const intervalDays = z.union([z.literal(1), z.literal(7)])
const confirmation = {
  prompt: DocumentId,
  version: Revision,
  provider: VisibilityProvider.optional(),
  profile,
  maximumCents: cents,
  priceVersion: priceVersion.nullable().optional(),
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
    provider: VisibilityProvider.optional(),
  }),
  z.strictObject({
    action: z.literal('reconcile'),
    prompt: DocumentId.optional(),
    runId: DocumentId.optional(),
    explorationId: DocumentId.optional(),
  }),
  z.strictObject({
    action: z.literal('run-batch'),
    prompts: z
      .array(z.strictObject({ prompt: DocumentId, version: Revision }))
      .min(1)
      .max(promptLimit),
    providers: z.array(VisibilityProvider).min(1).max(8),
    profiles: z.array(profile).min(1).max(8),
    maximumCents: cents,
    priceVersion: priceVersion.nullable().optional(),
    confirmed: z.literal(true),
    request: z.uuid(),
  }),
  z.strictObject({ action: z.literal('explorer-status') }),
  z.strictObject({
    action: z.literal('explorer-quote'),
    text: Prompt.shape.text,
    brand: Prompt.shape.brand,
    market: Prompt.shape.market,
    language: Prompt.shape.language,
    providers: z.array(VisibilityProvider).min(1).max(8),
  }),
  z.strictObject({
    action: z.literal('explorer-run'),
    request: z.uuid(),
    text: Prompt.shape.text,
    brand: Prompt.shape.brand,
    market: Prompt.shape.market,
    language: Prompt.shape.language,
    providers: z.array(VisibilityProvider).min(1).max(8),
    profiles: z.array(profile).min(1).max(8),
    maximumCents: cents,
    priceVersion: priceVersion.nullable().optional(),
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('explorer-save'),
    explorationId: DocumentId,
    title: DocumentInfo.shape.title,
    tracked: z.boolean(),
  }),
])
export type VisibilityAction = z.infer<typeof VisibilityAction>

export const VisibilityOffer = z
  .strictObject({
    provider: VisibilityProvider,
    label: shortText(80),
    model: Answer.shape.model,
    profile,
    webSearch: z.boolean(),
    paid: z.boolean(),
    maximumCents: cents,
    estimatedUsd: DecimalAmount.nullable(),
    maximumUsd: DecimalAmount.nullable(),
    eurPerUsd: DecimalAmount.nullable(),
    unitFeeUsd: DecimalAmount.nullable(),
    priceVersion: priceVersion.nullable(),
    outputTokens: z.int().min(1).max(8192),
    // The installation operator pays with an own account. The wallet is not
    // charged, and the external maximum is shown and checked against the
    // operator's limit instead.
    payer: z.literal('operator').optional(),
    externalMaximumCents: cents.optional(),
  })
  .refine((o) =>
    o.paid
      ? (o.payer === 'operator'
          ? o.maximumCents === 0 && (o.externalMaximumCents ?? 0) > 0
          : o.maximumCents > 0 && o.externalMaximumCents === undefined) &&
        o.provider !== 'local' &&
        o.estimatedUsd !== null &&
        o.maximumUsd !== null &&
        o.eurPerUsd !== null &&
        o.priceVersion !== null
      : o.maximumCents === 0 && o.provider === 'local' && o.payer === undefined,
  )
export type VisibilityOffer = z.infer<typeof VisibilityOffer>

export const VisibilityPlan = z.strictObject({
  version: z.uuid(),
  provider: VisibilityProvider,
  model: Answer.shape.model,
  active: z.boolean(),
  nextAt: z.int().positive().nullable(),
  days: intervalDays,
  remaining: z.int().min(0).max(30),
  maximumCents: cents,
  priceVersion: priceVersion.nullable(),
})
export type VisibilityPlan = z.infer<typeof VisibilityPlan>

export const VisibilityRunState = z.enum([
  'completed',
  'running',
  'removed',
  'unavailable',
  'invalid',
  'interrupted',
  'revoked',
  'unresolved',
])
export type VisibilityRunState = z.infer<typeof VisibilityRunState>

export const VisibilityRunEntry = z.strictObject({
  id: DocumentId,
  provider: VisibilityProvider,
  model: Answer.shape.model,
  at: z.int().positive(),
  scheduled: z.boolean(),
  state: VisibilityRunState,
  answer: DocumentId.nullable(),
  maximumCents: cents,
  chargedCents: cents.nullable(),
  actualUsd: DecimalAmount.nullable(),
  reconcilable: z.boolean().optional(),
})
export type VisibilityRunEntry = z.infer<typeof VisibilityRunEntry>

export const ExplorationQuoteLine = z.strictObject({
  provider: VisibilityProvider,
  label: shortText(80),
  model: Answer.shape.model,
  profile,
  webSearch: z.boolean(),
  paid: z.boolean(),
  estimatedUsd: DecimalAmount.nullable(),
  maximumUsd: DecimalAmount.nullable(),
  maximumCents: cents,
  unitFeeUsd: DecimalAmount.nullable(),
})
export type ExplorationQuoteLine = z.infer<typeof ExplorationQuoteLine>

export const ExplorationQuote = z.strictObject({
  text: Prompt.shape.text,
  brand: Prompt.shape.brand,
  market: Prompt.shape.market,
  language: Prompt.shape.language,
  lines: z.array(ExplorationQuoteLine).min(1).max(8),
  totalMaximumCents: cents,
  totalEstimatedUsd: DecimalAmount.nullable(),
  totalMaximumUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: priceVersion.nullable(),
  availableCents: cents,
  dailyRemainingCents: cents.nullable(),
  affordable: z.boolean(),
})
export type ExplorationQuote = z.infer<typeof ExplorationQuote>

export const ExplorationProviderResult = z.strictObject({
  provider: VisibilityProvider,
  label: shortText(80),
  model: Answer.shape.model,
  state: z.enum(['completed', 'failed', 'unavailable', 'invalid', 'unresolved']),
  response: Answer.shape.response.nullable(),
  citations: Answer.shape.citations,
  sources: Answer.shape.sources,
  followUps: Answer.shape.followUps,
  brands: z.array(shortText(120)).max(40),
  mentioned: z.boolean(),
  cited: z.boolean(),
  maximumCents: cents,
  chargedCents: cents.nullable(),
  actualUsd: DecimalAmount.nullable(),
})
export type ExplorationProviderResult = z.infer<typeof ExplorationProviderResult>

export const Exploration = z.strictObject({
  id: DocumentId,
  workspaceId: WorkspaceId,
  text: Prompt.shape.text,
  brand: Prompt.shape.brand,
  market: Prompt.shape.market,
  language: Prompt.shape.language,
  state: z.enum(['running', 'completed', 'partial', 'failed', 'unresolved']),
  maximumCents: cents,
  chargedCents: cents.nullable(),
  actualUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: priceVersion.nullable(),
  createdAt: z.int().positive(),
  finishedAt: z.int().positive().nullable(),
  savedPromptId: DocumentId.nullable(),
  results: z.array(ExplorationProviderResult).min(1).max(8),
})
export type Exploration = z.infer<typeof Exploration>

export const VisibilityWallet = z.strictObject({
  availableCents: cents,
  priceVersion,
  dailyRemainingCents: cents.nullable(),
})
export type VisibilityWallet = z.infer<typeof VisibilityWallet>

export const VisibilityQuotas = z.strictObject({
  trackedPromptsUsed: z.int().nonnegative(),
  trackedPromptsLimit: z.literal(promptLimit),
  answersPerRunLimit: z.literal(answersPerRunLimit),
})
export type VisibilityQuotas = z.infer<typeof VisibilityQuotas>

export const VisibilityState = z.strictObject({
  workspaceId: WorkspaceId,
  prompt: DocumentId.nullable(),
  version: Revision,
  canManage: z.boolean(),
  offer: VisibilityOffer.nullable(),
  offers: z.array(VisibilityOffer).max(8),
  wallet: VisibilityWallet,
  quotas: VisibilityQuotas,
  issue: z.enum(['busy', 'quota', 'balance', 'limit', 'unresolved']).optional(),
  plan: VisibilityPlan.nullable(),
  plans: z.array(VisibilityPlan).max(8),
  runs: z.array(VisibilityRunEntry).max(20),
  explorationQuote: ExplorationQuote.nullable().optional(),
  exploration: Exploration.nullable().optional(),
  explorations: z.array(Exploration).max(20).optional(),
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
