import { questionMeasures } from './keywords.ts'
import { z } from 'zod'
import { answer, count, instant, pageOf, Paging, sortBy } from './keyword-answer.ts'
import {
  type Candidate,
  CandidateFilter,
  QuestionGroup,
  QuestionGroups,
  CandidateKey,
  CandidateSort,
  CandidateTab,
  type CandidateDetail,
  DiscoveryLanguage,
  DiscoverySource,
  type FanoutMatrix,
  Opportunity,
  OwnPosition,
  QueryOrigin,
  QuestionWord,
  runLimits,
  RunNumber,
  type SearchConsoleStarts,
  StartQuery,
  type Topic,
} from './keyword-discovery.ts'
import { NewPhrase } from './keyword-filters.ts'
import {
  Intent,
  KeywordLocal,
  Market,
  MetricDetails,
  metricDetails,
  normalize,
  Phrase,
  Statistics,
} from './keywords.ts'
import type { Preferences } from './settings.ts'

// Keyword research for the page and for programs: the calculations both share, and
// the short answers of the services in core (research.ts).

type MarketCode = Preferences['market']
// One language per market, English where nothing else is offered.
const marketLanguage: Partial<Record<MarketCode, DiscoveryLanguage>> = {
  DE: 'de',
  AT: 'de',
  CH: 'de',
  FR: 'fr',
  BE: 'fr',
  ES: 'es',
}
export function regionOptions(markets: readonly MarketCode[]) {
  return markets.flatMap((market) => {
    const own = marketLanguage[market] ?? 'en'
    const languages: DiscoveryLanguage[] = own === 'en' ? ['en'] : [own, 'en']
    return languages.map((language) => ({ market, language }))
  })
}

// Seeds typed as one text, separated by commas, semicolons or lines.
export function readSeeds(text: string) {
  const seen = new Set<string>()
  return text
    .split(/[,\n;]/)
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter((part) => {
      const key = part.toLowerCase()
      if (!part || part.length > 180 || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

// The AI models that ran or named a phrase, from its origins. observed wins.
export const AiModel = z.strictObject({ model: z.string().max(100), origin: QueryOrigin })
export type AiModel = z.infer<typeof AiModel>
const modelName = (model: string) => model.split('/').at(-1) ?? model
export function aiModels(provenance: Candidate['provenance']): AiModel[] {
  const models = new Map<string, AiModel>()
  for (const item of provenance) {
    if (!item.model || (item.source !== 'fanout' && item.source !== 'fanout_stated')) continue
    const model = modelName(item.model)
    const origin = item.source === 'fanout' ? 'observed' : 'stated'
    if (models.get(model)?.origin !== 'observed') models.set(model, { model, origin })
  }
  return [...models.values()]
}
// The questions to AI models behind a phrase.
export const aiPrompts = (provenance: Candidate['provenance']) =>
  provenance.filter((p) => (p.source === 'fanout' || p.source === 'fanout_stated') && p.prompt)

type TrendPoint = { month: string; volume: number }

// The same month last year. Suppliers often send twelve months, then the month after it is the closest.
export function trendStart(trend: readonly TrendPoint[]) {
  const end = trend.at(-1)
  if (!end) return null
  const back = (months: number) => {
    const at = new Date(end.month)
    at.setUTCMonth(at.getUTCMonth() - months)
    const month = at.toISOString().slice(0, 10)
    return trend.find((point) => point.month === month)
  }
  return back(12) ?? back(11) ?? null
}

export function trendChange(trend: readonly TrendPoint[]) {
  const first = trendStart(trend)?.volume
  return first ? Math.round(((trend.at(-1)!.volume - first) / first) * 100) : null
}
export const DifficultyBand = z.enum(['easy', 'medium', 'hard'])
export type DifficultyBand = z.infer<typeof DifficultyBand>
export const difficultyBand = (value: number): DifficultyBand =>
  value < 30 ? 'easy' : value < 60 ? 'medium' : 'hard'

export const TopicSort = sortBy('count', 'volume', 'difficulty', 'opportunity', 'name')
export type TopicSort = z.infer<typeof TopicSort>
// The largest topics first. Unknown values come last in either direction.
export function orderTopics(topics: readonly Topic[], sort: TopicSort = '-count') {
  const desc = sort.startsWith('-')
  const by = (desc ? sort.slice(1) : sort) as 'count' | 'volume' | 'difficulty' | 'opportunity' | 'name'
  const value = (topic: Topic) => (by === 'opportunity' ? topic.opportunity.score : topic[by])
  return [...topics].sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    const order =
      typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return desc ? -order : order
  })
}

// Queries of the website as seeds, each once. Most clicks first, then impressions.
export function startQueries({ top, near }: Pick<SearchConsoleStarts, 'top' | 'near'>) {
  const seen = new Set<string>()
  return [...top, ...near]
    .filter((row) => !seen.has(row.phrase) && !!seen.add(row.phrase))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
}

// Related keywords and questions of one candidate, none of them twice.
export function relatedTo(
  detail: Pick<CandidateDetail, 'related' | 'questions'> | undefined,
  each: number,
) {
  const related = (detail?.related ?? []).slice(0, each)
  const questions = (detail?.questions ?? [])
    .filter((q) => !related.some((r) => r.key === q.key))
    .slice(0, each)
  return { related, questions }
}

// The searches behind the answers of AI models: one row per search and origin with
// the models and questions it occurred for, the most frequent first.
export function subqueries(matrix: FanoutMatrix) {
  return matrix.queries
    .map(({ key, query, origin, volume, seen }) => ({
      key,
      query,
      origin,
      volume,
      models: [
        ...new Set(seen.flatMap(({ model }) => modelName(matrix.models[model]?.model ?? '') || [])),
      ],
      prompts: [...new Set(seen.flatMap(({ prompt }) => matrix.prompts[prompt]?.text ?? []))],
      seen: seen.length,
    }))
    .sort((a, b) => b.seen - a.seen || (b.volume ?? -1) - (a.volume ?? -1) || a.key.localeCompare(b.key))
}
// How many questions each model answered with own searches, named ones or none.
export const askedModels = (matrix: FanoutMatrix) =>
  matrix.models.map(({ model }, index) => {
    const cells = matrix.cells.filter((cell) => cell.model === index)
    const of = (state: (typeof cells)[number]['state']) => cells.filter((c) => c.state === state).length
    return {
      model: modelName(model),
      asked: cells.length,
      observed: of('ok'),
      stated: of('stated'),
      noSearch: of('no_search'),
      notExposed: of('not_exposed'),
      failed: of('failed'),
    }
  })

// Spreadsheet formulas never execute from an exported phrase.
function cell(value: string | number | null | undefined) {
  if (value === null || value === undefined) return ''
  const text = String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
  return /[",\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}
// town: the chosen place, whose values follow the national ones.
export function researchCsv(rows: readonly ResearchRow[], town?: string) {
  const demand = rows.some((r) => r.aiRequests || r.citations?.length)
  const head =
    'keyword,volume,difficulty,cpc_minor,cpc_currency,intent,position,opportunity,sources' +
    (demand ? ',ai_requests_estimated,ai_month,cited_in,place,observed_at' : '') +
    (town ? ',local_place,local_volume,local_state,local_cpc_usd,local_at' : '')
  const lines = rows.map((r) =>
    [
      r.phrase,
      r.metrics?.volume,
      r.metrics?.difficulty,
      r.metrics?.cpc?.minor,
      r.metrics?.cpc?.currency,
      r.metrics?.intent,
      r.position?.position,
      r.opportunity,
      r.sources.join(' '),
      ...(demand
        ? [
            r.aiRequests?.estimate,
            r.aiRequests && new Date(r.aiRequests.observedAt).toISOString().slice(0, 7),
            r.citations?.map((c) => c.engine).join(' | '),
            r.citations?.map((c) => c.place).join(' | '),
            r.citations?.map((c) => new Date(c.observedAt).toISOString()).join(' | '),
          ]
        : []),
      ...(town
        ? [
            town,
            r.local?.volume,
            r.local?.state,
            r.local?.cpc && r.local.cpc.minor / 100,
            r.local?.observedAt && new Date(r.local.observedAt).toISOString(),
          ]
        : []),
    ]
      .map(cell)
      .join(','),
  )
  return [head, ...lines].join('\n') + '\n'
}

// Answers for programs. A run is named by its number.
export type ResearchRow = Candidate & { opportunity: number | null }
const score = z.int().min(0).max(100)
export const ResearchKeyword = z.strictObject({
  ...questionMeasures,
  key: CandidateKey,
  phrase: Phrase,
  // The question word, such as "wie". Null for a phrase that asks nothing.
  question: QuestionWord.nullable(),
  topic: z.strictObject({ id: z.string(), name: z.string().max(120) }).nullable(),
  sources: z.array(DiscoverySource).max(13),
  models: z.array(AiModel).max(12),
  saved: z.boolean(),
  hidden: z.literal(true).optional(),
  volume: Statistics.shape.volume,
  // Year-over-year change of the latest month, with at least 13 distinct months.
  change: z.int().nullable(),
  difficulty: Statistics.shape.difficulty,
  level: DifficultyBand.nullable(),
  cpc: Statistics.shape.cpc,
  competition: Statistics.shape.competition,
  intent: Intent.nullable(),
  ...MetricDetails,
  position: OwnPosition.nullable(),
  opportunity: score.nullable(),
  measuredAt: instant.nullable(),
  local: KeywordLocal.optional(),
})
export type ResearchKeyword = z.infer<typeof ResearchKeyword>
export const researchKeyword = (
  row: ResearchRow,
  topics: ReadonlyMap<string, string>,
): ResearchKeyword => ({
  key: row.key,
  phrase: row.phrase,
  question: row.question,
  topic: row.topic === null ? null : { id: row.topic, name: topics.get(row.topic) ?? '' },
  sources: row.sources,
  models: aiModels(row.provenance),
  saved: row.saved,
  ...(row.hidden && { hidden: row.hidden }),
  volume: row.metrics?.volume ?? null,
  aiRequests: row.aiRequests ?? null,
  aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : 'unknown'),
  citations: row.citations ?? [],
  change: trendChange(row.local?.trend ?? row.metrics?.trend ?? []),
  difficulty: row.metrics?.difficulty ?? null,
  level:
    row.metrics?.difficulty === null || row.metrics?.difficulty === undefined
      ? null
      : difficultyBand(row.metrics.difficulty),
  cpc: row.metrics?.cpc ?? null,
  competition: row.metrics?.competition ?? null,
  intent: row.metrics?.intent ?? null,
  ...metricDetails(row.metrics),
  position: row.position,
  opportunity: row.opportunity,
  measuredAt: row.metrics?.measuredAt ?? null,
  ...(row.local && { local: row.local }),
})

const run = { run: RunNumber }
export const ResearchKeywordsQuery = z
  .strictObject({
    ...run,
    filter: CandidateFilter.default({ tab: 'all' }),
    sort: sortBy(...CandidateSort.options).default('-volume'),
    ...Paging,
  })
  .refine((q) => q.filter.place !== undefined || !q.sort.replace('-', '').startsWith('local'))
export type ResearchKeywordsQuery = z.input<typeof ResearchKeywordsQuery>
export const ResearchKeywords = z.strictObject({
  ...answer,
  ...run,
  groups: QuestionGroups.optional(),
  ...pageOf(
    ResearchKeyword.extend({
      group: QuestionGroup.optional(),
      variants: z.array(ResearchKeyword).optional(),
    }),
  ),
  // Matches of the filter per quick filter, source and intent.
  counts: z.strictObject({
    excluded: count,
    tabs: z.record(CandidateTab, count),
    sources: z.record(DiscoverySource, count),
    intents: z.record(Intent, count),
  }),
})
export type ResearchKeywords = z.infer<typeof ResearchKeywords>

export const ResearchTopicsQuery = z.strictObject({
  ...run,
  sort: TopicSort.default('-count'),
  ...Paging,
})
export type ResearchTopicsQuery = z.input<typeof ResearchTopicsQuery>
export const ResearchTopic = z.strictObject({
  id: z.string(),
  name: z.string().max(120),
  count,
  volume: count.nullable(),
  difficulty: score.nullable(),
  measured: count,
  opportunity: Opportunity,
  examples: z.array(Phrase).max(5),
  own: z.literal(true).optional(),
})
export const ResearchTopics = z.strictObject({
  ...answer,
  ...run,
  ...pageOf(ResearchTopic),
  unassigned: count,
})
export type ResearchTopics = z.infer<typeof ResearchTopics>

export const ResearchRunQuery = z.strictObject({ ...run, ...Paging })
export type ResearchRunQuery = z.input<typeof ResearchRunQuery>
export const ResearchQuestions = z.strictObject({
  ...answer,
  ...run,
  // Keywords per question word, the most frequent word first.
  ...pageOf(
    z.strictObject({
      word: QuestionWord,
      count,
      volume: count.nullable(),
      measured: count,
      examples: z.array(Phrase).max(5),
    }),
  ),
})
export type ResearchQuestions = z.infer<typeof ResearchQuestions>

export const SubqueriesQuery = z.strictObject({
  ...run,
  origin: QueryOrigin.optional(),
  model: z.string().min(1).max(100).optional(),
  ...Paging,
})
export type SubqueriesQuery = z.input<typeof SubqueriesQuery>
export const ResearchSubqueries = z.strictObject({
  ...answer,
  ...run,
  models: z
    .array(
      z.strictObject({
        model: z.string().max(100),
        asked: count,
        observed: count,
        stated: count,
        noSearch: count,
        notExposed: count,
        failed: count,
      }),
    )
    .max(20),
  ...pageOf(
    z.strictObject({
      key: CandidateKey,
      query: Phrase,
      // observed: a model ran this search. stated: it only named it.
      origin: QueryOrigin,
      volume: count.nullable(),
      models: z.array(z.string().max(100)).max(20),
      prompts: z.array(z.string().max(400)).max(200),
      seen: count,
    }),
  ),
})
export type ResearchSubqueries = z.infer<typeof ResearchSubqueries>

export const ResearchStarts = z.strictObject({
  ...answer,
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).nullable(),
  rows: z.array(StartQuery).max(50),
})
export type ResearchStarts = z.infer<typeof ResearchStarts>

// Two runs of the same country and language. new: only in run. gone: only in other.
export const RunSide = z.enum(['new', 'gone', 'both'])
export const CompareRunsQuery = z.strictObject({
  ...run,
  other: RunNumber,
  side: RunSide.default('new'),
  ...Paging,
})
export type CompareRunsQuery = z.input<typeof CompareRunsQuery>
export const ComparedRuns = z.strictObject({
  ...answer,
  ...run,
  other: RunNumber,
  sides: z.record(RunSide, count),
  ...pageOf(
    z.strictObject({
      key: CandidateKey,
      phrase: Phrase,
      volume: count.nullable(),
      difficulty: score.nullable(),
      opportunity: score.nullable(),
      saved: z.boolean(),
    }),
  ),
})
export type ComparedRuns = z.infer<typeof ComparedRuns>

// Stored figures for any phrases, free. Nothing is bought. As many as one order may contain.
export const figuresLimit = runLimits.metricsPerOrder
export const StoredFiguresQuery = z.strictObject({
  market: Market.shape.market,
  language: DiscoveryLanguage,
  phrases: z
    .array(NewPhrase)
    .min(1)
    .max(figuresLimit)
    .refine((v) => new Set(v.map(normalize)).size === v.length),
})
export type StoredFiguresQuery = z.infer<typeof StoredFiguresQuery>
export const StoredFigures = z.strictObject({
  ...answer,
  rows: z
    .array(
      z.strictObject({
        phrase: Phrase,
        volume: Statistics.shape.volume,
        change: z.int().nullable(),
        difficulty: Statistics.shape.difficulty,
        cpc: Statistics.shape.cpc,
        competition: Statistics.shape.competition,
        intent: Intent.nullable(),
        ...MetricDetails,
        trend: Statistics.shape.trend,
        measuredAt: instant.nullable(),
        // The figures exist but may not leave the app on this way.
        withheld: z.boolean(),
      }),
    )
    .max(figuresLimit),
})
export type StoredFigures = z.infer<typeof StoredFigures>
