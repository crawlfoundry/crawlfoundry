import { z } from 'zod'
import { KeywordId, SerpType } from './keywords.ts'

// What was seen around a loss, on one time axis. Everything is known only for the days it was
// measured or checked on. What changed in between has no exact day and is never given one.

const day = z.iso.date()
const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0).max(10_000_000_000)
const rank = z.int().min(1).max(100)
const url = z.string().max(2048)
// As long as the longest period of the rankings.
const point = z.strictObject({ day, position: rank.nullable(), depth: rank })
// A value with the first and the last day it was seen on in a row. The first entry can lie before
// the time axis: it tells what was known when the axis begins.
const seen = <T extends z.ZodType>(value: T) =>
  z.array(z.strictObject({ value, from: day, to: day })).max(60)

export const RankingCourse = z.strictObject({
  keywordId: KeywordId,
  from: day,
  to: day,
  // The largest step down: the last measurement before it and the first one after.
  fall: z
    .strictObject({ from: day, to: day, before: rank, after: rank.nullable(), depth: rank })
    .nullable(),
  points: z.array(point).max(600),
  // passed: ahead since the loss and not before. Otherwise the best others of the newest list.
  rivals: z
    .array(
      z.strictObject({
        host: z.string().max(253),
        fixed: z.boolean(),
        passed: z.boolean(),
        before: rank.nullable(),
        after: rank.nullable(),
        points: z.array(point.omit({ depth: true })).max(600),
      }),
    )
    .max(3),
  // The own page the website checks looked at.
  url: url.nullable(),
  titles: seen(z.string().max(2000).nullable()),
  words: seen(count),
  // Null: no measurement in this time stored the elements of its result page.
  elements: z
    .strictObject({
      from: day,
      to: day,
      // Shown in every measurement of this time.
      always: z.array(SerpType).max(64),
      // The last change of each element: not yet on the day `after`, seen on the day `since`.
      changes: z
        .array(z.strictObject({ type: SerpType, shown: z.boolean(), after: day, since: day }))
        .max(64),
    })
    .nullable(),
  // Search Console stores sums of two equally long periods, no single days.
  search: z.array(z.strictObject({ from: day, to: day, clicks: count, impressions: count })).max(2),
})
export type RankingCourse = z.infer<typeof RankingCourse>

export const VisitEstimate = z.strictObject({
  volume: count,
  before: z.number().min(0),
  after: z.number().min(0),
})
export type VisitEstimate = z.infer<typeof VisitEstimate>

export const AheadMeasure = z.enum(['words', 'headings', 'internalLinks'])
export type AheadMeasure = z.infer<typeof AheadMeasure>
export const PagesAhead = z.strictObject({
  state: z.enum(['running', 'complete', 'stopped']),
  startedAt: time,
  // Pages ahead of the own one that could be read.
  pages: count,
  measures: z
    .array(
      z.strictObject({
        measure: AheadMeasure,
        own: count.nullable(),
        // The middle value of those pages.
        ahead: z.number().min(0).nullable(),
      }),
    )
    .max(AheadMeasure.options.length),
  // Words at least half of them use and the own page does not.
  topics: z.array(z.string().max(60)).max(8),
})
export type PagesAhead = z.infer<typeof PagesAhead>
