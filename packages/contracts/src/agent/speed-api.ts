import { z } from 'zod'
import {
  speedBatch,
  SpeedDevice,
  SpeedOutcome,
  SpeedPageShow,
  SpeedPageSort,
  speedSpan,
  SpeedState,
  SpeedTarget,
  SpeedTasksInput,
} from '../chrome-speed.ts'
import { VitalMetric } from '../monitoring.ts'
import { SourceFailure } from '../sources.ts'
import { Day, Instant, searchTerm } from './common.ts'

// Loading times of Chrome users as agents and programs see them. The app speaks chrome-speed.ts.
const device = SpeedDevice.optional().describe('all if left out. phone and desktop are measured apart.')
const place = {
  competitor: SpeedTarget.shape.competitor.describe(
    'Domain of a confirmed competitor. Left out: the own website.',
  ),
  page: SpeedTarget.shape.page.describe(
    'One page as address or path, such as /shop. Left out: the whole website.',
  ),
}
export const SpeedInput = z.strictObject({
  ...place,
  device,
  weeks: z.int().min(1).max(157).optional().describe('How many weeks of the course, 25 if left out.'),
})
export const SpeedCompareInput = z.strictObject({
  device,
  weeks: z
    .int()
    .min(1)
    .max(speedSpan)
    .optional()
    .describe('Weeks of the course per website. Left out: only the newest values.'),
})
export const SpeedPagesInput = z.strictObject({
  device,
  search: searchTerm(200, 0).optional().describe('A part of the address.'),
  show: SpeedPageShow.optional().describe(
    'slow: a value is not good. few: too few visits. unread: not fetched yet.',
  ),
  sort: SpeedPageSort.optional().describe('clicks if left out.'),
  descending: z.boolean().optional().describe('true if left out.'),
})
export const SpeedUpdateInput = z.strictObject({
  ...place,
  pages: SpeedTasksInput.shape.pages
    .optional()
    .describe('Several pages of the own website instead of one address.'),
  all: z
    .enum(['hosts', 'unread'])
    .optional()
    .describe(
      `hosts: the website and every confirmed competitor. unread: the ${speedBatch} pages with the most clicks and without values.`,
    ),
})

const rating = z.enum(['good', 'medium', 'poor'])
const fraction = z.number().min(0).max(1).nullable()
const nullable = z.number().nullable()
const about = {
  state: SpeedState,
  // Why the last request brought nothing. Null: it did.
  issue: SourceFailure.nullable(),
  // The address Chrome counts, with or without www.
  address: z.string().nullable(),
  device: SpeedDevice,
  checkedAt: Instant.nullable(),
}
export const ChromeSpeedAnswer = z.strictObject({
  ...about,
  // Three of four visits were at least this fast. Milliseconds, cls has no unit.
  values: z.array(
    z.strictObject({
      metric: VitalMetric,
      p75: z.number(),
      rating,
      // Shares of the visits.
      good: fraction,
      poor: fraction,
      // Against the oldest week shown. Negative is faster.
      change: nullable,
    }),
  ),
  // lcp, inp and cls are all good. Null: one of them is missing.
  passes: z.boolean().nullable(),
  // From the newest week back, each covers the 28 days up to its date.
  weeks: z.array(
    z.strictObject({
      to: Day,
      lcp: nullable,
      inp: nullable,
      cls: nullable,
      fcp: nullable,
      ttfb: nullable,
    }),
  ),
  license: z.string(),
})
const core = { lcp: nullable, inp: nullable, cls: nullable }
const rank = z.strictObject({ place: z.int().min(1), of: z.int().min(2) }).nullable()
export const ChromeSpeedCompared = z.strictObject({
  items: z.array(
    z.strictObject({
      domain: z.string(),
      own: z.boolean(),
      ...about,
      to: Day.nullable(),
      ...core,
      passes: z.boolean().nullable(),
      // From the newest week back, only if weeks asks for them.
      weeks: z.array(z.strictObject({ to: Day, ...core })),
    }),
  ),
  // Where the own website stands, 1 is the fastest. Null: nobody to compare with.
  places: z.strictObject({ lcp: rank, inp: rank, cls: rank }),
  license: z.string(),
})
export const ChromeSpeedPages = z.strictObject({
  items: z.array(
    z.strictObject({
      path: z.string(),
      state: SpeedState,
      checkedAt: Instant.nullable(),
      to: Day.nullable(),
      ...core,
      // LCP against the oldest week of the course, up to 26 weeks. Negative is faster.
      change: nullable,
      // LCP of each week, the oldest first.
      course: z.array(nullable),
      clicks: z.int().min(0).nullable(),
      // The same page in the lab of the newest audit.
      labScore: nullable,
      labLcp: nullable,
      labCls: nullable,
    }),
  ),
  // Pages within the search.
  counts: z.strictObject({
    all: z.int().min(0),
    slow: z.int().min(0),
    few: z.int().min(0),
    unread: z.int().min(0),
  }),
  license: z.string(),
})
export const ChromeSpeedUpdated = z.strictObject({
  // One address. Empty with pages or all.
  devices: z.array(z.strictObject({ ...about, weeks: z.int().min(0) })).max(3),
  // With pages or all, one row per address. fresh: read within the last day. waiting: the minute is
  // used up, ask again. full: no room for more pages of this website.
  items: z.array(
    z.strictObject({
      domain: z.string(),
      page: z.string().nullable(),
      outcome: SpeedOutcome,
      state: SpeedState,
    }),
  ),
})
