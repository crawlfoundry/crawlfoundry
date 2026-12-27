import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { Market, NewPhrase, normalize } from '../keyword-filters.ts'
import { Id, Instant, SearchTerm, sortBy } from './common.ts'

// Monthly searches of any phrase since 2019, with the season behind them: the strongest
// months and when to prepare (docs/adr/0020-agent-access.md).

// Rows the examples below name. tests/capabilities/research.ts creates them.
export const trendSample = {
  trend: 'a0000000-0000-4000-8000-0000000000d7',
  spare: 'a0000000-0000-4000-8000-0000000000d8',
  deleted: 'a0000000-0000-4000-8000-0000000000d9',
} as const

export const trendLimit = 700
const market = Market.shape.market.describe('Country of the search, such as DE.')
const language = Market.shape.language.describe('Language of the search.')
const phrases = z
  .array(NewPhrase)
  .min(1)
  .max(trendLimit)
  .refine((list) => new Set(list.map(normalize)).size === list.length)
  // Longer ones have no figures.
  .refine((list) => list.every((text) => text.length <= 80 && text.split(/\s+/).length <= 10))
  .describe(
    'Up to 700 phrases with at most 80 characters and 10 words. They need not be saved keywords.',
  )
// Phrases somebody typed or pasted, each one once.
export function readPhrases(text: string) {
  const entries = text
    .split(/[,;\r\n\t]/)
    .map((entry) => entry.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
  return [...new Map(entries.map((entry) => [normalize(entry), entry])).values()]
}
export const TrendsPreview = z.strictObject({
  phrases,
  market,
  language,
  fresh: z
    .boolean()
    .optional()
    .describe('true buys again although a current course is stored. A person has to approve that.'),
})
// What is stored with the preview, so that a person approves exactly this.
export const TrendsOrder = z.strictObject({ phrases, market, language, fresh: z.boolean() })
export type TrendsOrder = z.infer<typeof TrendsOrder>

export const MonthName = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
export const TrendMonth = z.strictObject({ month: MonthName, volume: z.int().min(0) })
export type TrendMonth = z.infer<typeof TrendMonth>
// none: about the same every month. unknown: less than two whole years are known.
export const Season = z.enum(['strong', 'mild', 'none', 'unknown'])
export type Season = z.infer<typeof Season>
// What to do now. prepare: write and publish, so pages are found when the season begins.
export const SeasonAdvice = z.enum(['prepare', 'in_season', 'wait', 'any_time'])
export type SeasonAdvice = z.infer<typeof SeasonAdvice>
const calendarMonth = z.int().min(1).max(12)

const trendId = Id.describe('Of a stored course, from the view trends.')
export const TrendOnly = z.strictObject({ trendId })
const filter = {
  q: SearchTerm.optional().describe('Words inside the phrase.'),
  market: market.optional(),
  language: language.optional(),
  season: Season.optional(),
  advice: SeasonAdvice.optional().describe('prepare: only phrases whose season begins soon.'),
  peakMonth: calendarMonth
    .optional()
    .describe('Only phrases that are strongest in this month, 1 to 12.'),
  soon: z.boolean().optional().describe('true: only phrases to prepare now or from next month on.'),
  growing: z
    .boolean()
    .optional()
    .describe('true: only phrases with at least 5 percent more searches than a year before.'),
}
export const TrendsInput = z.strictObject({
  ...filter,
  sort: sortBy('phrase', 'average', 'yearChange', 'prepareFrom', 'urgency', 'measuredAt')
    .optional()
    .describe(
      'A leading minus sorts from the largest value. -average if left out. urgency: running seasons first, then by their beginning.',
    ),
})
export type TrendsInput = z.infer<typeof TrendsInput>
export const TrendFilter = z.strictObject(filter)
export type TrendFilter = z.infer<typeof TrendFilter>
export const TrendExport = z.strictObject({
  ...filter,
  format: ExportFormat.optional().describe('csv if left out.'),
})
const number = z.number().nullable()
const trend = z.strictObject({
  trendId: Id,
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  measuredAt: Instant,
  // Searches a month over the last twelve months. Null: the phrase has no known searches.
  average: number,
  averageMonths: z.int().min(0).max(12).optional(),
  monthCount: z.int().nonnegative().optional(),
  seasonGap: z.boolean().optional(),
  // The last twelve months against the twelve before, in percent.
  yearChange: number,
  season: Season,
  // Calendar months above the usual level, strongest first.
  strongMonths: z.array(calendarMonth),
  advice: SeasonAdvice.nullable(),
  // To prepare now or from next month on.
  soon: z.boolean(),
  // The next season: when to start working, when pages should be online, when it begins and
  // when it is strongest. Null without a season.
  prepareFrom: MonthName.nullable(),
  onlineBy: MonthName.nullable(),
  startsIn: MonthName.nullable(),
  peaksIn: MonthName.nullable(),
  // The next twelve months from this one on: when to prepare and when the season runs. Empty
  // without a season.
  plan: z.array(z.strictObject({ kind: z.enum(['prepare', 'season']), from: MonthName, to: MonthName })),
  // The saved keyword of the same phrase, country and language, for keywords_list.
  keywordId: Id.nullable(),
})
export const TrendRows = z.strictObject({
  items: z.array(
    trend.extend({
      // January to December against the average month, which is 100. Empty without two whole years.
      monthIndex: z.array(z.int()),
    }),
  ),
  // Among the phrases the other filters leave: all of them, those to prepare now or from next
  // month on and those growing.
  counts: z.strictObject({
    all: z.int().min(0),
    soon: z.int().min(0),
    growing: z.int().min(0),
  }),
})
export const TrendView = trend.extend({
  // Oldest first. average only for whole years.
  years: z.array(
    z.strictObject({ year: z.int(), months: z.int(), average: number, peakMonth: calendarMonth }),
  ),
  // January to December against the average month, which is 100. Empty without two whole years.
  index: z.array(z.strictObject({ month: calendarMonth, value: z.int() })),
  months: z.array(TrendMonth),
})
