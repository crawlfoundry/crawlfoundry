import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { WorkspaceId, AuditId, UrlId, Revision } from './access.ts'
import { DocumentId } from './document-id.ts'
import { WebsiteDomain } from './settings.ts'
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

import {
  KeywordId,
  Phrase,
  normalize,
  Description,
  KeywordNote,
  ListId,
  ListName,
  Priority,
  KeywordStatus,
  stageLimit,
  TagName,
  tagLimit,
  largestPage,
  listLimit,
  LookColor,
  ListIcon,
  TagId,
  tagCatalogLimit,
  bulkLimit,
  Market,
  Origin,
  importFields,
  KeywordInput,
  Intent,
  MatrixAxis,
  ClickCurrency,
  ListRules,
  Filter,
  BulkFilter,
  WatchOn,
  label,
  time,
  rankDepth,
  count,
  percent,
  date,
  LocalVolumeState,
} from './keyword-filters.ts'
import { Place } from './market-places.ts'
import { DataSupplier } from './supplier-names.ts'
export * from './rival-standing.ts'
export * from './keyword-views.ts'
export {
  KeywordId,
  Phrase,
  normalize,
  Description,
  KeywordNote,
  ListId,
  SavedViewId,
  ListName,
  SavedViewName,
  Priority,
  KeywordStatus,
  defaultStages,
  type DefaultStage,
  encodePhrase,
  keywordIssue,
  eligibleKeywords,
  stageLimit,
  TagName,
  tagLimit,
  PageSize,
  largestPage,
  listLimit,
  LookColor,
  ListIcon,
  TagId,
  tagCatalogLimit,
  savedViewLimit,
  bulkLimit,
  Device,
  Market,
  DirectAutocomplete,
  SuggestionStatus,
  SuggestionJob,
  SuggestionQuery,
  Suggestions,
  Origin,
  ImportOrigin,
  KeywordInput,
  Criterion,
  Intent,
  PositionBand,
  MatrixAxis,
  ListCondition,
  staleAfter,
  ClickCurrency,
  ListRules,
  Filter,
  BulkFilter,
  LocalVolumeState,
  rangeFields,
  type RangeField,
  type RangeBounds,
  rangeSteps,
  needsPlace,
  topClickRate,
  KeywordSpread,
  KeywordSpreadQuery,
} from './keyword-filters.ts'

// Link counts of a ranking page, or their average over a result page. Ranks go from 0 to 1000.
const amount = z.number().min(0).max(1e12)
const scale = z.number().min(0).max(1000)
export const LinkStrength = z.strictObject({
  links: amount,
  domains: amount,
  follow: amount.optional(),
  rank: scale.optional(),
  domainRank: scale.optional(),
})
export type LinkStrength = z.infer<typeof LinkStrength>

export const MetricDetails = {
  serpLinks: LinkStrength.optional(),
  additionalIntents: z
    .array(Intent.or(z.literal('local')))
    .min(1)
    .max(4)
    .optional(),
}

export const Statistics = z
  .strictObject({
    volume: count.nullable(),
    difficulty: percent.nullable(),
    competition: percent.nullable(),
    cpc: z
      .strictObject({
        minor: z.int().min(0).max(100000000),
        currency: ClickCurrency,
      })
      .nullable(),
    intent: Intent.nullable(),
    ...MetricDetails,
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
export function metricDetails(value?: Pick<Statistics, keyof typeof MetricDetails> | null) {
  return {
    ...(value?.serpLinks && { serpLinks: value.serpLinks }),
    ...(value?.additionalIntents && { additionalIntents: value.additionalIntents }),
  }
}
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
// A chosen target page is stored the way result lists name it, so that both can be compared.
export const TargetPage = PublicPage.refine(
  (value) => (URL.parse(value)?.href.length ?? 0) <= 1024,
).overwrite((value) => URL.parse(value)?.href ?? value)
export const Result = z.strictObject({
  absolute: z.int().min(1).max(250),
  organic: z.int().min(1).max(100).nullable(),
  url: PublicPage.overwrite((value) => URL.parse(value)?.href ?? value).pipe(PublicPage),
  title: label(200).nullable(),
  // The path may not be published: url names only the host and is no page.
  cut: z.literal(true).optional(),
})
export type Result = z.infer<typeof Result>
// "People also ask" questions and related searches. Readings before 2026-12 carry neither.
const serpPhrases = z.array(label(200)).max(20).optional()
// Treat an unexplained search adjustment like a correction.
export const Searched = z.strictObject({
  kind: z.enum(['replaced', 'included', 'none', 'adjusted']),
  phrase: label(200).optional(),
})
export type Searched = z.infer<typeof Searched>
// Depth counts checked places. Ended means the supplier confirmed the end and billed fewer pages.
// Whole means all ordered pages arrived, even with fewer results. Unknown places have no known owner.
export const Results = z
  .strictObject({
    depth: z.int().min(1).max(100),
    results: z.array(Result).max(100),
    ended: z.literal(true).optional(),
    whole: z.literal(true).optional(),
    unknown: z.array(z.int().min(1).max(100)).min(1).max(100).optional(),
    searched: Searched.optional(),
    overview: z
      .strictObject({
        response: z.string().min(1).max(48000),
        citations: z.array(PublicPage).max(50),
        sources: z.array(PublicPage).max(50),
        followUps: z.array(z.string().max(200)).max(25),
      })
      .optional(),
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
    const unknown = new Set(v.unknown)
    if (!v.results.length && !unknown.size) return false
    if (unknown.size !== (v.unknown?.length ?? 0) || (v.ended && v.whole)) return false
    const skip = () => {
      while (unknown.delete(organic + 1)) organic++
    }
    for (const result of v.results) {
      skip()
      if (result.absolute <= absolute || (result.organic !== null && result.organic !== ++organic))
        return false
      absolute = result.absolute
    }
    skip()
    return unknown.size === 0 && (organic === v.depth || (v.ended === true && organic < v.depth))
  })
export type Results = z.infer<typeof Results>
// The organic places a list really names. An inferred end never adds to them.
export const listed = (v: Pick<Results, 'results' | 'unknown'>) =>
  v.results.filter((result) => result.organic !== null).length + (v.unknown?.length ?? 0)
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
const bought = { ...provider, supplier: z.literal('seranking').optional() } // only of the second one
export const Reading = z.discriminatedUnion('kind', [
  z.discriminatedUnion('source', [metrics, metrics.extend(bought)]),
  z.discriminatedUnion('source', [serp, serp.extend(provider)]),
])
export type Reading = z.infer<typeof Reading>
// Entries per import and per request, including the free lookup.
export const importRows = 10_000
export const importLimit = 200
export const ImportKeywords = Market.extend({
  ...importFields,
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
  note: KeywordNote.nullable().optional(),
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
  z.strictObject({ type: z.literal('add'), list: ListName.refine(visibleText, visibleIssue) }),
  z.strictObject({ type: z.literal('remove'), list: ListName }),
  z.strictObject({
    type: z.literal('topic'),
    topic: Description.refine(visibleText, visibleIssue).nullable(),
  }),
  z.strictObject({ type: z.literal('targetPage'), targetPage: TargetPage.nullable() }),
  z.strictObject({ type: z.literal('priority'), priority: Priority.nullable() }),
  z.strictObject({ type: z.literal('status'), status: KeywordStatus }),
  // Several plan fields in one step. A field left out stays as it is.
  z
    .strictObject({
      type: z.literal('plan'),
      topic: Description.refine(visibleText, visibleIssue).nullable().optional(),
      targetPage: TargetPage.nullable().optional(),
      priority: Priority.nullable().optional(),
      status: KeywordStatus.optional(),
      note: KeywordNote.nullable().optional(),
    })
    .refine((v) => [v.topic, v.targetPage, v.priority, v.status, v.note].some((x) => x !== undefined)),
  z.strictObject({ type: z.literal('tag'), tag: TagName.refine(visibleText, visibleIssue) }),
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
export const KeywordSelection = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ids'),
    ids: z
      .array(KeywordId)
      .min(1)
      .max(bulkLimit)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  // Every match of the filter across all pages, minus the unticked keywords.
  z.strictObject({
    kind: z.literal('filter'),
    filter: BulkFilter,
    expectedCount: z.int().min(0).max(bulkLimit).optional(),
    except: z
      .array(KeywordId)
      .max(bulkLimit)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
  }),
])
export type KeywordSelection = z.infer<typeof KeywordSelection>
export const BulkKeywords = z.strictObject({
  selection: KeywordSelection,
  change: z.discriminatedUnion('type', [...KeywordChange.options, WatchOn]),
})
export type BulkKeywords = z.infer<typeof BulkKeywords>
export const BulkResult = z.strictObject({
  workspaceId: WorkspaceId,
  // The first of them, or every keyword on the device of 'watchOn'.
  ids: z.array(KeywordId).max(bulkLimit),
  changed: z.int().min(0).max(bulkLimit),
  costCents: z.literal(0),
  // After deleting: the entry of the trash that holds all of them.
  trash: z.uuid().optional(),
})
export type BulkResult = z.infer<typeof BulkResult>
// Figures of one list. The coverage (withVolume of count) comes with every sum.
export const ListFigures = z.strictObject({
  withVolume: z.int().nonnegative(),
  // A sum, so it exceeds what one keyword can hold.
  volume: z.int().nonnegative(),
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
const newList = { name: ListName.refine(visibleText, visibleIssue), ...look }
export const CreateListInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('manual'), ...newList }),
  z.strictObject({ mode: z.literal('smart'), ...newList, rules: ListRules }),
])
export type CreateListInput = z.infer<typeof CreateListInput>
export const UpdateListInput = z
  .strictObject({
    name: newList.name.optional(),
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
export const CreateTagInput = z.strictObject({
  name: TagName.refine(visibleText, visibleIssue),
  color: LookColor,
})
export type CreateTagInput = z.infer<typeof CreateTagInput>
// Renaming changes the tag on every keyword that carries it.
export const UpdateTagInput = z
  .strictObject({
    name: TagName.refine(visibleText, visibleIssue).optional(),
    color: LookColor.optional(),
  })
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
// Movements on page 1 and the presence of each host (latest measurement per keyword, 30 days).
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
  volume: z.int().nonnegative().nullable(),
})
export const MatrixRow = z.strictObject({
  topic: Description.nullable(),
  total: z.int().nonnegative(),
  volume: MatrixCell.shape.volume,
  cells: z.array(MatrixCell).max(10),
})
export const KeywordMatrix = z.strictObject({
  workspaceId: WorkspaceId,
  axis: MatrixAxis,
  columns: z.array(z.string()).max(10),
  total: z.int().nonnegative(),
  volume: MatrixCell.shape.volume,
  rows: z.array(MatrixRow).max(200),
})
export type KeywordMatrix = z.infer<typeof KeywordMatrix>
export const AddReading = z.strictObject({ id: KeywordId, reading: ReadingInput })
export type AddReading = z.infer<typeof AddReading>
export const MutationResult = z.strictObject({
  workspaceId: WorkspaceId,
  ids: z.array(KeywordId).max(importLimit),
  changed: z.int().min(0).max(importLimit),
  costCents: z.literal(0),
  // After deleting: the entry of the trash that holds all of them.
  trash: z.uuid().optional(),
})
export type MutationResult = z.infer<typeof MutationResult>
// conflict: other metrics are stored for that date, or newer ones fill the history.
export const RefusedEntry = z.strictObject({
  index: z
    .int()
    .min(0)
    .max(importLimit - 1),
  reason: z.enum(['conflict', 'limit_reached', 'invalid_request']),
})
export type RefusedEntry = z.infer<typeof RefusedEntry>
// ids holds the saved entries in their order, without the refused ones.
export const ImportResult = MutationResult.extend({
  refused: z.array(RefusedEntry).max(importLimit).optional(),
  // Keywords that came back from the trash, with their version. New ones start at 0.
  recalled: z
    .array(z.strictObject({ id: KeywordId, version: z.int().positive() }))
    .max(importLimit)
    .optional(),
})
export type ImportResult = z.infer<typeof ImportResult>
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
// Figures of one keyword in the chosen town.
export const KeywordLocal = z.strictObject({
  state: LocalVolumeState,
  volume: Statistics.shape.volume,
  competition: Statistics.shape.competition,
  cpc: Statistics.shape.cpc,
  trend: Statistics.shape.trend,
  observedAt: time.nullable(),
  // The spelling Google used instead, and how many other keywords carry the same value.
  spelled: Phrase.nullable(),
  shared: count,
})
export type KeywordLocal = z.infer<typeof KeywordLocal>
// The whole selection in the chosen town. volume counts a shared value once.
export const KeywordTotals = z.strictObject({
  // null: nothing is known about the town.
  place: Place.nullable(),
  // The current list does not carry the town any more. Stored values stay, nothing new is bought.
  retired: z.boolean(),
  volume: z.int().nonnegative().nullable(),
  states: z.record(LocalVolumeState, count),
  // Twelve newest months, a shared value once.
  demand: z
    .array(z.strictObject({ month: date, volume: z.int().nonnegative(), counted: count }))
    .max(12),
  since: time.nullable(),
})
export type KeywordTotals = z.infer<typeof KeywordTotals>
// A measurement after the shown position did not contain the website. It is held
// back until a second one agrees (docs/rankings-read.md). depth: the results it
// proves. shallow: the list ended above the shown position and says nothing.
export const RankDoubt = z.strictObject({
  state: z.enum(['shallow', 'checking', 'open']),
  observedAt: time,
  depth: z.int().min(1).max(100),
  // The search engine changed the query of this measurement.
  searched: Searched.optional(),
})
export type RankDoubt = z.infer<typeof RankDoubt>
// Only while two suppliers measured keywords of the website. other: the reading of the one that is
// not used here. silentAt: when the second supplier had no data for this keyword.
const RowSuppliers = z.strictObject({
  other: Reading.options[0].nullable(),
  silentAt: time.nullable(),
})
export const questionMeasures = {
  aiRequests: z
    .strictObject({
      engine: z.literal('chatgpt'),
      estimate: z.int().min(0).max(10000000000),
      observedAt: z.int().positive(),
    })
    .nullable()
    .optional(),
  aiRequestsReason: z.enum(['unknown', 'not_reported']).nullable().optional(),
  citations: z
    .array(
      z.strictObject({
        engine: z.enum(['google', 'chatgpt']),
        place: z.int().min(1).max(2000),
        observedAt: z.int().positive(),
      }),
    )
    .max(2)
    .optional(),
}

export const KeywordRow = Keyword.extend({
  volume: Statistics.shape.volume.optional(),
  ...questionMeasures,
  local: KeywordLocal.optional(),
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
  // Source 'provider' is always national, also for a keyword with a location.
  metrics: Reading.options[0].nullable(),
  position: Position.nullable(),
  previous: Position.nullable(),
  // Absent without a held back measurement.
  doubt: RankDoubt.optional(),
  suppliers: RowSuppliers.optional(),
})
export type KeywordRow = z.infer<typeof KeywordRow>
export const pageSize = 20
// Match a page or one import without sending a query string or a complete library.
// Preserve display order, including Console variants of one normalized term.
export const KeywordLookup = Market.extend({
  phrases: z.array(Phrase).min(1).max(importLimit),
})
export type KeywordLookup = z.infer<typeof KeywordLookup>
export const KeywordMatches = z.strictObject({
  workspaceId: WorkspaceId,
  ids: z.array(KeywordId.nullable()).min(1).max(importLimit),
  // In the order of ids: which of them are observed in the rankings.
  tracked: z.array(z.boolean()).max(importLimit).optional(),
})
export const ContentRankingPeriod = z.strictObject({
  since: z
    .string()
    .regex(/^\d{1,15}$/)
    .optional(),
})
export const ContentRankings = z.strictObject({
  workspaceId: WorkspaceId,
  auditId: AuditId,
  urlId: UrlId,
  total: count,
  items: z.array(KeywordRow).max(100),
})
export type ContentRankings = z.infer<typeof ContentRankings>
// otherScale: keywords of the selection whose difficulty sums and difficulty filters leave out.
export const LibrarySuppliers = z.strictObject({ leading: DataSupplier, otherScale: count })
export const Library = z.strictObject({
  // Empty selections may still have a private order awaiting reconciliation.
  hasOrders: z.boolean().optional(),
  // Only with a chosen town.
  local: KeywordTotals.optional(),
  summary: z
    .strictObject({
      volume: z.int().nonnegative().nullable(),
      volumeCount: count,
      // Only when all available prices in the selection share a currency.
      cpcCurrency: ClickCurrency.optional(),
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
  // Keywords whose newest measurement missed them and is held back, see RankDoubt.
  unconfirmed: count,
  positionPeriod: z.strictObject({ from: time, to: time }).optional(),
  lists: z.array(ListName).max(listLimit),
  topics: z.array(Description).max(500).optional(),
  tags: z.array(TagName).max(500).optional(),
  // Distribution of the whole selection, not only the page.
  stages: z.record(KeywordStatus, count).optional(),
  intents: z.record(z.enum([...Intent.options, 'unknown']), count).optional(),
  // Summed monthly search volume of the selection over the last twelve months.
  // counted: keywords with a value in that month.
  demand: KeywordTotals.shape.demand.optional(),
  // Only while two suppliers measured keywords of the website.
  suppliers: LibrarySuppliers.optional(),
  items: z.array(KeywordRow).max(largestPage),
  page: Filter.shape.page,
  costCents: z.literal(0),
})
export type Library = z.infer<typeof Library>
export const historyLimit = 5000
export const KeywordLink = Keyword.pick({ id: true, lists: true })
export const QuestionLink = z.strictObject({ id: DocumentId, lists: Keyword.shape.lists })
export const FromQuestions = z.strictObject({
  promptIds: z
    .array(DocumentId)
    .min(1)
    .max(importLimit)
    .describe('Watched questions from ai_prompts_list.'),
  list: ListName.nullable()
    .optional()
    .describe('Existing or new manual list. Omit to save without a list.'),
})
export type FromQuestions = z.infer<typeof FromQuestions>
export const QuestionsSaved = z.strictObject({
  saved: z.int().nonnegative(),
  refused: z
    .array(
      z.strictObject({
        promptId: DocumentId,
        reason: z.enum([
          'missing',
          'not_watched',
          'too_long',
          'duplicate',
          'invalid_request',
          'limit_reached',
          'conflict',
        ]),
      }),
    )
    .max(importLimit),
})
export type QuestionsSaved = z.infer<typeof QuestionsSaved>
export const Detail = z.strictObject({
  question: QuestionLink.optional(),
  workspaceId: WorkspaceId,
  revision: Revision,
  entry: KeywordRow,
  results: Reading.options[1].nullable(),
  history: z.array(Position).max(historyLimit),
  historyMore: z.literal(true).optional(),
  metricsHistory: z.array(Reading.options[0]).max(24),
  // Only while both suppliers measured this keyword: their readings, newest first.
  suppliers: z
    .strictObject({
      leading: DataSupplier,
      dataforseo: z.array(Reading.options[0]).min(1).max(24),
      seranking: z.array(Reading.options[0]).min(1).max(24),
    })
    .optional(),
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
const domainCount = rivalLimit + 1
export const ComparisonQuery = Market.pick({
  market: true,
  language: true,
  device: true,
  location: true,
}).extend({
  domains: z
    .array(WebsiteDomain)
    .max(rivalLimit)
    .overwrite((rows) => [...new Set(rows)]),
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
    observed: z.array(z.boolean()).max(domainCount).optional(),
    ranks: z.array(Position.shape.organic).min(1).max(domainCount),
    urls: z.array(Position.shape.url).optional(),
    absolute: z.array(Position.shape.absolute).optional(),
  })
  .refine(
    ({ ranks, urls, absolute, observed }) =>
      (!observed || observed.length === ranks.length) &&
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
  domains: z.array(WebsiteDomain).min(1).max(domainCount),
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
