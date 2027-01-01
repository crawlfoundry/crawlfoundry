import { z } from 'zod'
import { hasOperator } from './search-operators.ts'
import { visibleIssue, visibleText } from './whitespace.ts'
import { WorkspaceId, OrganizationId } from './access.ts'
import { SerpType } from './rank-features-schema.ts'
import { PlaceCode } from './market-places.ts'
import { Preferences, unbroken } from './settings.ts'
import { DataSupplier } from './supplier-names.ts'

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
  .overwrite((v) => v.replace(/\s+/gu, ' '))
  .refine((v) => normalize(v).length <= 512, { when: unbroken })
// For new input only: one code point per umlaut, as search engines expect. Stored
// text is never changed, the tags of open orders are made of it. NFKC would change "m²".
export const NewPhrase = Phrase.overwrite((v) => v.normalize('NFC'))
export const normalize = (text: string) =>
  text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
// A literal "+" would otherwise be decoded as a space.
export function encodePhrase(raw: string) {
  return raw.normalize('NFC').replaceAll('%', '%25').replaceAll('+', '%2B')
}

export function keywordIssue(phrase: string, kind: 'metrics' | 'tracking' | 'serp') {
  if (kind !== 'metrics') return hasOperator(normalize(phrase)) ? 'operator' : undefined
  if (Array.from(encodePhrase(phrase)).length > 80) return 'length'
  if (phrase.split(' ').length > 10) return 'words'
  return undefined
}

export function eligibleKeywords<T extends { phrase: string }>(
  rows: readonly T[],
  kind: 'metrics' | 'tracking' | 'serp',
) {
  const skipped = { length: 0, words: 0, operator: 0 }
  const eligible = rows.filter(({ phrase }) => {
    const issue = keywordIssue(phrase, kind)
    if (issue) skipped[issue]++
    return !issue
  })
  return { eligible, skipped }
}
export const Description = label(64)
// What a person or an agent noted about a keyword. Line breaks stay.
export const KeywordNote = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^(?:[^\p{Cc}\p{Cs}]|[\n\t])+$/u)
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
  'ai_answers',
])
export type Origin = z.infer<typeof Origin>
export const ImportOrigin = Origin.exclude(['ideas'])
export type ImportOrigin = z.infer<typeof ImportOrigin>
export const importFields = {
  source: ImportOrigin,
  list: ListName.refine(visibleText, visibleIssue).nullable(),
  tracked: z.boolean(),
  // Existing keywords keep their stage.
  status: KeywordStatus.optional(),
  // Added to every imported keyword, new or existing.
  tags: z
    .array(TagName.refine(visibleText, visibleIssue))
    .max(tagLimit)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
  maximumCents: z.literal(0),
  // Leaves out entries that cannot be saved and names them. Otherwise one such
  // entry refuses the whole request.
  skipRefused: z.literal(true).optional(),
}
export const KeywordInput = z.strictObject({
  phrase: NewPhrase.refine(visibleText, visibleIssue),
  topic: Description.refine(visibleText, visibleIssue).nullable(),
})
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
  // Of the chosen town.
  'localVolume',
  'localCpc',
])
// Search volume of one town or region. A national value never stands in for a
// missing local one, so every state is named.
// value: a figure, also 0. none: Google names no figure. omitted: Google answers
// it with a similar spelling only. open: not bought yet. refused: the supplier does not
// accept the keyword (localVolumePhrase), so it can never be bought.
export const LocalVolumeState = z.enum(['value', 'none', 'omitted', 'open', 'refused'])
export type LocalVolumeState = z.infer<typeof LocalVolumeState>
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
export const ClickCurrency = z.enum(['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD'])
export const ListCondition = z.union([
  z.strictObject({ field: z.literal('question'), operator: z.enum(['yes', 'no']) }),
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
    currency: ClickCurrency.optional(),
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
// Table columns with an optional lower and upper bound. The bounds are inclusive
// and keywords without the value never match.
export const rangeFields = [
  'volume',
  'difficulty',
  'position',
  'cpc',
  'potential',
  'momentum',
  'competition',
  // Estimated requests to ChatGPT per month. Never mixed with searches.
  'aiRequests',
  // Search volume of the chosen town. Only together with a place.
  'local',
] as const
export type RangeField = (typeof rangeFields)[number]
const demandSteps = [
  0, 10, 20, 30, 50, 70, 100, 150, 200, 300, 500, 700, 1000, 1500, 2000, 3000, 5000, 7000, 10000, 15000,
  20000, 30000, 50000, 100000,
]
const percentSteps = Array.from({ length: 20 }, (_, i) => i * 5)
// Lower edges of the bars in the distribution of a figure. The last bar is open.
export const rangeSteps: Record<RangeField, readonly number[]> = {
  volume: demandSteps,
  difficulty: percentSteps,
  position: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16, 21, 26, 31, 41, 51, 61, 71, 81, 91],
  cpc: [0, 10, 20, 30, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000],
  potential: demandSteps,
  momentum: [-100, -50, -40, -30, -20, -15, -10, -5, 0, 1, 6, 11, 16, 21, 31, 41, 51, 100],
  competition: percentSteps,
  aiRequests: demandSteps,
  local: demandSteps,
}
// Estimated clicks per month on position 1: this share of the volume, in percent.
export const topClickRate = 27.6
const distinct = (v: readonly unknown[]) => new Set(v).size === v.length
const price = z.int().min(0).max(100000000)
const change = z.int().min(-100).max(1000000)
export const FilterFields = z.strictObject({
  question: z.boolean().optional(),
  // Only the figures of this supplier, for sorting, sums and exports alike. Absent: the leading
  // one with its gaps filled by the other.
  supplier: DataSupplier.optional(),
  // Only rank measurements are time-bound. The tracked list remains intact.
  since: time.optional(),
  daily: z.literal(true).optional(),
  rankDepth: rankDepth.optional(),
  // missing: without national figures. buyable: of these, the ones an order may contain.
  focus: z
    .enum(['tracked', 'untracked', 'missing', 'buyable', 'easy', 'top3', 'top10', 'up', 'down', 'new'])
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
  // Null stands for keywords without a topic.
  topics: z.array(Description.nullable()).min(1).max(50).refine(distinct).optional(),
  intent: z.union([Intent, z.literal('unknown')]).optional(),
  intents: z
    .array(z.union([Intent, z.literal('unknown')]))
    .min(1)
    .max(5)
    .refine(distinct)
    .optional(),
  priority: z.union([Priority, z.literal('none')]).optional(),
  priorities: z
    .array(z.union([Priority, z.literal('none')]))
    .min(1)
    .max(4)
    .refine(distinct)
    .optional(),
  positionBand: PositionBand.optional(),
  serp: z.strictObject({ type: SerpType, present: z.boolean() }).optional(),
  market: Market.shape.market.optional(),
  device: Device.optional(),
  language: Market.shape.language.optional(),
  tracked: z.boolean().optional(),
  status: KeywordStatus.optional(),
  tag: TagName.optional(),
  aiRequestsMin: count.optional(),
  aiRequestsMax: count.optional(),
  volumeMin: count.optional(),
  volumeMax: count.optional(),
  difficultyMin: percent.optional(),
  difficultyMax: percent.optional(),
  // Adds the search volume of one town. It belongs to one country and language.
  place: PlaceCode.optional(),
  localMin: count.optional(),
  localMax: count.optional(),
  localState: LocalVolumeState.optional(),
  positionMin: rankDepth.optional(),
  positionMax: rankDepth.optional(),
  // Minor units (cents) of the currency of the price.
  cpcCurrency: ClickCurrency.optional(),
  cpcMin: price.optional(),
  cpcMax: price.optional(),
  potentialMin: count.optional(),
  potentialMax: count.optional(),
  // Percent against the month before.
  momentumMin: change.optional(),
  momentumMax: change.optional(),
  competitionMin: percent.optional(),
  competitionMax: percent.optional(),
  order: Criterion,
  desc: z.boolean(),
  page: z.int().min(1).max(10000),
  // Absent keeps the compact page of other views (pageSize).
  size: PageSize.optional(),
})
export type RangeBounds = { [K in `${RangeField}${'Min' | 'Max'}`]?: number | undefined }
// Figures of a town exist only for a chosen one.
export const needsPlace = (field: string | undefined) =>
  field === 'local' || field === 'localVolume' || field === 'localCpc'
// Names the field to correct instead of the whole filter.
function checkFilter(
  v: RangeBounds & {
    daily?: true | undefined
    tracked?: boolean | undefined
    rankDepth?: number | undefined
    list?: string | undefined
    listId?: ListId | undefined
    topic?: string | undefined
    topicState?: 'assigned' | 'unassigned' | undefined
    market?: string | undefined
    language?: string | undefined
    place?: number | undefined
    localState?: LocalVolumeState | undefined
    order?: z.infer<typeof Criterion> | undefined
  },
  ctx: z.core.$RefinementCtx,
) {
  const wrong = (field: string) => {
    ctx.addIssue({ code: 'custom', path: [field] })
  }
  if (v.daily && !v.tracked) wrong('tracked')
  if (v.rankDepth && !v.daily) wrong('daily')
  for (const f of rangeFields)
    if ((v[`${f}Min`] ?? -Infinity) > (v[`${f}Max`] ?? Infinity)) wrong(`${f}Max`)
  if (v.place !== undefined) {
    if (!v.market) wrong('market')
    if (!v.language) wrong('language')
  } else if (v.localMin !== undefined || v.localMax !== undefined || v.localState || needsPlace(v.order))
    wrong('place')
  if (v.list && v.listId) wrong('listId')
  if (v.topic && v.topicState === 'unassigned') wrong('topicState')
}
export const Filter = FilterFields.superRefine(checkFilter)
export type Filter = z.infer<typeof Filter>
export const BulkFilter = FilterFields.omit({
  page: true,
  order: true,
  desc: true,
  size: true,
}).superRefine(checkFilter)
export type BulkFilter = z.infer<typeof BulkFilter>
// Watches the selected keywords on this device too, with their place, topic, tags and lists.
export const WatchOn = z.strictObject({ type: z.literal('watchOn'), device: Device })
// How the keywords of a filter spread over one figure: one count per step.
export const KeywordSpreadQuery = z
  .strictObject({ filter: BulkFilter, field: z.enum(rangeFields) })
  .refine((q) => !needsPlace(q.field) || q.filter.place !== undefined, { path: ['filter', 'place'] })
export type KeywordSpreadQuery = z.infer<typeof KeywordSpreadQuery>
export const KeywordSpread = z.strictObject({
  workspaceId: WorkspaceId,
  field: z.enum(rangeFields),
  counts: z.array(count).min(1).max(30),
  // Keywords without this figure. No range ever matches them.
  missing: count,
  // Of these: measured, but on the difficulty scale of the other supplier.
  otherScale: count.optional(),
})
export type KeywordSpread = z.infer<typeof KeywordSpread>
