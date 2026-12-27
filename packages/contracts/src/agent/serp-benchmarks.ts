import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { Device } from '../keyword-filters.ts'
import { LinkCheckReason } from '../link-checks.ts'
import { Id, Instant } from './common.ts'
import { KeywordRef } from './keywords.ts'

// The own page against the first ten results of a stored result page (serp_benchmarks.sql). The
// own crawler opens the pages. Nothing here buys.

// Rows the examples below name. tests/capabilities/research.ts creates them.
export const benchmarkSample = {
  benchmark: 'a0000000-0000-4000-8000-0000000000e1',
  spare: 'a0000000-0000-4000-8000-0000000000e2',
  deleted: 'a0000000-0000-4000-8000-0000000000e3',
} as const

const text = z.string()
const count = z.int().min(0)
const url = z.string().min(1).max(2100)
export const outlineLimit = 40
// What a page is for: a product or a category, an article, the start of a website. other: its
// signs contradict each other or say nothing. A kind is never guessed.
export const PageKind = z.enum(['offer', 'guide', 'home', 'other'])
export type PageKind = z.infer<typeof PageKind>
// What the kind was read from.
export const PageSign = z.enum([
  'root_address',
  'product_data',
  'article_data',
  'cart_button',
  'price_list',
  'publish_date',
  'path_words',
  'mixed',
  'none',
])
export type PageSign = z.infer<typeof PageSign>
// What is kept of a page. Its text is not.
export const PageProfile = z.strictObject({
  title: text.max(300).nullable(),
  words: count,
  headings: count,
  internalLinks: count,
  externalLinks: count,
  outline: z
    .array(z.strictObject({ level: z.int().min(1).max(6), text: text.min(1).max(160) }))
    .max(outlineLimit),
  // Single words without filler words, the most frequent first.
  terms: z.array(text.min(1).max(60)).max(5000),
  // How many of them, from the first, the page is about. Comparisons before this kept only those.
  topical: count.default(200),
  kind: PageKind.default('other'),
  sign: PageSign.default('none'),
})
export type PageProfile = z.infer<typeof PageProfile>

export const BenchmarkInput = z.strictObject({
  lookupId: Id.optional().describe('A looked-up result page, from serp_get with view lookups.'),
  keywordId: KeywordRef.optional().describe(
    'ID or phrase of a saved keyword instead. Its newest stored result page counts.',
  ),
  url: url
    .optional()
    .describe(
      'Page of the own website. The one that ranks if left out. If none does, only the results are compared, for a page still to be written.',
    ),
  fresh: z
    .boolean()
    .optional()
    .describe('true reads all pages again, for example after the own page changed.'),
})
export type BenchmarkInput = z.infer<typeof BenchmarkInput>
// Averages of shop pages and guides together mislead.
export const BenchmarkBasis = z.enum(['same_kind', 'all'])
export type BenchmarkBasis = z.infer<typeof BenchmarkBasis>
const benchmarkId = Id.describe('Of a comparison, from serp_benchmark or the view benchmarks.')
export const BenchmarkOnly = z.strictObject({ benchmarkId })
export const BenchmarkFile = z.strictObject({
  benchmarkId,
  format: ExportFormat.optional().describe('csv if left out.'),
})
export const BenchmarkRead = z.strictObject({
  benchmarkId,
  outline: z.boolean().optional().describe('true adds the headings of every page.'),
  basis: BenchmarkBasis.optional().describe(
    'Pages the usual values come from. same_kind if left out: pages of the kind of the own one. all if that kind is unknown or fewer than three pages share it.',
  ),
})
export const BenchmarksInput = z.strictObject({
  lookupId: Id.optional().describe('Only comparisons with this looked-up result page.'),
  keywordId: KeywordRef.optional().describe('Only comparisons for this saved keyword.'),
})
export type BenchmarksInput = z.infer<typeof BenchmarksInput>

export const BenchmarkState = z.enum(['running', 'complete', 'stopped'])
const benchmark = z.strictObject({
  benchmarkId: Id,
  state: BenchmarkState,
  phrase: text,
  market: text,
  language: text,
  device: Device,
  location: text.nullable(),
  lookupId: Id.nullable(),
  keywordId: Id.nullable(),
  // When the result page was measured.
  measuredAt: Instant,
  startedAt: Instant,
  finishedAt: Instant.nullable(),
  // The own page. Null: the results stand alone.
  url: text.nullable(),
  // Own organic place on that page. Null: not among the checked results.
  position: z.int().nullable(),
  // Pages that were read or could not be read, of all of them.
  done: count,
  total: count,
})
export const BenchmarkStarted = benchmark
export const BenchmarkRows = z.strictObject({ items: z.array(benchmark) })

const figure = z.number().nullable()
const figures = {
  words: figure,
  headings: figure,
  internalLinks: figure,
  externalLinks: figure,
  // Of the domain, 0 to 100, from saved link data.
  authority: figure,
}
export const Measure = z.enum(['words', 'headings', 'internalLinks', 'externalLinks', 'authority'])
export type Measure = z.infer<typeof Measure>
export const BenchmarkPage = z.strictObject({
  position: z.int().nullable(),
  // Null: only the host may be named.
  url: text.nullable(),
  host: text,
  state: z.enum(['waiting', 'read', 'unreachable']),
  reason: LinkCheckReason.nullable(),
  title: text.nullable(),
  // Null: the page was not read.
  kind: PageKind.nullable(),
  sign: PageSign.nullable(),
  ...figures,
  // How many words are missing that at least half of the counted pages use.
  missingTopics: figure,
  outline: PageProfile.shape.outline.optional(),
})
export const TopicCoverage = z.array(
  z.strictObject({
    word: text,
    own: z.boolean().nullable(),
    positions: z.array(count),
  }),
)
export const BenchmarkView = benchmark.extend({
  coverage: TopicCoverage,
  own: BenchmarkPage.nullable(),
  pages: z.array(BenchmarkPage),
  basis: BenchmarkBasis,
  // Why all pages count although nobody asked for them.
  basisReason: z.enum(['kind_unknown', 'too_few']).nullable(),
  // Read pages of others by kind.
  kinds: z.array(z.strictObject({ kind: PageKind, pages: count })),
  // Pages of others the figures below count.
  compared: count,
  measures: z.array(
    z.strictObject({
      measure: Measure,
      own: figure,
      median: figure,
      lowest: figure,
      highest: figure,
      // How far the own page is below the median. 0: it is not. Null: one of both is unknown.
      gap: figure,
    }),
  ),
  // The first twenty words that at least half of the counted pages use, and the own page does not.
  // Without an own page all of them.
  topics: z.array(z.strictObject({ word: text, pages: count })),
})
export type BenchmarkView = z.infer<typeof BenchmarkView>
