import { z } from 'zod'
import { AuditId, UrlId } from '../access.ts'
import { Day, SearchRowFailure, Window } from '../analytics.ts'
import { Note, DocumentId, plainText, shortText } from '../documents.ts'
import { Intent, KeywordId, Market, Phrase } from '../keyword-filters.ts'
import { Instant, MissingReason, PeriodName, searchTerm } from './common.ts'
import { PageProfile } from './serp-benchmarks.ts'

const count = z.int().nonnegative()
const points = count.max(100)
// What the audit reads from the main text of a page. Counts and single words, never the text.
export const ContentFeatures = z.strictObject({
  fingerprint: z.string().regex(/^[a-f0-9]{16}$/),
  // Read from the words of the text. Null: too little text or another language.
  language: z.enum(['de', 'en']).nullable(),
  outline: PageProfile.shape.outline,
  // The most frequent words without filler words, those of the headings first.
  terms: z.array(z.string().min(1).max(120)).max(60),
  // Readability index of the running text. Null where it says nothing.
  lix: z.number().nonnegative().nullable(),
  // The paragraph with the longest sentences.
  hardest: count.nullable(),
  // Paragraphs with statistics or studies, and those of them that name a source.
  claims: count,
  cited: count,
  firstUncited: count.nullable(),
})
export type ContentFeatures = z.infer<typeof ContentFeatures>
export const ScorePart = z.enum([
  'topics',
  'intent',
  'structure',
  'readability',
  'freshness',
  'links',
  'sources',
])
export type ScorePart = z.infer<typeof ScorePart>
// Points of 100 each part counts for.
export const scoreWeights = {
  topics: 30,
  intent: 15,
  structure: 15,
  readability: 10,
  freshness: 10,
  links: 10,
  sources: 10,
} as const satisfies Record<ScorePart, number>
const evidence = z.strictObject({
  observed: z.number(),
  target: z.number(),
  query: z.string().nullable(),
  terms: z.array(z.string()),
  // The observed value is a lower bound, such as the age of a text nobody saw change.
  atLeast: z.literal(true).optional(),
})
const location = z.strictObject({
  area: z.enum(['title', 'page', 'outline', 'paragraph', 'links']),
  number: count.nullable(),
})
const detail = {
  part: ScorePart,
  evidence: evidence.nullable(),
  location,
}
export const ScoreBreakdown = z.strictObject({
  ...detail,
  weight: points,
  value: points.nullable(),
  reason: MissingReason.nullable(),
})
export type ScoreBreakdown = z.infer<typeof ScoreBreakdown>
// A page has every step once at most, so the action names it.
export const StepAction = z.enum([
  'cover_terms',
  'match_intent',
  'fix_headings',
  'add_subheadings',
  'simplify',
  'update',
  'link_page',
  'cite',
])
export type StepAction = z.infer<typeof StepAction>
const step = z.strictObject({
  ...detail,
  evidence,
  gain: z.number().min(0).max(100),
  action: StepAction,
})
// Pages a score would mislead about: kept out of search, legal texts, contact and cart
// pages, and pages with too little text.
export const Unscored = z.enum(['not_indexable', 'legal', 'service', 'short'])
export type Unscored = z.infer<typeof Unscored>
const score = {
  version: z.int().positive(),
  score: points.nullable(),
  measured: points,
  provisional: z.boolean(),
  reason: MissingReason.nullable(),
  unscored: Unscored.nullable(),
}
export const ScorePoint = z.strictObject({
  ...score,
  at: Instant,
  // Null: this part was not measured then.
  values: z.record(ScorePart, points.nullable()),
})
export type ScorePoint = z.infer<typeof ScorePoint>
const trend = {
  change: z.int().min(-100).max(100).nullable(),
  comparisonReason: MissingReason.nullable(),
}
export const ScoreInput = z.strictObject({ pageId: UrlId })
export const PageScore = z.strictObject({
  ...score,
  ...trend,
  pageId: UrlId,
  auditId: AuditId,
  // Missing words by query. No entry where the text or comparable words are missing.
  coverage: z.record(z.string(), z.array(z.string())),
  url: z.string(),
  at: Instant,
  features: ContentFeatures.omit({ fingerprint: true }).nullable(),
  // Null: no audit has seen the text change. unchangedSince is when it was first seen as it is.
  changedAt: Instant.nullable(),
  unchangedSince: Instant.nullable(),
  parts: z.array(ScoreBreakdown).length(7),
  steps: z.array(step),
  history: z.array(ScorePoint),
})
export type PageScore = z.infer<typeof PageScore>
export const StepTask = z.strictObject({
  pageId: UrlId,
  actions: z
    .array(StepAction)
    .min(1)
    .max(StepAction.options.length)
    .refine((actions) => new Set(actions).size === actions.length)
    .optional()
    .describe('Steps from the score of this page. All of them if left out.'),
})
export type StepTask = z.infer<typeof StepTask>
export const PageClicksInput = z.strictObject({
  pageId: UrlId,
  period: PeriodName.optional().describe('3m if left out.'),
  load: z
    .boolean()
    .optional()
    .describe(
      'true reads a missing or old period from Google once, free of charge. Needs the right to run Search Console.',
    ),
})
export type PageClicksInput = z.infer<typeof PageClicksInput>
const figures = z.strictObject({
  from: Day,
  to: Day,
  clicks: count,
  impressions: count,
  position: z.number().nullable(),
})
// The stored period of Search Console for one page, the same the Google report keeps.
export const PageClicks = z.strictObject({
  pageId: UrlId,
  url: z.string(),
  // Null: missing says why.
  current: figures.nullable(),
  // As many delivered days right before. Null where Google has none.
  previous: figures.nullable(),
  // Weeks from Monday on. The first and the last one may have fewer than seven days.
  weeks: z.array(z.strictObject({ from: Day, to: Day, days: count.min(1).max(7), clicks: count })),
  readAt: Instant.nullable(),
  // A newer report of the website is there, or the period is older than a day.
  stale: z.boolean(),
  // Why the last attempt to read it from Google failed.
  issue: SearchRowFailure.nullable(),
  missing: MissingReason.nullable(),
})
export type PageClicks = z.infer<typeof PageClicks>
export const OpportunityReason = z.enum(['gone', 'lost', 'near', 'stale', 'overlap', 'thin', 'missing'])
export type OpportunityReason = z.infer<typeof OpportunityReason>
export const OpportunityFilter = z.strictObject({
  reason: OpportunityReason.optional(),
  scope: z
    .enum(['worth', 'all'])
    .optional()
    .describe('worth: pages and keywords with a reason (default). all: every page of the audit.'),
  pageId: UrlId.optional().describe('Only this page, whatever scope and reason say.'),
  search: searchTerm(200).optional(),
  path: z.string().startsWith('/').max(2048).optional(),
  maxScore: points.optional(),
  sort: z
    .enum([
      'potential',
      'score',
      'clicks',
      'position',
      'change',
      'title',
      'volume',
      'difficulty',
      'changed',
    ])
    .optional()
    .describe('changed: pages whose text an audit saw changing, latest first.'),
  direction: z.enum(['asc', 'desc']).optional(),
})
export type OpportunityFilter = z.infer<typeof OpportunityFilter>
export const OpportunityInput = OpportunityFilter.extend({
  offset: count.default(0),
  limit: count.min(1).max(500).default(25),
})
export type OpportunityInput = z.input<typeof OpportunityInput>
export const Opportunity = z.strictObject({
  ...score,
  ...trend,
  // Null: nothing found or left. Only with scope all.
  primary: OpportunityReason.nullable(),
  careAction: z.enum(['redirect', 'remove']).optional(),
  // Somebody decided to leave the page as it is for now, so it is no opportunity.
  left: z.boolean(),
  values: z.record(ScorePart, points.nullable()),
  pageId: UrlId.nullable(),
  url: z.string().nullable(),
  title: z.string().nullable(),
  keyword: z.string().nullable(),
  clicks: count.nullable(),
  clickHistory: z
    .array(z.strictObject({ period: Window, clicks: count }))
    .length(2)
    .nullable(),
  impressions: count.nullable(),
  position: z.number().nullable(),
  previousPosition: z.number().nullable(),
  // Estimate: impressions of the page times the own click rate on better places of page one,
  // less the clicks it has. basis says where that rate comes from.
  potential: count.nullable(),
  basis: z.strictObject({ rate: z.number(), impressions: count }).nullable(),
  // Only for keywords without a page: searches per month and difficulty of the saved keyword.
  keywordId: KeywordId.optional(),
  market: Market.optional(),
  volume: count.nullable(),
  difficulty: z.number().nullable(),
  intent: Intent.nullable(),
  searchReason: MissingReason.nullable(),
  previousReason: MissingReason.nullable(),
  positionReason: MissingReason.nullable(),
  potentialReason: MissingReason.nullable(),
  next: step.shape.action.nullable(),
  // When an audit saw the text change. Only with sort changed, and only if one did.
  changedAt: Instant.optional(),
})
export type Opportunity = z.infer<typeof Opportunity>
const perReason = <T extends z.ZodType>(value: T) => z.record(OpportunityReason, value)
export const Opportunities = z.strictObject({
  total: count,
  counts: perReason(count.nullable()),
  countReasons: perReason(MissingReason.nullable()),
  // The estimated clicks of each group. Null: none of its pages has an estimate.
  potentials: perReason(count.nullable()),
  // The whole website, whatever is filtered.
  summary: z.strictObject({
    pages: count,
    scored: count,
    score: points.nullable(),
    // Average change of the pages both audits can compare.
    change: z.int().nullable(),
    good: count,
    fair: count,
    weak: count,
    clicks: count.nullable(),
    previousClicks: count.nullable(),
    firstPage: count.nullable(),
    previousFirstPage: count.nullable(),
    potential: count.nullable(),
  }),
  period: Window.nullable(),
  previousPeriod: Window.nullable(),
  auditAt: Instant.nullable(),
  complete: z.boolean().nullable(),
  searchAt: Instant.nullable(),
  searchStale: z.boolean().nullable(),
  items: z.array(Opportunity),
})
export type Opportunities = z.infer<typeof Opportunities>
export const BriefFact = z.strictObject({
  keyword: Phrase,
  question: shortText(200)
    .optional()
    .describe('The question from missingFacts this answers. It becomes the title of the fact.'),
  text: plainText(3000),
  origin: Note.shape.origin.optional(),
})
export type BriefFact = z.infer<typeof BriefFact>
export const BriefFactSaved = z.strictObject({ id: DocumentId, confirmed: z.boolean() })
