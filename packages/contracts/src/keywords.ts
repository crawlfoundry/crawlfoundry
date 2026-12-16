import { z } from 'zod'
import { WorkspaceId, AuditId, UrlId, Revision, OrganizationId } from './access.ts'
import { Preferences, WebsiteDomain } from './settings.ts'
import { SerpFeatures, sameFeatures } from './rank-features-schema.ts'
export { FeatureState, SerpFeatures, featureKeys, sameFeatures } from './rank-features-schema.ts'

export const KeywordId = z.uuid().toLowerCase().brand<'Keyword'>()
export type KeywordId = z.infer<typeof KeywordId>
const label = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const Phrase = label(180)
  .transform((v) => v.replace(/\s+/gu, ' '))
  .refine((v) => normalize(v).length <= 512)
export const normalize = (text: string) =>
  text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
export const Description = label(64)
export const Device = z.enum(['desktop', 'mobile'])
export const Market = z.strictObject({
  market: Preferences.shape.market,
  language: Preferences.shape.language,
  device: Device,
  location: Description.nullable(),
  engine: z.literal('google'),
})
export type Market = z.infer<typeof Market>
export const DirectAutocomplete = z.literal('google-web')
export type DirectAutocomplete = z.infer<typeof DirectAutocomplete>
export const SuggestionStatus = z.strictObject({
  enabled: z.boolean(),
  direct: DirectAutocomplete.optional(),
})
export const SuggestionJob = z.strictObject({
  set: z.uuid(),
  v: z.literal(1),
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
})
export type SuggestionJob = z.infer<typeof SuggestionJob>
export const SuggestionQuery = Market.pick({ language: true, market: true })
  .extend({
    fresh: z.literal(true).optional(),
    direct: DirectAutocomplete.optional(),
    phrase: Phrase,
    vertical: z.enum(['web', 'youtube', 'shopping', 'news', 'images']),
  })
  .refine((value) => !value.direct || value.vertical === 'web')
export type SuggestionQuery = z.infer<typeof SuggestionQuery>
export const Suggestions = z.strictObject({
  source: z.literal('autocomplete'),
  cached: z.boolean().optional(),
  fetchedAt: z.number().int().positive().optional(),
  suggestions: z.array(Phrase).max(100),
})
export type Suggestions = z.infer<typeof Suggestions>
// The first adoption wins. Purchased ideas are recorded by their order, never by an import.
export const Origin = z.enum([
  'manual',
  'csv',
  'autocomplete',
  'search_console',
  'audit',
  'domains',
  'ideas',
])
export type Origin = z.infer<typeof Origin>
export const ImportOrigin = Origin.exclude(['ideas'])
export type ImportOrigin = z.infer<typeof ImportOrigin>
export const KeywordInput = z.strictObject({ phrase: Phrase, topic: Description.nullable() })
export const Criterion = z.enum(['phrase', 'volume', 'difficulty', 'position', 'changed'])
const time = z.int().min(946684800000).max(8640000000000000)
const rankDepth = z.int().min(1).max(100)
export const Filter = z
  .strictObject({
    // Only rank measurements are time-bound. The tracked list remains intact.
    since: time.optional(),
    daily: z.literal(true).optional(),
    rankDepth: rankDepth.optional(),
    focus: z
      .enum(['tracked', 'untracked', 'missing', 'easy', 'top3', 'top10', 'up', 'down', 'new'])
      .optional(),
    url: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[^\p{Cc}]+$/u)
      .optional(),
    text: Phrase.optional(),
    origin: Origin.optional(),
    list: Description.optional(),
    topic: Description.optional(),
    market: Market.shape.market.optional(),
    device: Device.optional(),
    language: Market.shape.language.optional(),
    tracked: z.boolean().optional(),
    order: Criterion,
    desc: z.boolean(),
    page: z.int().min(1).max(10000),
  })
  .refine((v) => (!v.daily || v.tracked) && (!v.rankDepth || v.daily))
export type Filter = z.infer<typeof Filter>
const count = z.int().min(0).max(10000000000)
const percent = z.int().min(0).max(100)
const date = z.iso.date()
export const Statistics = z
  .strictObject({
    volume: count.nullable(),
    difficulty: percent.nullable(),
    competition: percent.nullable(),
    cpc: z
      .strictObject({
        minor: z.int().min(0).max(100000000),
        currency: z.enum(['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD']),
      })
      .nullable(),
    intent: z.enum(['informational', 'navigational', 'commercial', 'transactional']).nullable(),
    trend: z
      .array(z.strictObject({ month: date.refine((d) => d.endsWith('-01')), volume: count }))
      .max(24),
  })
  .refine((v) => Object.values(v).some((x) => (Array.isArray(x) ? x.length > 0 : x !== null)))
  .refine((v) => v.trend.every((p, i) => i === 0 || p.month > (v.trend[i - 1]?.month ?? '')))
export type Statistics = z.infer<typeof Statistics>
export function completeStatistics(value: Statistics) {
  return value.trend.length > 0 && !Object.values(value).includes(null)
}
export const PublicPage = z
  .url({ protocol: /^https?$/ })
  .max(1024)
  .refine((value) => {
    const url = URL.parse(value)
    return (
      !!url &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      WebsiteDomain.safeParse(url.hostname).success &&
      !/[\p{Cc}\s\\?#]/u.test(value) &&
      !/%(?:00|0a|0d)/i.test(value)
    )
  })
export const Result = z.strictObject({
  absolute: z.int().min(1).max(250),
  organic: z.int().min(1).max(100).nullable(),
  url: PublicPage.transform((value) => new URL(value).href).pipe(PublicPage),
  title: label(200).nullable(),
})
export type Result = z.infer<typeof Result>
const results = z.array(Result).min(1).max(100)
export const Results = z
  .strictObject({ depth: z.int().min(1).max(100), results, features: SerpFeatures.optional() })
  .refine((v) => {
    let organic = 0,
      absolute = 0
    for (const result of v.results) {
      if (result.absolute <= absolute || (result.organic !== null && result.organic !== ++organic))
        return false
      absolute = result.absolute
    }
    return organic === v.depth
  })
export type Results = z.infer<typeof Results>
const readingSource = z.enum(['file', 'manual', 'provider'])
const measured = z.strictObject({
  observedAt: time,
  source: readingSource.exclude(['provider']),
  costCents: z.literal(0),
})
export const ReadingInput = z.discriminatedUnion('kind', [
  measured.extend({ kind: z.literal('metrics'), value: Statistics }),
  measured.extend({ kind: z.literal('serp'), value: Results }),
])
export type ReadingInput = z.infer<typeof ReadingInput>
// Only worker results carry this origin. Charges apply to the entire order.
const provider = { source: z.literal('provider'), costCents: z.null() }
const [metrics, serp] = ReadingInput.options
export const Reading = z.discriminatedUnion('kind', [
  z.discriminatedUnion('source', [metrics, metrics.extend(provider)]),
  z.discriminatedUnion('source', [serp, serp.extend(provider)]),
])
export type Reading = z.infer<typeof Reading>
// Entries per import, typed, pasted or from a CSV file.
export const importLimit = 200
export const ImportKeywords = Market.extend({
  source: ImportOrigin,
  list: Description.nullable(),
  tracked: z.boolean(),
  maximumCents: z.literal(0),
  entries: z
    .array(KeywordInput.extend({ metrics: metrics.optional() }))
    .min(1)
    .max(importLimit),
}).refine((v) => new Set(v.entries.map((e) => normalize(e.phrase))).size === v.entries.length)
export type ImportKeywords = z.infer<typeof ImportKeywords>
export const Keyword = Market.extend({
  id: KeywordId,
  phrase: Phrase,
  topic: Description.nullable(),
  source: Origin,
  // Rows saved before origins were dated carry null.
  adoptedAt: time.nullable().optional(),
  lists: z.array(Description).max(20),
  tracked: z.boolean(),
  createdAt: time,
  updatedAt: time,
  version: Revision,
})
export type Keyword = z.infer<typeof Keyword>
export const ModifyKeywords = z
  .strictObject({
    targets: z
      .array(z.strictObject({ id: KeywordId, version: Revision }))
      .min(1)
      .max(100),
    change: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('add'), list: Description }),
      z.strictObject({ type: z.literal('remove'), list: Description }),
      z.strictObject({ type: z.literal('track'), enabled: z.boolean() }),
      z.strictObject({ type: z.literal('delete'), confirmed: z.literal(true) }),
    ]),
  })
  .refine((v) => new Set(v.targets.map((t) => t.id)).size === v.targets.length)
export type ModifyKeywords = z.infer<typeof ModifyKeywords>
export const AddReading = z.strictObject({ id: KeywordId, reading: ReadingInput })
export type AddReading = z.infer<typeof AddReading>
export const MutationResult = z.strictObject({
  workspaceId: WorkspaceId,
  ids: z.array(KeywordId).max(importLimit),
  changed: z.int().min(0).max(importLimit),
  costCents: z.literal(0),
})
export type MutationResult = z.infer<typeof MutationResult>
export const Position = z.strictObject({
  organic: Result.shape.organic,
  absolute: Result.shape.absolute.nullable(),
  url: PublicPage.nullable(),
  depth: Results.shape.depth,
  features: Results.shape.features,
  observedAt: time,
  source: readingSource,
  compact: z.literal(true).optional(),
})
export type Position = z.infer<typeof Position>
export const KeywordRow = Keyword.extend({
  history: z.array(Position).max(12).optional(),
  // Latest reading per UTC day for the tracked keyword matrix.
  dailyHistory: z.array(Position).max(12).optional(),
  rankDepths: z.array(rankDepth).max(100).optional(),
  rankVolumes: z
    .array(z.strictObject({ observedAt: time, volume: Statistics.shape.volume }))
    .max(24)
    .optional(),
  organicResults: z
    .array(z.strictObject({ url: PublicPage, organic: Result.shape.organic.unwrap() }))
    .max(100)
    .optional(),
  metrics: Reading.options[0].nullable(),
  position: Position.nullable(),
  previous: Position.nullable(),
})
export type KeywordRow = z.infer<typeof KeywordRow>
export const pageSize = 20
// Match the visible page without sending a query string or a complete library.
// Preserve display order, including Console variants of one normalized term.
export const KeywordLookup = Market.extend({
  phrases: z.array(Phrase).min(1).max(pageSize),
})
export type KeywordLookup = z.infer<typeof KeywordLookup>
export const KeywordMatches = z.strictObject({
  workspaceId: WorkspaceId,
  ids: z.array(KeywordId.nullable()).min(1).max(pageSize),
})
export const ContentRankings = z.strictObject({
  workspaceId: WorkspaceId,
  auditId: AuditId,
  urlId: UrlId,
  total: count,
  items: z.array(KeywordRow).max(100),
})
export type ContentRankings = z.infer<typeof ContentRankings>
export const Library = z.strictObject({
  // Empty selections may still have a private order awaiting reconciliation.
  hasOrders: z.boolean().optional(),
  summary: z
    .strictObject({
      volume: z.int().nonnegative().nullable(),
      volumeCount: count,
      difficulty: z.number().min(0).max(100).nullable(),
      difficultyCount: count,
      topThree: count,
      up: count,
      down: count,
      new: count,
    })
    .optional(),
  workspaceId: WorkspaceId,
  revision: Revision,
  total: count,
  tracked: count,
  withMetrics: count,
  withSerp: count,
  topTen: count,
  positionPeriod: z.strictObject({ from: time, to: time }).optional(),
  lists: z.array(Description).max(100),
  items: z.array(KeywordRow).max(pageSize),
  page: Filter.shape.page,
  costCents: z.literal(0),
})
export type Library = z.infer<typeof Library>
export const historyLimit = 5000
export const Detail = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  entry: KeywordRow,
  results: Reading.options[1].nullable(),
  history: z.array(Position).max(historyLimit),
  historyMore: z.literal(true).optional(),
  metricsHistory: z.array(Reading.options[0]).max(24),
  costCents: z.literal(0),
})
export type Detail = z.infer<typeof Detail>

export const KeywordResultsQuery = z.strictObject({
  id: KeywordId,
  version: Revision,
  observedAt: time,
  source: readingSource,
  minimumDepth: Results.shape.depth,
})
export type KeywordResultsQuery = z.infer<typeof KeywordResultsQuery>
export const KeywordResults = Detail.pick({ workspaceId: true, revision: true, costCents: true })
  .extend({
    id: KeywordId,
    version: Revision,
    position: Position,
    results: Reading.options[1],
  })
  .refine(
    ({ position, results }) =>
      position.observedAt === results.observedAt &&
      position.source === results.source &&
      position.depth === results.value.depth &&
      sameFeatures(position.features, results.value.features),
  )
export type KeywordResults = z.infer<typeof KeywordResults>

export const comparisonLimit = 200
// Comparisons read saved results only. Paid lookups per domain stay separately confirmed.
export const rivalLimit = 20
export const ComparisonQuery = Market.pick({
  market: true,
  language: true,
  device: true,
  location: true,
}).extend({
  domains: z
    .array(WebsiteDomain)
    .max(rivalLimit)
    .refine((rows) => new Set(rows).size === rows.length),
  since: time.optional(),
  tracking: z.strictObject({ depth: rankDepth.optional() }).optional(),
  page: z.int().min(1).max(5000),
})
export type ComparisonQuery = z.infer<typeof ComparisonQuery>
const reading = z
  .strictObject({
    observedAt: time,
    depth: Results.shape.depth,
    source: readingSource,
    ranks: z
      .array(Position.shape.organic)
      .min(1)
      .max(rivalLimit + 1),
    urls: z.array(Position.shape.url).optional(),
    absolute: z.array(Position.shape.absolute).optional(),
  })
  .refine(({ ranks, urls, absolute }) =>
    [urls, absolute].every(
      (values) =>
        !values ||
        (values.length === ranks.length &&
          values.every((value, i) => (value === null) === (ranks[i] === null))),
    ),
  )
export const ComparisonRow = z.strictObject({
  id: KeywordId,
  phrase: Phrase,
  version: Revision,
  tracked: z.boolean(),
  volume: Statistics.shape.volume,
  stats: z
    .strictObject({
      intent: Statistics.shape.intent,
      cpc: Statistics.shape.cpc,
      difficulty: Statistics.shape.difficulty,
      observedAt: time,
    })
    .optional(),
  latest: reading,
  prior: reading.nullable(),
})
export type ComparisonRow = z.infer<typeof ComparisonRow>
export const Comparison = z.strictObject({
  workspaceId: WorkspaceId,
  total: z.int().nonnegative(),
  domains: z
    .array(WebsiteDomain)
    .min(1)
    .max(rivalLimit + 1),
  rows: z.array(ComparisonRow).max(comparisonLimit),
  suggestions: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        keywords: z.int().positive(),
        shared: z.int().nonnegative().optional(),
        ahead: z.int().nonnegative().optional(),
        behind: z.int().nonnegative().optional(),
      }),
    )
    .max(12),
})
export type Comparison = z.infer<typeof Comparison>
