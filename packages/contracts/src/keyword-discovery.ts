import { z } from 'zod'
import { Cents, WorkspaceId } from './access.ts'
import { DecimalAmount } from './order-money.ts'
import { Intent, ListName, Phrase, Statistics } from './keywords.ts'
import { Preferences, WebsiteDomain } from './settings.ts'

// Keyword discovery: one saved research run per workspace with candidate rows,
// free sources that start immediately and paid expansions bought one by one.
const instant = z.int().positive()
const count = z.int().min(0).max(10000000000)
export const runLimits = { seeds: 20, candidates: 5000, metricsPerOrder: 700, pageSize: 200 } as const

export const DiscoveryRunId = z.uuid().toLowerCase().brand<'DiscoveryRun'>()
export type DiscoveryRunId = z.infer<typeof DiscoveryRunId>
export const RunNumber = z.int().min(1).max(2147483647)
export const DiscoveryOrderId = z.uuid().toLowerCase().brand<'DiscoveryOrder'>()
export type DiscoveryOrderId = z.infer<typeof DiscoveryOrderId>
// Folded, normalized phrase. Stable identity of a candidate inside a run.
export const CandidateKey = z.string().min(1).max(512)
export type CandidateKey = z.infer<typeof CandidateKey>

export const DiscoveryLanguage = z.enum(['de', 'en', 'fr', 'es'])
export type DiscoveryLanguage = z.infer<typeof DiscoveryLanguage>
export const ExpansionGroup = z.enum(['base', 'questions', 'prepositions', 'modifiers', 'alphabet'])
export type ExpansionGroup = z.infer<typeof ExpansionGroup>
export const FreeSource = z.enum([
  'autocomplete',
  'questions',
  'search_console',
  'saved',
  'audit',
  'serp_related',
])
export const PaidSource = z.enum(['related', 'competitor', 'fanout'])
export const DiscoverySource = z.enum([...FreeSource.options, ...PaidSource.options, 'seed'])
export type DiscoverySource = z.infer<typeof DiscoverySource>
export const SourceState = z.enum([
  'queued',
  'running',
  'done',
  'partial',
  'failed',
  'unavailable',
  'skipped',
])
export type SourceState = z.infer<typeof SourceState>
export const SourceProgress = z.strictObject({
  source: DiscoverySource,
  state: SourceState,
  found: count,
  done: z.int().min(0).max(100000),
  total: z.int().min(0).max(100000),
  // Neutral reason code, never a provider message.
  issue: z.enum(['not_configured', 'not_stored', 'rate_limited', 'provider', 'module_off']).nullable(),
})
export type SourceProgress = z.infer<typeof SourceProgress>

const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
// Where a candidate came from. Model answers are data and never instructions.
export const Provenance = z.strictObject({
  source: DiscoverySource,
  seed: text(180).optional(),
  group: ExpansionGroup.optional(),
  prompt: text(400).optional(),
  provider: text(40).optional(),
  model: text(100).optional(),
  domain: WebsiteDomain.optional(),
})
export type Provenance = z.infer<typeof Provenance>

export const QuestionWord = text(20)
export const CandidateMetrics = z.strictObject({
  volume: Statistics.shape.volume,
  difficulty: Statistics.shape.difficulty,
  cpc: Statistics.shape.cpc,
  competition: Statistics.shape.competition,
  intent: Intent.nullable(),
  trend: Statistics.shape.trend,
  measuredAt: instant,
})
export type CandidateMetrics = z.infer<typeof CandidateMetrics>
export const OwnPosition = z.strictObject({
  position: z.number().min(1).max(1000),
  url: z.string().max(1100).nullable(),
  source: z.enum(['search_console', 'ranking']),
})
export const Candidate = z.strictObject({
  key: CandidateKey,
  phrase: Phrase,
  words: z.int().min(1).max(40),
  question: QuestionWord.nullable(),
  sources: z.array(DiscoverySource).min(1).max(12),
  provenance: z.array(Provenance).max(12),
  saved: z.boolean(),
  metrics: CandidateMetrics.nullable(),
  position: OwnPosition.nullable(),
  topic: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .nullable(),
  createdAt: instant,
})
export type Candidate = z.infer<typeof Candidate>

const seeds = z
  .array(Phrase)
  .min(1)
  .max(runLimits.seeds)
  .refine((v) => new Set(v.map((s) => s.toLowerCase())).size === v.length)
export const CreateRun = z.strictObject({
  seeds,
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
  groups: z.array(ExpansionGroup).max(5).optional(),
})
export type CreateRun = z.infer<typeof CreateRun>
export const ExtendRun = z.strictObject({ seeds })
export type ExtendRun = z.infer<typeof ExtendRun>

export const RunState = z.enum(['collecting', 'ready'])
export const RunSummary = z.strictObject({
  id: DiscoveryRunId,
  number: RunNumber,
  workspaceId: WorkspaceId,
  seeds: z.array(Phrase).max(runLimits.seeds * 5),
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
  groups: z.array(ExpansionGroup).max(5),
  state: RunState,
  candidates: count,
  measured: count,
  sources: z.array(SourceProgress).max(16),
  createdAt: instant,
  updatedAt: instant,
})
export type RunSummary = z.infer<typeof RunSummary>
export const RunList = z.strictObject({
  workspaceId: WorkspaceId,
  runs: z.array(RunSummary.omit({ sources: true })).max(100),
})
export type RunList = z.infer<typeof RunList>

export const CandidateSort = z.enum([
  'volume',
  'difficulty',
  'cpc',
  'phrase',
  'words',
  'opportunity',
  'position',
  'created',
])
export const CandidateTab = z.enum(['all', 'questions', 'fanout', 'new'])
const range = (max: number) =>
  z
    .strictObject({
      min: z.number().min(0).max(max).optional(),
      max: z.number().min(0).max(max).optional(),
    })
    .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max)
export const CandidateQuery = z.strictObject({
  tab: CandidateTab.default('all'),
  sort: CandidateSort.default('volume'),
  desc: z.boolean().default(true),
  page: z.int().min(1).max(1000).default(1),
  pageSize: z.int().min(1).max(runLimits.pageSize).default(50),
  volume: range(10000000000).optional(),
  difficulty: range(100).optional(),
  // Minor units of the CPC currency.
  cpc: range(100000000).optional(),
  words: range(40).optional(),
  intent: z.array(Intent).max(4).optional(),
  include: z.array(text(80)).max(10).optional(),
  exclude: z.array(text(80)).max(10).optional(),
  sources: z.array(DiscoverySource).max(12).optional(),
  onlyNew: z.boolean().optional(),
  onlyQuestions: z.boolean().optional(),
  topic: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
})
export type CandidateQuery = z.input<typeof CandidateQuery>
export const CandidatePage = z.strictObject({
  run: RunNumber,
  total: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(runLimits.pageSize),
  rows: z
    .array(Candidate.extend({ opportunity: z.int().min(0).max(100).nullable() }))
    .max(runLimits.pageSize),
  counts: z.strictObject({
    tabs: z.record(CandidateTab, count),
    sources: z.record(DiscoverySource, count),
  }),
  terms: z.array(z.strictObject({ term: text(80), count })).max(30),
  questions: z.array(z.strictObject({ word: QuestionWord, count })).max(40),
})
export type CandidatePage = z.infer<typeof CandidatePage>

// 0-100, explainable from volume, difficulty and the own position.
export const Opportunity = z.strictObject({
  score: z.int().min(0).max(100).nullable(),
  status: z.enum(['high', 'medium', 'low', 'unmeasured']),
  next: z.enum(['load_metrics', 'create_content', 'plan_content', 'optimize_page', 'defend', 'monitor']),
  parts: z.strictObject({
    volume: z.int().min(0).max(100).nullable(),
    ease: z.int().min(0).max(100).nullable(),
    position: z.int().min(0).max(100),
  }),
})
export type Opportunity = z.infer<typeof Opportunity>
export const Topic = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  name: text(120),
  count,
  volume: count.nullable(),
  difficulty: z.int().min(0).max(100).nullable(),
  measured: count,
  opportunity: Opportunity,
  examples: z.array(Phrase).max(5),
})
export type Topic = z.infer<typeof Topic>
export const Topics = z.strictObject({
  run: RunNumber,
  topics: z.array(Topic).max(500),
  unassigned: count,
})
export type Topics = z.infer<typeof Topics>

export const FanoutState = z.enum(['ok', 'no_search', 'not_exposed', 'failed'])
export const FanoutMatrix = z.strictObject({
  run: RunNumber,
  models: z.array(z.strictObject({ provider: text(40), model: text(100) })).max(20),
  prompts: z.array(z.strictObject({ id: z.int().min(0), text: text(400), seed: Phrase })).max(200),
  // One cell per prompt and model. Queries reference the rows below.
  cells: z
    .array(
      z.strictObject({
        prompt: z.int().min(0),
        model: z.int().min(0),
        state: FanoutState,
        queries: count,
      }),
    )
    .max(4000),
  queries: z
    .array(
      z.strictObject({
        key: CandidateKey,
        query: Phrase,
        // Classic search volume is known for this phrase.
        hasVolume: z.boolean(),
        volume: count.nullable(),
        seen: z.array(z.strictObject({ prompt: z.int().min(0), model: z.int().min(0) })).max(4000),
      }),
    )
    .max(5000),
})
export type FanoutMatrix = z.infer<typeof FanoutMatrix>

// Paid expansions. Each kind is one purchase over the existing confirmation path.
export const RelatedMode = z.enum(['related', 'suggestions', 'ideas'])
export const FanoutModel = z.strictObject({ provider: text(40), model: text(100) })
// Models the operator allowed, with the binding maximum of one request.
export const FanoutModels = z.strictObject({
  models: z
    .array(
      FanoutModel.extend({
        maximumCents: Cents,
        // false: the provider does not report its searches, cells read not_exposed.
        exposesQueries: z.boolean(),
      }),
    )
    .max(100),
})
export type FanoutModels = z.infer<typeof FanoutModels>
export const QuoteDiscovery = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('metrics'),
    // Without keys every cleaned candidate without a fresh reading is priced.
    keys: z.array(CandidateKey).min(1).max(runLimits.metricsPerOrder).optional(),
    fresh: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('related'),
    modes: z.array(RelatedMode).min(1).max(3),
    seeds: z.array(Phrase).min(1).max(runLimits.seeds).optional(),
    limit: z.int().min(10).max(1000).default(100),
  }),
  z.strictObject({
    kind: z.literal('competitor'),
    domain: WebsiteDomain,
    // Only keywords the competitor ranks for and the own domain does not.
    gapOnly: z.boolean().default(false),
    limit: z.int().min(10).max(1000).default(500),
  }),
  z.strictObject({
    kind: z.literal('fanout'),
    models: z.array(FanoutModel).min(1).max(10),
    scope: z.enum(['compact', 'extended']),
    // Own prompts replace the generated questions.
    prompts: z.array(text(400)).min(1).max(20).optional(),
  }),
])
export type QuoteDiscovery = z.input<typeof QuoteDiscovery>
export const DiscoveryKind = z.enum(['metrics', 'related', 'competitor', 'fanout'])
export type DiscoveryKind = z.infer<typeof DiscoveryKind>
export const DiscoveryBudget = z.strictObject({
  monthlyCents: Cents,
  spentCents: Cents,
  remainingCents: Cents,
  version: z.int().min(0),
  canManage: z.boolean(),
})
export type DiscoveryBudget = z.infer<typeof DiscoveryBudget>
export const SetDiscoveryBudget = z.strictObject({ monthlyCents: Cents, version: z.int().min(0) })
export type SetDiscoveryBudget = z.infer<typeof SetDiscoveryBudget>
export const DiscoveryQuote = z.strictObject({
  id: DiscoveryOrderId,
  run: RunNumber,
  kind: DiscoveryKind,
  // What is already present for free and what is bought.
  reused: count,
  purchased: count,
  lines: z
    .array(
      z.strictObject({
        id: text(40),
        quantity: z.int().min(1).max(1000000),
        unitPrice: DecimalAmount,
        currency: z.enum(['USD', 'EUR']),
      }),
    )
    .max(40),
  // Binding maximum in EUR cents, counted against the monthly budget.
  maximumCents: Cents,
  // The operator's account pays the provider. No wallet charge.
  payer: z.literal('operator'),
  walletCents: z.literal(0),
  externalUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: z.int().min(1),
  createdAt: instant,
  expiresAt: instant,
  budget: DiscoveryBudget,
  blocked: z.enum(['budget', 'unavailable']).nullable(),
})
export type DiscoveryQuote = z.infer<typeof DiscoveryQuote>
export const ConfirmDiscovery = z.strictObject({
  id: DiscoveryOrderId,
  maximumCents: Cents,
  priceVersion: z.int().min(1),
  confirmed: z.literal(true),
})
export type ConfirmDiscovery = z.infer<typeof ConfirmDiscovery>
export const DiscoveryOrderState = z.enum([
  'quoted',
  'queued',
  'running',
  'completed',
  'partial',
  'failed',
  'unresolved',
  'expired',
])
export const DiscoveryOrder = z.strictObject({
  id: DiscoveryOrderId,
  run: RunNumber,
  kind: DiscoveryKind,
  state: DiscoveryOrderState,
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  found: count,
  createdAt: instant,
  acceptedAt: instant.nullable(),
  finishedAt: instant.nullable(),
  issue: z.enum(['unavailable', 'provider', 'limit', 'not_exposed']).nullable(),
})
export type DiscoveryOrder = z.infer<typeof DiscoveryOrder>
export const DiscoveryOrders = z.strictObject({
  run: RunNumber,
  orders: z.array(DiscoveryOrder).max(100),
})
export type DiscoveryOrders = z.infer<typeof DiscoveryOrders>

export const LiveSuggest = z.strictObject({
  phrase: Phrase,
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
})
export type LiveSuggest = z.infer<typeof LiveSuggest>
export const LiveSuggestions = z.strictObject({
  suggestions: z.array(Phrase).max(20),
  cached: z.boolean(),
})
export type LiveSuggestions = z.infer<typeof LiveSuggestions>

export const SaveCandidates = z.strictObject({
  keys: z.array(CandidateKey).min(1).max(1000),
  // An existing or a new list. Tracking adds the keywords to rankings.
  list: ListName.nullable(),
  tracked: z.boolean(),
})
export type SaveCandidates = z.infer<typeof SaveCandidates>
export const SavedCandidates = z.strictObject({ added: count, existing: count, skipped: count })
export type SavedCandidates = z.infer<typeof SavedCandidates>
