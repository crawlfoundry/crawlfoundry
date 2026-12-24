import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { DecimalAmount } from './order-money.ts'
import { DocumentInfo, DocumentId, Prompt, Answer, shortText } from './documents.ts'
import { registrableDomain } from './site-hosts.ts'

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
// Where an answer came from. The origins are never added up: people read other texts in an app
// than a model sends through its interface.
export const AnswerOrigin = z.enum(['app', 'search', 'api', 'unknown'])
export type AnswerOrigin = z.infer<typeof AnswerOrigin>

export const Observation = z.strictObject({
  id: DocumentId,
  origin: AnswerOrigin,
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

// Answers that arrive at once. Single questions, single plans and the prompt explorer use only these.
export const LiveVisibilityProvider = z.enum([
  'openai',
  'gemini',
  'perplexity',
  'anthropic',
  'openrouter',
  'google_ai_overview',
  'google_ai_mode',
  'local',
])
export type LiveVisibilityProvider = z.infer<typeof LiveVisibilityProvider>
// Answers as people see them in the apps. They are ordered and arrive later, so only a run has them.
export const appProviders = ['chatgpt_app', 'gemini_app'] as const
export type AppProvider = (typeof appProviders)[number]
export const isAppProvider = (provider: string): provider is AppProvider =>
  (appProviders as readonly string[]).includes(provider)
// The supplier's lists do not confirm German for the Gemini app yet (jobs.visibility_app_speaks).
export const appSpeaks = (provider: AppProvider, language: string) =>
  provider !== 'gemini_app' || language !== 'de'
export const VisibilityProvider = z.enum([...LiveVisibilityProvider.options, ...appProviders])
export type VisibilityProvider = z.infer<typeof VisibilityProvider>
// Whatever answers within one request. The explorer and single questions know nothing else.
export const isLive = <T extends { provider: VisibilityProvider }>(
  row: T,
): row is T & { provider: LiveVisibilityProvider } => !isAppProvider(row.provider)
export const liveProviderLimit = LiveVisibilityProvider.options.length
export const runProviderLimit = VisibilityProvider.options.length

const cents = z.int().nonnegative().max(1000000)
const priceVersion = z.int().positive()
const profile = z.string().regex(/^[0-9a-f]{64}$/)
const intervalDays = z.union([z.literal(1), z.literal(7)])
const promptRevision = { prompt: DocumentId, version: Revision }
const providers = z.array(LiveVisibilityProvider).min(1).max(liveProviderLimit)
const batch = {
  prompts: z.array(z.strictObject(promptRevision)).min(1).max(promptLimit),
  providers: z.array(VisibilityProvider).min(1).max(runProviderLimit),
}
const schedule = {
  previous: z.uuid().nullable(),
  days: intervalDays,
  runs: z.int().min(1).max(30),
}
const target = { ...promptRevision, provider: LiveVisibilityProvider }
export const VisibilityTarget = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('run'), ...target }),
  z.strictObject({ action: z.literal('schedule'), ...target, ...schedule }),
  z.strictObject({ action: z.literal('run-batch'), ...batch }),
])
export type VisibilityTarget = z.infer<typeof VisibilityTarget>
export const VisibilityApproval = z.strictObject({
  request: z.uuid(),
  expiresAt: z.int().positive(),
  externalMaximumCents: cents,
  signature: profile,
})
export type VisibilityApproval = z.infer<typeof VisibilityApproval>
const confirmation = {
  ...promptRevision,
  provider: LiveVisibilityProvider.optional(),
  profile,
  maximumCents: cents,
  priceVersion: priceVersion.nullable().optional(),
  approval: VisibilityApproval.optional(),
  confirmed: z.literal(true),
}
export const VisibilityAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), prompt: DocumentId }),
  z.strictObject({ action: z.literal('quote'), target: VisibilityTarget }),
  z.strictObject({ action: z.literal('run'), ...confirmation, request: z.uuid() }),
  z.strictObject({
    action: z.literal('schedule'),
    ...confirmation,
    ...schedule,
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
    ...batch,
    approval: VisibilityApproval.optional(),
    profiles: z.array(profile).min(1).max(runProviderLimit),
    maximumCents: cents,
    priceVersion: priceVersion.nullable().optional(),
    confirmed: z.literal(true),
    request: z.uuid(),
  }),
  z.strictObject({
    action: z.literal('explorer-status'),
    page: z.int().min(1).max(5000).optional(),
    search: shortText(200).optional(),
  }),
  z.strictObject({
    action: z.literal('explorer-quote'),
    text: Prompt.shape.text,
    brand: Prompt.shape.brand,
    market: Prompt.shape.market,
    language: Prompt.shape.language,
    providers,
  }),
  z.strictObject({
    action: z.literal('explorer-run'),
    approval: VisibilityApproval.optional(),
    request: z.uuid(),
    text: Prompt.shape.text,
    brand: Prompt.shape.brand,
    market: Prompt.shape.market,
    language: Prompt.shape.language,
    providers,
    profiles: z.array(profile).min(1).max(liveProviderLimit),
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
    // Asked and billed through this account instead of the maker's own API.
    via: z.enum(['openrouter', 'connect']).optional(),
    validUntil: z.int().positive().optional(),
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

// The price a member agreed to for the schedule of a website. The server writes it from the
// offers of the moment. Micros are millionths of a euro and contain the markup of the channel.
const micros = z.int().nonnegative().max(1_000_000_000)
export const VisibilityTerms = z.strictObject({
  payer: z.enum(['operator', 'wallet']),
  priceVersion,
  markup: z.number().min(1).max(100),
  lines: z
    .array(
      z.strictObject({
        provider: VisibilityProvider,
        model: Answer.shape.model,
        estimatedMicros: micros,
        maximumMicros: micros,
      }),
    )
    .min(1)
    .max(runProviderLimit),
})
export type VisibilityTerms = z.infer<typeof VisibilityTerms>
// The approval of a schedule. totalCents limits all its runs from agreedAt until its end date
// (jobs.admit_automation_visibility). Null when every answer is free.
export const VisibilityConsent = VisibilityTerms.extend({
  agreedAt: z.int().positive(),
  totalCents: z.int().positive().nullable(),
})
export type VisibilityConsent = z.infer<typeof VisibilityConsent>

// One run is rounded to cents once. need: the expected cost plus one answer at its maximum, the
// smallest limit that can cover the run. whole: every answer at its maximum.
export function visibilityRunCents(
  lines: readonly Pick<VisibilityTerms['lines'][number], 'estimatedMicros' | 'maximumMicros'>[],
  questions: number,
) {
  const each = lines.reduce((sum, line) => sum + line.estimatedMicros, 0)
  const top = Math.max(0, ...lines.map((line) => line.maximumMicros))
  const whole = Math.ceil(
    (lines.reduce((sum, line) => sum + line.maximumMicros, 0) * questions) / 10_000,
  )
  const upTo = (micros: number) => Math.min(whole, Math.ceil(micros / 10_000))
  return {
    estimated: Math.ceil((each * questions) / 10_000),
    need: upTo(each * questions + top),
    // A quarter more than expected, so dearer answers do not leave gaps.
    advised: upTo(each * questions * 1.25 + top),
    whole,
  }
}
// Answers of Google and of the models are two orders at Crawl Foundry. Each is rounded up to a cent on
// its own. Same rule as billing.connect_rounding.
export function answerRounding(lines: readonly Pick<VisibilityOffer, 'provider' | 'via'>[]) {
  const google = lines
    .filter((line) => line.via === 'connect')
    .map((l) => l.provider.startsWith('google_'))
  return google.includes(true) && google.includes(false) ? 1 : 0
}
// How many questions a confirmed limit covers. Same rule as jobs.admit_automation_visibility.
export function questionsWithin(lines: Parameters<typeof visibilityRunCents>[0], limitCents: number) {
  const each = lines.reduce((sum, line) => sum + line.estimatedMicros, 0)
  const top = Math.max(0, ...lines.map((line) => line.maximumMicros))
  const limit = limitCents * 10_000
  if (top > limit) return 0
  if (!each) return promptLimit
  const whole = lines.reduce((sum, line) => sum + line.maximumMicros, 0)
  return Math.min(promptLimit, Math.max(Math.floor((limit - top) / each), Math.floor(limit / whole)))
}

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
  'empty',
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

export const ExplorationQuoteLine = VisibilityOffer
export type ExplorationQuoteLine = z.infer<typeof ExplorationQuoteLine>

export const VisibilityQuote = z.strictObject({
  approval: VisibilityApproval,
  quantity: z.int().positive().max(promptLimit),
  lines: z.array(ExplorationQuoteLine).min(1).max(runProviderLimit),
  totalMaximumCents: cents,
  totalEstimatedUsd: DecimalAmount.nullable(),
  totalMaximumUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: priceVersion.nullable(),
  availableCents: cents,
  limitRemainingCents: cents.nullable(),
  affordable: z.boolean(),
  // Only for many questions: what one answer costs at most, in millionths of a euro, for each line.
  answerMicros: z.array(z.int().nonnegative()).max(runProviderLimit).optional(),
})
export type VisibilityQuote = z.infer<typeof VisibilityQuote>
export const ExplorationQuote = VisibilityQuote.extend({
  lines: z.array(ExplorationQuoteLine).min(1).max(liveProviderLimit),
  text: Prompt.shape.text,
  brand: Prompt.shape.brand,
  market: Prompt.shape.market,
  language: Prompt.shape.language,
})
export type ExplorationQuote = z.infer<typeof ExplorationQuote>

export const ExplorationProviderResult = z.strictObject({
  provider: LiveVisibilityProvider,
  label: shortText(80),
  model: Answer.shape.model,
  state: z.enum(['completed', 'failed', 'unavailable', 'invalid', 'unresolved']),
  refusal: z.enum(['limit', 'access', 'request', 'searchFailure']).optional(),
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
  // Paid from the balance at Crawl Foundry. Results from before have no such field.
  via: z.literal('connect').optional(),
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
  limitRemainingCents: cents.nullable(),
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
  // One answer is a purchase. Only manage plans repeated ones.
  canBuy: z.boolean(),
  offer: VisibilityOffer.nullable(),
  offers: z.array(VisibilityOffer).max(8),
  wallet: VisibilityWallet,
  quotas: VisibilityQuotas,
  issue: z.enum(['busy', 'quota', 'balance', 'limit', 'unresolved']).optional(),
  plan: VisibilityPlan.nullable(),
  plans: z.array(VisibilityPlan).max(8),
  runs: z.array(VisibilityRunEntry).max(20),
  quote: VisibilityQuote.optional(),
  explorationQuote: ExplorationQuote.nullable().optional(),
  exploration: Exploration.nullable().optional(),
  explorationTotal: z.int().nonnegative().optional(),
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
// A stored link has at most 1024 characters. Written out, one of them can take nine (%E6%BC%A2).
export const linkLimit = 10_000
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
  // "www.beispiel.de" and "beispiel.de" are the same website, as in the list of citations.
  const site = domain.replace(/^www\./, '')
  return {
    mentioned: mentions(response.response, brand),
    cited: links.citationUrls.some((url) => {
      const host = new URL(url).hostname
      return host === site || host.endsWith('.' + site)
    }),
    citations: links.citationUrls.length,
    sources: links.sourceUrls.length,
    followUps: new Set(response.followUps).size,
  }
}

const trackingParameter =
  /^(?:utm_.*|gclid|gbraid|wbraid|dclid|fbclid|msclkid|ttclid|twclid|yclid|srsltid)$/i
// The address under which equal pages are grouped. The link itself keeps the original address.
export function citationPage(address: string) {
  const url = new URL(address)
  const host = url.hostname.replace(/^www\./, '')
  for (const name of new Set(url.searchParams.keys()))
    if (trackingParameter.test(name)) url.searchParams.delete(name)
  return { page: host + url.pathname + url.search, host, domain: registrableDomain(host) ?? host }
}

// Raise it with every change of the functions above. The server then counts all stored answers again.
export const answerRule = 2
type Brand = { domain: string; brand?: string | undefined }
// Everything the stored rows of an answer contain (visibility_evidence.sql). brands holds hits only.
export function answerFindings(response: Answer, own: Required<Brand>, rivals: readonly Brand[]) {
  const links = answerLinks(response)
  const found = (of: Brand) => {
    const { mentioned, cited } = evidence(response, of.brand ?? '', of.domain, links)
    return { domain: of.domain, named: mentioned, cited }
  }
  const mine = found(own)
  const others = rivals.filter((rival) => rival.domain !== own.domain).map(found)
  return {
    mentioned: mine.named,
    cited: mine.cited,
    links: [
      ...links.citationUrls.map((url) => ({ url, kind: 'cited' as const })),
      ...links.sourceUrls.map((url) => ({ url, kind: 'read' as const })),
    ].map((link, index) => ({ ...link, ...citationPage(link.url), place: index + 1 })),
    brands: [{ ...mine, own: true }, ...others.map((other) => ({ ...other, own: false }))].filter(
      (brand) => brand.named || brand.cited,
    ),
  }
}
export type AnswerFindings = ReturnType<typeof answerFindings>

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
