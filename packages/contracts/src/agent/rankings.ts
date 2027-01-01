import { z } from 'zod'
import { GoogleUpdate, GoogleUpdateCoverage } from '../google-updates.ts'
import { ExportFormat } from '../exports.ts'
import {
  bulkLimit,
  Description,
  Device,
  KeywordChange,
  KeywordId,
  ListName,
  Market,
  KeywordInput,
  TargetPage,
  RefusedEntry,
  Result,
  SerpType,
  TagName,
  tagLimit,
} from '../keywords.ts'
import {
  AheadMeasure,
  DiagnosisGap,
  DiagnosisQuery,
  DiagnosisStrength,
  FeatureKind,
  GroupBy,
  GroupQuery,
  KeywordTableQuery,
  OverlapQuery,
  Owner,
  PagesAhead,
  RankFlag,
  RankingFilter,
  RankingRow,
  RankMeasurement,
  RankStatus,
  Relation,
  SaveView,
  trackLimit,
} from '../rankings.ts'
import { DataSupplier } from '../supplier-names.ts'
import { RankDepth } from '../keyword-orders.ts'
import { RunState } from '../runs.ts'
import {
  Day,
  GivenDay,
  describedBy,
  Id,
  Instant,
  Interval,
  intervalInput,
  largestNumber,
  MeasuredInstant,
  periodInput,
  sortBy,
  SearchPhrase,
} from './common.ts'
import { KeywordFilter, KeywordRef } from './keywords.ts'
import { maxCents } from './purchases.ts'

// Rows the examples below name. tests/capabilities/rankings.ts creates them.
export const sample = {
  keyword: 'a0000000-0000-4000-8000-00000000c101',
  released: 'a0000000-0000-4000-8000-00000000c102',
  // Changed by the examples that write.
  edited: 'a0000000-0000-4000-8000-00000000c103',
  // Imported measurements of the first keyword, one of them in the trash.
  readingAt: '2026-10-01T08:00:00.000Z',
  deletedReadingAt: '2026-10-02T08:00:00.000Z',
  run: 'a0000000-0000-4000-8000-00000000c111',
  openRun: 'a0000000-0000-4000-8000-00000000c112',
  view: 'a0000000-0000-4000-8000-00000000c121',
  spareView: 'a0000000-0000-4000-8000-00000000c122',
  deletedView: 'a0000000-0000-4000-8000-00000000c123',
} as const

const text = z.string()
const count = z.int().min(0)
const known = z.number().nullable()
// One field for the three cases a program has to tell apart.
export const Place = z
  .union([z.int().min(1).max(100), z.string().regex(/^>\d{1,3}$/)])
  .nullable()
  .describe("Organic position. '>100': not among the first 100. null: not measured or position unknown.")
export type Place = z.infer<typeof Place>

export const RankFilter = RankingFilter.omit({ ids: true }).extend({
  keywordIds: z.array(KeywordId).min(1).max(100).optional(),
})
export type RankFilter = z.infer<typeof RankFilter>
const filter = RankFilter.optional().describe(
  'Which keywords. All fields together narrow the choice. location null: the whole country. tracked false: only those measured without being watched, watched ones if left out.',
)
const columns = KeywordTableQuery.shape
const bound = (least: number, most: number) => z.int().min(least).max(most).optional()
export const RankColumns = z.strictObject({
  band: columns.band,
  status: columns.status,
  state: RankMeasurement.optional(),
  flag: columns.flag,
  url: columns.url,
  excludeUrl: columns.excludeUrl,
  excludePhrase: columns.excludePhrase,
  positionMin: bound(1, 100),
  positionMax: bound(1, 100),
  volumeMin: bound(0, 2_000_000_000),
  volumeMax: bound(0, 2_000_000_000),
  changeMin: bound(-99, 99),
  changeMax: bound(-99, 99),
})
export type RankColumns = z.infer<typeof RankColumns>
const measured = describedBy(RankColumns, 'rankings_keywords', 'measured')
  .optional()
  .describe(
    'Narrows by the result: band top10, status down, flag any, part of a url. change is positive for an improvement.',
  )
const baseline = columns.baseline
  .unwrap()
  .optional()
  .describe(
    'What a change is measured against. start (usual): the state when the period began, a keyword first measured later counts as new. previous: the measurement before the newest, usual for 7d.',
  )
const period = { ...periodInput, filter }
const selection = { ...period, measured, baseline }

export const RankPeriod = z.strictObject(period)
export const RankFigures = z.strictObject({
  measured: count,
  // Null everywhere below: nothing was measured.
  visibility: known,
  visibilityByVolume: known,
  averagePosition: known,
  // The average position is that of this many keywords, the ones with a position.
  averageOf: known,
  top3: known,
  top10: known,
  top20: known,
  top100: known,
  // Not among the places checked. The table shows per keyword how many were, such as >10.
  notFound: known,
  estimatedClicks: known,
})
export type RankFigures = z.infer<typeof RankFigures>
const Moves = z.strictObject({
  up: count,
  down: count,
  unchanged: count,
  new: count,
  lost: count,
  first: count,
})
export const RankSummary = z.strictObject({
  verdict: text,
  keywords: count,
  current: RankFigures,
  previous: RankFigures,
  // The keywords of previous again, now. A change is compared minus previous, because current
  // also holds keywords measured for the first time. Null: nothing was measured before.
  compared: RankFigures.nullable(),
  // Keywords measured in both periods.
  comparable: count,
  // Against the last measurement before the period, like previous and the verdict.
  sinceStart: Moves,
  // Against the measurement right before the newest one of each keyword.
  sinceLast: Moves.extend({ comparedWith: Instant.nullable() }),
  // Positions 11 to 20.
  nearTop10: known,
  // Searches per month by the place of the website.
  demand: z
    .strictObject({
      top3: count,
      top10: count,
      top20: count,
      below: count,
      notFound: count,
      // Keywords whose volume nobody knows.
      unknownKeywords: count,
    })
    .nullable(),
})

export const RankCourseInput = z.strictObject({ ...period, ...intervalInput })
const step = Interval.describe('Each entry is the last stored day of its step.')
export const RankCourse = z.strictObject({
  googleUpdates: z.array(GoogleUpdate),
  googleUpdateCoverage: GoogleUpdateCoverage,
  interval: step,
  points: z.array(RankFigures.omit({ visibilityByVolume: true }).extend({ day: Day })),
})

export const MoversInput = z.strictObject({
  ...period,
  baseline,
  top: z.int().min(1).max(10).optional().describe('Rows of each kind, 5 if left out.'),
})
// Who measured a search volume or a click price and when. entered: imported or typed in. research:
// found by the keyword research of the website, which keeps no supplier. Left out if unknown.
export const Measured = z.strictObject({
  by: z.enum([...DataSupplier.options, 'entered', 'research']),
  at: Instant,
})
export type Measured = z.infer<typeof Measured>
const Mover = z.strictObject({
  id: Id,
  phrase: text,
  device: Device,
  location: text.nullable(),
  position: Place,
  previousPosition: Place,
  change: known,
  url: text.nullable(),
  volume: known,
  volumeMeasured: Measured.optional(),
})
const Compared = columns.baseline.unwrap()
export const Movers = z.strictObject({
  baseline: Compared,
  counts: Moves,
  up: z.array(Mover),
  down: z.array(Mover),
  new: z.array(Mover),
  lost: z.array(Mover),
})

const tableSort = sortBy('position', 'change', 'volume', 'traffic', 'phrase', 'url', 'measured')
export const RankTableInput = z.strictObject({
  ...selection,
  sort: tableSort.optional().describe('position if left out. change: largest losses first.'),
})
export const RankRow = Mover.extend({
  absolute: RankingRow.shape.absolute,
  above: RankingRow.shape.above,
  market: text,
  language: text,
  status: RankStatus.nullable(),
  // Reasons to look at it, most important first.
  flags: z.array(RankFlag),
  // unconfirmed: a newer check missed the website, a second one decides.
  state: RankMeasurement,
  measuredAt: Instant.nullable(),
})
export type RankRow = z.infer<typeof RankRow>
export const RankRows = z.strictObject({
  baseline: Compared,
  flagged: count,
  items: z.array(RankRow),
})

const keywordId = KeywordRef
export const RankKeywordInput = z.strictObject({ keywordId, ...periodInput, baseline })
export const RankKeyword = RankRow.extend({
  tracked: z.boolean(),
  topic: text.nullable(),
  lists: z.array(text),
  targetPage: text.nullable(),
  previousAt: Instant.nullable(),
  traffic: known,
  cpc: RankingRow.shape.cpc,
  cpcMeasured: Measured.optional(),
  features: RankingRow.shape.features,
  resultTypes: z.array(SerpType).nullable(),
  searchConsole: RankingRow.shape.searchConsole,
  // Send it back with a change.
  version: z.int(),
})

export const RankHistoryInput = z.strictObject({ keywordId, ...periodInput, ...intervalInput })
const url = text.nullable()
export const RankHistory = z.strictObject({
  googleUpdates: z.array(GoogleUpdate),
  googleUpdateCoverage: GoogleUpdateCoverage,
  keyword: z.strictObject({
    id: Id,
    phrase: text,
    market: text,
    language: text,
    device: Device,
    location: url,
    targetPage: url,
  }),
  interval: step,
  // readingId: an own measurement, which items_delete can remove.
  points: z.array(z.strictObject({ day: Day, position: Place, url, readingId: text.optional() })),
  // positions in the order of points.
  competitors: z.array(z.strictObject({ host: text, chosen: z.boolean(), positions: z.array(known) })),
  urlChanges: z.array(z.strictObject({ day: Day, from: url, to: url })),
  // Every own page that ranked in the period.
  urls: z.array(z.strictObject({ url: text, days: count, first: Day, last: Day, best: z.int() })),
})

export const ResultPageInput = z.strictObject({
  keywordId,
  day: Day.optional().describe('The newest measurement up to that day. Left out: the newest.'),
})
export const ResultPage = z.strictObject({
  measuredAt: Instant.nullable(),
  position: Place,
  resultTypes: z.array(SerpType).nullable(),
  // page: every element of page 1. results: only the organic results. none: nothing is stored.
  detail: z.enum(['page', 'results', 'none']),
  items: z.array(
    z.strictObject({
      type: text,
      absolute: z.int(),
      position: known,
      title: url,
      url,
      host: url,
      text: url,
      owner: Owner,
    }),
  ),
})

export const HeatmapInput = z.strictObject({
  ...selection,
  columns: z.int().min(5).max(60).optional().describe('Most days side by side, 12 if left out.'),
})
export const RankHeatmap = z.strictObject({
  // Last day of each column.
  days: z.array(Day),
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      device: Device,
      location: url,
      // One per day, in the order of days.
      positions: z.array(Place),
      urlChanges: z.array(z.strictObject({ day: Day, url })),
    }),
  ),
})

export const RankSelection = z.strictObject(selection)
export const Scatter = z.strictObject({
  // Keywords with a position check and a known volume.
  plotted: count,
  withoutVolume: count,
  // Many keywords share a point when there are more than 2000 of them.
  aggregated: z.boolean(),
  items: z.array(
    z.strictObject({
      position: known,
      volume: count,
      keywords: count,
      // The keywords of the point with the most volume.
      phrases: z.array(text),
    }),
  ),
})

export const RankGroupsInput = z.strictObject({
  ...selection,
  by: GroupBy.optional().describe('page if left out.'),
  level: GroupQuery.shape.level.unwrap().optional().describe('Depth of a directory, 1 if left out.'),
  conflicted: z.literal(true).optional().describe('Only groups with several own pages for a keyword.'),
  sort: sortBy('traffic', 'keywords', 'position', 'change', 'volume', 'name')
    .optional()
    .describe('-traffic if left out.'),
})
export const RankGroups = z.strictObject({
  by: GroupBy,
  withConflict: count,
  items: z.array(
    z.strictObject({
      // Address, directory, topic, list or tag. Null: without a topic.
      name: url,
      keywords: count,
      pages: count,
      averagePosition: known,
      change: known,
      volume: known,
      traffic: known,
      top3: count,
      top10: count,
      top20: count,
      top100: count,
      // Not among the places checked.
      notFound: count,
      best: z.strictObject({ phrase: text, position: z.int() }).nullable(),
      conflicts: count,
      // Other own pages for the same keywords.
      otherPages: z.array(z.strictObject({ url: text, keywords: count })),
    }),
  ),
})

export const Cannibals = z.strictObject({
  measured: count,
  keywords: count,
  pages: count,
  // Changes of the ranking page in the period.
  switches: count,
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      position: Place,
      urls: z.array(z.strictObject({ url: text, position: z.int() })),
      // The newest five.
      switches: z.array(z.strictObject({ day: Day, from: url, to: text })),
    }),
  ),
})

const Rival = z.strictObject({
  host: text,
  keywords: count,
  top3: count,
  top10: count,
  averagePosition: known,
  visibility: z.number(),
})
export const RankRivals = z.strictObject({
  // Keywords with a stored result list. Every figure counts these.
  sample: count,
  weightedByVolume: z.boolean(),
  // Null: no result list is stored.
  own: Rival.nullable(),
  items: z.array(Rival.extend({ label: text.nullable(), chosen: z.boolean(), shared: count })),
})
export const RivalCourseInput = z.strictObject({
  ...period,
  ...intervalInput,
  others: z
    .int()
    .min(0)
    .max(10)
    .optional()
    .describe('How many of the strongest other websites beside the chosen ones, 3 if left out.'),
})
const HostCourse = z.strictObject({
  host: text,
  chosen: z.boolean(),
  own: z.boolean(),
  visibility: z.array(known),
  top10: z.array(known),
  averagePosition: z.array(known),
})
export const RivalCourse = z.strictObject({
  googleUpdates: z.array(GoogleUpdate),
  googleUpdateCoverage: GoogleUpdateCoverage,
  interval: step,
  // Every list of a website has one value per day, in this order.
  days: z.array(Day),
  websites: z.array(HostCourse),
})
export const OverlapInput = z.strictObject({
  ...selection,
  orderBy: OverlapQuery.shape.sort
    .unwrap()
    .optional()
    .describe('shared if left out. ahead: how often they win.'),
})
export const Overlap = z.strictObject({
  sample: count,
  items: z.array(
    z.strictObject({
      host: text,
      chosen: z.boolean(),
      shared: count,
      // They rank better, the website ranks better, only they were found.
      ahead: count,
      behind: count,
      only: count,
      top3: count,
      top10: count,
      averagePosition: known,
      aiCitations: known,
      snippets: known,
    }),
  ),
})
export const RivalMatrixInput = z.strictObject({
  ...selection,
  relation: z.union([Relation, z.literal('shared')]).optional(),
  gap: z
    .enum(['behind', 'ahead'])
    .optional()
    .describe('Largest deficit or largest lead first. Left out: by position.'),
})
export const RivalMatrix = z.strictObject({
  hosts: z.array(text),
  relations: z.strictObject({ ahead: count, behind: count, onlyThem: count, onlyUs: count }),
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      volume: known,
      volumeMeasured: Measured.optional(),
      relation: Relation.nullable(),
      // Own position minus the best chosen competitor. Positive: behind.
      gap: known,
      own: Place,
      // One per host, in the order of hosts.
      positions: z.array(Place),
    }),
  ),
})

const owners = z.strictObject({ own: count, competitor: count, other: count, unknown: count })
export const ResultTypes = z.strictObject({
  analyzed: count,
  unknown: count,
  ownAiCitations: count,
  ownSnippets: count,
  // Elements that came or went in the period.
  changes: count,
  types: z.array(
    z.strictObject({
      type: SerpType,
      keywords: count,
      // Percent of the analyzed keywords.
      share: z.number(),
      // Who is named, for AI overviews, featured snippets and local results.
      owners: owners.nullable(),
      hosts: z.array(z.strictObject({ host: text, keywords: count })),
    }),
  ),
})
export const TypedKeywordsInput = z.strictObject({
  ...selection,
  type: describedBy(SerpType, 'serp_get', 'type').optional(),
  changed: z.literal(true).optional().describe('Only keywords whose elements changed in the period.'),
})
export const TypedKeywords = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      position: Place,
      volume: known,
      volumeMeasured: Measured.optional(),
      measuredAt: Instant,
      types: z.array(SerpType).nullable(),
      added: z.array(SerpType),
      removed: z.array(SerpType),
      owners: z.array(z.strictObject({ feature: FeatureKind, owner: Owner, hosts: z.array(text) })),
    }),
  ),
})

export const SuggestionsInput = z.strictObject({
  market: Market.shape.market.optional().describe('The country of the website if left out.'),
  language: Market.shape.language.optional(),
  device: Device.optional().describe('desktop if left out.'),
})
export const RankSuggestions = z.strictObject({
  items: z.array(
    z.strictObject({ phrase: text, position: z.int(), traffic: known, tracked: z.boolean() }),
  ),
})

export const DiagnoseInput = z.strictObject({
  phrase: DiagnosisQuery.shape.phrase.describe('A watched keyword. Give this, keywordId or url.'),
  keywordId: KeywordRef.optional().describe(
    'One market and device of a keyword, by its ID or its phrase if only one of them is watched.',
  ),
  url: DiagnosisQuery.shape.url.describe('A page of the website, for every keyword it ranked for.'),
  changeDate: DiagnosisQuery.shape.changeDate.describe(
    'The day to look at. Left out: the largest loss of the last 90 days.',
  ),
  from: GivenDay.optional().describe(
    'Looks for the largest loss from this day until to, instead of changeDate.',
  ),
  to: GivenDay.optional(),
  days: DiagnosisQuery.shape.days
    .unwrap()
    .optional()
    .describe('How far around that day measurements count, 28 if left out.'),
})
const Seen = z.strictObject({ day: Day, position: Place, url }).nullable()
export const Diagnosis = z.strictObject({
  // Null when no loss was found or a comparison was unavailable.
  changeDate: Day.nullable(),
  // The day was found in the measurements and not given.
  detected: z.boolean().nullable(),
  summary: text,
  keywords: z.array(z.strictObject({ id: Id, phrase: text, before: Seen, after: Seen })),
  compared: count,
  lost: count.nullable(),
  // Possible reasons, strongest first. None of them is proven.
  reasons: z.array(
    z.strictObject({
      cause: text,
      strength: DiagnosisStrength,
      meaning: text,
      evidence: text,
      nextStep: text,
    }),
  ),
  // What was looked at and speaks against a cause.
  against: z.array(z.strictObject({ fact: text, meaning: text, evidence: text })),
  // What could not be looked at.
  gaps: z.array(z.strictObject({ gap: DiagnosisGap, meaning: text, nextStep: text })),
  searchConsole: z
    .strictObject({
      from: Day,
      to: Day,
      previousFrom: Day,
      previousTo: Day,
      clicks: z.strictObject({ before: count, after: count }),
      impressions: z.strictObject({ before: count, after: count }),
      position: z.strictObject({ before: known, after: known }),
    })
    .nullable(),
  nextStep: text.nullable(),
  // For one keyword: what was seen when. A change between two days has no exact day.
  course: z
    .strictObject({
      from: Day,
      to: Day,
      // Only the days on which the place was another one than before, the newest ones.
      positions: z.array(z.strictObject({ day: Day, position: Place })),
      // passed: moved up past the own website since the loss. Null: not in the result list.
      others: z.array(z.strictObject({ host: text, passed: z.boolean(), before: known, after: known })),
      titles: z.array(z.strictObject({ title: text.nullable(), firstSeen: Day, lastSeen: Day })),
      words: z.array(z.strictObject({ words: count, firstSeen: Day, lastSeen: Day })),
      // Null: the measurements did not store them.
      elements: z
        .strictObject({
          always: z.array(SerpType),
          changes: z.array(
            z.strictObject({ type: SerpType, shown: z.boolean(), notYetOn: Day, seenOn: Day }),
          ),
        })
        .nullable(),
    })
    .nullable(),
  // Search volume x usual click rate of the places. An estimate of visits a month, note says so.
  estimatedVisits: z.strictObject({ volume: count, before: count, after: count, note: text }).nullable(),
  // The pages ahead of the own one from the newest serp_benchmark, middle values.
  pagesAhead: z
    .strictObject({
      state: PagesAhead.shape.state,
      comparedAt: Instant,
      pages: count,
      measures: z.array(z.strictObject({ measure: AheadMeasure, own: known, ahead: known })),
      missingTopics: z.array(text),
    })
    .nullable(),
})
export type Diagnosis = z.infer<typeof Diagnosis>

export const TrackInput = z.strictObject({
  market: Market.shape.market,
  language: Market.shape.language,
  devices: z.array(Device).min(1).max(2).optional().describe('desktop if left out.'),
  locations: z
    .array(Description.nullable())
    .min(1)
    .max(4)
    .optional()
    .describe('Towns or regions of the search. null or left out: the whole country.'),
  phrases: z.array(KeywordInput.shape.phrase).min(1).max(trackLimit),
  list: ListName.optional().describe('Created if it does not exist.'),
  tags: z.array(TagName).max(tagLimit).optional(),
  targetPage: TargetPage.optional().describe('The page of the website that should rank for them.'),
})
// What a tracked keyword is sorted by. Every other field belongs to keywords_save.
const trackEdits = ['track', 'targetPage', 'tag', 'untag', 'add', 'remove', 'topic', 'priority'] as const
type Option = (typeof KeywordChange.options)[number]
type Edit = Extract<Option, { shape: { type: z.ZodLiteral<(typeof trackEdits)[number]> } }>
const allowed: readonly string[] = trackEdits
const edits = KeywordChange.options.filter((option): option is Edit =>
  allowed.includes(option.shape.type.value),
)
export const TrackEdit = z
  .discriminatedUnion('type', edits as [Edit, ...Edit[]])
  .describe('track with enabled starts or stops watching. add and remove change the lists.')
export const ChangeTracked = z.strictObject({
  keywordId,
  version: z.int().min(0).describe('version of the keyword as you read it.'),
  change: TrackEdit,
})
export const ChangeManyTracked = z.strictObject({
  keywordIds: z.array(KeywordId).min(1).max(bulkLimit).optional().describe('Or filter.'),
  filter: KeywordFilter.optional().describe(
    'Every saved keyword that matches, instead of keywordIds. At least one field.',
  ),
  except: z.array(KeywordId).min(1).max(bulkLimit).optional().describe('Not these. Only with filter.'),
  change: TrackEdit,
})
export const StopWatching = z.strictObject({ keywordId })

// Who is charged: the balance of the organization, the one of Connect, or the account of
// this installation at the supplier, whose euros are an estimate.
export const Payer = z.enum(['wallet', 'connect', 'supplier'])
export type Payer = z.infer<typeof Payer>
export const WatchedSchedule = z.strictObject({
  name: text,
  // The watched keywords it measures at its next run.
  keywords: count,
  // The most one run costs. Null: no price is available right now.
  perRunCents: z.strictObject({ before: z.int().nullable(), after: z.int().nullable() }),
  // The confirmed limit per run. Null: nobody confirmed one, so it does not run.
  limitCents: z.int().nullable(),
  payer: Payer.nullable(),
})
export type WatchedSchedule = z.infer<typeof WatchedSchedule>
export const Watching = z.strictObject({
  // Watched keywords of the website now.
  watched: count,
  // The running paid schedules. Empty: nothing is measured and nothing is spent.
  schedules: z.array(WatchedSchedule),
})
export type Watching = z.infer<typeof Watching>
export const Tracked = Watching.extend({
  // Set while no schedule measures the watched keywords.
  note: text.nullable(),
  // At most 200 of the changed keywords.
  ids: z.array(Id),
  changed: count,
  refused: z.array(
    RefusedEntry.pick({ reason: true }).extend({ phrase: text, device: Device, location: url }),
  ),
})
export const ImportReading = z.strictObject({
  keywordId,
  measuredAt: MeasuredInstant,
  depth: z.int().min(1).max(100).describe('How many organic places were checked.'),
  entries: z
    .array(Result.pick({ absolute: true, organic: true, url: true, title: true }))
    .min(1)
    .max(100)
    .describe('Every organic result up to depth, in order.'),
  ended: z
    .literal(true)
    .optional()
    .describe('The search engine itself had no more results, so there are fewer than depth.'),
})
export const Imported = z.strictObject({
  keywordId: Id,
  measuredAt: Instant,
  // Place and page of the website in that list.
  position: Place,
  url,
})
export const ReadingOnly = z.strictObject({
  keywordId,
  measuredAt: Instant.describe('When the imported list was measured, see its history.'),
})
export const NoInput = z.strictObject({})

// The table of the app as a saved view, in the words of the filters above.
export const ViewFilter = RankColumns.omit({ band: true, status: true, flag: true }).extend({
  show: z.enum(['top10', 'up', 'down', 'new', 'lost', 'flagged', 'notFound']).optional(),
  flag: RankFlag.optional(),
  search: SearchPhrase.optional(),
  lists: z.array(ListName).min(1).max(20).optional(),
  locations: z.array(Description.nullable()).min(1).max(20).optional(),
  topics: z.array(Description.nullable()).min(1).max(20).optional(),
})
export type ViewFilter = z.infer<typeof ViewFilter>
const viewSort = sortBy('position', 'change', 'volume', 'traffic', 'phrase', 'url', 'measured', 'cpc')
const { name } = SaveView.shape
export const AddView = z.strictObject({
  name,
  filter: ViewFilter.optional(),
  sort: viewSort.optional(),
})
export const ChangeView = z.strictObject({
  viewId: Id,
  version: z.int().min(1).max(largestNumber).describe('version of the view as you read it.'),
  name: name.optional(),
  filter: ViewFilter.optional().describe('Replaces the whole filter.'),
  sort: viewSort.optional(),
})
export const ViewRow = z.strictObject({
  id: Id,
  name: text,
  filter: ViewFilter.extend({ search: text.optional() }),
  sort: viewSort.nullable(),
  version: z.int(),
  updatedAt: Instant,
})
export type ViewRow = z.infer<typeof ViewRow>
export const ViewRows = z.strictObject({ items: z.array(ViewRow) })
export const ViewOnly = z.strictObject({ viewId: Id })

export const MeasurementsInput = z.strictObject({
  states: z.array(RunState).min(1).max(RunState.options.length).optional(),
})
export const RunOnly = z.strictObject({ runId: Id })
export const RankRun = z.strictObject({
  id: Id,
  state: RunState,
  // Its first keyword.
  subject: text.nullable(),
  startedAt: Instant,
  finishedAt: Instant.nullable(),
  keywords: count.nullable(),
  measured: count.nullable(),
  maximumCents: known,
  chargedCents: known,
  reason: text.nullable(),
  cancellable: z.boolean(),
})
export type RankRun = z.infer<typeof RankRun>
export const RankRuns = z.strictObject({ items: z.array(RankRun) })
export const RankRunResult = RankRun.extend({
  results: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      state: z.enum(['delivered', 'missing', 'pending']),
      position: Place,
      measuredAt: Instant.nullable(),
      unknown: z.literal(true).optional(),
      unconfirmed: z.boolean(),
    }),
  ),
})

export const RankFile = z.strictObject({
  dataset: z
    .enum(['keywords', 'history', 'groups', 'competitors', 'competitor_history'])
    .describe('Which table becomes a file.'),
  format: ExportFormat.optional().describe('csv if left out.'),
  ...selection,
  by: GroupBy.optional(),
  ...intervalInput,
})

// Measuring now costs money. This only asks for the price.
export const MeasurePreview = z.strictObject({
  keywordIds: z
    .array(KeywordId)
    .min(1)
    .max(bulkLimit)
    .optional()
    .describe('Watched keywords. Leave out to choose them as in rankings_keywords, or all of them.'),
  filter,
  measured,
  sort: tableSort.optional().describe('Which come first, for first. position if left out.'),
  first: z
    .int()
    .min(1)
    .max(bulkLimit)
    .optional()
    .describe('Only this many of the choice, such as 20 with sort position for the best 20.'),
  runId: Id.optional().describe('Measures again what this run did not deliver, at its depth.'),
  depth: RankDepth.optional().describe(
    'Results per search. Defaults to the website setting, otherwise 100. Fewer cost less and miss a website further down.',
  ),
  fresh: z
    .boolean()
    .optional()
    .describe('true measures again what was measured today. A person has to approve that.'),
  maxCents: maxCents.describe(
    'The most it may cost. Shows the largest choice within it: without depth the search gets shallower first, then only the first keywords are left. fitted names depth and count.',
  ),
})
export type MeasurePreview = z.infer<typeof MeasurePreview>
// Stored with the preview: the keywords themselves, so that a person approves exactly those.
export const MeasureOrder = z.strictObject({
  ids: z.array(KeywordId).min(1).max(bulkLimit),
  depth: RankDepth,
  fresh: z.boolean(),
})
export type MeasureOrder = z.infer<typeof MeasureOrder>
