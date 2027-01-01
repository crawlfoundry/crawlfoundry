import { questionMeasures } from './keywords.ts'
import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { Cents, WorkspaceId } from './access.ts'
import { PurchaseLimit, DecimalAmount } from './order-money.ts'
import {
  Intent,
  KeywordLocal,
  KeywordTotals,
  ListName,
  MetricDetails,
  Phrase,
  Statistics,
} from './keywords.ts'
import { Description, KeywordNote, NewPhrase, normalize, label as text } from './keyword-filters.ts'
import { PlaceCode } from './market-places.ts'
import { Exclusion, Preferences, WebsiteDomain } from './settings.ts'
import { MarketDomain } from './market-domain.ts'
import { modelPriceFamily, reasonEnum } from './reason-enum.ts'
import { DataSupplier, SupplierFailure } from './data-suppliers.ts'

const umlauts: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', œ: 'oe' }
// Identity of a candidate: normalized, umlauts and accents folded.
function literal(text: string) {
  return normalize(text)
    .replace(/[äöüßæœ]/gu, (c) => umlauts[c] ?? c)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
}

export function fold(text: string) {
  return literal(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// Only the outside edges are word boundaries. Keep punctuation inside the literal.
export function excludes(terms: string[]) {
  const words = terms.map((term) => literal(term).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{N}])`, 'u')
  return (phrase: string) => pattern.test(literal(phrase))
}

export const metricAge = 30 * 86400000
export const researchDevice = 'desktop'

// Keyword discovery: one saved research run per workspace with candidate rows,
// free sources that start immediately and paid expansions bought one by one.
const instant = z.int().positive()
const count = z.int().min(0).max(10000000000)
// kept: a workspace keeps its newest 100 runs, pinned ones and open work in any case
// (discovery_shelf.sql), so pinned stays below kept.
// expansion: keywords one purchase of related keywords expands. selection: keywords
// a request may name. saved: candidates one request saves. prompts: questions one AI purchase asks each model.
export const runLimits = {
  seeds: 20,
  expansion: 100,
  selection: 500,
  saved: 1000,
  prompts: 60,
  candidates: 5000,
  metricsPerOrder: 700,
  pageSize: 200,
  kept: 100,
  pinned: 50,
  // Topics of its own a research can have.
  topics: 200,
} as const

export const DiscoveryRunId = z.uuid().toLowerCase().brand<'DiscoveryRun'>()
export type DiscoveryRunId = z.infer<typeof DiscoveryRunId>
export const RunNumber = z.int().min(1).max(2147483647)
export const TopicId = z.string().regex(/^[0-9a-f]{16}$/)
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
// fanout: searches an AI model ran. fanout_stated: searches a model only named.
export const PaidSource = z.enum(['related', 'competitor', 'fanout', 'fanout_stated', 'ai_answers'])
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
// Reasons of a source in a run with their family (docs/adr/0013-errors.md).
// busy was provider before paid_cancel.sql.
export const sourceIssueFamily = {
  not_configured: 'operator',
  not_stored: 'user',
  rate_limited: 'transient',
  busy: 'transient',
  module_off: 'user',
} as const
export const SourceIssue = reasonEnum(sourceIssueFamily)
export type SourceIssue = z.infer<typeof SourceIssue>
export const SourceProgress = z.strictObject({
  source: DiscoverySource,
  state: SourceState,
  found: count,
  omitted: count.optional(),
  done: z.int().min(0).max(100000),
  total: z.int().min(0).max(100000),
  // Neutral reason code, never a provider message.
  issue: SourceIssue.nullable(),
})
export type SourceProgress = z.infer<typeof SourceProgress>

const PageAddress = z.string().min(1).max(1100)
// Where a candidate came from. Model answers are data and never instructions.
// seed: the seed or the selected candidate it was expanded from ("related to X").
// Competitors may name the organic position and public page of this term.
// order: the purchase that delivered it. Search Console rows carry their
// clicks, impressions, average position and ranking page at collection time.
export const Provenance = z.strictObject({
  source: DiscoverySource,
  seed: text(180).optional(),
  group: ExpansionGroup.optional(),
  prompt: text(400).optional(),
  provider: text(40).optional(),
  model: text(100).optional(),
  domain: WebsiteDomain.optional(),
  order: DiscoveryOrderId.optional(),
  clicks: count.optional(),
  impressions: count.optional(),
  position: z.number().min(1).max(1000).optional(),
  page: PageAddress.optional(),
  // Only named when it is the second one.
  supplier: DataSupplier.optional(),
})
export type Provenance = z.infer<typeof Provenance>

export const QuestionWord = text(20)
export const CandidateMetrics = z.strictObject({
  volume: Statistics.shape.volume,
  difficulty: Statistics.shape.difficulty,
  cpc: Statistics.shape.cpc,
  competition: Statistics.shape.competition,
  intent: Intent.nullable(),
  ...MetricDetails,
  trend: Statistics.shape.trend,
  measuredAt: instant,
  fetchedAt: instant.optional(),
  // Only named when it is the second one. Its figures never mix with those of the first.
  supplier: DataSupplier.optional(),
})
export type CandidateMetrics = z.infer<typeof CandidateMetrics>
export const OwnPosition = z.strictObject({
  position: z.number().min(1).max(1000),
  url: z.string().max(1100).nullable(),
  source: z.enum(['search_console', 'ranking']),
})
export const Candidate = z.strictObject({
  ...questionMeasures,
  key: CandidateKey,
  phrase: Phrase,
  words: z.int().min(1).max(40),
  question: QuestionWord.nullable(),
  sources: z.array(DiscoverySource).min(1).max(13),
  sharedSearch: z.strictObject({ models: z.int().min(2), prompt: text(400) }).optional(),
  origins: z
    .array(z.strictObject({ supplier: DataSupplier, at: instant }))
    .max(2)
    .optional(),
  provenance: z.array(Provenance).max(12),
  saved: z.boolean(),
  hidden: z.literal(true).optional(),
  metrics: CandidateMetrics.nullable(),
  position: OwnPosition.nullable(),
  topic: TopicId.nullable(),
  // Search volume of the chosen town. Absent without one.
  local: KeywordLocal.optional(),
  createdAt: instant,
})
export type Candidate = z.infer<typeof Candidate>

const seeds = z
  .array(NewPhrase)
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
// trash: the entry that holds the run.
export const DeletedRun = z.strictObject({ deleted: z.literal(true), trash: z.uuid() })
export type DeletedRun = z.infer<typeof DeletedRun>
export type ExtendRun = z.infer<typeof ExtendRun>

export const RunName = text(80)
// A field left out stays as it is. name null: the seeds name the run again.
export const UpdateRun = z
  .strictObject({
    name: RunName.refine(visibleText, visibleIssue).nullable().optional(),
    pinned: z.boolean().optional(),
    note: KeywordNote.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined))
export type UpdateRun = z.infer<typeof UpdateRun>

export const RunState = z.enum(['collecting', 'ready'])
export const Rejections = z
  .strictObject({
    empty: count,
    numeric: count,
    url: count,
    length: count,
    words: count,
    secret: count,
    run: count,
    unrelated: count,
    not_question: count,
  })
  .partial()
export type Rejections = z.infer<typeof Rejections>
export const RunSummary = z.strictObject({
  id: DiscoveryRunId,
  number: RunNumber,
  name: RunName.nullable(),
  pinned: z.boolean(),
  note: KeywordNote.nullable(),
  workspaceId: WorkspaceId,
  seeds: z.array(Phrase).max(runLimits.expansion),
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
  groups: z.array(ExpansionGroup).max(5),
  state: RunState,
  candidates: count,
  // Left out of every count and list until somebody shows them again.
  hidden: count,
  // Candidates looked up for metrics, also those the provider has no data for.
  measured: count,
  // Candidates with a known search volume. At most measured.
  withVolume: count,
  rejected: Rejections.optional(),
  sources: z.array(SourceProgress).max(16),
  createdAt: instant,
  updatedAt: instant,
})
export type RunSummary = z.infer<typeof RunSummary>
// One run in the list: no source progress, but what it cost and brought.
// spentCents: charged amount of its purchases (EUR cents, held amounts not
// included). purchases: kinds of accepted purchases. sources: candidates per
// source with at least one, most first.
export const RunListItem = RunSummary.omit({ sources: true }).extend({
  spentCents: Cents,
  purchases: z.array(z.enum(['metrics', 'related', 'competitor', 'fanout'])).max(4),
  sources: z.array(z.strictObject({ source: DiscoverySource, found: count })).max(16),
})
export type RunListItem = z.infer<typeof RunListItem>
export const RunListQuery = z.strictObject({
  page: z.int().min(1).max(1000).default(1),
  pageSize: z.int().min(1).max(100).default(20),
  // Part of the name or of a seed.
  text: text(180).optional(),
})
export type RunListQuery = z.input<typeof RunListQuery>
export const RunList = z.strictObject({
  workspaceId: WorkspaceId,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  total: count,
  runs: z.array(RunListItem).max(100),
})
export type RunList = z.infer<typeof RunList>

export const CandidateSort = z.enum([
  'volume',
  'trend',
  'difficulty',
  'cpc',
  'phrase',
  'words',
  'opportunity',
  'position',
  // Clicks in the Search Console at collection time.
  'clicks',
  'created',
  // Only with a town.
  'local',
  'localCpc',
])
export type CandidateSort = z.infer<typeof CandidateSort>
// Quick filters of the one table. fanout: searches an AI model ran or named.
// easy: difficulty below 30. volume: at least 100 searches a month.
// chances: the website already ranks on place 4 to 20.
export const CandidateTab = z.enum(['all', 'questions', 'fanout', 'new', 'easy', 'volume', 'chances'])
const range = (max: number, min = 0) =>
  z
    .strictObject({
      min: z.number().min(min).max(max).optional(),
      max: z.number().min(min).max(max).optional(),
    })
    .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max)
export const QuestionGroup = z.enum(['demand', 'unknown', 'low', 'unrelated'])
export const QuestionGroups = z.record(QuestionGroup, count)
const CandidateFields = z.strictObject({
  multipleModels: z.literal(true).optional(),
  groupedQuestions: z.literal(true).optional(),
  // Only these groups. The answer still counts every group.
  questionGroups: z.array(QuestionGroup).min(1).max(4).optional(),
  tab: CandidateTab.default('all'),
  sort: CandidateSort.default('volume'),
  desc: z.boolean().default(true),
  page: z.int().min(1).max(1000).default(1),
  pageSize: z.int().min(1).max(runLimits.pageSize).default(50),
  volume: range(10000000000).optional(),
  trend: range(Number.MAX_SAFE_INTEGER, -100).optional(),
  difficulty: range(100).optional(),
  // Minor units of the CPC currency.
  cpc: range(100000000).optional(),
  words: range(40).optional(),
  intent: z.array(Intent).max(4).optional(),
  include: z.array(text(80)).max(10).optional(),
  exclude: z.array(Exclusion).max(100).optional(),
  sources: z.array(DiscoverySource).max(13).optional(),
  // Only candidates a purchase delivered ("what this purchase added").
  order: DiscoveryOrderId.optional(),
  onlyNew: z.boolean().optional(),
  // Only the hidden ones instead of the others.
  hidden: z.boolean().optional(),
  onlyQuestions: z.boolean().optional(),
  // Question words such as "wie". A row matches one of them.
  questions: z.array(QuestionWord).min(1).max(20).optional(),
  topic: TopicId.optional(),
  // Several topics. A row matches one of them, null those without a topic.
  topics: z.array(TopicId.nullable()).min(1).max(20).optional(),
  // The phrase begins with this text, or is exactly this text.
  starts: text(180).optional(),
  exact: text(180).optional(),
  // Rows a person unticked after choosing every match.
  except: z.array(CandidateKey).min(1).max(runLimits.saved).optional(),
  // A town of the run's country. onlyOpen: rows without a stored answer for it.
  place: PlaceCode.optional(),
  onlyOpen: z.boolean().optional(),
})
export const CandidateQuery = CandidateFields.refine(
  (q) => q.place !== undefined || (!q.onlyOpen && q.sort !== 'local' && q.sort !== 'localCpc'),
).refine((q) => !q.questionGroups || q.groupedQuestions)
export type CandidateQuery = z.input<typeof CandidateQuery>
// Only what decides which candidates match, without order and page.
export const CandidateFilter = CandidateFields.omit({
  questionGroups: true,
  sort: true,
  desc: true,
  page: true,
  pageSize: true,
}).refine((q) => q.place !== undefined || !q.onlyOpen)
export type CandidateFilter = z.infer<typeof CandidateFilter>

// Detail of one candidate: its own position history from stored rankings at
// no extra cost, and the candidates it relates to by origin or topic.
export const CandidateDetailQuery = z.strictObject({ key: CandidateKey })
export type CandidateDetailQuery = z.infer<typeof CandidateDetailQuery>
const Related = z.strictObject({
  key: CandidateKey,
  phrase: Phrase,
  question: QuestionWord.nullable(),
  volume: Statistics.shape.volume,
  opportunity: z.int().min(0).max(100).nullable(),
  // seed: found by expanding this candidate. topic: in the same topic.
  // origin: this candidate was found by expanding it.
  via: z.enum(['seed', 'origin', 'topic']),
})
export const CandidateDetail = z.strictObject({
  run: z.int().min(1),
  candidate: Candidate.extend({ opportunity: z.int().min(0).max(100).nullable() }),
  // Oldest first. Stored rankings of the saved keyword in this market, else
  // the current Search Console position alone. Empty without either.
  history: z
    .array(
      z.strictObject({
        at: instant,
        position: z.number().min(1).max(1000),
        source: z.enum(['ranking', 'search_console']),
      }),
    )
    .max(30),
  related: z.array(Related).max(12),
  questions: z.array(Related).max(12),
})
export type CandidateDetail = z.infer<typeof CandidateDetail>
const PageRow = Candidate.extend({ opportunity: z.int().min(0).max(100).nullable() })
export const CandidatePage = z.strictObject({
  run: RunNumber,
  total: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(runLimits.pageSize),
  rows: z
    .array(
      PageRow.extend({
        group: QuestionGroup.optional(),
        variants: z.array(PageRow).max(runLimits.candidates).optional(),
      }),
    )
    .max(runLimits.pageSize),
  groups: QuestionGroups.optional(),
  counts: z.strictObject({
    excluded: count,
    tabs: z.record(CandidateTab, count),
    sources: z.record(DiscoverySource, count),
    intents: z.record(Intent, count),
    // Candidates per purchase that delivered them, newest purchase first.
    orders: z
      .array(
        z.strictObject({
          id: DiscoveryOrderId,
          kind: z.enum(['related', 'competitor', 'fanout']),
          count,
        }),
      )
      .max(100),
  }),
  terms: z.array(z.strictObject({ term: text(80), count })).max(30),
  questions: z.array(z.strictObject({ word: QuestionWord, count })).max(40),
  // The chosen town for all matches: rows without an answer and the oldest value.
  local: KeywordTotals.pick({ place: true, retired: true, since: true })
    .extend({ open: count })
    .optional(),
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
  id: TopicId,
  name: text(120),
  count,
  volume: count.nullable(),
  difficulty: z.int().min(0).max(100).nullable(),
  measured: count,
  opportunity: Opportunity,
  examples: z.array(Phrase).max(5),
  // Made by a person or a program. The others are computed.
  own: z.literal(true).optional(),
})
export type Topic = z.infer<typeof Topic>
export const OwnTopic = Topic.pick({ id: true, name: true })
export const Topics = z.strictObject({
  run: RunNumber,
  topics: z.array(Topic).max(500),
  unassigned: count,
})
export type Topics = z.infer<typeof Topics>

// ok: observed searches. stated: the model named searches without running them.
export const FanoutState = z.enum(['ok', 'stated', 'no_search', 'not_exposed', 'failed'])
export const QueryOrigin = z.enum(['observed', 'stated'])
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
  // One row per phrase and origin. A phrase both observed and stated has two rows.
  queries: z
    .array(
      z.strictObject({
        key: CandidateKey,
        origin: QueryOrigin,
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
export const RelatedMode = z.enum(['related', 'suggestions', 'ideas', 'questions'])
export const FanoutModel = z.strictObject({ provider: text(40), model: text(100) })
// The models discovery asks, with the binding maximum of one request:
// exactly one standard model per maker (ChatGPT, Gemini), fixed by the
// installation. There is no model choice.
export const FanoutModels = z.strictObject({
  unavailable: z.enum(['connect', 'cloud', 'account']).optional(),
  models: z
    .array(
      FanoutModel.extend({
        label: text(40),
        maximumCents: Cents,
        // false: the provider does not report its searches.
        exposesQueries: z.boolean(),
        // observed: searches as run. stated: searches the model names, nothing
        // observed. observed_or_stated: tried as observed, stated when hidden.
        // none: no query text at all.
        queryOrigin: z.enum(['observed', 'stated', 'observed_or_stated', 'none']),
      }),
    )
    .max(100),
})
export type FanoutModels = z.infer<typeof FanoutModels>
export const QuoteDiscovery = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('metrics'),
    // Chosen keys or every filtered result. Without either, the entire run.
    keys: z.array(CandidateKey).min(1).max(runLimits.metricsPerOrder).optional(),
    filter: CandidateQuery.optional(),
    fresh: z.boolean().default(false),
  }),
  z
    .strictObject({
      kind: z.literal('related'),
      supplier: DataSupplier.optional(),
      // A lower ceiling for a shared selection does not request a fresh delivery.
      rowCap: z.int().min(10).max(100).optional(),
      modes: z
        .array(RelatedMode)
        .min(1)
        .max(3)
        .refine((modes) => !modes.includes('questions') || modes.length === 1),
      // Seeds of the run, selected candidates (keys) or every filtered result.
      // Only one of them. Without any, every seed of the run. A purchase expands
      // the first runLimits.expansion keywords that are not expanded yet and
      // names the others in omitted.
      seeds: z.array(Phrase).min(1).max(runLimits.expansion).optional(),
      keys: z.array(CandidateKey).min(1).max(runLimits.selection).optional(),
      filter: CandidateQuery.optional(),
      // Rows per request. Without a value up to 100, fewer when the run could not
      // hold more.
      limit: z.int().min(10).max(1000).optional(),
    })
    .refine((value) => !value.modes.includes('questions') || (value.limit ?? 100) <= 100),
  z.strictObject({
    kind: z.literal('competitor'),
    domain: MarketDomain,
    // Only keywords the competitor ranks for and the own domain does not.
    gapOnly: z.boolean().default(false),
    // Without a value up to 500 rows, at most what the operator allows.
    limit: z.int().min(10).max(1000).optional(),
  }),
  z.strictObject({
    kind: z.literal('fanout'),
    // Only the standard models of GET /fanout-models. There is no other choice.
    models: z.array(FanoutModel).min(1).max(10),
    scope: z.enum(['compact', 'extended']),
    // Own prompts replace the generated questions. keys: questions are
    // generated for these selected candidates instead of the seeds, one each
    // (compact) or three (extended), at most runLimits.prompts in all.
    prompts: z.array(text(400)).min(1).max(20).optional(),
    keys: z.array(CandidateKey).min(1).max(runLimits.selection).optional(),
  }),
])
export type QuoteDiscovery = z.input<typeof QuoteDiscovery>
// The highest price of a competitor order before a domain is chosen. Nothing
// is reserved and no offer is created. A stored domain analysis can make the
// real offer free.
export const PriceDiscovery = z.strictObject({
  kind: z.literal('competitor'),
  gapOnly: z.boolean().default(false),
  limit: z.int().min(10).max(1000).optional(),
})
export type PriceDiscovery = z.input<typeof PriceDiscovery>
export const DiscoveryKind = z.enum(['metrics', 'related', 'competitor', 'fanout'])
export type DiscoveryKind = z.infer<typeof DiscoveryKind>
// Registered money limits (billing.budget) that apply to the person in this
// workspace, with their use in the current window. The operator manages them.
// remainingCents is the tightest rest, null when no money limit applies.
// canRaise: the person may change this limit (organization owners for the
// daily limit, owners and admins for the monthly one). resetsAt: start of the
// next window, null for lifetime limits.
export const DiscoveryLimit = z.strictObject({
  scope: z.enum(['installation', 'person', 'organization', 'customer', 'workspace', 'host', 'member']),
  period: z.enum(['daily', 'monthly', 'lifetime']),
  maximumCents: count,
  usedCents: count,
  canRaise: z.boolean(),
  resetsAt: instant.nullable(),
})
export type DiscoveryLimit = z.infer<typeof DiscoveryLimit>
export const DiscoveryBudget = z.strictObject({
  remainingCents: Cents.nullable(),
  limits: z.array(DiscoveryLimit).max(24),
})
export type DiscoveryBudget = z.infer<typeof DiscoveryBudget>
export const discoveryPreviewHeader = 'X-Crawl-Discovery-Preview'
export const DiscoveryPreviewId = z.string().regex(/^[a-f0-9]{64}$/)
export const DiscoveryQuote = z.strictObject({
  id: DiscoveryOrderId,
  previewId: DiscoveryPreviewId.optional(),
  run: RunNumber,
  kind: DiscoveryKind,
  // What is already present for free and what is bought.
  reused: count,
  purchased: count,
  metrics: z.strictObject({ missing: count, outdated: count, current: count }).optional(),
  // Keywords the purchase expands (related and fanout), in order. Empty for
  // metrics and competitor purchases.
  subjects: z.array(Phrase).max(runLimits.expansion),
  // Maximum for a valid empty result, for all chargeable requests together.
  emptyCents: Cents.optional(),
  // Selected keywords this purchase leaves out, with the first of them by name.
  // purchase: one purchase takes no more. run: the research could not store more.
  omitted: z
    .strictObject({
      count: z.int().min(1).max(runLimits.candidates),
      phrases: z.array(text(180)).max(runLimits.selection),
      reason: z.enum(['purchase', 'run', 'length']),
      // If both limits apply, the remaining omissions are the purchase limit.
      lengthCount: count.optional(),
    })
    .nullable()
    .optional(),
  // What this purchase usually costs, in EUR cents. Only maximumCents is binding.
  estimatedCents: Cents.nullable().optional(),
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
  // Binding maximum in EUR cents, counted against the registered limits.
  maximumCents: Cents,
  // operator: the installation's own account pays the provider, no wallet charge.
  // wallet: the balance pays at most walletCents and our purchase price stays out.
  payer: z.enum(['operator', 'wallet', 'connect']),
  connect: z.strictObject({ payer: z.string(), availableCents: Cents }).optional(),
  walletCents: Cents,
  externalUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: z.int().min(1),
  // Who delivers it, named when it is the second supplier.
  supplier: DataSupplier.optional(),
  createdAt: instant,
  expiresAt: instant,
  budget: DiscoveryBudget,
  // unavailable: the operator has not enabled this purchase.
  // balance: the balance does not cover the maximum.
  blocked: z.enum(['budget', 'balance', 'unavailable', 'pending']).nullable(),
  // The limit with the smallest rest that the maximum exceeds, else null.
  limit: PurchaseLimit.nullable().optional(),
  blocking: DiscoveryLimit.nullable(),
})
export type DiscoveryQuote = z.infer<typeof DiscoveryQuote>
// A read-only price has no order ID. Only a fresh quote can be confirmed.
export const DiscoveryPreview = DiscoveryQuote.omit({ id: true })
  .required({ previewId: true })
  .extend({
    inProgress: count.optional(),
    availableRows: count.optional(),
    comparison: z
      .strictObject({
        primary: DataSupplier,
        seeds: z.array(Phrase).max(runLimits.expansion).optional(),
        keys: z.array(CandidateKey).max(runLimits.expansion).optional(),
        rowCap: z.int().min(10).max(100).nullable(),
        skipped: count,
      })
      .optional(),
  })
export type DiscoveryPreview = z.infer<typeof DiscoveryPreview>
export const DiscoveryPrice = z.strictObject({
  kind: z.literal('competitor'),
  maximumCents: Cents,
  lines: DiscoveryQuote.shape.lines,
  externalUsd: DecimalAmount.nullable(),
  eurPerUsd: DecimalAmount.nullable(),
  priceVersion: z.int().min(1),
  budget: DiscoveryBudget,
  blocked: DiscoveryQuote.shape.blocked,
  limit: PurchaseLimit.nullable().optional(),
  blocking: DiscoveryLimit.nullable(),
})
export type DiscoveryPrice = z.infer<typeof DiscoveryPrice>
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
  // A person stopped it (paid_cancel.sql). Answered requests are charged.
  'cancelled',
])
// Reasons of an order with their family. busy was provider before paid_cancel.sql.
export const discoveryIssueFamily = {
  ...modelPriceFamily,
  unavailable: 'user',
  busy: 'transient',
  limit: 'user',
  not_exposed: 'user',
} as const
export const DiscoveryIssue = reasonEnum(discoveryIssueFamily)
export type DiscoveryIssue = z.infer<typeof DiscoveryIssue>
export const DiscoveryOrder = z.strictObject({
  id: DiscoveryOrderId,
  run: RunNumber,
  kind: DiscoveryKind,
  state: DiscoveryOrderState,
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  // Unresolved: the maximum of requests without receipt, held until heldUntil.
  heldCents: Cents,
  heldUntil: instant.nullable(),
  found: count,
  createdAt: instant,
  acceptedAt: instant.nullable(),
  finishedAt: instant.nullable(),
  issue: DiscoveryIssue.nullable(),
  // True while the task runs and this person may stop it. Answered requests stay charged.
  googleQuestions: z.literal(true).optional(),
  broaderSeed: Phrase.optional(),
  canCancel: z.boolean().optional(),
  // Requests with stored results and all requests of the order.
  progress: z.strictObject({ done: count, total: count }).optional(),
  // For a purchase from the second supplier, and for the operator whose own account refused one.
  supplier: DataSupplier.optional(),
  reason: SupplierFailure.optional(),
})
export type DiscoveryOrder = z.infer<typeof DiscoveryOrder>
export const DiscoveryOrders = z.strictObject({
  run: RunNumber,
  orders: z.array(DiscoveryOrder).max(100),
})
export type DiscoveryOrders = z.infer<typeof DiscoveryOrders>
// Receipt of one order. The area names the kind of data, never the supplier.
export const DiscoveryReceipt = z.strictObject({
  id: DiscoveryOrderId,
  run: RunNumber,
  kind: DiscoveryKind,
  area: z.enum(['keyword_data', 'ai_answers']),
  state: DiscoveryOrderState,
  createdAt: instant,
  acceptedAt: instant.nullable(),
  finishedAt: instant.nullable(),
  // Quoted items. Orders quoted before 17 Dec 2026 have none.
  items: z.array(z.strictObject({ id: text(40), quantity: z.int().min(1).max(1000000) })).max(40),
  found: count,
  currency: z.literal('EUR'),
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  heldCents: Cents,
})
export type DiscoveryReceipt = z.infer<typeof DiscoveryReceipt>

// Suggestions while typing: the client waits for a pause and three characters.
// The server asks Google itself, with phrase, language and market only.
export const liveMinimum = 3
export const LiveSuggest = z.strictObject({
  phrase: Phrase.refine((v) => [...v.trim()].length >= liveMinimum),
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
})
export type LiveSuggest = z.infer<typeof LiveSuggest>
export const LiveSuggestions = z.strictObject({
  suggestions: z.array(Phrase).max(20),
  cached: z.boolean(),
})
export type LiveSuggestions = z.infer<typeof LiveSuggestions>

// Selected candidates, or every match of a filter. A saved keyword keeps its
// topic, target page, status and priority.
export const SaveCandidates = z
  .strictObject({
    keys: z.array(CandidateKey).min(1).max(runLimits.saved).optional(),
    filter: CandidateQuery.optional(),
    // An existing or a new list. Tracking adds the keywords to rankings.
    list: ListName.nullable(),
    tracked: z.boolean(),
  })
  .refine((v) => (v.keys === undefined) !== (v.filter === undefined))
export type SaveCandidates = z.input<typeof SaveCandidates>
export const SavedCandidates = z.strictObject({
  // New keywords and saved ones that got the list or the tracking.
  added: count,
  existing: count,
  skipped: count,
  // Saved keywords support German and English. French and Spanish runs skip
  // every key and offer the CSV export instead. limit_reached: a skipped keyword
  // already has the most lists or readings a keyword can hold.
  reason: z.enum(['language_unsupported', 'limit_reached']).nullable(),
  // Purchased discovery metrics copied into the keywords' readings.
  measured: count,
})
export type SavedCandidates = z.infer<typeof SavedCandidates>

// Hides found keywords or gives them a topic of its own, which is made if it is new.
// Null: the computed topic again.
const chosen = {
  keys: z.array(CandidateKey).min(1).max(runLimits.saved).optional(),
  filter: CandidateFilter.optional(),
}
export const EditCandidates = z
  .strictObject({
    ...chosen,
    hidden: z.boolean().optional(),
    topic: Description.refine(visibleText, visibleIssue).nullable().optional(),
  })
  .refine((v) => (v.keys === undefined) !== (v.filter === undefined))
  .refine((v) => v.hidden !== undefined || v.topic !== undefined)
export type EditCandidates = z.input<typeof EditCandidates>
export const EditedCandidates = z.strictObject({ changed: count, topic: OwnTopic.nullable() })
// Without keywords the topic starts empty.
export const AddTopic = z
  .strictObject({ name: Description.refine(visibleText, visibleIssue), ...chosen })
  .refine((v) => v.keys === undefined || v.filter === undefined)
export type AddTopic = z.input<typeof AddTopic>

// Free starting points from Search Console without a seed: the queries with
// the most clicks and the queries on positions 8 to 20 (close to page one).
export const StartQuery = z.strictObject({
  phrase: Phrase,
  clicks: count,
  impressions: count,
  position: z.number().min(1).max(1000).nullable(),
  page: PageAddress.nullable(),
})
export type StartQuery = z.infer<typeof StartQuery>
export const StartMarket = z.strictObject({
  market: Preferences.shape.market,
  language: DiscoveryLanguage,
})
export type StartMarket = z.infer<typeof StartMarket>
export const SearchConsoleStarts = z.strictObject({
  // none: no Search Console data for this website (not connected, not loaded or no access).
  source: z.enum(['search_console', 'none']),
  fetchedAt: instant.nullable(),
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).nullable(),
  queries: count,
  top: z.array(StartQuery).max(25),
  near: z.array(StartQuery).max(25),
  untracked: z.array(StartQuery).max(25).optional(),
})
export type SearchConsoleStarts = z.infer<typeof SearchConsoleStarts>

// Known competitors of the website, free of charge. origins: brain (named in
// the Brain), ranking (fixed ranking competitor), results (found in stored
// ranking result lists), analysis (a stored domain analysis). keywords: saved
// keywords the domain appears for in the newest stored result lists, shared:
// of those, the ones the own website ranks for too.
export const CompetitorSuggestion = z.strictObject({
  domain: WebsiteDomain,
  label: text(80).nullable(),
  origins: z
    .array(z.enum(['brain', 'ranking', 'results', 'analysis']))
    .min(1)
    .max(4),
  keywords: count,
  shared: count,
  best: z.int().min(1).max(1000).nullable(),
  analyzedAt: z.iso.date().nullable(),
})
export type CompetitorSuggestion = z.infer<typeof CompetitorSuggestion>
export const CompetitorSuggestions = z.strictObject({
  domain: WebsiteDomain,
  competitors: z.array(CompetitorSuggestion).max(50),
})
export type CompetitorSuggestions = z.infer<typeof CompetitorSuggestions>
