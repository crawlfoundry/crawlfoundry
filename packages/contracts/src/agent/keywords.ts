import { questionMeasures } from '../keywords.ts'
import { z } from 'zod'
import {
  Criterion,
  Description,
  Device,
  FilterFields,
  Intent,
  KeywordId,
  KeywordInput,
  KeywordStatus,
  ListIcon,
  ListId,
  ListName,
  ListRules,
  LookColor,
  Market,
  MatrixAxis,
  Origin,
  Phrase,
  Priority,
  SavedViewId,
  SavedViewName,
  TagId,
  TagName,
  bulkLimit,
  percent,
  rangeFields,
  tagLimit,
} from '../keyword-filters.ts'
import { DataSupplier } from '../data-suppliers.ts'
import { ExportFormat } from '../exports.ts'
import { ChanceReason, GroupBy, KeywordOverview, OverlapKind } from '../keyword-insights.ts'
import { Opportunity } from '../keyword-discovery.ts'
import {
  importLimit,
  KeywordChange,
  RankDoubt,
  RefusedEntry,
  Result,
  Results,
  rivalLimit,
  SaveStagesInput,
  MetricDetails,
  QuestionLink,
  Statistics,
} from '../keywords.ts'
import { WebsiteDomain } from '../settings.ts'
import {
  Day,
  describedBy,
  Id,
  Instant,
  Interval,
  MeasuredInstant,
  periodInput,
  sortBy,
  SearchPhrase,
} from './common.ts'

// Rows the examples below name. tests/capabilities/keywords.ts creates them.
export const sample = {
  keyword: 'a0000000-0000-4000-8000-000000000001',
  question: 'a0000000-0000-4000-8000-000000000008',
  planned: 'a0000000-0000-4000-8000-000000000002',
  measured: 'a0000000-0000-4000-8000-000000000003',
  deleted: 'a0000000-0000-4000-8000-000000000004',
  spare: 'a0000000-0000-4000-8000-000000000005',
  list: 'a0000000-0000-4000-8000-000000000011',
  tag: 'a0000000-0000-4000-8000-000000000012',
  view: 'a0000000-0000-4000-8000-000000000013',
  spareList: 'a0000000-0000-4000-8000-000000000014',
  deletedList: 'a0000000-0000-4000-8000-000000000015',
  spareView: 'a0000000-0000-4000-8000-000000000016',
  deletedView: 'a0000000-0000-4000-8000-000000000017',
  spareTag: 'a0000000-0000-4000-8000-000000000018',
  deletedTag: 'a0000000-0000-4000-8000-000000000019',
  spareTopic: 'Altes Sortiment',
  deletedTopic: 'Früheres Sortiment',
} as const

const text = z.string()
const number = z.number().nullable()
const total = z.int().min(0)
const Price = z.strictObject({ minor: z.int(), currency: text }).nullable()

// The filter of the keyword table. Several fields narrow the choice together.
export const KeywordFilter = describedBy(
  z.strictObject({
    // The same field is called search everywhere. First, so that a refusal always names it.
    search: SearchPhrase.optional(),
    ...FilterFields.omit({
      text: true,
      since: true,
      daily: true,
      rankDepth: true,
      order: true,
      desc: true,
      page: true,
      size: true,
      // Older single forms of intents, priorities and positionMin.
      intent: true,
      priority: true,
      positionBand: true,
    }).shape,
    question: FilterFields.shape.question.describe('true for questions, false for other keywords.'),
    listId: FilterFields.shape.listId.describe(
      'List ID from keyword_groups_list, view lists, or list.id from keyword_groups_save. Use list for a name.',
    ),
    focus: FilterFields.shape.focus.describe(
      'up, down, new: against the measurement before. missing: no figures yet. buyable: of these, the ones to buy.',
    ),
  }),
  'keywords_list',
  'filter',
)
export type KeywordFilter = z.infer<typeof KeywordFilter>
const filter = KeywordFilter.optional().describe(
  'All fields together narrow the choice. cpcMin and cpcMax in cents. place adds local volume.',
)
const selection = {
  search: KeywordFilter.shape.search.describe('Part of the keyword, instead of search in filter.'),
  filter,
}
// Only while a second supplier is connected. metricsOrigin: volume, difficulty, competition, cpc and
// intent come from somebody else than origin of the frame says. scale: whose difficulty it is. The
// values of two suppliers cannot be compared.
const measuredBy = {
  metricsOrigin: z.enum([...DataSupplier.options, 'entered']).optional(),
  scale: DataSupplier.optional(),
}
export const KeywordItem = z.strictObject({
  ...questionMeasures,
  id: Id,
  phrase: text,
  market: text,
  language: text,
  device: Device,
  location: text.nullable(),
  topic: text.nullable(),
  targetPage: text.nullable(),
  priority: Priority.nullable(),
  status: text,
  tags: z.array(text),
  lists: z.array(text),
  // Whether its ranking is watched.
  tracked: z.boolean(),
  origin: Origin,
  volume: number,
  difficulty: number,
  competition: number,
  cpc: Price,
  intent: Intent.nullable(),
  ...MetricDetails,
  measuredAt: Instant.nullable(),
  ...measuredBy,
  // Organic position. Null with a depth: not among the first depth results.
  position: number,
  // The measurement before, of the day previousAt.
  previousPosition: number,
  previousAt: Instant.nullable(),
  url: text.nullable(),
  depth: number,
  positionAt: Instant.nullable(),
  // A newer measurement missed the website and waits for a second one: checking, open.
  // shallow: it did not look deep enough to tell.
  doubt: RankDoubt.shape.state.nullable(),
  // Only with filter.place.
  localVolume: number,
  createdAt: Instant,
  updatedAt: Instant,
  // Send it back with a change.
  version: z.int(),
})
export type KeywordItem = z.infer<typeof KeywordItem>
// All views of a tool share one field, so its values are the same everywhere. Each view takes
// the names that fit its rows and refuses the others.
type Sort<F extends string> = F | `-${F}`
export const sortOf = <A extends string, const F extends A>(
  all: z.ZodType<Sort<A>, Sort<A>> & { options: string[] },
  names: readonly F[],
): z.ZodType<Sort<F>, Sort<F>> => sortBy(...(names as readonly [F, ...F[]])).meta({ enum: all.options })
const others = Criterion.exclude(['volume']).options
const listSort = sortBy('volume', ...others, 'score', 'count', 'top_ten', 'name')
export const KeywordListInput = z.strictObject({
  ...selection,
  sort: sortOf(listSort, Criterion.options)
    .optional()
    .describe('-volume if left out. changed: when the keyword was last changed.'),
})
export const KeywordItems = z.strictObject({ items: z.array(KeywordItem) })

export const FilterOnly = z.strictObject(selection)
export const KeywordSummary = z.strictObject({
  total,
  tracked: total,
  withMetrics: total,
  withPosition: total,
  volume: number,
  difficulty: number,
  top3: number,
  top10: number,
  up: number,
  down: number,
  new: number,
  statuses: z.partialRecord(KeywordStatus, total),
  intents: KeywordOverview.shape.intents,
  // Search volume per month. counted: keywords with a value in that month.
  demand: z.array(z.strictObject({ month: Day, volume: total, counted: total })),
  // Percent of the newest month against the month before.
  demandChange: number,
  // Keywords per range of places.
  positions: KeywordOverview.shape.positions,
  // What is still to do. outdated: figures older than half a year. purchasable: of those
  // without a volume the ones an order can contain.
  open: KeywordOverview.shape.open,
})
export const SpreadInput = FilterOnly.extend({ field: z.enum(rangeFields) })
export const Spread = z.strictObject({
  field: z.enum(rangeFields),
  // Every step starts at from and ends before the next one.
  steps: z.array(z.strictObject({ from: z.number(), count: total })),
  unknown: total,
})
export const MatrixInput = FilterOnly.extend({ axis: MatrixAxis })
export const Matrix = z.strictObject({
  axis: MatrixAxis,
  total,
  // Volumes are null while none is known.
  volume: number,
  // The largest 200 topics.
  topics: z.array(
    z.strictObject({
      topic: text.nullable(),
      total,
      volume: number,
      cells: z.array(z.strictObject({ column: text, count: total, volume: number })),
    }),
  ),
})
export const Opportunities = z.strictObject({
  total,
  // Volume and difficulty known.
  placed: total,
  withoutDifficulty: total,
  withoutVolume: total,
  // The borders between the four groups. Filter by them to list one group.
  median: z.strictObject({ volume: z.number(), difficulty: z.number() }).nullable(),
  // quick: much volume, little difficulty. big: much of both. niche: little of both. hold: the rest.
  quick: total,
  big: total,
  niche: total,
  hold: total,
})
export const CompareInput = Market.pick({ market: true, language: true }).extend({
  device: Device.optional(),
  location: Description.optional(),
  domains: z.array(WebsiteDomain).min(1).max(rivalLimit),
})
const Rank = z.strictObject({
  domain: text,
  position: number,
  url: text.nullable(),
  observed: z.boolean().optional(),
})
export const Compared = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      volume: number,
      difficulty: number,
      measuredAt: Instant,
      depth: z.int(),
      ranks: z.array(Rank),
    }),
  ),
})

// Keywords worth work now, each with its reasons.
export const ChancesInput = FilterOnly.extend({
  reasons: z
    .array(ChanceReason)
    .min(1)
    .max(ChanceReason.options.length)
    .optional()
    .describe(
      'near_top: place 4 to 20. easy: difficulty up to 40 and not yet among the first 20. falling: worse than a month before the last measurement. rising_demand: searched more. wrong_page: not the planned page ranks. no_page: neither a place nor a planned page.',
    ),
  sort: sortOf(listSort, ['score', 'volume', 'difficulty', 'position'])
    .optional()
    .describe('chances: score (-score if left out), volume, difficulty or position.'),
})
export const Chances = z.strictObject({
  // Keywords per reason in the selection. One keyword can have several.
  reasons: z.record(ChanceReason, total),
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      topic: text.nullable(),
      // 0 to 100 from volume, difficulty and place, and what it suggests.
      score: number,
      next: Opportunity.shape.next,
      reasons: z.array(ChanceReason),
      volume: total,
      // Percent against the month before.
      demandChange: number,
      // Estimated visits a month on place 1.
      potential: total,
      difficulty: number,
      intent: Intent.nullable(),
      position: number,
      // On previousDay, when the month of falling began. A day without a place: not found then.
      previousPosition: number,
      previousDay: Day.nullable(),
      url: text.nullable(),
      targetPage: text.nullable(),
    }),
  ),
})
export const OverlapsInput = FilterOnly.extend({
  kind: OverlapKind.optional().describe(
    'own_pages, also if left out: several own pages rank for one keyword. wrong_page: another page ranks than planned. same_results: two keywords share most results, so one page may serve both.',
  ),
})
const Term = z.strictObject({
  id: Id,
  phrase: text,
  volume: number,
  position: number,
  targetPage: text.nullable(),
})
export const Overlaps = z.strictObject({
  // Keywords that were compared.
  checked: total,
  items: z.array(
    z.strictObject({
      keyword: Term,
      // own_pages: the pages that rank. wrong_page: the one that ranks.
      pages: z.array(z.strictObject({ url: text, position: z.int() })),
      // same_results: the second keyword and the shared addresses of the first ten.
      other: Term.nullable(),
      shared: number,
    }),
  ),
})
const groupSort = sortOf(listSort, ['count', 'volume', 'difficulty', 'position', 'top_ten', 'name'])
  .optional()
  .describe('groups: count (-count if left out), volume, difficulty, position, top_ten or name.')
export const GroupsInput = FilterOnly.extend({ by: GroupBy, sort: groupSort })
export const TargetPagesInput = FilterOnly.extend({ sort: groupSort })
export const Groups = z.strictObject({
  items: z.array(
    z.strictObject({
      // Null: the keywords without one.
      name: text.nullable(),
      count: total,
      tracked: total,
      volume: number,
      // Keywords with a known volume.
      withVolume: total,
      difficulty: number,
      ranked: total,
      top10: total,
      averagePosition: number,
      best: z.strictObject({ id: Id, phrase: text, position: z.int() }).nullable(),
    }),
  ),
})

// Every way that means one keyword also takes its phrase.
export const KeywordRef = Phrase.describe(
  'ID of a saved keyword or its phrase. With several of one phrase the watched one. If that is not clear, the error names their IDs.',
)
const keywordId = KeywordId
export const KeywordDetailsInput = z.strictObject({ keywordId: KeywordRef, ...periodInput })
export const KeywordDetails = z.strictObject({
  question: QuestionLink.optional(),
  keyword: KeywordItem,
  // What a person or an agent noted about it.
  note: text.nullable(),
  // Monthly search volume of up to 24 months.
  trend: z.array(z.strictObject({ month: Day, volume: total })),
  metrics: z.array(
    z.strictObject({
      measuredAt: Instant,
      volume: number,
      difficulty: number,
      competition: number,
      cpc: Price,
      ...measuredBy,
    }),
  ),
  positions: z.array(
    z.strictObject({
      measuredAt: Instant,
      position: number,
      depth: z.int(),
      url: text.nullable(),
    }),
  ),
})
export const KeywordHistoryInput = z.strictObject({
  keywordId: KeywordRef,
  ...periodInput,
  interval: Interval.optional().describe('In a tool more than six months by day come by week.'),
})
const Point = z.strictObject({
  measuredAt: Instant,
  // Null: not among the first depth results.
  position: number,
  depth: z.int(),
  url: text.nullable(),
})
export const KeywordCourse = z.strictObject({
  keywordId: Id,
  phrase: text,
  summary: z
    .strictObject({
      first: Point,
      last: Point,
      best: number,
      worst: number,
      // Places gained (above 0) or lost between the first and the last point.
      change: number,
      // Own pages that ranked in the period.
      pages: z.array(text),
    })
    .nullable(),
  // Oldest first, the last measurement of each day, week or month.
  positions: z.array(Point),
  demand: z.array(z.strictObject({ month: Day, volume: total })),
})
export const KeywordResultsInput = z.strictObject({
  keywordId: KeywordRef,
  measuredAt: Instant.optional().describe('A measuredAt from positions. Left out: the newest.'),
})
export const SearchResults = z.strictObject({
  measuredAt: Instant.nullable(),
  depth: number,
  results: z.array(
    z.strictObject({ position: number, absolute: z.int(), url: text, title: text.nullable() }),
  ),
  questions: z.array(text),
  related: z.array(text),
})
export const KeywordOnly = z.strictObject({ keywordId })
export const KeywordNamed = z.strictObject({ keywordId: KeywordRef })
export const ResultMoves = z.strictObject({
  measuredAt: Instant.nullable(),
  previousAt: Instant.nullable(),
  urls: z.array(z.strictObject({ url: text, previous: number })),
  hosts: z.array(z.strictObject({ host: text, keywords: total, top10: total, average: number })),
})
const market = {
  market: Market.shape.market,
  language: Market.shape.language,
  device: Device.optional().describe('desktop if left out.'),
  location: Description.optional().describe('Town or region of the search, left out for the country.'),
}
export const LookupInput = z.strictObject({
  ...market,
  phrases: z.array(Phrase).min(1).max(importLimit),
})
export const Lookup = z.strictObject({
  matches: z.array(z.strictObject({ phrase: text, id: Id.nullable(), tracked: z.boolean() })),
})

const own = Statistics.shape
const OwnFigures = z.strictObject({
  volume: own.volume.optional(),
  difficulty: own.difficulty.optional(),
  competition: percent.nullable().optional(),
  cpc: own.cpc.optional(),
  intent: own.intent.optional(),
  trend: own.trend.optional(),
})
// The figures as they are stored. What is missing stays unknown.
export const ownFigures = ({
  volume = null,
  difficulty = null,
  competition = null,
  cpc = null,
  intent = null,
  trend = [],
}: z.output<typeof OwnFigures>): Statistics => ({ volume, difficulty, competition, cpc, intent, trend })
// At least one figure, and the months of a trend in their order.
export const OwnMetrics = OwnFigures.extend({ measuredAt: MeasuredInstant }).refine(
  (metrics) => Statistics.safeParse(ownFigures(metrics)).success,
)
export type OwnMetrics = z.infer<typeof OwnMetrics>
export const AddKeywords = z.strictObject({
  ...market,
  device: Device.or(z.literal('both')).optional().describe('Website default if omitted.'),
  location: Description.nullable().optional().describe('Website default if omitted, null for national.'),
  keywords: z
    .array(
      z.strictObject({
        phrase: KeywordInput.shape.phrase,
        topic: Description.optional(),
        metrics: OwnMetrics.optional(),
      }),
    )
    .min(1)
    .max(importLimit),
  list: ListName.optional().describe('Created if it does not exist.'),
  tags: z.array(TagName).max(tagLimit).optional(),
  status: KeywordStatus.optional(),
  skipRefused: z
    .literal(true)
    .optional()
    .describe('Saves the others when single entries cannot be saved.'),
})
export const SavedKeywords = z.strictObject({
  // At most 200 of the changed keywords. After add all that were named, new or not.
  ids: z.array(Id),
  // Everything that is different now, the new ones included.
  changed: total,
  refused: z.array(RefusedEntry),
  // Only after add. known: saved before, nothing was stored twice.
  added: total.optional(),
  known: total.optional(),
})
// Every way to change a keyword except deleting and watching it. Deleting takes a right of its
// own. A paid schedule measures whatever is watched, so only rankings_track changes that.
type Option = (typeof KeywordChange.options)[number]
type Edit = Exclude<Option, { shape: { type: z.ZodLiteral<'delete'> | z.ZodLiteral<'track'> } }>
const edits = KeywordChange.options.filter(
  (option): option is Edit => !['delete', 'track'].includes(option.shape.type.value),
)
export const KeywordEdit = z.discriminatedUnion('type', edits as [Edit, ...Edit[]])
const change = KeywordEdit.describe(
  'add puts into a list, tag adds a tag. A list or tag that does not exist yet is created. plan sets several fields at once.',
)
export const ChangeKeyword = z.strictObject({
  keywordId: KeywordRef,
  version: z.int().min(0).describe('version of the keyword as you read it.'),
  change,
})
export const ChangeKeywords = z.strictObject({
  keywordIds: z.array(KeywordId).min(1).max(bulkLimit).optional().describe('Or filter.'),
  filter: filter.describe('Every match, instead of keywordIds. At least one field.'),
  except: z.array(KeywordId).min(1).max(bulkLimit).optional().describe('Not these. Only with filter.'),
  change,
})
export const AddMeasurement = z.strictObject({
  keywordId: KeywordRef,
  metrics: OwnMetrics.optional().describe('Own figures. Either metrics or results.'),
  results: z
    .strictObject({
      measuredAt: Instant,
      depth: z.int().min(1).max(100),
      entries: z
        .array(Result.pick({ absolute: true, organic: true, url: true, title: true }))
        .min(1)
        .max(100),
    })
    .refine(({ depth, entries }) => Results.safeParse({ depth, results: entries }).success, {
      params: { issue: 'incomplete_positions' },
    })
    .optional()
    .describe('An own search result, every organic place up to depth.'),
})

export const ListOnly = z.strictObject({ listId: ListId })
export const ViewOnly = z.strictObject({ viewId: SavedViewId })
export const TagOnly = z.strictObject({ tagId: TagId })
export const TopicOnly = z.strictObject({ topic: Description })
export const ExportKeywords = z.strictObject({
  format: ExportFormat.optional().describe('csv if left out.'),
  filter,
})

const count = { count: total }
const figures = { withVolume: total, volume: number, difficulty: number, top10: number }
export const Rules = z.strictObject({
  match: ListRules.shape.match,
  conditions: z.array(z.record(z.string(), z.unknown())),
})
const None = z.strictObject({})
export const NoInput = None
export const ListRow = z.strictObject({
  id: Id,
  name: text,
  // smart: its rules choose the keywords.
  mode: z.enum(['manual', 'smart']),
  rules: Rules.nullable(),
  color: LookColor,
  icon: ListIcon,
  ...count,
  ...figures,
  updatedAt: Instant,
})
export type ListRow = z.infer<typeof ListRow>
export const ListRows = z.strictObject({ items: z.array(ListRow) })
export const TagRow = z.strictObject({ id: Id, name: text, color: LookColor, ...count })
export const TagRows = z.strictObject({ items: z.array(TagRow) })
export const TopicRows = z.strictObject({
  items: z.array(z.strictObject({ topic: text, ...count, volume: number })),
})
export const Stage = z.strictObject({
  key: text,
  // Null: the standard name of the key.
  name: text.nullable(),
  color: LookColor,
  ...count,
})
export const Stages = z.strictObject({ stages: z.array(Stage) })
export const ViewRow = z.strictObject({
  id: Id,
  name: text,
  state: z.record(z.string(), z.unknown()),
  updatedAt: Instant,
})
export const ViewRows = z.strictObject({ items: z.array(ViewRow) })
const listRules = describedBy(ListRules, 'keyword_groups_save', 'rules')
export const PreviewRules = z.strictObject({ rules: listRules })
export const RulesPreview = z.strictObject({
  ...count,
  ...figures,
  first: z.array(z.strictObject({ id: Id, phrase: text, volume: number, difficulty: number })),
})

const look = { color: LookColor.optional(), icon: ListIcon.optional() }
export const AddList = z.strictObject({
  name: ListName,
  rules: listRules.optional().describe('Makes it a smart list that fills itself.'),
  ...look,
})
export const ChangeList = z.strictObject({
  listId: ListId,
  name: ListName.optional(),
  rules: listRules.optional().describe('Only for a smart list.'),
  ...look,
})
export const SavedList = z.strictObject({ list: ListRow })
export const AddTag = z.strictObject({ name: TagName, color: LookColor.optional() })
export const ChangeTag = z.strictObject({
  tagId: TagId,
  name: TagName.optional().describe('Renames it on every keyword.'),
  color: LookColor.optional(),
})
export const SavedTag = z.strictObject({ tag: TagRow })
export const RenameTopic = z.strictObject({
  topic: Description,
  to: Description.nullable().describe('An existing topic joins both. Null takes it off its keywords.'),
})
export const SaveStages = SaveStagesInput
const state = z
  .record(z.string(), z.unknown())
  .describe('Fields of filter plus order, desc and columns (standard, potenzial or ranking).')
export const AddView = z.strictObject({ name: SavedViewName, state })
export const ChangeView = z.strictObject({ viewId: SavedViewId, name: SavedViewName, state })
export const SavedViewRow = z.strictObject({ view: ViewRow })
