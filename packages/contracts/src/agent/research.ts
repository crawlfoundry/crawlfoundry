import { questionMeasures } from '../keywords.ts'
import { Exclusion } from '../settings.ts'
import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { DifficultyBand, figuresLimit, RunSide } from '../research.ts'
import { MetricDetails } from '../keywords.ts'
import { Month } from '../schedules.ts'
import { CourseUnknown } from './serp-lookups.ts'
import {
  CandidateFilter,
  CandidateSort,
  CandidateTab,
  QuestionGroup,
  QuestionGroups,
  Rejections,
  DiscoveryIssue,
  DiscoveryKind,
  DiscoveryLanguage,
  DiscoveryOrderId,
  DiscoveryOrderState,
  DiscoveryReceipt,
  DiscoverySource,
  ExpansionGroup,
  liveMinimum,
  Opportunity,
  QueryOrigin,
  runLimits,
  RunName,
  RunNumber,
  RunState,
  SourceIssue,
  SourceState,
  TopicId,
  UpdateRun,
} from '../keyword-discovery.ts'
import {
  Description,
  Device,
  Intent,
  ListName,
  Market,
  NewPhrase,
  normalize,
  Phrase,
} from '../keyword-filters.ts'
import { PlaceCode } from '../market-places.ts'
import { SerpType } from '../rank-features-schema.ts'
import {
  Day,
  describedBy,
  Id,
  Instant,
  intervalInput,
  periodInput,
  sortBy,
  SearchPhrase,
} from './common.ts'
import { KeywordFilter, KeywordRef, sortOf } from './keywords.ts'

// Keyword research and stored result pages. A research is named by its number, a keyword
// in it by its phrase.

// Rows the examples below name. tests/capabilities/research.ts creates them.
export const sample = {
  run: 1,
  // The same seeds some time later.
  later: 2,
  spare: 3,
  deleted: 4,
  phrase: 'gartenhaus kaufen',
  topic: '5a1e000000000001',
  spareTopic: '5a1e000000000002',
  deletedTopic: '5a1e000000000003',
} as const

const text = z.string()
const number = z.number().nullable()
const total = z.int().min(0)
const Price = z.strictObject({ minor: z.int(), currency: text }).nullable()
const run = RunNumber.describe('Number of the research, as research_get lists it.')
const market = Market.shape.market.describe('Country of the search, such as DE.')
const language = DiscoveryLanguage.describe('Language of the search.')
const distinct = (phrases: string[]) => new Set(phrases.map(normalize)).size === phrases.length

// Free ideas, before anything is stored.
export const IdeasInput = z.strictObject({
  search: SearchPhrase.refine((value) => [...value].length >= liveMinimum).describe('A word or phrase.'),
  market,
  language,
})
export const Ideas = z.strictObject({ phrases: z.array(text) })
export const TownsInput = z.strictObject({
  search: IdeasInput.shape.search,
  market,
})
export const Towns = z.strictObject({
  // missing: nobody opened the choice of towns for this country in the app yet.
  list: z.enum(['ready', 'loading', 'failed', 'missing']),
  items: z.array(
    z.strictObject({
      place: PlaceCode,
      town: text,
      region: text.nullable(),
      // City, county or another kind of area. Names repeat across them.
      kind: text,
    }),
  ),
})
export const NoInput = z.strictObject({})
export const StartsInput = z.strictObject({
  market: market.optional(),
  language: language.optional(),
})
export const Starts = z.strictObject({
  // Of the last stored period of Search Console.
  from: Day.nullable(),
  to: Day.nullable(),
  // The queries with most clicks and those on places 8 to 20, close to the first page.
  items: z.array(
    z.strictObject({
      phrase: text,
      clicks: total,
      impressions: total,
      position: number,
      page: text.nullable(),
    }),
  ),
})
export const Competitors = z.strictObject({
  items: z.array(
    z.strictObject({
      domain: text,
      label: text.nullable(),
      // Named in the knowledge, watched in rankings, found in result pages or analyzed before.
      origins: z.array(z.enum(['knowledge', 'ranking', 'results', 'analysis'])),
      // Saved keywords the domain ranks for, and those of them the website ranks for too.
      keywords: total,
      shared: total,
      best: number,
      analyzedAt: Day.nullable(),
    }),
  ),
})
export const Models = z.strictObject({
  items: z.array(
    z.strictObject({
      name: text,
      model: text,
      // observed: it shows the searches it ran. stated: it only names them. none: neither.
      searches: z.enum(['observed', 'stated', 'observed_or_stated', 'none']),
      maximumCents: total.nullable().describe('Most one question costs, in euro cents.'),
    }),
  ),
})

// Runs.
const seeds = z.array(NewPhrase).min(1).max(runLimits.seeds).refine(distinct)
export const StartResearch = z.strictObject({
  seeds: seeds.describe('Phrases to start from. They find more than single words.'),
  market,
  language,
  name: RunName.optional().describe('Left out: the seeds name it.'),
  groups: z
    .array(ExpansionGroup)
    .min(1)
    .max(5)
    .optional()
    .describe('What suggestions are asked for around each seed. All of the usual if left out.'),
})
export const AddSeeds = z.strictObject({ run, seeds })
export const ResearchRow = z.strictObject({
  // For items_delete, items_restore and runs_get. Everywhere else the number.
  id: Id,
  run: RunNumber,
  name: text.nullable(),
  note: text.nullable(),
  seeds: z.array(text),
  market: text,
  language: text,
  // collecting: suggestions still come in.
  state: RunState,
  // Kept ones stay when a website has too many.
  keep: z.boolean(),
  keywords: total,
  // Not in keywords. The filter hidden lists them.
  hidden: total,
  withVolume: total,
  spentCents: total.nullable(),
  createdAt: Instant,
  updatedAt: Instant,
})
export type ResearchRow = z.infer<typeof ResearchRow>
export const ListResearch = z.strictObject({
  search: SearchPhrase.optional().describe('Part of a name or a seed.'),
})
export const ResearchRows = z.strictObject({ items: z.array(ResearchRow) })
export const RunOnly = z.strictObject({ run })
export const ResearchSummary = ResearchRow.omit({ spentCents: true }).extend({
  rejected: Rejections.optional(),
  sources: z.array(
    z.strictObject({
      source: DiscoverySource,
      state: SourceState,
      found: total,
      omitted: total.optional(),
      issue: SourceIssue.nullable(),
    }),
  ),
})
export type ResearchSummary = z.infer<typeof ResearchSummary>
export const EditResearch = z
  .strictObject({
    run,
    name: UpdateRun.shape.name.describe('Null: the seeds name it again.'),
    keep: z.boolean().optional().describe(`Keeps it for good, at most ${runLimits.pinned}.`),
    note: UpdateRun.shape.note.describe('What it is about or what it showed. Null removes it.'),
  })
  .refine(({ name, keep, note }) => [name, keep, note].some((value) => value !== undefined))

// The same names as in the filter of keywords_list.
const least = (max: number) => z.int().min(0).max(max).optional()
export const ResearchFilter = describedBy(
  z.strictObject({
    tab: CandidateTab.optional().describe('Quick filter of the research.'),
    include: z
      .array(Phrase)
      .min(1)
      .max(10)
      .optional()
      .describe('Only phrases with all these texts. Use a letter or number in each.'),
    except: z.array(Phrase).min(1).max(runLimits.saved).optional().describe('Skip these whole phrases.'),
    exclude: z
      .array(Exclusion)
      .max(100)
      .optional()
      .describe('Replaces website exclusions. Send [] to include all.'),
    starts: Phrase.optional().describe('Begins with this text. Include a letter or number.'),
    volumeMin: least(10000000000),
    volumeMax: least(10000000000),
    trendMin: z.int().min(-100).optional().describe('Minimum year-over-year change in percent.'),
    trendMax: z.int().min(-100).optional().describe('Maximum year-over-year change in percent.'),
    difficultyMin: least(100),
    difficultyMax: least(100),
    cpcMin: least(100000000),
    cpcMax: least(100000000),
    wordsMin: least(40),
    wordsMax: least(40),
    intents: z.array(Intent).min(1).max(4).optional(),
    sources: z.array(DiscoverySource).min(1).max(12).optional(),
    topics: CandidateFilter.shape.topics.describe('Topic IDs or null for keywords without a topic.'),
    groupedQuestions: z
      .literal(true)
      .optional()
      .describe('Group similar questions before paging. Ranked by demand.'),
    question: z.literal(true).optional().describe('Only questions.'),
    questionWords: z.array(z.string().min(1).max(20)).min(1).max(20).optional(),
    saved: z.literal(false).optional().describe('Only keywords the website has not saved yet.'),
    hidden: z.literal(true).optional().describe('Only hidden keywords. Otherwise they are left out.'),
    order: DiscoveryOrderId.optional().describe('Only what this purchase added.'),
    place: PlaceCode.optional().describe('Adds the search volume of a town.'),
  }),
  'research_get',
  'filter',
)
export type ResearchFilter = z.infer<typeof ResearchFilter>
const serpType = describedBy(SerpType, 'serp_get', 'type')
const filter = ResearchFilter.optional().describe(
  'All fields together narrow the choice. cpcMin and cpcMax in cents.',
)
const more = CandidateSort.exclude(['volume']).options
const rowSort = sortBy('volume', ...more, 'count', 'name')
export const ResearchKeywordsInput = z.strictObject({
  run,
  filter,
  sort: sortOf(rowSort, CandidateSort.options)
    .optional()
    .describe('-volume if left out. -opportunity puts the best chances first.'),
})
const row = {
  phrase: text,
  volume: number,
  // Latest month against the same month a year earlier, or the month after it in twelve-month series.
  change: number,
  difficulty: number,
  cpc: Price,
  intent: Intent.nullable(),
  // 0 to 100 from volume, difficulty and the own place.
  opportunity: number,
  position: number,
}
export const ResearchItem = z.strictObject({
  ...questionMeasures,
  ...row,
  ...MetricDetails,
  topic: text.nullable(),
  question: text.nullable(),
  sources: z.array(DiscoverySource),
  // AI models that ran or named this search.
  models: z.array(text),
  saved: z.boolean(),
  competition: number,
  url: text.nullable(),
  measuredAt: Instant.nullable(),
  // Only with filter.place.
  localVolume: number,
})
export type ResearchItem = z.infer<typeof ResearchItem>
export const ResearchItems = z.strictObject({
  // Matches of the filter per source and intent.
  counts: z.strictObject({
    excluded: total,
    questions: total,
    unsaved: total,
    sources: z.partialRecord(DiscoverySource, total),
    intents: z.partialRecord(Intent, total),
  }),
  groups: QuestionGroups.optional(),
  items: z.array(
    ResearchItem.extend({
      group: QuestionGroup.optional(),
      variants: z.array(ResearchItem).optional(),
    }),
  ),
})
export const PhraseInput = z.strictObject({ run, phrase: Phrase })
const Related = z.strictObject({ phrase: text, volume: number, opportunity: number })
export const ResearchDetail = z.strictObject({
  keyword: ResearchItem.extend({ level: DifficultyBand.nullable(), hidden: z.boolean() }),
  trend: z.array(z.strictObject({ month: Day, volume: total })),
  // How it was found.
  origins: z.array(
    z.strictObject({
      source: DiscoverySource,
      seed: text.nullable(),
      prompt: text.nullable(),
      domain: text.nullable(),
      position: z.int().min(1).max(1000).optional(),
      page: text.optional(),
    }),
  ),
  positions: z.array(z.strictObject({ measuredAt: Instant, position: z.number() })),
  related: z.array(Related),
  questions: z.array(Related),
})
export const TopicsInput = z.strictObject({
  run,
  sort: sortOf(rowSort, ['count', 'volume', 'difficulty', 'opportunity', 'name'])
    .optional()
    .describe('topics: count (-count if left out), volume, difficulty, opportunity or name.'),
})
export const ResearchTopicRows = z.strictObject({
  // Keywords without a topic.
  unassigned: total,
  items: z.array(
    z.strictObject({
      id: text,
      name: text,
      // Made by a person or a program. Only these can be renamed and deleted.
      own: z.boolean(),
      count: total,
      volume: number,
      difficulty: number,
      measured: total,
      opportunity: number,
      next: Opportunity.shape.next,
      examples: z.array(text),
    }),
  ),
})
export const QuestionRows = z.strictObject({
  items: z.array(
    z.strictObject({
      word: text,
      count: total,
      volume: number,
      measured: total,
      examples: z.array(text),
    }),
  ),
})
export const FanoutsInput = z.strictObject({
  run,
  origin: QueryOrigin.optional().describe('observed: a model ran the search. stated: it only named it.'),
  model: z.string().min(1).max(100).optional(),
})
export const FanoutRows = z.strictObject({
  models: z.array(
    z.strictObject({
      model: text,
      asked: total,
      observed: total,
      stated: total,
      noSearch: total,
      notExposed: total,
      failed: total,
    }),
  ),
  items: z.array(
    z.strictObject({
      phrase: text,
      origin: QueryOrigin,
      volume: number,
      models: z.array(text),
      // How often it occurred, and at most three of the questions behind it.
      seen: total,
      prompts: z.array(text),
    }),
  ),
})
export const ResearchOrdersInput = RunOnly.extend({
  orderId: DiscoveryOrderId.optional().describe('One order with its receipt. Requires buy.'),
})
export const ResearchOrders = z.strictObject({
  receipt: z
    .strictObject({
      area: DiscoveryReceipt.shape.area,
      lines: DiscoveryReceipt.shape.items,
      acceptedAt: Instant.nullable(),
      heldUntil: Instant.nullable(),
    })
    .optional(),
  items: z.array(
    z.strictObject({
      id: Id,
      kind: DiscoveryKind,
      googleQuestions: z.literal(true).optional(),
      broaderSeed: text.optional(),
      state: DiscoveryOrderState,
      found: total,
      maximumCents: total.nullable(),
      // Null until settled or without buying rights.
      chargedCents: number,
      heldCents: total.nullable(),
      issue: DiscoveryIssue.nullable(),
      createdAt: Instant,
      finishedAt: Instant.nullable(),
    }),
  ),
})
export const CompareInput = z.strictObject({
  run,
  other: RunNumber.describe('An older research of the same country and language.'),
  side: RunSide.optional().describe('new: only in run, if left out. gone: only in other. both.'),
})
export const ComparedRows = z.strictObject({
  new: total,
  gone: total,
  both: total,
  items: z.array(
    z.strictObject({
      phrase: text,
      volume: number,
      difficulty: number,
      opportunity: number,
      saved: z.boolean(),
    }),
  ),
})
export const SaveResearch = z.strictObject({
  run,
  phrases: z
    .array(Phrase)
    .min(1)
    .max(runLimits.saved)
    .optional()
    .describe('Keywords of the research. Either these or filter.'),
  filter: filter.describe('Every match instead of phrases. An empty filter takes all.'),
  list: ListName.optional().describe('Created if it does not exist.'),
})
export const SavedResearch = z.strictObject({
  added: total,
  existing: total,
  skipped: total,
  // language_unsupported: only German and English can be saved. limit_reached: a keyword
  // has the most lists or figures it can hold.
  reason: z.enum(['language_unsupported', 'limit_reached']).nullable(),
  // Figures that came along.
  measured: total,
})
const chosen = {
  phrases: SaveResearch.shape.phrases,
  filter: SaveResearch.shape.filter,
}
const topicName = Description.describe('Name of a topic of its own.')
export const EditFound = z
  .strictObject({
    run,
    ...chosen,
    hidden: z.boolean().optional().describe('True hides them everywhere, false shows them again.'),
    topic: Description.nullable()
      .optional()
      .describe('Topic of its own, made if it is new. Null: the computed one again.'),
  })
  .refine((value) => value.hidden !== undefined || value.topic !== undefined)
export const NamedTopic = z.strictObject({ id: text, name: text })
export const EditedFound = z.strictObject({ changed: total, topic: NamedTopic.nullable() })
export const AddResearchTopic = z.strictObject({
  run,
  topicName,
  ...chosen,
  filter: SaveResearch.shape.filter.describe('Every match gets the topic. Left out: it starts empty.'),
})
const topicId = TopicId.describe('ID of a topic with own: true from the view topics.')
export const ResearchTopicOnly = z.strictObject({ run, topicId })
export const RenameResearchTopic = z.strictObject({ run, topicId, topicName })
export const ExportResearch = z.strictObject({
  run,
  format: ExportFormat.optional().describe('csv if left out.'),
  filter,
})

export const MetricsInput = z.strictObject({
  market,
  language,
  phrases: z.array(NewPhrase).min(1).max(figuresLimit).refine(distinct),
  trend: z.boolean().optional().describe('Adds the stored monthly search volumes.'),
})
export const MetricRows = z.strictObject({
  // Only phrases with stored figures, in the order asked.
  items: z.array(
    z.strictObject({
      phrase: text,
      volume: number,
      change: number,
      difficulty: number,
      cpc: Price,
      competition: number,
      intent: Intent.nullable(),
      ...MetricDetails,
      measuredAt: Instant,
      trend: z.array(z.strictObject({ month: Day, volume: total })).optional(),
    }),
  ),
  // Never measured, and measured but not for this way.
  unknown: z.array(text),
  withheld: z.array(text),
  note: text,
})

// Stored result pages of saved keywords.
const keywordId = KeywordRef
const top = z.array(text)
export const SerpInput = z.strictObject({
  keywordId,
  day: Day.optional().describe('A day of days. The newest page if left out.'),
  results: z.int().min(1).max(100).optional().describe('How many organic results, 10 if left out.'),
})
export const SerpView = z.strictObject({
  keywordId: Id,
  phrase: text,
  measuredAt: Instant.nullable(),
  // Null is inconclusive while a place has no known owner.
  unknown: z.array(z.int().min(1).max(100)).min(1).max(100).optional(),
  position: number,
  url: text.nullable(),
  depth: number,
  // Parts of the page such as ai_overview or people_also_ask.
  types: z.array(SerpType),
  results: z.array(
    z.strictObject({
      position: z.int(),
      // Null: only the host may be named.
      url: text.nullable(),
      host: text,
      title: text.nullable(),
      own: z.boolean(),
    }),
  ),
  questions: z.array(text),
  related: z.array(text),
  // The newest 20 days with a stored page.
  days: z.array(Day),
})
export const SerpHistoryInput = z.strictObject({
  keywordId: keywordId.optional().describe('A saved keyword. Leave out to name any phrase instead.'),
  phrase: Phrase.optional().describe('Any phrase, together with market and language.'),
  market: market.optional(),
  language: Market.shape.language.optional().describe('Language of the search.'),
  device: Device.optional().describe('desktop if left out.'),
  location: Description.optional().describe('As when the page was bought. The country if left out.'),
  ...periodInput,
  ...intervalInput,
})
export const SerpHistoryView = z.strictObject({
  // Null: the phrase is no saved keyword.
  keywordId: Id.nullable(),
  phrase: text,
  // 0 to 100: how many of the first ten domains stay from one page to the next.
  stability: number,
  // The domains seen most among the first ten. position: on the newest page.
  hosts: z.array(
    z.strictObject({ host: text, own: z.boolean(), pages: total, best: z.int(), position: number }),
  ),
  // Newest first, compared with the page before.
  items: z.array(
    z.strictObject({
      measuredAt: Instant,
      // archive: a month bought with research_preview. Its page was not measured for this website.
      from: z.enum(['measured', 'archive']),
      position: number,
      depth: z.int(),
      unknown: CourseUnknown,
      entered: top,
      left: top,
    }),
  ),
})
export const SerpCourseInput = z.strictObject({
  ...SerpHistoryInput.pick({
    ...{ keywordId: true, phrase: true, market: true, language: true, device: true, location: true },
  }).shape,
  months: z.int().min(1).max(12).optional().describe('Calendar months up to now. 12 if left out.'),
})
export const SerpCourseView = z.strictObject({
  // Null: the phrase is no saved keyword.
  keywordId: Id.nullable(),
  phrase: text,
  // Oldest first. measuredAt null: no page of this month is stored.
  months: z.array(
    z.strictObject({
      month: Month,
      measuredAt: Instant.nullable(),
      from: z.enum(['measured', 'archive']).nullable(),
      unknown: CourseUnknown,
    }),
  ),
  // One place for each of months. Null: no confirmed position. See unknown for unreadable places.
  sites: z.array(z.strictObject({ host: text, own: z.boolean(), positions: z.array(number) })),
})
export const SerpChangesInput = z.strictObject({
  keywordId,
  from: Day.optional().describe('Compares the newest page up to this day. The page before if left out.'),
  to: Day.optional().describe('The newest page if left out.'),
})
export const SerpChangesView = z.strictObject({
  keywordId: Id,
  phrase: text,
  measuredAt: Instant.nullable(),
  previousAt: Instant.nullable(),
  // Results compared, the smaller depth of both pages.
  depth: number,
  // What to read where nothing moved between the two pages.
  note: text.nullable(),
  // Null: not on that page.
  items: z.array(
    z.strictObject({
      url: text.nullable(),
      host: text,
      own: z.boolean(),
      position: number,
      previous: number,
    }),
  ),
})
const keywords = KeywordFilter.optional().describe('Chooses the keywords. All if left out.')
export const SerpRivalsInput = z.strictObject({ filter: keywords })
export const SerpRivals = z.strictObject({
  // Keywords of the selection, and those with a stored page.
  keywords: total,
  withPage: total,
  items: z.array(
    z.strictObject({
      host: text,
      own: z.boolean(),
      // Keywords it stands among the first ten for.
      keywords: total,
      top3: total,
      averagePosition: z.number(),
      // A month, from volume and place. No measured clicks.
      estimatedVisits: number,
    }),
  ),
})
export const SerpListInput = z.strictObject({
  filter: keywords,
  type: serpType.optional().describe('Only pages with this part, such as ai_overview.'),
})
export const SerpRows = z.strictObject({
  items: z.array(
    z.strictObject({
      keywordId: Id,
      phrase: text,
      volume: number,
      measuredAt: Instant,
      position: number,
      url: text.nullable(),
      depth: z.int(),
      unknown: SerpView.shape.unknown,
      types: z.array(SerpType),
    }),
  ),
})
