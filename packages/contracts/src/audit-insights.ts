import { z } from 'zod'
import { visibleText } from './whitespace.ts'
import { AuditId, OperationId, UrlId } from './access.ts'
import { AuditInput, AuditSummary, jobsPerPage, RunRetention } from './audit.ts'
import { CheckedPage, Observations, Occurrence, Placement, Rule, StructuredType } from './evidence.ts'
import { UrlQuery } from './reader.ts'
import { CrawlPath, PagePath } from './fetch.ts'

export const AuditCriterion = z.enum([
  'noindex',
  'no_canonical',
  'different_canonical',
  'canonical_problem',
  'missing_return',
  'same_title',
  'same_description',
  'same_h1',
  'no_title',
  'no_description',
  'no_h1',
  'missing_alt',
  'no_lang',
  'no_viewport',
  'no_sources',
  'no_targets',
  'no_markup',
  'bad_markup',
  'http_4xx',
  'http_5xx',
])
export const AuditFolder = PagePath.refine((path) => /^\/(?:[^/]+\/)?$/.test(path))
// One branch of the URL tree at any depth. Always ends with a slash. The root is "/".
export const TreeFolder = PagePath.refine((path) => /^\/(?:[^/]+\/)*$/.test(path))
export const LinkChangeState = z.enum(['added', 'removed', 'changed', 'uncertain'])
export const StructureFilter = z.enum(['all', 'with', 'attention', 'fields', 'without', 'unmeasured'])
export const LinkFilter = z.enum([
  'all',
  'broken',
  'redirect',
  'nofollow',
  'noindex',
  'canonical',
  'empty',
  'weak',
  'sponsored',
  'ugc',
])
export type LinkFilter = z.infer<typeof LinkFilter>
export const DepthBucket = z.enum(['zero', 'one', 'two', 'three', 'fourFive', 'sixPlus', 'unreachable'])
export type DepthBucket = z.infer<typeof DepthBucket>
// Never the entry page. orphans: sitemap pages without another linking page,
// noContent: no other page links from content, oneSource: exactly one other page.
// authorityHigh and authorityLow list every rated page, including the entry
// page, by descending or ascending authority, equal values by ordinal.
export const ReachFilter = z.enum(['orphans', 'noContent', 'oneSource', 'authorityHigh', 'authorityLow'])
export type ReachFilter = z.infer<typeof ReachFilter>
// What the audit looks for across pages and runs, beside the single rules.
export const PriorityKind = z.enum(['index', 'duplicate', 'menu', 'loading', 'island'])
export type PriorityKind = z.infer<typeof PriorityKind>
export const AuditSearchTerm = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => {
    // Joiners and the tags inside regional flags belong to the visible text.
    const plain = v.replace(/\u{1f3f4}[\u{e0061}-\u{e007a}]+\u{e007f}/gu, '🏴')
    return v.isWellFormed() && visibleText(v) && !/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u.test(plain)
  })
const listing = { term: AuditSearchTerm.optional(), page: UrlQuery.shape.page }
const conditions = {
  criterion: AuditCriterion.optional(),
  structure: StructureFilter.optional(),
  // Pages whose structured data carries this vocabulary type.
  markupType: StructuredType.optional(),
  kind: UrlQuery.shape.kind,
}
export const UrlSelection = z
  .array(UrlId)
  .min(1)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length)
export const PageTitles = z
  .array(z.strictObject({ urlId: UrlId, title: Observations.shape.title }))
  .max(20)
export const RunSelection = z
  .array(AuditId)
  .min(1)
  .max(jobsPerPage)
  .refine((ids) => new Set(ids).size === ids.length)
export const AuditInsightQuery = z.discriminatedUnion('part', [
  z.strictObject({
    part: z.literal('titles'),
    ids: z
      .string()
      .min(36)
      .max(20 * 37 - 1)
      .refine((value) => UrlSelection.safeParse(value.split(',')).success),
  }),
  z.strictObject({
    part: z.literal('runs'),
    ids: z
      .string()
      .min(36)
      .max(jobsPerPage * 37 - 1)
      .refine((value) => RunSelection.safeParse(value.split(',')).success),
  }),
  z.strictObject({ part: z.literal('overview') }),
  // With a kind only that finding, with all its pages instead of a few examples.
  z.strictObject({ part: z.literal('priorities'), kind: PriorityKind.optional() }),
  z.strictObject({ part: z.literal('structure') }),
  z.strictObject({ part: z.literal('selection'), before: AuditId }),
  z.strictObject({
    part: z.literal('depth'),
    bucket: DepthBucket.optional(),
    filter: ReachFilter.optional(),
    folder: AuditFolder.optional(),
    page: UrlQuery.shape.page,
  }),
  z.strictObject({
    part: z.literal('inventory'),
    ...UrlQuery.shape,
    ...listing,
    ...conditions,
    folder: AuditFolder.optional(),
    graph: z.literal('yes').optional(),
  }),
  z.strictObject({ part: z.literal('directories'), ...conditions, ...listing }),
  z.strictObject({ part: z.literal('tree'), folder: TreeFolder.optional() }),
  z.strictObject({
    part: z.literal('linkChanges'),
    before: AuditId,
    state: LinkChangeState.optional(),
    ...listing,
  }),
  z.strictObject({ part: z.literal('page'), focus: UrlId }),
  z
    .strictObject({
      part: z.literal('links'),
      ...listing,
      focus: UrlId.optional(),
      side: z.enum(['in', 'out']).optional(),
      area: Placement.optional(),
      rel: LinkFilter.optional(),
    })
    .refine((v) => Boolean(v.focus) === Boolean(v.side)),
])
export type AuditInsightQuery = z.infer<typeof AuditInsightQuery>

const amount = z.int().nonnegative()
const target = AuditInput.extend({ expiresAt: z.int().positive() })
export const AuditTotals = z.strictObject({
  checked: amount,
  errors: amount,
  affected: amount,
  links: amount,
  broken: amount,
  measured: amount,
  withMarkup: amount,
  attention: amount,
  fieldNotices: amount.optional(),
  fieldCoverage: amount.optional(),
  fieldLimited: amount.optional(),
  // Final status of each checked page once, without redirect hops. Pages
  // without a measured status, such as an export, count as unknown. Absent
  // from a server before audit_http_overview.sql.
  http: z
    .strictObject({
      ok: amount,
      redirect: amount,
      clientError: amount,
      serverError: amount,
      unknown: amount,
    })
    .optional(),
  rules: z.partialRecord(Rule, z.int().positive()),
})
// Optional fields stay absent from an older server. contentSources counts other
// pages with at least one content link here. fromSitemap repeats the observation.
// authority ranks indexable 2xx HTML pages by their internal links within this
// run only, from 0 to 100 with one decimal. A partial run is a sample. Null for
// other pages or when the run allows no relative distribution.
const Authority = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-6)
const Connectivity = z.strictObject({
  depth: amount.nullable(),
  sources: amount,
  destinations: amount,
  contentSources: amount.optional(),
  authority: Authority.nullable().optional(),
  fromSitemap: z.literal(true).optional(),
})
export const DuplicateRule = Rule.extract([
  'title_duplicate',
  'description_duplicate',
  'heading_duplicate',
  'content_duplicate',
])
export const PageInsight = CheckedPage.omit({ findings: true }).extend({
  issues: z.array(Rule).max(Rule.options.length),
  facts: Observations.nullable(),
  graph: Connectivity.nullable(),
  // On a prior page, the duplicate changes proved against the selected run.
  comparedDuplicates: z.array(DuplicateRule).max(4).optional(),
})
export type PageInsight = z.infer<typeof PageInsight>
const endpoint = z.strictObject({ path: CrawlPath, urlId: UrlId })
const priorityPage = endpoint.extend({
  host: CheckedPage.shape.host,
  clicks: amount.nullable(),
  impressions: amount.nullable(),
  // The page in the previous and in this run. Clicks from the homepage for a lost menu,
  // where null means no path, and milliseconds for loading.
  before: amount.optional(),
  after: amount.nullable().optional(),
})
export const priorityPageLimit = 1000
const priority = z.strictObject({
  level: z.enum(['error', 'warning']),
  affected: z.int().positive(),
  // Google clicks of all affected pages. Null when none of them has a known value.
  clicks: amount.nullable(),
  // Clicks per affected page, the most first.
  spread: z.array(amount).max(40),
  // A few examples. Asked for one kind, up to priorityPageLimit pages.
  pages: z.array(priorityPage).min(1).max(priorityPageLimit),
})
// One leading example per question and the rules that weigh most, ranked: errors before
// warnings, then clicks of all affected pages, then their number. The first page of an
// island is its suggested entry.
export const AuditPriority = z.discriminatedUnion('kind', [
  priority.extend({
    kind: z.literal('index'),
    reason: z.enum(['gone', 'noindex', 'canonical']),
    clicksBefore: amount.nullable(),
  }),
  priority.extend({ kind: z.literal('duplicate') }),
  priority.extend({ kind: z.literal('menu'), source: priorityPage }),
  priority.extend({
    kind: z.literal('loading'),
    template: z.string().max(200),
    device: z.enum(['mobile', 'desktop']),
    metric: z.enum(['ttfb', 'lcp']),
    sample: z.int().positive(),
    beforeMs: amount,
    afterMs: amount,
    // Before and after of single pages of the sample in milliseconds.
    times: z.array(z.tuple([amount, amount])).max(60),
  }),
  // reached: pages with a path from the homepage.
  priority.extend({ kind: z.literal('island'), reached: amount }),
  priority.extend({
    kind: z.literal('rule'),
    rule: Rule,
    // The top folders with most of the affected pages. "/" holds pages outside a folder.
    areas: z.array(z.strictObject({ folder: AuditFolder, pages: z.int().positive() })).max(5),
  }),
])
export type AuditPriority = z.infer<typeof AuditPriority>
export const priorityLimit = 6
export const PriorityList = z.array(AuditPriority).max(priorityLimit)
// Pages per top folder and click depth. "/" holds pages outside a folder, null all folders
// beyond the largest. Weak pages have many Google clicks and at most two linking pages.
const depths = z.record(DepthBucket, amount)
const weakPage = endpoint.extend({
  host: CheckedPage.shape.host,
  clicks: amount,
  sources: amount,
  depth: amount.nullable(),
})
export const StructureArea = z.strictObject({
  folder: AuditFolder.nullable(),
  pages: z.int().positive(),
  buckets: depths,
  // Clicks from the homepage to the middle page. Null when no page has a path.
  median: amount.nullable(),
  // The same folder in the comparable run before. Null without such a run.
  before: z.strictObject({ pages: amount, buckets: depths, median: amount.nullable() }).nullable(),
  clicks: amount.nullable(),
  weak: depths,
  weakest: z.array(weakPage).max(4),
  folders: z
    .array(z.strictObject({ folder: TreeFolder, pages: z.int().positive(), clicks: amount.nullable() }))
    .max(4),
})
export type StructureArea = z.infer<typeof StructureArea>
export const structureAreaLimit = 12
export const StructureWindow = z.strictObject({
  checked: amount,
  // Whether Google clicks are known.
  search: z.boolean(),
  before: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }).nullable(),
  // Null when the link network was too large to analyze.
  areas: z.array(StructureArea).max(structureAreaLimit).nullable(),
})
export type StructureWindow = z.infer<typeof StructureWindow>
const DepthWindow = z.strictObject({
  checked: amount.max(10000),
  noSources: amount,
  // Only for a complete run without crawl limits that evaluated a sitemap.
  // Null means the run cannot distinguish an orphan from an unvisited link.
  orphanCandidates: amount.nullable().optional(),
  // Pages with an authority value, 0 when the run allows none.
  authorityPages: amount.max(10000).optional(),
  buckets: z.record(DepthBucket, amount),
  median: amount,
  p90: amount,
  max: amount,
  total: amount,
  rows: z.array(endpoint.extend(Connectivity.shape)).max(20),
})
const linkDetails = Occurrence.extend({ status: CheckedPage.shape.status, count: z.int().positive() })
export const LinkChangeWindow = z.strictObject({
  total: amount,
  counts: z.strictObject({ added: amount, removed: amount, changed: amount, uncertain: amount }),
  rows: z
    .array(
      z.strictObject({
        source: endpoint,
        target: endpoint,
        placement: Placement,
        state: LinkChangeState,
        before: linkDetails.nullable(),
        after: linkDetails.nullable(),
      }),
    )
    .max(20),
})
export const InventoryStats = z.strictObject({
  checked: amount,
  affected: amount,
  httpErrors: amount.nullable(),
  analyzed: amount,
  noindex: amount,
  noCanonical: amount,
  differentCanonical: amount,
  noTitle: amount,
  noDescription: amount,
  noHeading: amount,
  noLanguage: amount,
  noViewport: amount,
  technical: amount,
  images: amount,
  missingAlt: amount,
  lazyImages: amount,
  unsizedImages: amount,
  content: amount,
  words: amount,
  paragraphs: amount,
  markup: amount,
  withMarkup: amount,
  badMarkup: amount,
})
export type InventoryStats = z.infer<typeof InventoryStats>
export const DirectoryWindow = z.strictObject({
  total: amount,
  stats: InventoryStats,
  rows: z.array(z.strictObject({ folder: AuditFolder, stats: InventoryStats })).max(20),
})
// Pages below one folder, grouped by the next path segment. folder null holds
// the pages directly inside it. errors is null for a static export without HTTP.
// At most 200 branches with the most pages, more marks the remainder.
const treeCounts = { pages: amount, affected: amount, issues: amount, errors: amount.nullable() }
export const TreeWindow = z.strictObject({
  folder: TreeFolder,
  ...treeCounts,
  rows: z.array(z.strictObject({ folder: TreeFolder.nullable(), ...treeCounts })).max(200),
  more: z.boolean(),
})
export type TreeWindow = z.infer<typeof TreeWindow>
export const Route = z.array(endpoint).max(24)
const linkEndpoint = endpoint.extend({ host: CheckedPage.shape.host })
export const LinkInsight = Occurrence.extend({
  targetNoindex: z.boolean().nullable().optional(),
  canonical: z.enum(['internal', 'external']).nullable().optional(),
  canonicalPath: CrawlPath.nullable().optional(),
  sourcePages: amount.nullable().optional(),
  weak: z.boolean().optional(),
  source: linkEndpoint,
  target: linkEndpoint,
  status: CheckedPage.shape.status,
  placement: Placement,
  count: z.int().positive(),
})
export type LinkInsight = z.infer<typeof LinkInsight>
const occurring = z.int().positive()
// Labels of the complete filtered selection, independent of the page. Only
// stored visible text counts. empty is null for a run without parser
// confirmation. unlabelled covers hidden, redacted and unconfirmed labels.
const AnchorSummary = z.strictObject({
  top: z
    .array(
      z.strictObject({
        text: Occurrence.shape.anchor.unwrap(),
        occurrences: occurring,
        sources: occurring,
        targets: occurring,
      }),
    )
    .max(10)
    .refine((rows) => new Set(rows.map((row) => row.text)).size === rows.length),
  distinct: amount,
  empty: amount.nullable(),
  unlabelled: amount,
})
export const LinkWindow = z.strictObject({
  total: amount,
  occurrences: amount,
  broken: amount,
  nofollow: amount,
  redirects: amount,
  distribution: z
    .strictObject({
      all: amount,
      broken: amount.nullable(),
      redirect: amount.nullable(),
      nofollow: amount,
      noindex: amount.nullable(),
      canonical: amount.nullable(),
      empty: amount.nullable(),
      weak: amount,
    })
    .optional(),
  // Absent from a server before link_anchors.sql.
  anchors: AnchorSummary.optional(),
  focus: endpoint.nullable(),
  rows: z.array(LinkInsight).max(20),
})
export const RunSnapshot = AuditSummary.pick({
  auditId: true,
  source: true,
  publicHttps: true,
  renderFallback: true,
  crawlLimits: true,
  checkedAt: true,
  pagesChecked: true,
  pageLimit: true,
  findingCount: true,
  warningCount: true,
  coverage: true,
  interrupted: true,
  extent: true,
  // The run history reads the same capture projection as a single run
  // (captureInfo), so rendering and the desktop comparison come along.
  render: true,
  device: true,
}).extend({ operationId: OperationId, available: z.boolean(), retention: RunRetention.optional() })
export type RunSnapshot = z.infer<typeof RunSnapshot>
export const AuditInsights = z.discriminatedUnion('part', [
  target.extend({ part: z.literal('priorities'), before: AuditId.nullable(), items: PriorityList }),
  target.extend({ part: z.literal('structure'), ...StructureWindow.shape }),
  target.extend({ part: z.literal('titles'), rows: PageTitles }),
  target.extend({ part: z.literal('runs'), runs: z.array(RunSnapshot).max(jobsPerPage) }),
  target.extend({ part: z.literal('depth'), distribution: DepthWindow.nullable() }),
  target.extend({
    part: z.literal('selection'),
    before: AuditSummary,
    after: AuditSummary,
    common: amount,
    earlierOnly: z.array(endpoint).max(25),
    laterOnly: z.array(endpoint).max(25),
  }),
  target.extend({
    part: z.literal('overview'),
    totals: AuditTotals,
    prior: z.array(AuditSummary).max(3),
  }),
  target.extend({
    part: z.literal('inventory'),
    total: amount,
    // During a rolling upgrade the previous server has no extra aggregates.
    // Unknown totals must never be shown as zero.
    stats: InventoryStats.nullable().default(null),
    rows: z.array(PageInsight).max(20),
  }),
  target.extend({ part: z.literal('directories'), ...DirectoryWindow.shape }),
  target.extend({ part: z.literal('tree'), ...TreeWindow.shape }),
  target.extend({
    part: z.literal('linkChanges'),
    before: AuditSummary,
    after: AuditSummary,
    ...LinkChangeWindow.shape,
  }),
  target.extend({
    part: z.literal('page'),
    page: PageInsight,
    route: Route.nullable().default(null),
    prior: z
      .array(z.strictObject({ run: AuditSummary, page: PageInsight.nullable() }))
      .max(3)
      .default([]),
  }),
  target.extend({ part: z.literal('links'), ...LinkWindow.shape }),
])
export type AuditInsights = z.infer<typeof AuditInsights>
