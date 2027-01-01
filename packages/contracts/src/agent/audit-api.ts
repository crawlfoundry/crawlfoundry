import { z } from 'zod'
import { CrawlSummary } from '../audit-crawl-log.ts'
import { AuditDevices } from '../audit-devices.ts'
import { FileFormat } from '../exports.ts'
import {
  AuditCriterion,
  AuditFolder,
  DepthBucket,
  LinkChangeState,
  LinkFilter,
  LinkInsight,
  PriorityKind,
  PriorityList,
  ReachFilter,
  StructureFilter,
  TreeFolder,
  TreeWindow,
} from '../audit-insights.ts'
import { LabPages, PerformanceRow, PerformanceSort, PerformanceSummary } from '../audit-performance.ts'
import { AuditAlertRule, AuditException, AuditProfile, ExceptionId } from '../audit-preferences.ts'
import { RuleCategory, RuleLevel } from '../audit-rules.ts'
import { AssetCoverage, FindingMove, RunRepeatedLink } from '../audit-stats.ts'
import { Operation, OperationState, RunRetention, SiteCrawl } from '../audit.ts'
import { DeviceFacts, Placement, StructuredFacts, StructuredType } from '../evidence.ts'
import { ExternalState } from '../external-links.ts'
import { CrawlDefaults, CrawlScope, includeLimit } from '../fetch.ts'
import { UrlKind, UrlOrder } from '../reader.ts'
import {
  AnswerClass,
  AuditOverview,
  AuditStatistics,
  columnTypes,
  PageHost,
  DepthList,
  ExternalLinkList,
  LinkComparison,
  LinkSummary,
  SeenPagesQuery,
  StatisticsSection,
  StructuredList,
  ComparedMetrics,
  TrendMetric,
} from './audit.ts'
import { Day, Id, Instant, SearchTerm } from './common.ts'
import { PurchasePreview } from './purchases.ts'

// What programs send and read about the Site Audit (docs/adr/0020-agent-access.md). Times
// are written out, long parts are asked for by name and every answer names its run.
export const sample = {
  audit: '0f7a5b1e-0000-4000-8000-0000000000a2',
  before: '0f7a5b1e-0000-4000-8000-0000000000a1',
  page: '0f7a5b1e-0000-4000-8000-0000000000b1',
  other: '0f7a5b1e-0000-4000-8000-0000000000b2',
  run: '0f7a5b1e-0000-4000-8000-0000000000c1',
  import: '0f7a5b1e-0000-4000-8000-0000000000c2',
  recheck: '0f7a5b1e-0000-4000-8000-0000000000c3',
  exception: '0f7a5b1e-0000-4000-8000-0000000000d1',
  profile: 'Wochenlauf',
} as const

// A key of this server, such as a rule. Never a sentence.
export const Key = z.string().regex(/^[a-z][a-z0-9_]*$/)
const total = z.int().nonnegative()
const number = total.nullable()
const text = z.string()
const score = z.int().min(0).max(100).nullable()
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const audit = z
  .string()
  .trim()
  .toLowerCase()
  .regex(new RegExp(`^(latest|[1-9]\\d{0,9}|${uuid})$`))
const runName = 'ID of an audit or its number in the app. The latest if left out.'
const of = { auditId: audit.optional().describe(runName) }
const rule = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/)
  .describe('Rule of a finding, such as http_error.')
const page = z.string().trim().min(1).max(2048).describe('Address, path or ID of a page.')
const language = z
  .enum(['de', 'en'])
  .optional()
  .describe('Language of the explanations, en if left out.')
const search = SearchTerm.optional()
const device = z.enum(['mobile', 'desktop']).optional().describe('mobile if left out.')
const severity = RuleLevel.optional()
const category = RuleCategory.optional()
const Page = z.strictObject({ id: Id, path: text })

export const Run = z.strictObject({
  id: Id,
  number,
  at: Instant,
  pages: total,
  pageLimit: total,
  // false: the crawl ended early, so counts are lower bounds.
  complete: z.boolean(),
  // full, reduced (without single links) or none (only the figures are left).
  details: RunRetention,
  assets: AssetCoverage.optional(),
})
const levels = { errors: total, warnings: total, notices: total }
export const RunRow = Run.extend({ score, ...levels })
export const Runs = z.strictObject({ items: z.array(RunRow) })
export const NoInput = z.strictObject({})
export const RunInput = z.strictObject(of)
export const PrioritiesInput = RunInput.extend({
  kind: PriorityKind.optional().describe('Only this finding, with its pages instead of examples.'),
})
export const Priorities = z.strictObject({
  run: Run,
  before: Run.nullable(),
  indexUnchecked: total.nullable(),
  items: PriorityList,
})

const Finding = z.strictObject({
  rule: Key,
  title: text,
  severity: RuleLevel,
  category: RuleCategory,
  pages: total,
  // Pages more or less than in the audit before. null: nothing to compare with.
  change: z.int().nullable(),
  move: FindingMove.nullable(),
  // First audit of the unbroken series that reported the rule.
  since: Instant.nullable(),
})
// Up to 3 of the pages, newly affected ones first, fewer where addresses are long. audit_findings,
// view rule, lists all. null: the audit no longer keeps its pages.
const paths = z.array(text).nullable()
export const SummaryInput = z.strictObject({
  ...of,
  before: audit
    .optional()
    .describe('Audit to compare with. The newest comparable one before if left out.'),
  language,
})
export const Summary = z.strictObject({
  run: Run,
  before: Run.nullable(),
  score: z.strictObject({
    value: score,
    level: AuditOverview.shape.health.shape.level,
    before: score,
  }),
  pages: AuditOverview.shape.pages,
  findings: z.strictObject(levels),
  exceptions: AuditOverview.shape.exceptions,
  categories: AuditOverview.shape.categories,
  // Why the score fell: rules with more pages than before, the largest rise first.
  worse: z.array(Finding.extend({ paths })).max(5),
  better: z.array(Finding).max(5),
  fixFirst: z.array(Finding.extend({ fix: text, paths })).max(5),
})
export const StatisticsInput = z.strictObject({
  ...of,
  sections: z
    .array(StatisticsSection)
    .min(1)
    .optional()
    .describe('Only these distributions. http, indexing, links, depth and severity if left out.'),
})
export const Statistics = z.strictObject({
  run: Run,
  checked: total,
  sections: AuditStatistics.shape.sections,
})
export const PerformanceInput = z.strictObject({ ...of, device })
export const Performance = z.strictObject({ run: Run, performance: PerformanceSummary })
export const TrendsInput = z.strictObject({
  metrics: z
    .array(TrendMetric)
    .min(1)
    .optional()
    .describe('health, pages, errors, warnings and notices if left out.'),
  days: z.int().min(1).max(3650).optional().describe('Audits of the last days. All if left out.'),
})
export const Trends = z.strictObject({
  metrics: z.array(TrendMetric),
  audits: total,
  points: z.array(
    z.strictObject({
      id: Id,
      number,
      at: Instant,
      complete: z.boolean().describe('Whether the crawl covered the whole site.'),
      values: z.partialRecord(TrendMetric, z.number().nullable()),
    }),
  ),
})
const runId = Id.describe('ID of the run from audit_start.')
export const ProgressInput = z.strictObject({ runId })
export const Progress = z.strictObject({
  runId: Id,
  state: OperationState,
  // Why it did not finish.
  reason: Operation.shape.reason,
  // The finished audit.
  auditId: Id.nullable(),
  pageLimit: number,
  checked: number,
  queued: number,
  errors: number,
  failed: number,
  pagesPerMinute: z.number().nullable(),
  startedAt: Instant.nullable(),
  lastPageAt: Instant.nullable(),
})
export const LogInput = z.strictObject({
  ...of,
  status: AnswerClass.optional().describe('Only answers of this class.'),
  order: z.enum(['asc', 'desc']).optional().describe('asc from the first request, the usual order.'),
})
export const Log = z.strictObject({
  run: Run,
  // Requests with a recorded time. Older audits have none.
  logged: total,
  items: z.array(
    Page.extend({
      status: total,
      at: Instant.nullable(),
      ms: number,
      bytes: number,
      depth: number,
      tries: number,
      redirects: number,
      rendered: z.boolean().nullable(),
    }),
  ),
})
export const Timeline = z.strictObject({
  run: Run,
  startedAt: Instant.nullable(),
  endedAt: Instant.nullable(),
  // Why the crawl ended before all pages, or null.
  stop: CrawlSummary.shape.stop,
  // Answer time in milliseconds.
  median: number,
  p90: number,
  minutesPerPoint: z.number(),
  points: z.array(
    z.strictObject({
      at: Instant,
      pages: total,
      median: number,
      p90: number,
      ok: total,
      redirected: total,
      clientErrors: total,
      serverErrors: total,
    }),
  ),
})

// Findings
export const FindingsInput = z.strictObject({
  ...of,
  severity,
  category,
  move: FindingMove.optional().describe('Against the audit before.'),
  excepted: z.boolean().optional().describe('Whether an exception covers all pages of the rule.'),
  sort: z.enum(['priority', 'pages', 'change', 'rule']).optional(),
  language,
})
export const Findings = z.strictObject({
  assetRequestLimit: total.optional(),
  run: Run.nullable(),
  before: Run.nullable(),
  items: z.array(Finding.extend({ excepted: number })),
})
export const RuleText = z.strictObject({
  rule: Key,
  title: text,
  severity: RuleLevel,
  category: RuleCategory,
  what: text,
  why: text,
  fix: text,
})
export const RulePagesInput = z.strictObject({
  ...of,
  rule,
  folder: TreeFolder.optional().describe('Only pages below, such as /blog/.'),
  language,
})
export const RulePages = z.strictObject({
  assetRequestLimit: total.optional(),
  run: Run,
  rule: RuleText,
  items: z.array(
    Page.extend({
      status: number,
      count: total.optional(),
      host: PageHost,
      // The page a wrong link stands on, the address it asks for and its place.
      from: text.nullable(),
      requested: text.nullable(),
      placement: Placement.nullable(),
      excerpt: text.nullable(),
      excepted: z.boolean(),
      // The other finding of the same fault: broken targets of the page or the pages that link to it.
      sameCause: z.strictObject({ rule: Key, total, pages: z.array(text) }).nullable(),
    }),
  ),
})
export const RulesInput = z.strictObject({ severity, category, language })
export const Rules = z.strictObject({ items: z.array(RuleText) })
export const OneRuleInput = z.strictObject({ rule, language })

// Pages
export const PagesInput = z.strictObject({
  ...of,
  criterion: AuditCriterion.optional(),
  kind: UrlKind.optional().describe('Pages with findings (issues), errors or none (clean).'),
  folder: AuditFolder.optional().describe('First folder, such as /blog/.'),
  search: search.describe('Part of the address.'),
  sort: UrlOrder.optional(),
  descending: z.boolean().optional(),
  minClicks: SeenPagesQuery.shape.minClicks.describe(
    'Only pages with this many clicks in Google Search in 30 days, the most first. fields with clicks shows them.',
  ),
})
// clicks, clicksBefore and impressions come from the Search Console of the website.
const clicked = { clicks: number, clicksBefore: number, impressions: number }
export const Pages = z.strictObject({
  run: Run.nullable(),
  items: z.array(Page.extend({ host: PageHost, ...columnTypes, ...z.object(clicked).partial().shape })),
})
export const TreeInput = z.strictObject({
  ...of,
  folder: TreeFolder.optional().describe('Folder to open, / if left out.'),
})
export const Tree = z.strictObject({ run: Run, ...TreeWindow.shape })
export const StructuredInput = z.strictObject({
  ...of,
  schema: StructuredType.optional().describe('Type, such as Product.'),
  state: StructureFilter.optional(),
})
export const Structured = z.strictObject({
  run: Run,
  coverage: StructuredList.shape.coverage,
  types: StructuredList.shape.types,
  items: z.array(Page.extend({ structured: StructuredFacts.nullable() })),
})
export const PagePerformanceInput = z.strictObject({
  ...of,
  device,
  measuredOnly: z.boolean().optional().describe('Only pages with a lab measurement.'),
  slowest: PerformanceSort.optional().describe('Value to sort by, the worst first.'),
})
const Lab = PerformanceRow.shape.lab.unwrap()
export const PagePerformance = z.strictObject({
  run: Run,
  items: z.array(
    Page.extend({
      status: total,
      // Milliseconds and bytes of the crawl.
      elapsed: number,
      htmlBytes: number,
      lab: z.strictObject({ ...Lab.shape, measuredAt: Instant.nullable() }).nullable(),
    }),
  ),
})
export const Devices = z.strictObject({
  run: Run,
  summary: AuditDevices.shape.summary,
  rules: AuditDevices.shape.rules,
  items: z.array(Page.extend({ desktop: DeviceFacts })),
})

// Links
export const LinksSummary = z.strictObject({
  run: Run.nullable(),
  totals: LinkSummary.shape.totals.nullable(),
  kinds: LinkSummary.shape.kinds.nullable(),
  pages: LinkSummary.shape.pages.nullable(),
  structure: LinkSummary.shape.structure.nullable(),
  strongest: z.array(Page.extend({ authority: z.number(), sources: total })),
  weakest: z.array(Page.extend({ authority: z.number(), sources: total })),
})
const linkFilter = {
  placement: Placement.optional(),
  rel: LinkFilter.optional().describe('Kind of link, such as broken, redirect or nofollow.'),
  search: search.describe('Part of the anchor text or address.'),
}
const direction = z.enum(['in', 'out']).optional().describe('Links to the page or from it.')
export const LinksInput = z.strictObject({
  ...of,
  url: page.optional().describe('Only links of this page: address, path or ID.'),
  direction,
  ...linkFilter,
})
export const PageLinksInput = z.strictObject({ ...of, pageId: Id, direction, ...linkFilter })
const Link = z.strictObject({
  from: text,
  to: text,
  anchor: text.nullable(),
  placement: Placement,
  count: total,
  status: LinkInsight.shape.status,
  nofollow: z.boolean(),
  // The address in the link when a redirect leads from it to the target.
  requested: text.nullable(),
})
export const Links = z.strictObject({
  run: Run,
  page: Page.nullable(),
  occurrences: total,
  items: z.array(Link),
})
export const AnchorsInput = z.strictObject({
  ...of,
  url: page.optional().describe('Only anchors that link to this page: address, path or ID.'),
  search,
})
export const Anchors = z.strictObject({
  run: Run,
  page: Page.nullable(),
  items: z.array(
    z.strictObject({
      anchor: text,
      links: total,
      sources: total,
      targets: total,
      examples: z.array(text),
    }),
  ),
})
export const Repeated = z.strictObject({ run: Run, links: z.array(RunRepeatedLink) })
const traffic = { clicks: number, impressions: number }
export const DepthInput = z.strictObject({
  ...of,
  bucket: DepthBucket.optional().describe('Clicks from the homepage.'),
  filter: ReachFilter.optional(),
  folder: AuditFolder.optional().describe('Top folder such as /shop/. / for pages outside a folder.'),
  minDepth: z
    .int()
    .min(0)
    .max(1000)
    .optional()
    .describe('Pages at least this many clicks away. Pages without any path count too.'),
  minImpressions: z
    .int()
    .min(1)
    .max(1_000_000)
    .optional()
    .describe('Seen in Google at least this often in 30 days. Needs the right to read Search Console.'),
  sortBy: z.enum(['depth', 'impressions']).optional(),
})
export const Depth = z.strictObject({
  run: Run,
  distribution: DepthList.shape.distribution,
  // null depth: no path of links leads from the homepage to the page.
  items: z.array(
    Page.extend({
      host: PageHost,
      depth: number,
      sources: total,
      contentSources: number,
      authority: z.number().nullable(),
      ...traffic,
    }),
  ),
})
export const ExternalInput = z.strictObject({
  ...of,
  target: z
    .url()
    .max(2048)
    .optional()
    .describe('One external address. The answer then lists the pages that link to it.'),
  domain: z.string().trim().toLowerCase().min(1).max(253).optional().describe('Includes subdomains.'),
  state: ExternalState.optional(),
  httpStatus: z.int().min(100).max(599).optional(),
  search,
})
export const External = z.strictObject({
  run: Run,
  domains: number,
  states: ExternalLinkList.options[0].shape.states.nullable(),
  items: z.array(
    z.strictObject({
      url: text,
      state: ExternalState,
      status: number,
      pages: total,
      // Up to three linking pages, or all of the asked page when target is given.
      from: z.array(text),
    }),
  ),
})

// Two audits
const pair = {
  before: audit.optional().describe('Earlier audit. The newest comparable one before if left out.'),
  after: audit.optional().describe('Later audit, latest if left out.'),
}
export const MetricsInput = z.strictObject(pair)
const compared = { before: Run, after: Run }
export const Metrics = z.strictObject({
  ...compared,
  // common: only the pages both audits checked, so a larger crawl never looks worse.
  ...ComparedMetrics.shape,
  notCompared: z.array(Key),
})
export const RuleChanges = z.strictObject({
  ...compared,
  items: z.array(z.strictObject({ rule: Key, new: total, fixed: total, unchanged: total })),
})
export const ChangedPagesInput = z.strictObject({
  ...pair,
  state: z.enum(['new', 'fixed']).optional().describe('Pages with new or with fixed findings.'),
  severity: severity.describe('Counts only findings of this severity.'),
  rule: rule.optional(),
  lostClicks: z
    .boolean()
    .optional()
    .describe('Only pages with fewer clicks than in the 30 days before.'),
})
export const ChangedPages = z.strictObject({
  ...compared,
  items: z.array(
    Page.extend({
      host: PageHost,
      new: z.array(Key),
      fixed: z.array(Key),
      clicksBefore: number,
      ...traffic,
    }),
  ),
})
export const ChangedLinksInput = z.strictObject({
  ...pair,
  change: LinkChangeState.optional(),
  search,
})
const linkState = LinkComparison.shape.items.element.shape
export const ChangedLinks = z.strictObject({
  ...compared,
  counts: LinkComparison.shape.counts,
  items: z.array(
    z.strictObject({
      from: text,
      to: text,
      placement: Placement,
      change: LinkChangeState,
      before: linkState.before,
      after: linkState.after,
    }),
  ),
})

// Crawl
const urls = z
  .array(z.string().trim().min(1).max(2048))
  .min(1)
  .max(500)
  .describe('Addresses or paths of the website without query parameters.')
const pageLimit = SiteCrawl.shape.pageLimit
const rendering = CrawlDefaults.shape.rendering.describe(
  'Whether pages run their scripts: auto (samples), all or off.',
)
const choice = {
  assets: SiteCrawl.shape.assets.describe('Check up to 500 local files. On by default.'),
  pageLimit: pageLimit.optional().describe('Saved setting of the website if left out.'),
  rendering: rendering.optional(),
  source: z
    .enum(['links', 'sitemap'])
    .optional()
    .describe(
      'Both start on the homepage. links prioritizes internal links, then sitemap pages. sitemap follows only sitemaps. Both read up to 500 child sitemaps depending on the page limit.',
    ),
  maxDepth: CrawlScope.shape.maxDepth,
  include: CrawlScope.shape.include.describe('Only these folders, such as /blog.'),
  exclude: CrawlScope.shape.exclude,
  subdomains: z.boolean().optional(),
}
export const PreviewInput = z.strictObject(choice)
export type CrawlOptions = z.output<typeof PreviewInput>
export const Preview = z.strictObject({
  pageLimit: total,
  rendering: CrawlDefaults.shape.rendering,
  labPages: total,
  ready: z.boolean(),
  // no_address: the website has no public address. crawler_offline: the operator of the
  // installation has to start the crawler. Null: ready.
  notReady: z.enum(['no_address', 'crawler_offline']).nullable(),
  free: z.boolean(),
  maximumCents: total,
  // here: audit_start. purchase: a crawl with a price, purchases_confirm with the previewId
  // below. app: this connection may not start or buy it, so a person does.
  startIn: z.enum(['here', 'purchase', 'app']),
  // The binding price. Null: free, not ready or without the right to buy.
  purchase: PurchasePreview.nullable(),
})
const requestId = Id.optional().describe(
  'Any UUID. The same one again answers with the first run instead of starting another.',
)
export const StartInput = z.strictObject({ ...choice, requestId })
export const RecheckPreviewInput = z.strictObject({
  ...of,
  rule: rule
    .optional()
    .describe('Recheck up to 500 pages. For URLs with query parameters, use a crawl with source links.'),
  urls: urls.optional(),
})
export type RecheckOptions = z.output<typeof RecheckPreviewInput>
export const RecheckInput = RecheckPreviewInput.extend({ requestId })
export const Started = z.strictObject({
  runId: Id,
  // Pages the run checks at most.
  pageLimit: total,
})
export const ImportInput = z.strictObject({
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(2048), html: z.string() }))
    .min(1)
    .max(25)
    .describe('HTML files with their path. / has to be one of them.'),
  part: z.boolean().optional().describe('true: the files are only a part of the website.'),
  requestId,
})
export const CancelInput = z.strictObject({ runId })
export const Cancelled = z.strictObject({ runId: Id, stopping: z.boolean() })

// Settings
const Crawl = {
  pageLimit,
  rendering: CrawlDefaults.shape.rendering,
  maxDepth: CrawlDefaults.shape.maxDepth.describe('Largest click depth, null for all.'),
  exclude: CrawlDefaults.shape.exclude.describe('Folders to leave out, such as /cart.'),
  labPages: LabPages.describe('Pages measured in the lab per audit.'),
}
export const Settings = z.strictObject({ revision: total, ...Crawl })
export const SettingsInput = z.strictObject({
  revision: total.optional().describe('Refuses the change when somebody saved in between.'),
  ...z.strictObject(Crawl).partial().shape,
})
const Name = AuditProfile.shape.name.describe('Name of the profile.')
const Setup = {
  pageLimit: AuditProfile.shape.pageLimit,
  maxDepth: Crawl.maxDepth,
  include: z
    .array(CrawlScope.shape.include.unwrap().element)
    .max(includeLimit)
    .describe('Only these folders, such as /blog. Empty for all.'),
  exclude: Crawl.exclude,
  sitemap: z.boolean().describe('Also reads the sitemaps.'),
  render: z.boolean().describe('Runs the scripts of every page.'),
}
export const Profile = z.strictObject({ id: text, name: text, ...Setup })
export const Profiles = z.strictObject({ items: z.array(Profile) })
export const ProfileInput = z.strictObject({ name: Name, ...z.strictObject(Setup).partial().shape })
export const ProfileChange = z.strictObject({
  profileId: Name,
  name: Name.optional(),
  ...z.strictObject(Setup).partial().shape,
})
export const ProfileOnly = z.strictObject({ profileId: Name })
export const ProfileRemoved = z.strictObject({ id: text })
const Alert = AuditAlertRule.shape
export const Alerts = z.strictObject({ ...Alert })
export const AlertsInput = z.strictObject({
  enabled: Alert.enabled.optional(),
  recipients: Alert.recipients.optional(),
  triggers: Alert.triggers.optional(),
  severity: Alert.severity.optional(),
  threshold: Alert.threshold.optional().describe('Smallest number of new findings.'),
})

// Exceptions
const exceptionId = ExceptionId
const { scope, reason } = AuditException.shape
export const Exception = z.strictObject({
  id: Id,
  rule: Key,
  scope,
  path: text.nullable(),
  reason: text,
  expiresAt: Instant.nullable(),
  active: z.boolean(),
  createdBy: text.nullable(),
  createdAt: Instant,
})
export const ExceptionsInput = z.strictObject({ rule: rule.optional(), active: z.boolean().optional() })
export const Exceptions = z.strictObject({ items: z.array(Exception) })
const until = Day.nullable().describe('Last day it counts, null for no end.')
export const ExceptionInput = z.strictObject({
  rule,
  scope: scope.describe('The whole website, a folder or one page.'),
  path: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .optional()
    .describe('Path of the page or folder. A folder ends with /.'),
  reason: reason.describe('Why the finding is accepted.'),
  until: until.optional(),
})
export const ExceptionChange = z.strictObject({
  exceptionId,
  reason: reason.optional(),
  until: until.optional(),
})
export const ExceptionOnly = z.strictObject({ exceptionId })

export const ExportInput = z.strictObject({
  auditId: audit.describe(runName),
  type: z
    .enum(['findings', 'pages', 'links', 'external_links'])
    .optional()
    .describe('findings if left out.'),
  format: FileFormat.optional().describe('markdown for findings only. csv if left out.'),
  rule: rule.optional(),
})

// Every website of the connection in one answer
export const WebsitesInput = z.strictObject({
  sort: z.enum(['score', 'date', 'domain']).optional().describe('The worst score first if left out.'),
})
export const Websites = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      domain: text,
      score,
      scoreBefore: score,
      auditId: Id.nullable(),
      at: Instant.nullable(),
      pages: number,
      errors: number,
      warnings: number,
    }),
  ),
})
