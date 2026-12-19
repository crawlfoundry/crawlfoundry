import { z } from 'zod'
import { WorkspaceId, AuditId, UrlId, Revision, OrganizationId } from './access.ts'
import { Preferences, WebsiteDomain } from './settings.ts'
import {
  FeatureHosts,
  PageElement,
  SerpFeatures,
  SerpType,
  sameFeatures,
} from './rank-features-schema.ts'
export {
  FeatureHosts,
  FeatureState,
  PageElement,
  SerpFeatures,
  SerpType,
  featureKeys,
  sameFeatures,
} from './rank-features-schema.ts'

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
export const ListId = z.uuid().toLowerCase().brand<'KeywordList'>()
export type ListId = z.infer<typeof ListId>
export const SavedViewId = z.uuid().toLowerCase().brand<'KeywordView'>()
export type SavedViewId = z.infer<typeof SavedViewId>
export const ListName = label(80)
export type ListName = z.infer<typeof ListName>
export const SavedViewName = label(60)
export type SavedViewName = z.infer<typeof SavedViewName>
export const Priority = z.enum(['high', 'medium', 'low'])
export type Priority = z.infer<typeof Priority>
// Workflow stage of a keyword: the key of a board column. Each website edits
// its own columns. New keywords start in the backlog, which cannot be deleted.
export const KeywordStatus = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
export type KeywordStatus = z.infer<typeof KeywordStatus>
export const defaultStages = ['backlog', 'researched', 'in_progress', 'published', 'archived'] as const
export type DefaultStage = (typeof defaultStages)[number]
export const stageLimit = 10
// Free labels beside lists: a keyword carries at most tagLimit of them.
export const TagName = label(40)
export type TagName = z.infer<typeof TagName>
export const tagLimit = 20
// Rows per page of the keyword database: 10, 25, 50, 100 or as many as fit the window.
export const PageSize = z.int().min(5).max(100)
export type PageSize = z.infer<typeof PageSize>
export const largestPage = 100
export const listLimit = 1000
// Look of a list or tag: one of eight colors, lists also one of fourteen symbols.
export const LookColor = z.enum(['teal', 'green', 'blue', 'purple', 'pink', 'red', 'amber', 'slate'])
export type LookColor = z.infer<typeof LookColor>
export const ListIcon = z.enum([
  'list',
  'bookmark',
  'tag',
  'folder',
  'target',
  'layers',
  'chart',
  'trend',
  'globe',
  'book',
  'document',
  'eye',
  'place',
  'team',
])
export type ListIcon = z.infer<typeof ListIcon>
export const TagId = z.uuid().toLowerCase().brand<'KeywordTag'>()
export type TagId = z.infer<typeof TagId>
// Tags of one workspace with their color. Keywords carry the names.
export const tagCatalogLimit = 500
export const savedViewLimit = 100
export const bulkLimit = 10000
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
export const Criterion = z.enum([
  'phrase',
  'volume',
  'difficulty',
  'position',
  'priority',
  'changed',
  'cpc',
  'competition',
  'intent',
  'status',
  'topic',
  'created',
  // Change of the newest month against the month before, in percent.
  'momentum',
])
const time = z.int().min(946684800000).max(8640000000000000)
const rankDepth = z.int().min(1).max(100)
const count = z.int().min(0).max(10000000000)
const percent = z.int().min(0).max(100)
const date = z.iso.date()
export const Intent = z.enum(['informational', 'navigational', 'commercial', 'transactional'])
export type Intent = z.infer<typeof Intent>
export const PositionBand = z.enum(['top3', 'pos4_10', 'pos11_20', 'pos21_plus', 'unranked'])
export type PositionBand = z.infer<typeof PositionBand>
export const MatrixAxis = z.enum(['intent', 'position', 'status'])
export type MatrixAxis = z.infer<typeof MatrixAxis>
export const ListCondition = z.union([
  z.strictObject({
    field: z.literal('phrase'),
    operator: z.enum(['contains', 'not_contains', 'equals']),
    value: Phrase,
  }),
  z.strictObject({
    field: z.literal('volume'),
    operator: z.enum(['gte', 'lte', 'eq']),
    value: count,
  }),
  z.strictObject({
    field: z.literal('volume'),
    operator: z.enum(['missing', 'present']),
  }),
  z.strictObject({
    field: z.literal('difficulty'),
    operator: z.enum(['gte', 'lte', 'eq']),
    value: percent,
  }),
  z.strictObject({
    field: z.literal('difficulty'),
    operator: z.enum(['missing', 'present']),
  }),
  z.strictObject({
    field: z.literal('position'),
    operator: z.enum(['lte', 'gte', 'eq']),
    value: rankDepth,
  }),
  z.strictObject({
    field: z.literal('position'),
    operator: z.enum(['missing', 'present']),
  }),
  z.strictObject({
    field: z.literal('intent'),
    operator: z.enum(['in', 'not_in']),
    values: z
      .array(Intent)
      .min(1)
      .max(4)
      .refine((v) => new Set(v).size === v.length),
  }),
  z.strictObject({
    field: z.literal('intent'),
    operator: z.literal('missing'),
  }),
  z.strictObject({
    field: z.literal('origin'),
    operator: z.enum(['in', 'not_in']),
    values: z
      .array(Origin)
      .min(1)
      .max(7)
      .refine((v) => new Set(v).size === v.length),
  }),
  z.strictObject({
    field: z.literal('status'),
    operator: z.enum(['in', 'not_in']),
    values: z
      .array(KeywordStatus)
      .min(1)
      .max(stageLimit)
      .refine((v) => new Set(v).size === v.length),
  }),
  z.strictObject({
    field: z.literal('tag'),
    operator: z.enum(['in', 'not_in']),
    values: z
      .array(TagName)
      .min(1)
      .max(tagLimit)
      .refine((v) => new Set(v).size === v.length),
  }),
  // Click price in minor units of its currency (cents).
  z.strictObject({
    field: z.literal('cpc'),
    operator: z.enum(['gte', 'lte']),
    value: z.int().min(0).max(100000000),
  }),
  z.strictObject({
    field: z.literal('cpc'),
    operator: z.enum(['missing', 'present']),
  }),
  z.strictObject({
    field: z.literal('topic'),
    operator: z.enum(['equals', 'contains']),
    value: Description,
  }),
  z.strictObject({
    field: z.literal('topic'),
    operator: z.enum(['missing', 'present']),
  }),
  // missing: no search volume. stale: metrics older than staleAfter. fresh: newer.
  z.strictObject({
    field: z.literal('data'),
    operator: z.enum(['missing', 'stale', 'fresh']),
  }),
])
// Metrics older than this count as outdated (data quality).
export const staleAfter = 180 * 24 * 60 * 60 * 1000
export type ListCondition = z.infer<typeof ListCondition>
export const ListRules = z.strictObject({
  match: z.enum(['all', 'any']),
  conditions: z.array(ListCondition).min(1).max(20),
})
export type ListRules = z.infer<typeof ListRules>
const FilterFields = z.strictObject({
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
  list: ListName.optional(),
  listId: ListId.optional(),
  topic: Description.optional(),
  topicState: z.enum(['assigned', 'unassigned']).optional(),
  intent: z.union([Intent, z.literal('unknown')]).optional(),
  priority: z.union([Priority, z.literal('none')]).optional(),
  positionBand: PositionBand.optional(),
  market: Market.shape.market.optional(),
  device: Device.optional(),
  language: Market.shape.language.optional(),
  tracked: z.boolean().optional(),
  status: KeywordStatus.optional(),
  tag: TagName.optional(),
  volumeMin: count.optional(),
  volumeMax: count.optional(),
  difficultyMin: percent.optional(),
  difficultyMax: percent.optional(),
  order: Criterion,
  desc: z.boolean(),
  page: z.int().min(1).max(10000),
  // Absent keeps the compact page of other views (pageSize).
  size: PageSize.optional(),
})
const validFilter = (v: {
  daily?: true | undefined
  tracked?: boolean | undefined
  rankDepth?: number | undefined
  list?: string | undefined
  listId?: ListId | undefined
  topic?: string | undefined
  topicState?: 'assigned' | 'unassigned' | undefined
  volumeMin?: number | undefined
  volumeMax?: number | undefined
  difficultyMin?: number | undefined
  difficultyMax?: number | undefined
}) =>
  (!v.daily || v.tracked) &&
  (v.volumeMin ?? 0) <= (v.volumeMax ?? Infinity) &&
  (v.difficultyMin ?? 0) <= (v.difficultyMax ?? 100) &&
  (!v.rankDepth || v.daily) &&
  !(v.list && v.listId) &&
  !(v.topic && v.topicState === 'unassigned')
export const Filter = FilterFields.refine(validFilter)
export type Filter = z.infer<typeof Filter>
export const BulkFilter = FilterFields.omit({
  page: true,
  order: true,
  desc: true,
  size: true,
}).refine(validFilter)
export type BulkFilter = z.infer<typeof BulkFilter>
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
    intent: Intent.nullable(),
    trend: z
      .array(z.strictObject({ month: date.refine((d) => d.endsWith('-01')), volume: count }))
      .max(24),
    // Result page types from the domain profile. Keyword research never measures them.
    serpTypes: z
      .array(SerpType)
      .max(SerpType.options.length)
      .refine((types) => new Set(types).size === types.length)
      .optional(),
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
// Public search phrases of the page: "people also ask" questions and related
// searches. Readings before 2026-12 carry neither.
const serpPhrases = z.array(label(200)).max(20).optional()
// depth is the checked depth. Usually every organic position up to it is
// listed. ended: the search engine had no more results, verified by the
// provider (fewer pages crawled than ordered and settled at the lower cost),
// so the list is complete up to depth with fewer organic results.
export const Results = z
  .strictObject({
    depth: z.int().min(1).max(100),
    results,
    ended: z.literal(true).optional(),
    features: SerpFeatures.optional(),
    // Every element type of the page and the hosts behind AI overview,
    // featured snippet and local pack. Readings before 2026-12-18 carry neither.
    types: z.array(SerpType).max(64).optional(),
    hosts: FeatureHosts.optional(),
    // Page 1 in order. Moved to data.rank_serp_page on insert, never kept in the reading.
    page: z.array(PageElement).max(60).optional(),
    questions: serpPhrases,
    related: serpPhrases,
  })
  .refine((v) => {
    let organic = 0,
      absolute = 0
    for (const result of v.results) {
      if (result.absolute <= absolute || (result.organic !== null && result.organic !== ++organic))
        return false
      absolute = result.absolute
    }
    return organic === v.depth || (v.ended === true && organic < v.depth)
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
  list: ListName.nullable(),
  tracked: z.boolean(),
  // Stage of newly saved keywords. Existing keywords keep theirs.
  status: KeywordStatus.optional(),
  // Tags added to every imported keyword, new or existing.
  tags: z
    .array(TagName)
    .max(tagLimit)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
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
  targetPage: PublicPage.nullable().optional(),
  priority: Priority.nullable().optional(),
  source: Origin,
  // Rows saved before origins were dated carry null.
  adoptedAt: time.nullable().optional(),
  lists: z.array(ListName).max(20),
  // Rows read before the workflow existed carry neither. The server always sends both.
  status: KeywordStatus.optional(),
  tags: z.array(TagName).max(tagLimit).optional(),
  tracked: z.boolean(),
  createdAt: time,
  updatedAt: time,
  version: Revision,
})
export type Keyword = z.infer<typeof Keyword>
export const KeywordChange = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('add'), list: ListName }),
  z.strictObject({ type: z.literal('remove'), list: ListName }),
  z.strictObject({ type: z.literal('topic'), topic: Description.nullable() }),
  z.strictObject({ type: z.literal('targetPage'), targetPage: PublicPage.nullable() }),
  z.strictObject({ type: z.literal('priority'), priority: Priority.nullable() }),
  z.strictObject({ type: z.literal('status'), status: KeywordStatus }),
  z.strictObject({ type: z.literal('tag'), tag: TagName }),
  z.strictObject({ type: z.literal('untag'), tag: TagName }),
  z.strictObject({ type: z.literal('track'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('delete'), confirmed: z.literal(true) }),
])
export type KeywordChange = z.infer<typeof KeywordChange>
export const ModifyKeywords = z
  .strictObject({
    targets: z
      .array(z.strictObject({ id: KeywordId, version: Revision }))
      .min(1)
      .max(importLimit),
    change: KeywordChange,
  })
  .refine((v) => new Set(v.targets.map((t) => t.id)).size === v.targets.length)
export type ModifyKeywords = z.infer<typeof ModifyKeywords>
export const BulkKeywords = z.strictObject({
  selection: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('ids'),
      ids: z
        .array(KeywordId)
        .min(1)
        .max(bulkLimit)
        .refine((ids) => new Set(ids).size === ids.length),
    }),
    // Every match of the filter across all pages, minus the keywords a person
    // unticked afterwards.
    z.strictObject({
      kind: z.literal('filter'),
      filter: BulkFilter,
      except: z
        .array(KeywordId)
        .max(bulkLimit)
        .refine((ids) => new Set(ids).size === ids.length)
        .optional(),
    }),
  ]),
  change: KeywordChange,
})
export type BulkKeywords = z.infer<typeof BulkKeywords>
export const BulkResult = z.strictObject({
  workspaceId: WorkspaceId,
  ids: z.array(KeywordId).max(importLimit),
  changed: z.int().min(0).max(bulkLimit),
  costCents: z.literal(0),
})
export type BulkResult = z.infer<typeof BulkResult>
// Figures of one list. Most keywords arrive without metrics, so coverage
// (withVolume of count) comes with every sum.
export const ListFigures = z.strictObject({
  withVolume: z.int().nonnegative(),
  volume: count,
  difficulty: z.number().min(0).max(100).nullable(),
  topTen: z.int().nonnegative(),
})
export type ListFigures = z.infer<typeof ListFigures>
export const KeywordList = z.strictObject({
  id: ListId,
  name: ListName,
  mode: z.enum(['manual', 'smart']),
  rules: ListRules.nullable(),
  color: LookColor,
  icon: ListIcon,
  count: z.int().nonnegative(),
  figures: ListFigures,
  createdAt: time,
  updatedAt: time,
})
export type KeywordList = z.infer<typeof KeywordList>
export const KeywordLists = z.strictObject({
  workspaceId: WorkspaceId,
  lists: z.array(KeywordList).max(listLimit),
})
export type KeywordLists = z.infer<typeof KeywordLists>
const look = { color: LookColor.optional(), icon: ListIcon.optional() }
export const CreateListInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('manual'), name: ListName, ...look }),
  z.strictObject({ mode: z.literal('smart'), name: ListName, rules: ListRules, ...look }),
])
export type CreateListInput = z.infer<typeof CreateListInput>
export const UpdateListInput = z
  .strictObject({
    name: ListName.optional(),
    rules: ListRules.optional(),
    ...look,
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined))
export type UpdateListInput = z.infer<typeof UpdateListInput>
export const ListMutationResult = z.strictObject({
  workspaceId: WorkspaceId,
  list: KeywordList,
})
export type ListMutationResult = z.infer<typeof ListMutationResult>
export const DeleteListResult = z.strictObject({
  workspaceId: WorkspaceId,
  id: ListId,
  deleted: z.boolean(),
})
export type DeleteListResult = z.infer<typeof DeleteListResult>
// Preview of a smart list before it is saved: count, figures and first matches.
export const ListPreviewQuery = z.strictObject({ rules: ListRules })
export type ListPreviewQuery = z.infer<typeof ListPreviewQuery>
export const ListPreview = z.strictObject({
  workspaceId: WorkspaceId,
  count: z.int().nonnegative(),
  figures: ListFigures,
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        volume: count.nullable(),
        difficulty: percent.nullable(),
      }),
    )
    .max(10),
})
export type ListPreview = z.infer<typeof ListPreview>
export const KeywordTag = z.strictObject({
  id: TagId,
  name: TagName,
  color: LookColor,
  count: z.int().nonnegative(),
})
export type KeywordTag = z.infer<typeof KeywordTag>
export const KeywordTags = z.strictObject({
  workspaceId: WorkspaceId,
  tags: z.array(KeywordTag).max(tagCatalogLimit),
})
export type KeywordTags = z.infer<typeof KeywordTags>
export const CreateTagInput = z.strictObject({ name: TagName, color: LookColor })
export type CreateTagInput = z.infer<typeof CreateTagInput>
// Renaming changes the tag on every keyword that carries it.
export const UpdateTagInput = z
  .strictObject({ name: TagName.optional(), color: LookColor.optional() })
  .refine((v) => v.name !== undefined || v.color !== undefined)
export type UpdateTagInput = z.infer<typeof UpdateTagInput>
export const TagMutationResult = z.strictObject({ workspaceId: WorkspaceId, tag: KeywordTag })

// Board columns of a website in their order. name null: a standard column with
// its localized name.
export const StageName = label(40)
export const KeywordStage = z.strictObject({
  key: KeywordStatus,
  name: StageName.nullable(),
  color: LookColor,
  count: z.int().nonnegative(),
})
export type KeywordStage = z.infer<typeof KeywordStage>
export const KeywordStages = z.strictObject({
  workspaceId: WorkspaceId,
  stages: z.array(KeywordStage).min(1).max(stageLimit),
})
export type KeywordStages = z.infer<typeof KeywordStages>
// The whole column list at once: keep a key to keep a column, omit it for a new
// one. Keywords of a removed column move to its target (default backlog).
export const SaveStagesInput = z
  .strictObject({
    stages: z
      .array(
        z.strictObject({
          key: KeywordStatus.optional(),
          name: StageName.nullable(),
          color: LookColor,
        }),
      )
      .min(1)
      .max(stageLimit),
    moves: z
      .array(z.strictObject({ from: KeywordStatus, to: KeywordStatus }))
      .max(stageLimit)
      .default([]),
  })
  .refine((v) => v.stages.some((stage) => stage.key === 'backlog'), { path: ['stages'] })
  .refine((v) => {
    const keys = v.stages.flatMap((stage) => (stage.key ? [stage.key] : []))
    return new Set(keys).size === keys.length
  })
export type SaveStagesInput = z.input<typeof SaveStagesInput>
export type TagMutationResult = z.infer<typeof TagMutationResult>
export const DeleteTagResult = z.strictObject({
  workspaceId: WorkspaceId,
  id: TagId,
  deleted: z.boolean(),
})
export type DeleteTagResult = z.infer<typeof DeleteTagResult>
// Opportunity matrix: every keyword with volume, folded into cells of a
// difficulty (0 to 100) × log(volume) grid. Keywords without difficulty sit in
// their own lane (pending). Medians split the four quadrants.
export const ScatterColor = z.enum(['intent', 'status'])
export type ScatterColor = z.infer<typeof ScatterColor>
export const KeywordScatterQuery = z.strictObject({ filter: BulkFilter, color: ScatterColor })
export type KeywordScatterQuery = z.infer<typeof KeywordScatterQuery>
export const scatterColumns = 20
export const scatterRows = 24
export const KeywordScatter = z.strictObject({
  workspaceId: WorkspaceId,
  color: ScatterColor,
  total: count,
  plotted: count,
  // Keywords without search volume: neither in the grid nor in the lane.
  unmeasured: count,
  median: z.strictObject({ volume: count, difficulty: percent }).nullable(),
  // Cell edges: difficulty from and to per column, volume per row (log scale).
  difficulty: z.array(percent).max(scatterColumns + 1),
  volume: z.array(count).max(scatterRows + 1),
  cells: z
    .array(
      z.strictObject({
        x: z
          .int()
          .min(0)
          .max(scatterColumns - 1),
        y: z
          .int()
          .min(0)
          .max(scatterRows - 1),
        count: z.int().min(1),
        // Most frequent intent or stage in the cell.
        lead: z.string().max(20),
        samples: z.array(Phrase).max(3),
      }),
    )
    .max(scatterColumns * scatterRows),
  pending: z
    .array(
      z.strictObject({
        y: z
          .int()
          .min(0)
          .max(scatterRows - 1),
        count: z.int().min(1),
        samples: z.array(Phrase).max(3),
      }),
    )
    .max(scatterRows),
  quadrants: z.strictObject({
    quick: count,
    big: count,
    niche: count,
    hold: count,
  }),
})
export type KeywordScatter = z.infer<typeof KeywordScatter>
// Movements on page 1 against the measurement before and the presence of each
// host across the workspace's keywords (latest measurement per keyword, 30 days).
export const SerpMovesQuery = z.strictObject({ id: KeywordId })
export const SerpMoves = z.strictObject({
  workspaceId: WorkspaceId,
  keywordId: KeywordId,
  measuredAt: time.nullable(),
  previousAt: time.nullable(),
  urls: z
    .array(z.strictObject({ url: z.string().max(2048), previous: z.int().min(1).max(100).nullable() }))
    .max(100),
  hosts: z
    .array(
      z.strictObject({
        host: z.string().max(253),
        keywords: z.int().nonnegative(),
        topTen: z.int().nonnegative(),
        average: z.number().min(1).max(100).nullable(),
      }),
    )
    .max(100),
})
export type SerpMoves = z.infer<typeof SerpMoves>
export const KeywordMatrixQuery = z.strictObject({
  filter: BulkFilter,
  axis: MatrixAxis,
})
export type KeywordMatrixQuery = z.infer<typeof KeywordMatrixQuery>
export const MatrixCell = z.strictObject({
  column: z.string(),
  count: z.int().nonnegative(),
  volume: z.int().nonnegative(),
})
export const MatrixRow = z.strictObject({
  topic: Description.nullable(),
  total: z.int().nonnegative(),
  volume: z.int().nonnegative(),
  cells: z.array(MatrixCell).max(10),
})
export const KeywordMatrix = z.strictObject({
  workspaceId: WorkspaceId,
  axis: MatrixAxis,
  columns: z.array(z.string()).max(10),
  total: z.int().nonnegative(),
  volume: z.int().nonnegative(),
  rows: z.array(MatrixRow).max(200),
})
export type KeywordMatrix = z.infer<typeof KeywordMatrix>
export const ViewMode = z.enum(['table', 'matrix', 'kanban'])
export type ViewMode = z.infer<typeof ViewMode>
export const ViewColumns = z.enum(['standard', 'potenzial', 'ranking'])
export type ViewColumns = z.infer<typeof ViewColumns>
// Columns a person can show in the keyword table. The keyword itself is always shown.
export const LibraryColumn = z.enum([
  'intent',
  'volume',
  'change',
  'trend',
  'difficulty',
  'cpc',
  'competition',
  'potential',
  'position',
  'movement',
  'ranks',
  'url',
  'status',
  'tags',
  'lists',
  'topic',
  'priority',
  'targetPage',
  'source',
  'quality',
  'measured',
  'market',
  'tracked',
  'created',
  'updated',
])
export type LibraryColumn = z.infer<typeof LibraryColumn>
export const SavedViewState = z.strictObject({
  focus: FilterFields.shape.focus.optional(),
  url: FilterFields.shape.url.optional(),
  text: Phrase.optional(),
  origin: Origin.optional(),
  list: ListName.optional(),
  topic: Description.optional(),
  topicState: FilterFields.shape.topicState.optional(),
  intent: FilterFields.shape.intent.optional(),
  priority: FilterFields.shape.priority.optional(),
  positionBand: PositionBand.optional(),
  market: Market.shape.market.optional(),
  device: Device.optional(),
  language: Market.shape.language.optional(),
  tracked: z.boolean().optional(),
  status: KeywordStatus.optional(),
  tag: TagName.optional(),
  volumeMin: FilterFields.shape.volumeMin,
  volumeMax: FilterFields.shape.volumeMax,
  difficultyMin: FilterFields.shape.difficultyMin,
  difficultyMax: FilterFields.shape.difficultyMax,
  order: Criterion,
  desc: z.boolean(),
  columns: ViewColumns,
  // Chosen columns in their order. Older views carry only the preset in columns.
  visible: z
    .array(LibraryColumn)
    .max(LibraryColumn.options.length)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
  size: PageSize.optional(),
  mode: ViewMode.optional(),
  axis: MatrixAxis.optional(),
})
export type SavedViewState = z.infer<typeof SavedViewState>
export const SavedView = z.strictObject({
  id: SavedViewId,
  name: SavedViewName,
  state: SavedViewState,
  createdAt: time,
  updatedAt: time,
})
export type SavedView = z.infer<typeof SavedView>
export const SavedViews = z.strictObject({
  workspaceId: WorkspaceId,
  views: z.array(SavedView).max(savedViewLimit),
})
export type SavedViews = z.infer<typeof SavedViews>
export const SaveViewInput = z.strictObject({
  name: SavedViewName,
  state: SavedViewState,
})
export type SaveViewInput = z.infer<typeof SaveViewInput>
export const SavedViewMutationResult = z.strictObject({
  workspaceId: WorkspaceId,
  view: SavedView,
})
export type SavedViewMutationResult = z.infer<typeof SavedViewMutationResult>
export const DeleteSavedViewResult = z.strictObject({
  workspaceId: WorkspaceId,
  id: SavedViewId,
  deleted: z.boolean(),
})
export type DeleteSavedViewResult = z.infer<typeof DeleteSavedViewResult>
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
  lists: z.array(ListName).max(listLimit),
  topics: z.array(Description).max(500).optional(),
  tags: z.array(TagName).max(500).optional(),
  // Distribution of the whole selection, not only the page.
  stages: z.record(KeywordStatus, count).optional(),
  intents: z.record(z.enum([...Intent.options, 'unknown']), count).optional(),
  // Summed monthly search volume of the selection over the last twelve months.
  // counted: keywords with a value in that month.
  demand: z
    .array(z.strictObject({ month: date, volume: count, counted: count }))
    .max(12)
    .optional(),
  items: z.array(KeywordRow).max(largestPage),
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
