import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { Revision, WorkspaceId } from './access.ts'
import { PurchaseLimit, DecimalAmount } from './order-money.ts'
import { DocumentInfo, DocumentId, Prompt, Answer, RecordedAnswer, shortText } from './documents.ts'
import { KeywordLink, TargetPage } from './keywords.ts'
import { registrableDomain } from './site-hosts.ts'

export const VisibilityQuery = z.strictObject({
  prompt: DocumentId.optional(),
  brand: Prompt.shape.brand.optional(),
  includeSources: z.boolean().optional(),
  model: Answer.shape.model.optional(),
  text: shortText(200).optional(),
  tracked: z.boolean().optional(),
  // Null: only questions without a topic.
  topic: shortText(80).nullable().optional(),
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
// Groups questions. Stored beside the question, so sorting them changes no question.
export const Topic = shortText(80)
export type Topic = z.infer<typeof Topic>
export const Question = DocumentInfo.extend({
  keyword: KeywordLink.optional(),
  kind: z.literal('prompt'),
  body: Prompt,
  topic: Topic.optional(),
})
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
export const NewQuestion = Prompt.omit({ kind: true }).extend({
  text: Prompt.shape.text.refine(visibleText, visibleIssue),
  brand: Prompt.shape.brand.refine(visibleText, visibleIssue),
  topic: Topic.refine(visibleText, visibleIssue).optional(),
})
const batch = {
  prompts: z
    .array(
      z.union([
        z.strictObject(promptRevision),
        // A new question. It is stored together with the order, so it has no version yet.
        z.strictObject({ prompt: DocumentId, draft: NewQuestion }),
      ]),
    )
    .min(1)
    .max(promptLimit),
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
export const ExplorationOrder = z.strictObject({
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
})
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
    explorationId: DocumentId.optional(),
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
  ExplorationOrder,
  z.strictObject({
    action: z.literal('explorer-save'),
    explorationId: DocumentId,
    title: DocumentInfo.shape.title,
    tracked: z.boolean(),
  }),
])
export type VisibilityAction = z.infer<typeof VisibilityAction>

const visibilityOffer = z.strictObject({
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
export const VisibilityOffer = visibilityOffer.refine((o) =>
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
// The same offer for people. Only the operator who buys with their own account sees dollars.
const ShownOffer = visibilityOffer.refine(
  (o) =>
    VisibilityOffer.safeParse(o).success ||
    (o.paid &&
      (o.payer !== 'operator' || o.via === 'connect') &&
      [o.estimatedUsd, o.maximumUsd, o.eurPerUsd, o.unitFeeUsd].every((usd) => usd === null) &&
      VisibilityOffer.safeParse({ ...o, estimatedUsd: '0', maximumUsd: '0', eurPerUsd: '0' }).success),
)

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
        profile: profile.optional(),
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
// Each Connect order rounds once, including a shared order for both apps.
export function answerRounding(lines: readonly Pick<VisibilityOffer, 'provider' | 'via'>[]) {
  const orders = lines
    .filter((line) => line.via === 'connect')
    .map(({ provider }) =>
      isAppProvider(provider) ? 'apps' : provider.startsWith('google_') ? 'google' : 'models',
    )
  return Math.max(0, new Set(orders).size - 1)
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
  'balance',
  'access',
  'provider_limit',
  'busy',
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

export const ExplorationQuoteLine = ShownOffer
export type ExplorationQuoteLine = z.infer<typeof ExplorationQuoteLine>

export const VisibilityQuote = z.strictObject({
  limit: PurchaseLimit.nullable().optional(),
  blocked: z.enum(['limit', 'balance']).nullable().optional(),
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
  refusal: z
    .enum(['balance', 'access', 'provider_limit', 'limit', 'request', 'searchFailure'])
    .optional(),
  response: RecordedAnswer.shape.response.nullable(),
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
// Program readers may receive the answer without its price.
export const SharedExploration = Exploration.extend({
  maximumCents: cents.nullable(),
  results: z
    .array(ExplorationProviderResult.extend({ maximumCents: cents.nullable() }))
    .min(1)
    .max(runProviderLimit),
})
export type SharedExploration = z.infer<typeof SharedExploration>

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
  offer: ShownOffer.nullable(),
  offers: z.array(ShownOffer).max(8),
  wallet: VisibilityWallet,
  quotas: VisibilityQuotas,
  issue: z.enum(['busy', 'quota', 'balance', 'limit', 'unresolved']).optional(),
  plan: VisibilityPlan.nullable(),
  plans: z.array(VisibilityPlan).max(8),
  runs: z.array(VisibilityRunEntry).max(20),
  priceChanged: z.literal(true).optional(),
  quote: VisibilityQuote.optional(),
  explorationQuote: ExplorationQuote.nullable().optional(),
  exploration: Exploration.nullable().optional(),
  explorationTotal: z.int().nonnegative().optional(),
  explorations: z.array(Exploration).max(20).optional(),
})
export type VisibilityState = z.infer<typeof VisibilityState>

// How people write the own brand, for the whole website. The names are one brand. An excluded
// phrase contains a name and means something else.
export const spellingLimit = 20
const spellings = z.array(shortText(120)).max(spellingLimit)
export const BrandSpelling = z.strictObject({ names: spellings, excludes: spellings })
export type BrandSpelling = z.infer<typeof BrandSpelling>
type Names = { names: readonly string[]; excludes?: readonly string[] | undefined }

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
export const sameName = (a: string, b: string) => normalized(a) === normalized(b)
// Older receipts do not tell us whether the final word was complete.
export const beforeCut = (text: string) => text.replace(/(?<![\p{L}\p{N}\p{M}])[\p{L}\p{N}\p{M}]+$/u, '')

export function countableAnswer(body: Answer, cut: boolean) {
  return cut ? { ...body, response: beforeCut(body.response) } : body
}

const letter = /[\p{L}\p{N}\p{M}]/u
function find(words: string, name: string, from = 0) {
  if (!name) return -1
  for (let at = words.indexOf(name, from); at >= 0; at = words.indexOf(name, at + 1))
    if (!letter.test(words[at - 1] ?? '') && !letter.test(words[at + name.length] ?? '')) return at
  return -1
}
// Keep offsets stable. Parentheses inside a URL belong to it, its closing delimiter does not.
function maskLinks(text: string) {
  const scheme = /https?:\/\//gu
  let result = ''
  let from = 0
  for (let match = scheme.exec(text); match; match = scheme.exec(text)) {
    let depth = 0
    let brackets = 0
    let end = scheme.lastIndex
    for (; end < text.length; end++) {
      const ch = text[end]!
      if (/[\s|>]/u.test(ch) || (ch === ')' && !depth) || (ch === ']' && !brackets)) break
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === '[') brackets++
      if (ch === ']') brackets--
    }
    result += text.slice(from, match.index) + '\n'.repeat(end - match.index)
    from = end
    scheme.lastIndex = end
  }
  return result + text.slice(from)
}

// Match all exclusions against the same text, including overlapping occurrences.
function allowed(text: string, excludes: readonly string[] = []) {
  if (!excludes.length) return text
  const ends = new Uint32Array(text.length)
  for (const phrase of excludes.map(normalized))
    for (let at = find(text, phrase); at >= 0; at = find(text, phrase, at + 1))
      ends[at] = Math.max(ends[at]!, at + phrase.length)
  let result = ''
  let end = 0
  for (let i = 0; i < text.length; i++) {
    end = Math.max(end, ends[i]!)
    result += i < end ? '\n' : text[i]!
  }
  return result
}

function* hits(text: string, { names, excludes }: Names, first: boolean) {
  const words = allowed(text, excludes)
  for (const name of new Set(names.map(normalized)))
    for (let at = find(words, name); at >= 0; at = find(words, name, at + 1)) {
      yield { start: at, end: at + name.length }
      if (first) break
    }
}

// Map folded characters back to whole graphemes in the original answer.
function offsets(text: string) {
  const positions: number[] = []
  let space = true
  for (const { index, segment } of new Intl.Segmenter().segment(text)) {
    for (const ch of segment.normalize('NFKC').toLowerCase()) {
      const blank = /\s/u.test(ch)
      if (!blank || !space) {
        positions.push(index)
        if (ch.length === 2) positions.push(index)
      }
      space = blank
    }
  }
  positions.push(text.length)
  return positions
}

function prepared(text: string) {
  const plain = normalized(text)
  const words = maskLinks(plain)
  let positions: number[] | undefined
  const unchanged = plain.length === text.length && plain === text.toLowerCase()
  function original(at: number) {
    if (unchanged) return at
    positions ??= offsets(text)
    return positions[at]!
  }
  function first(names: Names) {
    let at = Infinity
    for (const { start } of hits(words, names, true)) at = Math.min(at, start)
    return at === Infinity ? null : original(at)
  }
  return { words, original, first }
}

export function nameMarks(text: string, own: Names, rivals: readonly Names[]) {
  const { words, original } = prepared(text)
  // Keep the longest spelling at each position. The own brand wins a tie.
  const marks: { start: number; end: number; own: boolean }[] = []
  for (const names of [own, ...rivals])
    for (const hit of hits(words, names, false)) {
      const start = original(hit.start)
      const end = original(hit.end)
      if (end > (marks[start]?.end ?? start)) marks[start] = { start, end, own: names === own }
    }
  let next = 0
  return marks.filter(({ start, end }) => {
    if (start < next) return false
    next = end
    return true
  })
}

// Where the first of the names stands, null without any.
export function firstName(text: string, names: Names) {
  return prepared(text).first(names)
}
export function named(text: string, names: Names) {
  return firstName(text, names) !== null
}
export const mentions = (text: string, brand: string) => named(text, { names: [brand] })
// A question about one of the stored names counts all of them. Any other brand stays exact.
export const ownNames = (brand: string, spelling?: BrandSpelling | null): Names => ({
  names: spelling?.names.some((name) => sameName(name, brand)) ? [brand, ...spelling.names] : [brand],
  excludes: spelling?.excludes,
})
// A stored link has at most 1024 characters. Written out, one of them can take nine (%E6%BC%A2).
export const linkLimit = 10_000
export const unknownPage = (url: string) => url === URL.parse(url)?.origin
// Only a provider can report a website without a page. Older entries lack the trailing slash.
export function answerPages(body: Answer, origin: AnswerOrigin): Answer {
  if (origin !== 'unknown') return body
  const page = (url: string) => TargetPage.safeParse(url).data ?? url
  return { ...body, citations: body.citations.map(page), sources: body.sources.map(page) }
}
const linkAddress = (url: string) => (unknownPage(url) ? url : new URL(url).href)
export function answerLinks(response: Answer) {
  const citations = new Set(response.citations.map(linkAddress))
  const sources = new Set(response.sources.map(linkAddress).filter((url) => !citations.has(url)))
  return { citationUrls: [...citations], sourceUrls: [...sources] }
}
function linksTo(domain: string, urls: readonly string[]) {
  // "www.beispiel.de" and "beispiel.de" are the same website, as in the list of citations.
  const site = domain.replace(/^www\./, '')
  return urls.some((url) => {
    const host = new URL(url).hostname
    return host === site || host.endsWith('.' + site)
  })
}
export function evidence(
  response: Answer,
  brand: string | Names,
  domain: string,
  links = answerLinks(response),
) {
  return {
    mentioned: named(response.response, typeof brand === 'string' ? { names: [brand] } : brand),
    cited: linksTo(domain, links.citationUrls),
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
  return {
    page: unknownPage(address) ? host : host + url.pathname + url.search,
    host,
    domain: registrableDomain(host) ?? host,
  }
}

// Raise it with every change of the functions above that counts a stored answer differently. The
// server then counts all of them again.
export const answerRule = 5
type Own = { domain: string; brand: string; spelling?: BrandSpelling | null }
type Rival = { domain: string; brand?: string | undefined; names?: readonly string[] | undefined }
// Everything the stored rows of an answer contain (visibility_evidence.sql). brands holds hits only.
// spot orders the named brands, stated is the own place that a person read in the assistant.
export function answerFindings(response: Answer, own: Own, rivals: readonly Rival[]) {
  const links = answerLinks(response)
  const { first } = prepared(response.response)
  const found = (domain: string, names: Names) => {
    const spot = first(names)
    return { domain, named: spot !== null, cited: linksTo(domain, links.citationUrls), spot }
  }
  const mine = found(own.domain, ownNames(own.brand, own.spelling))
  const others = rivals
    .filter((rival) => rival.domain !== own.domain)
    .map(({ domain, brand, names = [] }) => found(domain, { names: brand ? [brand, ...names] : [] }))
  return {
    mentioned: mine.named,
    cited: mine.cited,
    links: [
      ...links.citationUrls.map((url) => ({ url, kind: 'cited' as const })),
      ...links.sourceUrls.map((url) => ({ url, kind: 'read' as const })),
    ].map((link, index) => ({ ...link, ...citationPage(link.url), place: index + 1 })),
    brands: [
      { ...mine, own: true, stated: (mine.named && response.mentionRank) || null },
      ...others.map((other) => ({ ...other, own: false, stated: null })),
    ].filter((brand) => brand.named || brand.cited),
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

// Counting of stored answers: per question and model only the newest one counts.
export type CountedAnswer = Pick<
  Observation,
  'id' | 'prompt' | 'model' | 'origin' | 'observedAt' | 'mentioned' | 'cited'
> & { citations?: number }
const normalize = (text: string) => text.trim().toLowerCase()
export function grouped<T>(entries: readonly T[], key: (entry: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of entries) {
    const id = key(item)
    const group = groups.get(id) ?? []
    group.push(item)
    groups.set(id, group)
  }
  return [...groups.values()]
}
export function pairs<T extends CountedAnswer>(entries: readonly T[]) {
  return grouped(entries, (entry) => JSON.stringify([entry.prompt, normalize(entry.model)])).map(
    (group) => group.sort((a, b) => b.observedAt - a.observedAt || a.id.localeCompare(b.id)),
  )
}
export function latestAnswers<T extends CountedAnswer>(entries: readonly T[]) {
  return pairs(entries).flatMap((group) => group.slice(0, 1))
}

// Origins are never added up, so a report counts the one with the most answers, like the server.
export function strongestOrigin<T extends CountedAnswer>(entries: readonly T[]) {
  const [first] = grouped(entries, (entry) => entry.origin).sort(
    (a, b) => b.length - a.length || (a[0]?.origin ?? '').localeCompare(b[0]?.origin ?? ''),
  )
  return first ?? []
}

export function answerSummary(entries: readonly CountedAnswer[]) {
  const groups = pairs(entries)
  let mentions = 0,
    cited = 0,
    comparisons = 0,
    change = 0,
    latest = 0,
    citations = 0
  for (const [current, previous] of groups) {
    if (!current) continue
    latest = Math.max(latest, current.observedAt)
    mentions += Number(current.mentioned)
    cited += Number(current.cited)
    citations += current.citations ?? 0
    if (previous && current.observedAt !== previous.observedAt) {
      comparisons++
      change += Number(current.mentioned) - Number(previous.mentioned)
    }
  }
  return { total: groups.length, mentions, cited, citations, comparisons, change, latest }
}
