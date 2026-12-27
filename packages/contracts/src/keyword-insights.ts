import { z } from 'zod'
import { answer, count, instant, pageOf, Paging, sortBy } from './keyword-answer.ts'
import { Opportunity } from './keyword-discovery.ts'
import { PositionBand } from './keyword-filters.ts'
import {
  BulkFilter,
  Description,
  Intent,
  KeywordId,
  KeywordStatus,
  Library,
  Phrase,
  PublicPage,
  Results,
  Statistics,
  topClickRate,
} from './keywords.ts'

// What the saved keywords of a website say together, as short answers. Every number is
// calculated from stored data, nothing is bought.

const day = z.iso.date()
const rank = z.int().min(1).max(100)
const percent = z.int().min(0).max(100)
const average = z.number().min(0).max(100).nullable()
const page = PublicPage.nullable()
const filter = { filter: BulkFilter.default({}) }

// Estimated share of the searches that click, per place from 1 to 10, in percent.
export const clickRates = [topClickRate, 15.8, 11, 8.4, 6.3, 4.9, 3.9, 3.3, 2.7, 2.4] as const
export function expectedClicks(volume: number | null | undefined, target: number) {
  const rate = clickRates[target - 1]
  return volume == null || rate == null ? null : (volume * rate) / 100
}
export function estimateClicks(volume: number | null | undefined, target: number) {
  const clicks = expectedClicks(volume, target)
  return clicks === null ? null : Math.round(clicks)
}

export const monthNumber = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7))
// Percent of the newest month against the month before. months: oldest first.
export function monthChange(months: readonly { month: string; volume: number }[]) {
  const [latest, prior] = [months.at(-1), months.at(-2)]
  if (!latest || !prior?.volume || monthNumber(latest.month) - monthNumber(prior.month) !== 1)
    return null
  const change = ((latest.volume - prior.volume) * 100) / prior.volume
  return Math.sign(change) * Math.round(Math.abs(change)) || 0
}

export const KeywordOverviewQuery = z.strictObject(filter)
export type KeywordOverviewQuery = z.input<typeof KeywordOverviewQuery>
export const KeywordOverview = z.strictObject({
  ...answer,
  total: count,
  tracked: count,
  // Sums and averages count the keywords that carry the value (volumeCount, difficultyCount).
  figures: z.strictObject({
    volume: count.nullable(),
    volumeCount: count,
    difficulty: average,
    difficultyCount: count,
    // Keywords with any figure, also one without a volume.
    withFigures: count,
    withPosition: count,
    topThree: count,
    topTen: count,
    // Positions a later measurement did not confirm yet.
    unconfirmed: count,
  }),
  // Against the measurement before, only where both are comparable.
  movement: z.strictObject({ up: count, down: count, new: count }),
  positions: z.record(PositionBand, count),
  intents: Library.shape.intents.unwrap(),
  // Keywords per board column, by its key.
  stages: z.partialRecord(KeywordStatus, count),
  // Added monthly searches, oldest first, and the change of the last month. counted: the
  // keywords with a value in that month.
  demand: z.array(z.strictObject({ month: day, volume: count, counted: count })).max(12),
  demandChange: z.int().nullable(),
  // What is still to do. purchasable: of those without a volume the ones an order can contain.
  open: z.strictObject({
    withoutVolume: count,
    purchasable: count,
    outdated: count,
    withoutPosition: count,
    withoutTopic: count,
    withoutTargetPage: count,
    withoutList: count,
  }),
})
export type KeywordOverview = z.infer<typeof KeywordOverview>

export const GroupBy = z.enum(['topic', 'tag', 'list', 'target_page'])
export type GroupBy = z.infer<typeof GroupBy>
export const GroupSort = sortBy('count', 'volume', 'difficulty', 'position', 'top_ten', 'name')
export const KeywordGroupsQuery = z.strictObject({
  by: GroupBy,
  ...filter,
  sort: GroupSort.default('-count'),
  ...Paging,
})
export type KeywordGroupsQuery = z.input<typeof KeywordGroupsQuery>
export const KeywordGroups = z.strictObject({
  ...answer,
  by: GroupBy,
  // Keywords of the selection. One keyword can belong to several tags or lists.
  keywords: count,
  ...pageOf(
    z.strictObject({
      // Null: the keywords without a topic, tag, list or target page.
      name: z.string().max(2048).nullable(),
      count,
      tracked: count,
      volume: count.nullable(),
      measured: count,
      difficulty: average,
      ranked: count,
      topTen: count,
      position: z.number().min(1).max(100).nullable(),
      best: z.strictObject({ id: KeywordId, phrase: Phrase, position: rank }).nullable(),
    }),
  ),
})
export type KeywordGroups = z.infer<typeof KeywordGroups>

export const HistoryInterval = z.enum(['day', 'week', 'month'])
export type HistoryInterval = z.infer<typeof HistoryInterval>
export const KeywordHistoryQuery = z
  .strictObject({
    id: KeywordId,
    // UTC days. Without them everything that is stored.
    from: day.optional(),
    to: day.optional(),
    interval: HistoryInterval.default('day'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to)
export type KeywordHistoryQuery = z.input<typeof KeywordHistoryQuery>
export const HistoryPoint = z.strictObject({
  at: instant,
  // Null: measured down to depth without a place.
  position: rank.nullable(),
  url: page,
  depth: rank,
  source: z.enum(['file', 'manual', 'provider']),
})
export type HistoryPoint = z.infer<typeof HistoryPoint>
export const historyPoints = 2000
export const KeywordHistory = z.strictObject({
  ...answer,
  id: KeywordId,
  phrase: Phrase,
  interval: HistoryInterval,
  // Oldest first, the last measurement of each day, week or month.
  positions: z.array(HistoryPoint).max(historyPoints),
  summary: z
    .strictObject({
      first: HistoryPoint,
      last: HistoryPoint,
      best: rank.nullable(),
      worst: rank.nullable(),
      // Places gained (above 0) or lost between the first and the last point.
      change: z.int().nullable(),
      // Own pages that ranked in the period.
      pages: z.array(PublicPage).max(50),
    })
    .nullable(),
  // Monthly searches, oldest first.
  demand: z.array(z.strictObject({ month: day, volume: count })).max(120),
  // Stored figures, oldest first.
  figures: z
    .array(
      z.strictObject({
        at: instant,
        volume: Statistics.shape.volume,
        difficulty: Statistics.shape.difficulty,
        cpc: Statistics.shape.cpc,
        competition: Statistics.shape.competition,
      }),
    )
    .max(24),
})
export type KeywordHistory = z.infer<typeof KeywordHistory>
const utcDay = (at: number) => Math.floor(at / 86400000)
// Weeks start on Monday. 1970-01-01 was a Thursday.
export function slotOf(at: number, interval: HistoryInterval) {
  if (interval === 'month') return new Date(at).toISOString().slice(0, 7)
  return interval === 'week' ? Math.floor((utcDay(at) + 3) / 7) : utcDay(at)
}
// points: oldest first. Keeps the last one of each slot.
export function thinned(points: readonly HistoryPoint[], interval: HistoryInterval) {
  const slots = new Map(points.map((point) => [slotOf(point.at, interval), point]))
  return [...slots.values()]
}
export function summaryOf(points: readonly HistoryPoint[]): KeywordHistory['summary'] {
  const [first, last] = [points[0], points.at(-1)]
  if (!first || !last) return null
  const places = points.flatMap(({ position }) => position ?? [])
  return {
    first,
    last,
    best: places.length ? Math.min(...places) : null,
    worst: places.length ? Math.max(...places) : null,
    change: first.position === null || last.position === null ? null : first.position - last.position,
    pages: [...new Set(points.flatMap(({ url }) => url ?? []))].slice(0, 50),
  }
}

// The result page of one stored day, without a day the newest one.
export const StoredPageQuery = z.strictObject({ id: KeywordId, day: day.optional() })
export type StoredPageQuery = z.infer<typeof StoredPageQuery>
export const StoredPage = z.strictObject({
  ...answer,
  id: KeywordId,
  phrase: Phrase,
  day: day.nullable(),
  // Days with a measurement, newest first. pages: with the full result page.
  days: z.array(z.strictObject({ day, page: z.boolean() })).max(400),
  position: rank.nullable(),
  url: page,
  depth: rank.nullable(),
  // cut: only the host of the address may be published.
  results: z
    .array(
      z.strictObject({
        absolute: z.int().positive(),
        position: rank.nullable(),
        url: z.string().max(2048),
        host: z.string().max(253),
        title: z.string().max(200).nullable(),
        own: z.boolean(),
        cut: z.boolean(),
      }),
    )
    .max(100),
  types: Results.shape.types.unwrap().nullable(),
  questions: z.array(z.string().max(200)).max(20),
  related: z.array(z.string().max(200)).max(20),
})
export type StoredPage = z.infer<typeof StoredPage>

// Where the website may compete with itself.
// own_pages: several own pages in the newest result page of one keyword.
// wrong_page: another page ranks than the planned one.
// same_results: two keywords share most of the first ten results, one page may serve both.
export const OverlapKind = z.enum(['own_pages', 'wrong_page', 'same_results'])
export type OverlapKind = z.infer<typeof OverlapKind>
// Shared addresses among the first ten from which on two keywords count as one search.
export const sharedResults = 4
export const overlapKeywords = 2000
export const KeywordOverlapsQuery = z.strictObject({ kind: OverlapKind, ...filter, ...Paging })
export type KeywordOverlapsQuery = z.input<typeof KeywordOverlapsQuery>
const Term = z.strictObject({
  id: KeywordId,
  phrase: Phrase,
  volume: count.nullable(),
  position: rank.nullable(),
  targetPage: page,
})
export const KeywordOverlaps = z.strictObject({
  ...answer,
  kind: OverlapKind,
  // Keywords that were compared. same_results compares the most searched ones.
  checked: count,
  ...pageOf(
    z.strictObject({
      keyword: Term,
      // own_pages: the pages with their places. wrong_page: the page that ranks.
      pages: z.array(z.strictObject({ url: PublicPage, position: rank })).max(10),
      // same_results: the second keyword and the shared addresses of the first ten.
      other: Term.nullable(),
      shared: count.nullable(),
    }),
  ),
})
export type KeywordOverlaps = z.infer<typeof KeywordOverlaps>

// Why a keyword is worth work now.
// near_top: on place 4 to 20. easy: difficulty up to 40 and not among the first 20.
// falling: worse than at the start of the last month with measured places, or gone. rising_demand: at least 20 percent more searches
// than the month before. wrong_page: another page ranks than planned. no_page: searched for,
// without a place and without a target page.
export const ChanceReason = z.enum([
  'near_top',
  'easy',
  'falling',
  'rising_demand',
  'wrong_page',
  'no_page',
])
export type ChanceReason = z.infer<typeof ChanceReason>
export const KeywordChancesQuery = z.strictObject({
  ...filter,
  // Only keywords with one of these reasons.
  reasons: z.array(ChanceReason).min(1).max(ChanceReason.options.length).optional(),
  sort: sortBy('score', 'volume', 'difficulty', 'position').default('-score'),
  ...Paging,
})
export type KeywordChancesQuery = z.input<typeof KeywordChancesQuery>
export const KeywordChances = z.strictObject({
  ...answer,
  // The month falling looks at.
  period: z.strictObject({ from: day, to: day }),
  // Keywords per reason in the selection. One keyword can have several.
  reasons: z.record(ChanceReason, count),
  ...pageOf(
    z.strictObject({
      id: KeywordId,
      phrase: Phrase,
      topic: Description.nullable(),
      reasons: z.array(ChanceReason).min(1),
      // The same score as in the research, from volume, difficulty and place.
      chance: Opportunity,
      volume: count,
      // Percent against the month before.
      demandChange: z.int().nullable(),
      // Estimated clicks a month on place 1.
      potential: count,
      difficulty: percent.nullable(),
      intent: Intent.nullable(),
      position: rank.nullable(),
      // Where it stood when that month began. The day without a place: it was not found then.
      previous: rank.nullable(),
      previousDay: day.nullable(),
      url: page,
      targetPage: page,
      measuredAt: instant.nullable(),
      rankedAt: instant.nullable(),
    }),
  ),
})
export type KeywordChances = z.infer<typeof KeywordChances>
