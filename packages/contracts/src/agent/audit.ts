import { z } from 'zod'
import { AuditId, OperationId, UrlId } from '../access.ts'
import { Window } from '../analytics.ts'
import { CrawlLive, CrawlLogPage, CrawlLogQuery, CrawlTimeline } from '../audit-crawl-log.ts'
import { AuditSummary, RunRetention } from '../audit.ts'
import { DeviceRuleDelta } from '../audit-devices.ts'
import {
  AuditCriterion,
  AuditFolder,
  DepthBucket,
  LinkChangeState,
  LinkChangeWindow,
  LinkFilter,
  LinkInsight,
  LinkWindow,
  PageInsight,
  ReachFilter,
  Route,
  StructureArea,
  structureAreaLimit,
  StructureFilter,
  TreeFolder,
  TreeWindow,
} from '../audit-insights.ts'
import {
  Discovery,
  Indexability,
  discovery,
  indexability,
  severityCounts,
  urlDepth,
} from '../audit-page.ts'
import { LabResult, PerformanceRow, PerformanceSort, PerformanceSummary } from '../audit-performance.ts'
import { RuleCategory, RuleLevel } from '../audit-rules.ts'
import {
  ChangeState,
  FindingMove,
  RunRepeatedLink,
  RunStats,
  httpErrors,
  levelCounts,
  runHealth,
  seriesLimit,
  structureScore,
  type RunPoint,
} from '../audit-stats.ts'
import { DeviceSummary } from '../devices.ts'
import {
  DeviceFacts,
  ExternalFacts,
  Finding,
  HttpFacts,
  LinkFacts,
  Observations,
  PageHost,
  Placement,
  RenderFacts,
  Rule,
  StructuredFacts,
  StructuredType,
  TechnicalFacts,
} from '../evidence.ts'
import { ExternalState } from '../external-links.ts'
import { CrawlPath } from '../fetch.ts'
import { ListRange, MissingReason, SearchTerm, listOf } from './common.ts'
import { PageRelations } from '../page-relations.ts'
import { RunInfo, UrlOrder, UrlKind } from '../reader.ts'
import { RuleLocale } from '../audit-export.ts'

const amount = z.int().nonnegative()
const score = z.int().min(0).max(100)

// A run by its ID, by its number in the app or the newest finished one.
export const AuditRef = z.union([z.literal('latest'), AuditId, z.string().regex(/^[1-9]\d{0,9}$/)])
export type AuditRef = z.infer<typeof AuditRef>
const target = { audit: AuditRef.default('latest') }
const listed = { ...target, ...ListRange }
// A page by its ID or by its address, complete or only the path.
export const PageAddress = z.string().trim().min(1).max(2048)
const page = { pageId: UrlId.optional(), url: PageAddress.optional() }
export const onePage = (value: { pageId?: unknown; url?: unknown }) => !!value.pageId !== !!value.url

// Every answer names the run it reads.
export const RunRef = AuditSummary.pick({
  auditId: true,
  source: true,
  coverage: true,
  checkedAt: true,
  pagesChecked: true,
  pageLimit: true,
}).extend({
  number: z.int().positive().nullable(),
  // full, reduced (no single links) or none (only the figures are left).
  details: RunRetention,
  assets: RunStats.shape.assets,
  ruleVersion: z.int().positive().nullable(),
  // Path of the run in the app.
  view: RunInfo.shape.view.nullable(),
})
export type RunRef = z.infer<typeof RunRef>
const about = { run: RunRef }
const Address = z.strictObject({ urlId: UrlId, path: CrawlPath })

// Runs and overview
export const RunsQuery = z.strictObject(ListRange)
const levels = { errors: amount, warnings: amount, notices: amount }
export const RunRow = RunRef.extend({ health: score.nullable(), ...levels })
export const AuditRuns = listOf(RunRow)
export type AuditRuns = z.infer<typeof AuditRuns>

const RuleTitle = { rule: Rule, title: z.string(), severity: RuleLevel }
export const FindingRow = z.strictObject({
  ...RuleTitle,
  category: RuleCategory,
  // 1 is the most important finding. Equal counts of one severity share a rank.
  rank: z.int().positive().nullable(),
  pages: amount,
  // Pages an active exception covers. They stay in `pages` and in the score. Null
  // when the run no longer keeps its pages.
  excepted: amount.nullable(),
  change: z.strictObject({ pages: z.int(), move: FindingMove }).nullable(),
  // The first run of the unbroken series that reported the rule.
  since: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }).nullable(),
  fix: z.string(),
})
export type FindingRow = z.infer<typeof FindingRow>
export const OverviewQuery = z.strictObject({
  ...target,
  compare: AuditRef.optional(),
  locale: RuleLocale.optional(),
  // Also reads some pages of every rule in fixFirst and worse.
  examples: z.boolean().optional(),
})
// The first pages of a rule, newly affected ones before the others. Null when nobody asked or the
// run no longer keeps its pages.
export const RuleExample = Address.extend({ status: Finding.shape.status, excepted: z.boolean() })
const Exemplified = FindingRow.extend({ examples: z.array(RuleExample).nullable() })
export const AuditOverview = z.strictObject({
  ...about,
  compared: RunRef.nullable(),
  health: z.strictObject({
    score: score.nullable(),
    level: z.enum(['good', 'fair', 'weak']).nullable(),
    previous: score.nullable(),
  }),
  pages: z.strictObject({
    checked: amount,
    withErrors: amount.nullable(),
    withFindings: amount.nullable(),
  }),
  findings: z.strictObject(levels),
  // Findings an active exception covers, counted per page and rule.
  exceptions: z.strictObject({ rules: amount, findings: amount }).nullable(),
  categories: z.array(z.strictObject({ category: RuleCategory, rules: amount, findings: amount })),
  fixFirst: z.array(Exemplified).max(5),
  // What moved the score: rules with more or fewer pages than in the compared run.
  worse: z.array(Exemplified).max(5),
  better: z.array(FindingRow).max(5),
})
export type AuditOverview = z.infer<typeof AuditOverview>

// Trends: one figure per metric and run, null where a run did not measure it.
type Point = Pick<RunPoint, 'pagesChecked' | 'findingCount' | 'warningCount' | 'stats'>
export const runLevels = (
  point: Pick<Point, 'findingCount' | 'warningCount'> & {
    stats: { rules?: Record<string, number> | undefined } | null
  },
) =>
  point.stats?.rules
    ? levelCounts(point.stats.rules)
    : { error: point.findingCount - point.warningCount, warning: point.warningCount, notice: 0 }
export const trendMetric = {
  health: (p) => runHealth(p.stats),
  pages: (p) => p.pagesChecked,
  errors: (p) => runLevels(p).error,
  warnings: (p) => runLevels(p).warning,
  notices: (p) => runLevels(p).notice,
  pages_with_errors: (p) => p.stats?.errors ?? null,
  pages_with_findings: (p) => p.stats?.affected ?? null,
  indexable: (p) => p.stats?.indexable ?? null,
  http_errors: (p) => p.stats && httpErrors(p.stats),
  links: (p) => p.stats?.linkTotals?.all ?? null,
  broken_links: (p) => p.stats?.linkTotals?.broken ?? null,
  weak_pages: (p) => p.stats?.links?.weak ?? null,
  orphans: (p) => p.stats?.links?.orphans ?? null,
  depth_median: (p) => p.stats?.depth?.median ?? null,
  structure: (p) => (p.stats?.structure ? structureScore(p.stats.structure).score : null),
  markup_pages: (p) => p.stats?.markup.with ?? null,
} as const satisfies Record<string, (point: Point) => number | null>
export const TrendMetric = z.enum(
  Object.keys(trendMetric) as [keyof typeof trendMetric, ...(keyof typeof trendMetric)[]],
)
export type TrendMetric = z.infer<typeof TrendMetric>
export const TrendsQuery = z.strictObject({
  metrics: z.array(TrendMetric).min(1).optional(),
  days: z.int().min(1).max(3650).optional(),
})
export const AuditTrends = z.strictObject({
  metrics: z.array(TrendMetric),
  total: amount,
  truncated: z.boolean(),
  points: z
    .array(
      z.strictObject({
        auditId: AuditId,
        number: z.int().positive().nullable(),
        checkedAt: z.int().positive(),
        complete: z.boolean().describe('Whether the crawl covered the whole site.'),
        values: z.partialRecord(TrendMetric, z.number().nullable()),
      }),
    )
    .max(seriesLimit),
})
export type AuditTrends = z.infer<typeof AuditTrends>

// The stored distributions of one run, by section.
const statisticsShape = {
  http: RunStats.pick({ http: true }),
  indexing: RunStats.pick({ indexable: true, noindex: true, canonical: true, sitemap: true }),
  languages: RunStats.pick({ hreflang: true }),
  markup: RunStats.pick({ markup: true, structuredTypes: true }),
  size: RunStats.pick({ size: true }),
  links: RunStats.pick({ links: true, linkTotals: true }),
  depth: RunStats.pick({ depth: true }),
  structure: RunStats.pick({ structure: true }),
  severity: RunStats.pick({ levels: true, errors: true, affected: true }),
  charts: RunStats.pick({ charts: true }),
}
export const StatisticsSection = z.enum(
  Object.keys(statisticsShape) as [keyof typeof statisticsShape, ...(keyof typeof statisticsShape)[]],
)
export type StatisticsSection = z.infer<typeof StatisticsSection>
export const StatisticsQuery = z.strictObject({
  ...target,
  sections: z.array(StatisticsSection).min(1).optional(),
})
export const AuditStatistics = z.strictObject({
  ...about,
  checked: amount,
  sections: z.strictObject(statisticsShape).partial(),
})
export type AuditStatistics = z.infer<typeof AuditStatistics>
export function pickStatistics(stats: RunStats, sections: readonly StatisticsSection[]) {
  return Object.fromEntries(
    sections.map((section) => {
      const keys = Object.keys(statisticsShape[section].shape) as (keyof RunStats)[]
      return [
        section,
        Object.fromEntries(keys.flatMap((key) => (stats[key] === undefined ? [] : [[key, stats[key]]]))),
      ]
    }),
  )
}

// Findings
export const FindingListQuery = z.strictObject({
  ...listed,
  severity: RuleLevel.optional(),
  category: RuleCategory.optional(),
  move: FindingMove.optional(),
  // Whether active exceptions cover every page of the rule.
  excepted: z.boolean().optional(),
  sort: z.enum(['priority', 'pages', 'change', 'rule']).optional(),
  locale: RuleLocale.optional(),
})
export type FindingListQuery = z.input<typeof FindingListQuery>
export const FindingList = listOf(FindingRow).extend({ ...about, compared: RunRef.nullable() })
export const RuleInfo = z.strictObject({
  ...RuleTitle,
  category: RuleCategory,
  what: z.string(),
  why: z.string(),
  fix: z.string(),
})
export type RuleInfo = z.infer<typeof RuleInfo>
export const FindingPagesQuery = z.strictObject({
  ...listed,
  rule: Rule,
  folder: TreeFolder.optional(),
  locale: RuleLocale.optional(),
})
export { PageHost }
const Proof = Finding.pick({
  urlId: true,
  path: true,
  status: true,
  count: true,
  from: true,
  requested: true,
  placement: true,
  excerpt: true,
}).extend({
  host: PageHost,
  excepted: z.boolean(),
  // A broken link and the page it leads to are one fault with two findings. Here is the other half:
  // the broken targets of the page, or the pages that link to an error page. Null for other rules
  // and once the links of the audit are gone.
  sameCause: z.strictObject({ rule: Rule, total: amount, pages: z.array(z.string()).max(3) }).nullable(),
})
export const FindingPages = listOf(Proof).extend({ ...about, rule: RuleInfo })
export type FindingPages = z.infer<typeof FindingPages>

// Pages: the caller names the columns it needs.
const technical = (page: PageInsight) => page.facts?.technical
const content = (page: PageInsight) => page.facts?.content
const column = <T extends z.ZodType>(type: T, read: (page: PageInsight) => z.infer<T>) => ({
  type,
  read,
})
const number = amount.nullable()
const text = z.string().nullable()
export const pageColumns = {
  status: column(PageInsight.shape.status, (p) => p.status),
  title: column(text, (p) => p.facts?.title ?? null),
  description: column(text, (p) => p.facts?.description ?? null),
  indexability: column(Indexability, (p) => indexability(p)),
  findings: column(amount, (p) => p.issues.length),
  errors: column(amount, (p) => severityCounts(p.issues).error),
  rules: column(PageInsight.shape.issues, (p) => p.issues),
  incoming: column(amount, (p) => p.incoming),
  outgoing: column(amount, (p) => p.outgoing),
  depth: column(number, (p) => p.graph?.depth ?? null),
  sources: column(number, (p) => p.graph?.sources ?? null),
  authority: column(z.number().nullable(), (p) => p.graph?.authority ?? null),
  discovery: column(Discovery, (p) => discovery(p)),
  urlDepth: column(amount, (p) => urlDepth(p.path)),
  headings: column(number, (p) => p.facts?.headings ?? null),
  noindex: column(z.boolean().nullable(), (p) => p.facts?.noindex ?? null),
  canonical: column(text, (p) => technical(p)?.canonical ?? null),
  canonicalPath: column(text, (p) => technical(p)?.canonicalPath ?? null),
  language: column(text, (p) => technical(p)?.lang ?? null),
  alternates: column(number, (p) => technical(p)?.alternates ?? null),
  titleChars: column(number, (p) => technical(p)?.titleChars ?? null),
  descriptionChars: column(number, (p) => technical(p)?.descriptionChars ?? null),
  words: column(number, (p) => content(p)?.words ?? null),
  images: column(number, (p) => technical(p)?.images ?? null),
  missingAlt: column(number, (p) => p.facts?.missingAlt ?? null),
  scripts: column(number, (p) => technical(p)?.scripts ?? null),
  stylesheets: column(number, (p) => technical(p)?.stylesheets ?? null),
  schema: column(z.array(z.string()).nullable(), (p) => p.facts?.structured?.types ?? null),
}
type PageColumns = typeof pageColumns
export const PageField = z.enum(
  Object.keys(pageColumns) as [keyof PageColumns, ...(keyof PageColumns)[]],
)
export type PageField = z.infer<typeof PageField>
// These need the link network of the run.
export const graphFields: readonly PageField[] = ['depth', 'sources', 'authority', 'discovery']
export const PageListQuery = z.strictObject({
  ...listed,
  criterion: AuditCriterion.optional(),
  kind: UrlKind.optional(),
  folder: AuditFolder.optional(),
  markup: StructureFilter.optional(),
  schema: StructuredType.optional(),
  search: SearchTerm.optional(),
  sort: UrlOrder.optional(),
  direction: z.enum(['asc', 'desc']).optional(),
  fields: z.array(PageField).min(1).optional(),
})
export type PageListQuery = z.input<typeof PageListQuery>
export const columnTypes = Object.fromEntries(
  Object.entries(pageColumns).map(([key, { type }]) => [key, type.optional()]),
) as { [K in keyof PageColumns]: z.ZodOptional<PageColumns[K]['type']> }
export const PageList = listOf(Address.extend({ host: PageHost, ...columnTypes })).extend(about)
export type PageList = z.infer<typeof PageList>
export const pageValues = (page: PageInsight, fields: readonly PageField[]) =>
  Object.fromEntries(fields.map((field) => [field, pageColumns[field].read(page)])) as {
    [K in PageField]?: z.infer<PageColumns[K]['type']>
  }
export const TreeQuery = z.strictObject({ ...target, folder: TreeFolder.optional() })
export const AuditTreeView = TreeWindow.extend(about)

// Links
export const LinkListQuery = z
  .strictObject({
    ...listed,
    ...page,
    direction: z.enum(['in', 'out']).optional(),
    placement: Placement.optional(),
    rel: LinkFilter.optional(),
    search: SearchTerm.optional(),
  })
  .refine((v) => (!v.pageId && !v.url && !v.direction) || onePage(v))
export type LinkListQuery = z.input<typeof LinkListQuery>
export const LinkList = listOf(LinkInsight).extend({
  ...about,
  occurrences: amount,
  page: Address.nullable(),
})
export type LinkList = z.infer<typeof LinkList>
export const LinkSummaryQuery = z.strictObject(target)
const Rated = Address.extend({ authority: z.number(), sources: amount })
export const LinkSummary = z.strictObject({
  ...about,
  // Every occurrence. Kept with the figures of the run.
  totals: RunStats.shape.linkTotals.unwrap().nullable(),
  // By kind, only while the single links are kept.
  kinds: LinkWindow.shape.distribution.unwrap().nullable(),
  pages: z
    .strictObject({
      withoutSources: amount,
      oneSource: amount,
      withoutContentLinks: amount,
      orphans: amount.nullable(),
    })
    .nullable(),
  structure: RunStats.shape.structure,
  strongest: z.array(Rated).max(10),
  weakest: z.array(Rated).max(10),
})
export type LinkSummary = z.infer<typeof LinkSummary>
export const AnchorQuery = z
  .strictObject({ ...listed, ...page, search: SearchTerm.optional() })
  .refine((v) => (!v.pageId && !v.url) || onePage(v))
export type AnchorQuery = z.input<typeof AnchorQuery>
export const AnchorRow = z.strictObject({
  text: z.string().min(1),
  occurrences: z.int().positive(),
  sources: z.int().positive(),
  targets: z.int().positive(),
  examples: z.array(Address).max(3),
})
export const AnchorList = listOf(AnchorRow).extend({ ...about, page: Address.nullable() })
export const RepeatedLinks = z.strictObject({ ...about, links: z.array(RunRepeatedLink) })
// Clicks and impressions of the last 30 days beside pages of a run. They belong to another
// area, so an answer says when they are missing instead of leaving the pages out.
export const TrafficBasis = z.union([
  z.strictObject({
    readAt: z.int().positive(),
    period: Window,
    compare: Window.nullable(),
    limited: z.boolean(),
  }),
  z.strictObject({ missing: MissingReason }),
])
export type TrafficBasis = z.infer<typeof TrafficBasis>
const traffic = { clicks: amount.nullable(), impressions: amount.nullable() }
export const DepthQuery = z.strictObject({
  ...listed,
  bucket: DepthBucket.optional(),
  filter: ReachFilter.optional(),
  folder: AuditFolder.optional(),
  // From this click depth on. Pages no link leads to count as deeper than all others.
  minDepth: z.int().min(0).max(1000).optional(),
  minImpressions: z.int().min(1).max(1_000_000).optional(),
  sort: z.enum(['depth', 'impressions']).optional(),
})
export type DepthQuery = z.input<typeof DepthQuery>
export const DepthList = listOf(
  Address.extend({
    host: PageHost,
    depth: amount.nullable(),
    sources: amount,
    destinations: amount,
    contentSources: amount.nullable(),
    authority: z.number().nullable(),
    ...traffic,
  }),
).extend({
  ...about,
  traffic: TrafficBasis,
  // Null when the link network of the run was too large to analyze.
  distribution: z
    .strictObject({
      checked: amount,
      buckets: z.record(DepthBucket, amount),
      median: amount,
      p90: amount,
      max: amount,
      withoutSources: amount,
      orphans: amount.nullable(),
      // Per top folder, the largest first. "/" holds pages outside a folder, null the rest.
      areas: z
        .array(
          StructureArea.pick({
            folder: true,
            pages: true,
            buckets: true,
            median: true,
            clicks: true,
          }),
        )
        .max(structureAreaLimit),
    })
    .nullable(),
})
export type DepthList = z.infer<typeof DepthList>

// The crawl itself: every request, the course over time and a crawl still running.
const logPage = CrawlLogQuery.options[0].shape
export const AnswerClass = z.enum(['1xx', '2xx', '3xx', '4xx', '5xx'])
export const LogQuery = z.strictObject({
  ...target,
  order: logPage.order,
  cursor: logPage.cursor,
  status: AnswerClass.optional(),
})
export const AuditLog = CrawlLogPage.extend(about)
export const TimelineQuery = z.strictObject(target)
export const AuditTimeline = CrawlTimeline.extend(about)
export const AuditProgress = z.strictObject({
  operationId: OperationId,
  // Null for a run that is not crawling now.
  progress: CrawlLive.nullable(),
})

// Links to other websites, broken ones first. One named address lists all pages with it.
export const ExternalLinksQuery = z.strictObject({
  ...listed,
  url: z.string().trim().min(10).max(2048).optional(),
  // Includes subdomains.
  domain: z.string().trim().toLowerCase().min(1).max(253).optional(),
  state: ExternalState.optional(),
  status: z.int().min(100).max(599).optional(),
  search: SearchTerm.optional(),
})
export type ExternalLinksQuery = z.input<typeof ExternalLinksQuery>
const ExternalLink = z.strictObject({
  url: z.string(),
  state: ExternalState,
  status: amount.nullable(),
  // Number of checked pages that link to it.
  pages: amount,
})
export const ExternalLinkList = z.discriminatedUnion('kind', [
  listOf(ExternalLink.extend({ examples: z.array(Address).max(3) })).extend({
    ...about,
    kind: z.literal('addresses'),
    // Over the whole run, whatever the filter shows.
    domains: amount,
    states: z.record(ExternalState, amount),
  }),
  listOf(Address).extend({ ...about, kind: z.literal('pages'), link: ExternalLink }),
  // Runs from before this list was stored.
  z.strictObject({ ...about, kind: z.literal('missing'), missing: MissingReason }),
])
export type ExternalLinkList = z.infer<typeof ExternalLinkList>

// Structured data and performance
export const StructuredQuery = z.strictObject({
  ...listed,
  type: StructuredType.optional(),
  state: StructureFilter.optional(),
})
export type StructuredQuery = z.input<typeof StructuredQuery>
export const StructuredList = listOf(Address.extend({ structured: StructuredFacts.nullable() })).extend({
  ...about,
  coverage: RunStats.shape.markup.nullable(),
  types: RunStats.shape.structuredTypes.unwrap().nullable(),
})
export type StructuredList = z.infer<typeof StructuredList>
const device = z.enum(['mobile', 'desktop']).optional()
export const PerformanceQuery = z.strictObject({ ...target, device })
export const PerformanceView = z.strictObject({ ...about, performance: PerformanceSummary })
export const PerformancePagesQuery = z.strictObject({
  ...listed,
  device,
  // Only pages with a lab measurement.
  lab: z.boolean().optional(),
  sort: PerformanceSort.optional(),
})
export type PerformancePagesQuery = z.input<typeof PerformancePagesQuery>
export const PerformancePages = listOf(PerformanceRow).extend(about)
export const DevicesQuery = z.strictObject(listed)
export const DeviceList = listOf(Address.extend({ device: DeviceFacts })).extend({
  ...about,
  summary: DeviceSummary.nullable(),
  rules: z.array(DeviceRuleDelta),
})

// Comparison of two runs. Without `before` the newest comparable earlier run.
// The list of pages beside their clicks in Google Search.
const seen = { ...traffic, clicksBefore: amount.nullable() }
export const trafficFields = ['clicks', 'clicksBefore', 'impressions'] as const
export const SeenPagesQuery = PageListQuery.extend({
  clicks: z.boolean().default(false),
  // Only pages with at least this many clicks, the most first unless `sort` says otherwise.
  minClicks: z.int().min(1).max(1_000_000_000).optional(),
})
export type SeenPagesQuery = z.input<typeof SeenPagesQuery>
export const SeenPageList = PageList.extend({
  items: z.array(PageList.shape.items.element.extend(z.object(seen).partial().shape)),
  traffic: TrafficBasis.nullable(),
})
export type SeenPageList = z.infer<typeof SeenPageList>

const pair = { before: AuditRef.optional(), after: AuditRef.default('latest') }
export const CompareQuery = z.strictObject(pair)
const compared = { before: RunRef, after: RunRef }
const change = {
  before: z.number().nullable(),
  after: z.number().nullable(),
  difference: z.number().nullable(),
}
export const commonMetrics = [
  ...(['health', 'errors', 'warnings', 'notices'] as const),
  ...(['pages_with_errors', 'pages_with_findings'] as const),
] satisfies TrendMetric[]
export const ComparedMetrics = z.strictObject({
  metrics: z.array(z.strictObject({ metric: TrendMetric, ...change })),
  // The same figures over the pages both runs checked. Null when a run lost its details.
  common: z
    .strictObject({
      pages: amount,
      metrics: z.array(z.strictObject({ metric: z.enum(commonMetrics), ...change })),
    })
    .nullable(),
})
export const RunComparison = z.strictObject({
  ...compared,
  ...ComparedMetrics.shape,
  // Rules only one of the two rule sets checked. They never count as a change.
  notCompared: z.array(Rule),
})
export type RunComparison = z.infer<typeof RunComparison>
export const ComparePagesQuery = z
  .strictObject({ ...pair, ...ListRange, rule: Rule.optional(), state: ChangeState.optional() })
  .refine((v) => !!v.rule === !!v.state)
export type ComparePagesQuery = z.input<typeof ComparePagesQuery>
export const PageComparison = listOf(
  z.strictObject({ rule: Rule, new: amount, fixed: amount, unchanged: amount }),
).extend({ ...compared, kind: z.literal('rules') })
export const RulePageComparison = listOf(Address.extend({ host: PageHost })).extend({
  ...compared,
  kind: z.literal('pages'),
  rule: Rule,
  state: ChangeState,
})
export const ComparedPages = z.discriminatedUnion('kind', [PageComparison, RulePageComparison])
export type ComparedPages = z.infer<typeof ComparedPages>
// Every page with new or fixed findings, over the rules both runs checked.
export const ChangedPagesQuery = z.strictObject({
  ...pair,
  ...ListRange,
  state: z.enum(['new', 'fixed']).optional(),
  // Counts only findings of this severity or rule.
  severity: RuleLevel.optional(),
  rule: Rule.optional(),
  lostClicks: z.boolean().optional(),
})
export type ChangedPagesQuery = z.input<typeof ChangedPagesQuery>
export const ChangedPageList = listOf(
  Address.extend({
    host: PageHost,
    new: z.array(Rule),
    fixed: z.array(Rule),
    ...traffic,
    clicksBefore: amount.nullable(),
  }),
).extend({ ...compared, traffic: TrafficBasis })
export type ChangedPageList = z.infer<typeof ChangedPageList>
export const CompareLinksQuery = z.strictObject({
  ...pair,
  ...ListRange,
  state: LinkChangeState.optional(),
  search: SearchTerm.optional(),
})
export type CompareLinksQuery = z.input<typeof CompareLinksQuery>
export const LinkComparison = listOf(LinkChangeWindow.shape.rows.element).extend({
  ...compared,
  counts: LinkChangeWindow.shape.counts,
})

// One page, every recorded value in sections of choice.
const absent = z.strictObject({ missing: MissingReason })
export const orMissing = <T extends z.ZodType>(value: T) => z.union([value, absent])
const peers = PageRelations.shape
const facts = TechnicalFacts.shape
const recorded = {
  summary: z.strictObject({
    status: PageInsight.shape.status,
    title: Observations.shape.title,
    indexability: Indexability,
    findings: z.strictObject({
      error: amount,
      warning: amount,
      notice: amount.describe('Informational findings.'),
    }),
    incoming: amount,
    outgoing: amount,
    depth: amount.nullable(),
    authority: z.number().nullable(),
    discovery: Discovery,
  }),
  findings: z.array(
    Finding.omit({ urlId: true, path: true, status: true, severity: true }).extend({
      title: z.string(),
      severity: RuleLevel,
      fix: z.string(),
      excepted: z.boolean(),
      since: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }).nullable(),
    }),
  ),
  indexing: orMissing(
    z.strictObject({
      indexability: Indexability,
      noindex: z.boolean(),
      nofollow: z.boolean().nullable(),
      canonicals: amount,
      canonical: TechnicalFacts.shape.canonical.nullable(),
      canonicalPath: CrawlPath.nullable(),
      canonicalState: peers.canonical,
      language: z.string().nullable(),
      alternates: amount.nullable(),
      invalidAlternates: amount.nullable(),
      defaultAlternate: z.boolean().nullable(),
      hreflang: peers.hreflang,
      alternateTargets: peers.alternates,
      sitemap: z.enum(['listed', 'unlisted']).nullable(),
      http: HttpFacts.nullable(),
    }),
  ),
  meta: orMissing(
    z.strictObject({
      title: Observations.shape.title,
      titles: amount,
      titleChars: amount.nullable(),
      description: Observations.shape.description,
      descriptions: amount,
      descriptionChars: amount.nullable(),
      h1: amount,
      viewport: z.boolean().nullable(),
      refresh: z.boolean(),
      encoding: z.boolean(),
    }),
  ),
  content: orMissing(
    z.strictObject({
      text: Observations.shape.content.unwrap().nullable(),
      sameTitle: peers.title,
      sameDescription: peers.description,
      sameH1: peers.h1,
      sameContent: peers.content,
    }),
  ),
  links_in: orMissing(listOf(LinkInsight)),
  links_out: orMissing(listOf(LinkInsight)),
  link_checks: orMissing(LinkFacts.extend({ body: LinkFacts.shape.body.nullable() })),
  external_links: orMissing(ExternalFacts),
  resources: orMissing(
    z.strictObject({
      counts: z.strictObject({
        clipped: facts.clipped,
        images: facts.images,
        emptyAlt: facts.emptyAlt,
        unsizedImages: facts.unsizedImages,
        lazyImages: facts.lazyImages,
        scripts: facts.scripts,
        stylesheets: facts.stylesheets,
        mixed: facts.mixed,
        forms: facts.forms,
      }),
      html: PerformanceRow.shape.resources,
      assets: peers.assets,
    }),
  ),
  redirects: orMissing(z.strictObject({ chains: peers.redirects })),
  structured_data: orMissing(StructuredFacts),
  technical: orMissing(TechnicalFacts),
  render: orMissing(RenderFacts),
  devices: orMissing(DeviceFacts),
  performance: orMissing(
    z.strictObject({ mobile: LabResult.nullable(), desktop: LabResult.nullable() }),
  ),
  route: orMissing(Route),
  history: z
    .array(
      z.strictObject({
        run: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }),
        // Values that differ from the current run. Null: that run did not reach the page.
        differs: z.array(z.string()).nullable(),
        status: PageInsight.shape.status,
        findings: amount.nullable(),
      }),
    )
    .max(3),
}
export const recordedSections = Object.keys(recorded) as [
  keyof typeof recorded,
  ...(keyof typeof recorded)[],
]
export const PageRecordSections = z.strictObject(recorded).partial()
export type PageRecordSections = z.infer<typeof PageRecordSections>
export type RecordedSection = keyof typeof recorded
