import { z } from 'zod'
import { OrganizationId, WorkspaceId } from './access.ts'
import { Market, PublicPage } from './keywords.ts'
import { Period, RankingFilter } from './rankings.ts'
import { modelPriceFamily, reasonEnum } from './reason-enum.ts'
import { WebsiteDomain } from './settings.ts'
import { AnalysisPreview, StartAnalysis } from './website-knowledge.ts'
export { StudyFetch } from './fetch.ts'

// Input and output of the deep analysis of one competitor. The core only calculates: callers read
// the saved lists, fetch the public pages and store the result. Every text of a page is untrusted.
export const rivalLimits = {
  pages: 1000,
  sitemap: 20_000,
  read: 200,
  keywords: 5000,
  ownPages: 5000,
  months: 120,
  htmlChars: 4_000_000,
  strategies: 7,
} as const

const Day = z.iso.date()
const Address = PublicPage
const count = z.int().nonnegative()
const amount = z.number().nonnegative()

// One row of the purchased page list. Visits are an estimate of the supplier.
export const RivalPage = z.strictObject({
  url: Address,
  visits: amount.nullable(),
  keywords: count.nullable(),
  // Keywords on positions 1 to 10.
  top10: count.nullable(),
  // Keywords against the earlier measurement of the supplier.
  risen: count.nullable(),
  fallen: count.nullable(),
})
export type RivalPage = z.infer<typeof RivalPage>

export const SitemapPage = z.strictObject({ url: Address, changed: Day.nullable(), images: count })
export type SitemapPage = z.infer<typeof SitemapPage>

const figures = {
  words: count.nullable(),
  subheadings: count.nullable(),
  paragraphWords: amount.nullable(),
  lists: count.nullable(),
  tables: count.nullable(),
  images: count.nullable(),
  textLinks: count.nullable(),
  outLinks: count.nullable(),
  titleChars: count.nullable(),
  depth: count.nullable(),
  ageDays: count.nullable(),
}
const marks = {
  answerFirst: z.boolean().nullable(),
  definitionTitle: z.boolean().nullable(),
  howToTitle: z.boolean().nullable(),
  numberTitle: z.boolean().nullable(),
  questionHeadings: z.boolean().nullable(),
  steps: z.boolean().nullable(),
  example: z.boolean().nullable(),
  code: z.boolean().nullable(),
  video: z.boolean().nullable(),
  ownData: z.boolean().nullable(),
  author: z.boolean().nullable(),
  dateShown: z.boolean().nullable(),
  articleMarkup: z.boolean().nullable(),
  faqMarkup: z.boolean().nullable(),
  breadcrumbMarkup: z.boolean().nullable(),
}
// Null: nobody measured it on this page. It never counts as absent.
export const Features = z.strictObject({ ...figures, ...marks })
export type Features = z.infer<typeof Features>
export const Feature = Features.keyof()
export type Feature = z.infer<typeof Feature>
export const featureNames = Object.keys(Features.shape) as Feature[]
export const isMark = (feature: Feature) => feature in marks

export const ReadPage = z.strictObject({
  // The address of the list or the sitemap, and where it led.
  url: Address,
  finalUrl: Address,
  title: z.string().max(160).nullable(),
  published: Day.nullable(),
  features: Features,
})
export type ReadPage = z.infer<typeof ReadPage>

export const RivalKeyword = z.strictObject({
  phrase: z.string().min(1).max(200),
  url: Address,
  position: z.int().positive(),
  // Estimated visits the competitor gets from this keyword.
  visits: amount.nullable(),
  volume: count.nullable(),
  difficulty: z.number().min(0).max(100).nullable(),
  intent: z.enum(['informational', 'navigational', 'commercial', 'transactional']).nullable(),
})
export type RivalKeyword = z.infer<typeof RivalKeyword>

export const OwnPage = z.strictObject({
  url: Address,
  title: z.string().max(300).nullable(),
  // Articles are compared with articles. Every page tells what the website speaks about.
  article: z.boolean(),
  // Internal links that lead here, from the audit.
  incoming: count.nullable(),
  visits: amount.nullable(),
  keywords: count.nullable(),
  features: Features,
})
export type OwnPage = z.infer<typeof OwnPage>

export const RivalInput = z.strictObject({
  rival: z.string().min(3).max(253),
  own: z.string().min(3).max(253),
  today: Day,
  listing: z.strictObject({
    day: Day,
    total: count.nullable(),
    // Of the whole domain, to say how much the list covers.
    visits: amount.nullable(),
    // Sorted by keywords, most first: a page that is missing has at most as many as the last one.
    byKeywords: z.boolean(),
  }),
  history: z
    .array(z.strictObject({ month: Day, visits: amount.nullable(), keywords: count.nullable() }))
    .max(rivalLimits.months),
  pages: z.array(RivalPage).max(rivalLimits.pages),
  sitemap: z.array(SitemapPage).max(rivalLimits.sitemap),
  read: z.array(ReadPage).max(rivalLimits.read),
  keywords: z.array(RivalKeyword).max(rivalLimits.keywords),
  ownPages: z.array(OwnPage).max(rivalLimits.ownPages),
  authority: z.strictObject({ rival: count.nullable(), own: count.nullable() }),
})
export type RivalInput = z.infer<typeof RivalInput>

// strong: the third with the most estimated visits. unlisted: read as a cross-check, below the list.
export const Standing = z.enum(['strong', 'middle', 'weak', 'unlisted', 'unknown'])
export type Standing = z.infer<typeof Standing>
export const Course = z.enum(['rising', 'falling', 'steady', 'unknown'])
export type Course = z.infer<typeof Course>

export const RatedPage = z.strictObject({
  url: Address,
  path: z.string().max(2100),
  title: z.string().max(300),
  article: z.boolean(),
  topic: z.string().max(80),
  standing: Standing,
  visits: amount.nullable(),
  keywords: count.nullable(),
  top10Share: z.number().min(0).max(1).nullable(),
  risen: count.nullable(),
  fallen: count.nullable(),
  course: Course,
  // How much of its subject the own website already speaks about, 0 to 1.
  near: z.number().min(0).max(1),
  ownUrl: Address.nullable(),
  // One own page stands against several of these, so this subject has no page of its own yet.
  ownShared: z.boolean(),
  features: Features.nullable(),
})
export type RatedPage = z.infer<typeof RatedPage>

export const Topic = z.strictObject({
  id: z.string().max(80),
  label: z.string().max(80),
  // Pages in the sitemap, on the list and in the strong third.
  pages: count,
  listed: count,
  strong: count,
  visits: amount.nullable(),
  examples: z.array(Address).max(3).optional(),
  rising: count,
  falling: count,
  // Listed pages for which the own website has a counterpart.
  covered: count,
  near: z.number().min(0).max(1),
  // Share of its pages on the list and how likely a share this far from the rest is by chance.
  found: z.number().min(0).max(1),
  foundElsewhere: z.number().min(0).max(1).nullable(),
  chance: z.number().min(0).max(1).nullable(),
})
export type Topic = z.infer<typeof Topic>

const Side = z.strictObject({ pages: count, value: z.number() })
// solid: holds for the amount of data. hint: visible, but it can be chance. none: no difference.
// few: too few pages measured.
export const PatternLevel = z.enum(['solid', 'hint', 'none', 'few'])
export type PatternLevel = z.infer<typeof PatternLevel>
export const Pattern = z.strictObject({
  feature: Features.keyof(),
  level: PatternLevel,
  // Median of a figure, share of a mark.
  strong: Side.nullable(),
  weak: Side.nullable(),
  // Cliff's delta: positive when strong pages have more of it.
  effect: z.number().min(-1).max(1).nullable(),
  // After the correction for testing many features at once.
  chance: z.number().min(0).max(1).nullable(),
  // Topics in which the difference points the same way, of those with enough pages.
  topics: z.strictObject({ same: count, tested: count }),
  // Whether pages with better positions show it too. Then demand alone does not explain it.
  own: Side.nullable().optional(),
  unlisted: Side.nullable().optional(),
  ranks: z.boolean().nullable(),
  examples: z.array(Address).max(3),
})
export type Pattern = z.infer<typeof Pattern>

export const Versus = z.strictObject({
  feature: Features.keyof(),
  rival: z.number(),
  strong: z.number().nullable(),
  own: z.number().nullable(),
  verdict: z.enum(['behind', 'even', 'ahead', 'unknown']),
})
export type Versus = z.infer<typeof Versus>

export const StrategyKind = z.enum(['topic', 'feature', 'attack', 'strengthen', 'format'])
export type StrategyKind = z.infer<typeof StrategyKind>
export const Strategy = z.strictObject({
  id: z.string().regex(/^[a-z]+:[a-z0-9-]{1,80}$/),
  kind: StrategyKind,
  // What the strategy is about: the label of a topic or a feature.
  subject: z.string().max(80),
  confidence: z.enum(['solid', 'hint']),
  // Pages of the competitor that show it, the strongest first.
  evidence: z
    .array(
      z.strictObject({
        url: Address,
        title: z.string().max(300),
        day: Day.optional(),
        top10Terms: count.nullable().optional(),
        visits: amount.nullable(),
      }),
    )
    .min(1)
    .max(5),
  // Every number a text may name.
  figures: z.record(z.string().regex(/^[a-z][A-Za-z]{0,30}$/), z.number()),
  // Own pages to change, or null when a new page is needed.
  target: Address.nullable(),
  ownPages: z.array(Address).max(5),
  // Scenario at places 10 and 5 for keywords with a known search volume and the competitor on page one.
  benefit: z.strictObject({ from: count, to: count, keywords: count }).nullable(),
  effort: z.enum(['small', 'medium', 'large']),
  phrases: z.array(z.string().max(200)).max(5),
})
export type Strategy = z.infer<typeof Strategy>

export const Gap = z.enum([
  'partial_list',
  'pages_not_read',
  'no_sitemap',
  'bulk_change_dates',
  'no_publish_dates',
  'no_page_history',
  'few_keywords',
  'own_without_rankings',
  'own_features_partial',
])
export type Gap = z.infer<typeof Gap>

export const RivalAnalysis = z.strictObject({
  rival: z.string(),
  own: z.string(),
  day: Day,
  area: z.string(),
  coverage: z.strictObject({
    listed: count,
    total: count.nullable(),
    visitsListed: amount.nullable(),
    visitsTotal: amount.nullable(),
    articles: count,
    read: count,
    sitemapArticles: count,
    // A page outside the list has at most this many keywords. Null: unknown order.
    floor: count.nullable(),
    // The fewest articles that bring four fifths of the estimated visits of all listed ones.
    fourFifths: count.nullable(),
    gaps: z.array(Gap),
  }),
  authority: RivalInput.shape.authority,
  history: RivalInput.shape.history,
  pages: z.array(RatedPage),
  topics: z.array(Topic),
  patterns: z.array(Pattern),
  versus: z.array(Versus),
  strategies: z.array(Strategy).max(rivalLimits.strategies),
  // Pages with many visits that do not fit the own offer.
  avoid: z.array(Address).max(5),
})
export type RivalAnalysis = z.infer<typeof RivalAnalysis>

export const StudyBasis = z.enum(['visits', 'top10', 'unknown'])
const facts = {
  top10Terms: count.nullable(),
  links: count.nullable(),
  sourceKeys: z.array(z.string().min(1).max(256)),
  quote: z.string().max(160).nullable(),
}
export const StudyInput = RivalInput.extend({
  basis: StudyBasis,
  fitTerms: z.array(z.string()),
  pageFacts: z.record(z.string(), z.strictObject(facts)),
})
export const StudyScope = z
  .strictObject({
    host: WebsiteDomain,
    market: Market,
    period: Period,
    filter: RankingFilter,
  })
  .refine(({ market, filter }) =>
    (['market', 'language', 'device', 'location'] as const).every(
      (key) => filter[key] === undefined || filter[key] === market[key],
    ),
  )
export const StudyStart = z.strictObject({
  scope: StudyScope,
  requestId: z.uuid(),
  repeatOf: z.uuid().optional(),
})
export const StudyJob = z.strictObject({
  v: z.literal(1),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  runId: z.uuid(),
  generation: z.uuid(),
})
export const StudyState = z.enum([
  'queued',
  'reading',
  'evaluating',
  'completed',
  'partial',
  'cancelling',
  'cancelled',
  'failed',
])
export const studyFailureFamily = {
  ...modelPriceFamily,
  no_access: 'user',
  no_data: 'site',
  robots: 'site',
  throttled: 'transient',
  deadline: 'transient',
  interrupted: 'transient',
  gateway_off: 'operator',
  invalid_response: 'site',
  unknown_receipt: 'operator',
} as const
export const StudyReason = reasonEnum(studyFailureFamily)
const reads = count.max(rivalLimits.read)
export const StudyHead = z.strictObject({
  id: z.uuid(),
  number: z.int().positive(),
  scope: StudyScope,
  state: StudyState,
  reason: StudyReason.nullable(),
  planned: reads,
  read: reads,
  skipped: count,
  createdAt: count,
  finishedAt: count.nullable(),
})
export const StudySource = z.strictObject({
  key: z.string().min(1).max(256),
  kind: z.enum(['pages', 'keywords', 'rankings', 'links', 'knowledge', 'content', 'public']),
  day: Day,
  partial: z.boolean(),
})
export const StudyPlan = z.strictObject({
  scope: StudyScope,
  sources: z.array(StudySource),
  missing: z.array(z.enum(['pages', 'keywords', 'linkPages', 'gap'])),
  planned: reads,
  reused: reads,
  active: StudyHead.nullable(),
})
export const StudyPage = RatedPage.extend({
  ...facts,
  basis: StudyBasis,
  previous: amount.nullable(),
  delta: z.number().nullable(),
  keywordTrend: Course.optional(),
})
export const StudyIdea = Strategy.extend({
  title: z.string().max(500),
  why: z.string().max(1200),
  firstStep: z.string().max(1200),
  check: z.string().max(1200),
  question: z.string().max(500),
  wording: z.enum(['fixed', 'model']),
  ref: z.string().min(1).max(200).nullable(),
  packageId: z.uuid().nullable(),
})
export const StudyResult = RivalAnalysis.omit({ pages: true, strategies: true }).extend({
  sources: z.array(StudySource),
  ideas: z.array(StudyIdea).max(rivalLimits.strategies),
  newWinners: z.array(z.string()),
  previousId: z.uuid().nullable(),
})
export const StudyDetail = z.strictObject({
  run: StudyHead,
  result: StudyResult.nullable(),
  wordingState: z.enum(['idle', 'pending', 'ready', 'failed']),
  wordingReason: StudyReason.nullable(),
})
export const StudySlice = z.strictObject({
  id: z.uuid(),
  page: z.int().positive(),
  sort: z.enum(['strength', 'change', 'topic']),
  descending: z.boolean(),
  topic: z.string().max(80).optional(),
  standing: Standing.optional(),
  course: Course.optional(),
})
export const StudyRows = z.strictObject({ items: z.array(StudyPage).max(50), total: count })
export const StudyWatch = z.strictObject({ scope: StudyScope, enabled: z.boolean() })
export const StudyText = z.strictObject({ id: z.uuid(), language: z.enum(['de', 'en']) })
export const StudyConfirm = StudyText.extend(StartAnalysis.shape)
export const StudyOffer = AnalysisPreview.shape.offer
  .unwrap()
  .omit({ pages: true, groups: true })
  .extend({
    quantity: z.literal(1),
    ideas: z.int().positive().max(7),
    priceVersion: z.int().nonnegative(),
  })
export const StudyQuote = z.strictObject({
  status: z.enum(['ready', 'closed', 'setup', 'limit', 'account', 'running', 'reused']),
  offer: StudyOffer.nullable(),
})
export const StudyNotice = z.strictObject({
  id: z.uuid(),
  number: z.int().positive(),
  host: WebsiteDomain,
  count,
  day: Day,
})
export const StudyNotices = z.strictObject({ items: z.array(StudyNotice) })
export const StudyList = z.strictObject({ host: WebsiteDomain, page: z.int().positive() })
export const StudyHeads = z.strictObject({ items: z.array(StudyHead).max(50), total: count })
export const StudyId = z.strictObject({ id: z.uuid() })
export const StudyTarget = StudyId.extend({ idea: Strategy.shape.id, page: z.string().min(1).max(2100) })
export const LabJump = z.strictObject({ page: Address, question: z.string().min(1).max(500) })

export type StudyBasis = z.infer<typeof StudyBasis>
export type StudyInput = z.infer<typeof StudyInput>
export type StudyScope = z.infer<typeof StudyScope>
export type StudyStart = z.infer<typeof StudyStart>
export type StudyJob = z.infer<typeof StudyJob>
export type StudyState = z.infer<typeof StudyState>
export type StudyReason = z.infer<typeof StudyReason>
export type StudyHead = z.infer<typeof StudyHead>
export type StudySource = z.infer<typeof StudySource>
export type StudyPlan = z.infer<typeof StudyPlan>
export type StudyPage = z.infer<typeof StudyPage>
export type StudyIdea = z.infer<typeof StudyIdea>
export type StudyResult = z.infer<typeof StudyResult>
export type StudyDetail = z.infer<typeof StudyDetail>
export type StudySlice = z.infer<typeof StudySlice>
export type StudyRows = z.infer<typeof StudyRows>
export type StudyWatch = z.infer<typeof StudyWatch>
export type StudyText = z.infer<typeof StudyText>
export type StudyConfirm = z.infer<typeof StudyConfirm>
export type StudyOffer = z.infer<typeof StudyOffer>
export type StudyQuote = z.infer<typeof StudyQuote>
export type StudyNotice = z.infer<typeof StudyNotice>
export type StudyNotices = z.infer<typeof StudyNotices>
export type StudyList = z.infer<typeof StudyList>
export type StudyHeads = z.infer<typeof StudyHeads>
export type StudyId = z.infer<typeof StudyId>
export type StudyTarget = z.infer<typeof StudyTarget>
export type LabJump = z.infer<typeof LabJump>
