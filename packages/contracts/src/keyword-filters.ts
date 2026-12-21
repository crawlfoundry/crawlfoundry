import { z } from 'zod'
import { WorkspaceId, OrganizationId } from './access.ts'
import { Preferences } from './settings.ts'

export const KeywordId = z.uuid().toLowerCase().brand<'Keyword'>()
export type KeywordId = z.infer<typeof KeywordId>
export const label = (n: number) =>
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
export const time = z.int().min(946684800000).max(8640000000000000)
export const rankDepth = z.int().min(1).max(100)
export const count = z.int().min(0).max(10000000000)
export const percent = z.int().min(0).max(100)
export const date = z.iso.date()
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
export const FilterFields = z.strictObject({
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
