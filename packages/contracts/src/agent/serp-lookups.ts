import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { Description, Device, Market, NewPhrase, normalize } from '../keyword-filters.ts'
import { RankDepth } from '../keyword-orders.ts'
import { PublicPage } from '../keywords.ts'
import { SerpType } from '../rank-features-schema.ts'
import { describedBy, Id, Instant, SearchTerm } from './common.ts'

// Result pages of any phrase, also of one that is no saved keyword, and the course of a
// phrase over the last twelve months (docs/adr/0020-agent-access.md).

// Rows the examples below name. tests/capabilities/research.ts creates them.
export const lookupSample = {
  page: 'a0000000-0000-4000-8000-0000000000d1',
  spare: 'a0000000-0000-4000-8000-0000000000d2',
  deleted: 'a0000000-0000-4000-8000-0000000000d3',
  phrase: 'gartenhaus bauen',
} as const

export const lookupLimit = 100
const text = z.string()
const number = z.number().nullable()
const market = Market.shape.market.describe('Country of the search, such as DE.')
const language = Market.shape.language.describe('Language of the search.')
const location = Description.describe(
  'Town or region with its country, such as "Munich,Bavaria,Germany". The whole country if left out.',
)
const phrases = z
  .array(NewPhrase)
  .min(1)
  .max(lookupLimit)
  .refine((list) => new Set(list.map(normalize)).size === list.length)
  .describe('Up to 100 phrases. They need not be saved keywords.')
const fresh = z
  .boolean()
  .optional()
  .describe('true buys again although a current result is stored. A person has to approve that.')

export const ResultPagesPreview = z.strictObject({
  phrases,
  market,
  language,
  device: Device.optional().describe('desktop if left out.'),
  location: location.optional(),
  depth: RankDepth.optional().describe(
    'Results per phrase, 10 if left out. Every 10 cost the same again.',
  ),
  fresh,
})
export const ResultHistoryPreview = z.strictObject({ phrases, market, language, fresh })
// What is stored with the preview, so that a person approves exactly this.
const wanted = { phrases, market, language, fresh: z.boolean() }
export const ResultPagesOrder = z.strictObject({
  ...wanted,
  device: Device,
  location: location.nullable(),
  depth: RankDepth,
})
export type ResultPagesOrder = z.infer<typeof ResultPagesOrder>
export const ResultHistoryOrder = z.strictObject(wanted)
export type ResultHistoryOrder = z.infer<typeof ResultHistoryOrder>

// A missing position is inconclusive when one of the first ten owners is unknown.
export const CourseUnknown = z.array(z.int().min(1).max(10)).min(1).max(10).optional()

// The first ten results of one month. depth: organic results of that page.
export const PastPage = z.strictObject({
  at: z.int().positive(),
  depth: z.int().min(0).max(100),
  position: z.int().min(1).max(100).nullable(),
  url: PublicPage.nullable(),
  hits: z
    .array(
      z.strictObject({
        position: z.int().min(1).max(10),
        host: z.string().min(1).max(253),
        // Null: only the host may be named.
        url: PublicPage.nullable(),
      }),
    )
    .max(10),
  types: z.array(SerpType).max(64),
})
export type PastPage = z.infer<typeof PastPage>

const lookupId = Id.describe('Of a stored result page, from the view lookups.')
export const LookupOnly = z.strictObject({ lookupId })
const filter = {
  search: SearchTerm.optional().describe('Words inside the phrase.'),
  market: market.optional(),
  language: language.optional(),
  device: Device.optional(),
  type: describedBy(SerpType, 'serp_get', 'type')
    .optional()
    .describe('Only pages with this part, such as ai_overview.'),
}
const newest = z
  .boolean()
  .optional()
  .describe('true: only the newest page of each phrase and place, not every measurement.')
export const LookupsInput = z.strictObject({ ...filter, newest })
export type LookupsInput = z.infer<typeof LookupsInput>
export const LookupExport = z.strictObject({
  ...filter,
  newest,
  format: ExportFormat.optional().describe('csv if left out.'),
})
const lookup = z.strictObject({
  lookupId: Id,
  phrase: text,
  // The saved keyword with the same phrase and place. Null: it is not saved.
  keywordId: Id.nullable(),
  market: text,
  language: text,
  device: Device,
  location: text.nullable(),
  measuredAt: Instant,
  // A missing position is inconclusive while a place has no known owner. Null: all are known.
  unknown: z.array(z.int().min(1).max(100)).min(1).max(100).nullable(),
  position: number,
  url: text.nullable(),
  // Results that were checked. 0: the search engine showed none.
  depth: z.int(),
  types: z.array(SerpType),
})
export const LookupRows = z.strictObject({ items: z.array(lookup) })
export const LookupInput = z.strictObject({
  lookupId,
  results: z.int().min(1).max(100).optional().describe('How many organic results, 10 if left out.'),
})
export const LookupView = lookup.extend({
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
})
