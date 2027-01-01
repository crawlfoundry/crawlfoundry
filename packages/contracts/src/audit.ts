import { z } from 'zod'
import { Provider, SourceFailure } from './sources.ts'
import { LabPages } from './audit-performance.ts'
import { StoredAppearance } from './account.ts'
import { DecimalAmount } from './order-money.ts'
import { Directory } from './organization.ts'
import { TrafficReport, GoogleReport, SavedPeriods } from './monitoring.ts'
import {
  auditPageLimit,
  CrawlDefaults,
  ownedPageLimit,
  unverifiedPageLimit,
  defaultPageLimit,
  pageLimitChoices,
  CrawlScope,
  depthLimit,
  includeLimit,
  excludeLimit,
  PagePath,
  PublicCadence,
  PublicHttpsOrigin,
  verificationPath,
} from './fetch.ts'
import {
  AuditId,
  OperationId,
  WorkspaceId,
  Identity,
  Revision,
  Site,
  PackageId,
  OrganizationId,
} from './access.ts'

export const AuditInput = z.strictObject({ workspaceId: WorkspaceId, auditId: AuditId })
export type AuditInput = z.infer<typeof AuditInput>
export { auditPageLimit, ownedPageLimit, unverifiedPageLimit, defaultPageLimit, pageLimitChoices }
// A fully rendered audit renders every page through the renderer, which may take the
// full renderer time limit plus script requests per page. Site crawls render within
// their own budget instead (rendering, see RenderMode) and are not bound by this.
export const renderPageLimit = 50
// Five minutes plus three seconds per page: enough for slow hosts, retries and a
// robots.txt crawl delay of up to about three seconds (5,000 pages: 4 h 15 min).
// The owner window of a confirmed run covers this budget. Mirrored in
// jobs.run_budget() (crawl_leniency.sql).
export function auditRunBudget(input: { pageLimit: number; render?: true | undefined }) {
  return input.render ? 30_000 + 30_000 * input.pageLimit : 300_000 + 3_000 * input.pageLimit
}
const PageLimit = z.int().min(1).max(auditPageLimit)
const OwnedPageLimit = z.int().min(1).max(ownedPageLimit)
export const StartInput = z.strictObject({
  mode: z.enum(['sample', 'http', 'export']),
  packageId: PackageId.optional(),
  pageLimit: z.int().min(1).max(unverifiedPageLimit),
})
export type StartInput = z.infer<typeof StartInput>
// Omitted fields retain the original start contract. An explicit null accepts
// only a free crawl. A quoted start confirms the version, total and sample together.
const crawlConfirmation = {
  priceVersion: z.int().positive().nullable().optional(),
  maximumCents: z.int().nonnegative().optional(),
  lighthouseUrls: z.int().nonnegative().optional(),
}
export const AuditStart = StartInput.extend(crawlConfirmation)
export type AuditStart = z.infer<typeof AuditStart>
// How a single public HTML run chooses its pages. Without a choice it follows
// internal links from the homepage. 'sitemap' checks the homepage and the URLs of
// its sitemaps without following links. 'list' checks exactly the pasted paths of
// the approved origin, at most one per page of the limit.
export const CrawlChoice = z.enum(['sitemap', 'list'])
export type CrawlChoice = z.infer<typeof CrawlChoice>
// The mode a run finished in. A links run that kept hitting rate limits falls back to 'sitemap'.
export const CrawlMode = z.enum(['links', 'sitemap', 'list'])
export type CrawlMode = z.infer<typeof CrawlMode>
// The first reason a run left discovered pages unchecked: the page limit, its time
// budget, a host that kept rate limiting after every pause and the sitemap fallback,
// an unreachable host, or pages skipped by robots.txt, scope, size or trap rules.
export const CrawlStop = z.enum(['limit', 'time', 'throttled', 'unreachable', 'skipped'])
export type CrawlStop = z.infer<typeof CrawlStop>
// Every rule of a path runs, also after another one failed, so a broken escape comes here too.
const proves = (path: string) => {
  try {
    return decodeURIComponent(path).toLowerCase() === verificationPath
  } catch {
    return false
  }
}
export const CrawlList = z
  .array(PagePath.refine((path) => !proves(path)))
  .min(1)
  .max(auditPageLimit)
  .refine((paths) => new Set(paths).size === paths.length)
const publicOptions = {
  scope: CrawlScope.optional(),
  render: z.literal(true).optional(),
  // Rule set 11. Rendering inside a site crawl. Absent: samples per template ('auto').
  // 'all' renders every page up to the limit, 'off' none. Never with render or a recheck.
  rendering: z.enum(['all', 'off']).optional(),
  sitemap: z.literal(true).optional(),
  // Local files of a confirmed public HTML crawl.
  assets: z.literal(true).optional(),
  crawl: CrawlChoice.optional(),
  urls: CrawlList.optional(),
}
function withinScope(input: {
  pageLimit: number
  render?: true | undefined
  rendering?: 'auto' | 'all' | 'off' | undefined
  sitemap?: true | undefined
  scope?: CrawlScope | undefined
  packageId?: string | undefined
  assets?: boolean | undefined
  crawl?: CrawlChoice | undefined
  urls?: string[] | undefined
}) {
  return (
    (input.pageLimit <= auditPageLimit ||
      ((input.rendering === 'off' || input.rendering === 'all') && !input.assets && !input.urls)) &&
    (!input.render || input.pageLimit <= renderPageLimit) &&
    (!input.rendering || (!input.render && !input.packageId)) &&
    (!(input.sitemap || input.scope) || (!input.packageId && input.pageLimit > 1)) &&
    (!input.assets || (!input.render && !input.packageId)) &&
    // A crawl choice belongs to a single HTML run. Sitemap mode always reads sitemaps
    // and a list never follows links, so neither combines with the sitemap option.
    (!input.crawl || (!input.render && !input.packageId && !input.sitemap)) &&
    (input.crawl === 'list') === !!input.urls &&
    (!input.urls || (!input.scope && input.urls.length <= input.pageLimit))
  )
}
export const AuditJobInput = StartInput.extend({ pageLimit: OwnedPageLimit, ...publicOptions }).refine(
  (input) =>
    (!(input.render || input.rendering || input.sitemap || input.scope || input.assets || input.crawl) ||
      input.mode === 'http') &&
    withinScope(input),
)
export type AuditJobInput = z.infer<typeof AuditJobInput>
// A member with write access crawls the website stored in the workspace. The
// server derives the origin. No owner proof, operator step or per-run approval.
export const SiteCrawl = z
  .strictObject({
    pageLimit: PageLimit,
    assets: z.boolean().optional(),
    scope: publicOptions.scope,
    crawl: publicOptions.crawl,
    urls: publicOptions.urls,
    rendering: z.enum(['auto', 'all', 'off']).optional(),
    // Plan 13a. Follow links to subdomains of the website (subdomainOf). Absent: the
    // workspace host and its www twin only. Only a crawl that follows links uses it.
    subdomains: z.literal(true).optional(),
    ...crawlConfirmation,
  })
  .refine((input) => withinScope(input) && (!input.subdomains || !input.crawl))
export type SiteCrawl = z.infer<typeof SiteCrawl>
// origin is null when the workspace has no public HTTPS website. online tells
// whether the fetch service accepts site crawls. ownerConfirmed marks a current
// optional owner proof and never gates a crawl.
export const SiteCrawlStatus = z.strictObject({
  workspaceId: WorkspaceId,
  origin: PublicHttpsOrigin.nullable(),
  online: z.boolean(),
  ownerConfirmed: z.boolean(),
  // The website settings a new crawl starts with.
  defaults: CrawlDefaults.extend({ pageLimit: PageLimit }),
  // A local renderer is enabled, so a crawl may render pages (rule set 11).
  rendering: z.literal(true).optional(),
})
export type SiteCrawlStatus = z.infer<typeof SiteCrawlStatus>
export const PublicApproval = z.strictObject({
  approvalId: z.uuid(),
  version: z.int().positive(),
  origin: PublicHttpsOrigin,
})
export type PublicApproval = z.infer<typeof PublicApproval>
const PublicRequest = PublicApproval.extend({
  pageLimit: PageLimit,
  packageId: PackageId.optional(),
  confirmed: z.literal(true),
})
export const PublicAudit = PublicRequest.extend({ ...publicOptions, pageLimit: OwnedPageLimit }).refine(
  withinScope,
)
export type PublicAudit = z.infer<typeof PublicAudit>
// A series stores its own selection. Rendering and rechecks stay single-run only.
// Series keep their earlier page limit until schedules get their own package.
export const seriesPageLimit = 25
const seriesOptions = { scope: publicOptions.scope, sitemap: publicOptions.sitemap }
const PublicPlan = PublicRequest.omit({ packageId: true }).extend({
  pageLimit: z.int().min(1).max(seriesPageLimit),
  requestId: z.uuid(),
  cadence: PublicCadence,
  firstAt: z.int().positive().multipleOf(60_000),
  runs: z.int().min(2).max(7),
  zone: z.literal('UTC'),
  ...seriesOptions,
})
export const PublicSchedule = PublicPlan.refine(withinScope)
export type PublicSchedule = z.infer<typeof PublicSchedule>
const PublicSlot = z.strictObject({
  plannedAt: z.int().positive(),
  state: z.enum([
    'scheduled',
    'checking',
    'queued',
    'running',
    'completed',
    'missed',
    'blocked',
    'stopped',
    'failed',
    'cancelled',
  ]),
  reason: z
    .enum(['expired', 'capacity', 'authority', 'offline', 'proof', 'unavailable', 'timeout'])
    .nullable(),
})
export const PublicStatus = z.strictObject({
  workspaceId: WorkspaceId,
  rendering: z.literal(true).optional(),
  approval: PublicApproval.extend({
    method: z.enum(['google', 'file']),
    property: z.string().max(512).nullable(),
    expiresAt: z.int().positive(),
    cadence: PublicCadence.optional(),
    schedule: PublicPlan.pick({
      firstAt: true,
      pageLimit: true,
      runs: true,
      zone: true,
      scope: true,
      sitemap: true,
    })
      .extend({ slots: z.array(PublicSlot).min(2).max(7) })
      .optional(),
    state: z.enum(['ready', 'offline', 'expired', 'revoked', 'blocked']),
  }).nullable(),
})
export type PublicStatus = z.infer<typeof PublicStatus>
export const exportBytes = 4 * 1024 * 1024
// A static upload stays within one request body.
export const exportPageLimit = 25
export const ExportPath = PagePath.pipe(
  z.string().refine((path) => {
    const clean = decodeURIComponent(path)
    return (
      !clean.includes('/.') &&
      !clean.includes('//') &&
      (clean.endsWith('/') ||
        (clean.endsWith('.html') &&
          !clean.endsWith('/index.html') &&
          PagePath.safeParse(path.slice(0, -5)).success))
    )
  }),
)
const ExportFile = z.strictObject({
  path: ExportPath,
  html: z
    .string()
    .min(1)
    .max(524288)
    .refine(
      (v) => new TextEncoder().encode(v).byteLength <= 524288 && v.isWellFormed() && !v.includes('\0'),
    ),
})
export const SiteImport = StartInput.extend({
  mode: z.literal('export'),
  subset: z.literal(true).optional(),
  pageLimit: z.int().min(1).max(exportPageLimit),
  files: z.array(ExportFile).min(1).max(exportPageLimit),
})
  .refine(({ files }) => {
    const paths = new Set(files.map((item) => item.path))
    return paths.has('/') && paths.size === files.length
  })
  .refine((body) => new TextEncoder().encode(JSON.stringify(body)).length <= exportBytes)
export type SiteImport = z.infer<typeof SiteImport>
export const RequestKey = z.uuid()
export const CancelAudit = z.strictObject({ confirmed: z.literal(true) })
export type CancelAudit = z.infer<typeof CancelAudit>
export const JobMessage = z.strictObject({ v: z.literal(1), operationId: OperationId })
export const Accepted = z.strictObject({
  operationId: OperationId,
  statusPath: z.string().regex(/^\/api\/v1\/workspaces\/[a-f0-9-]+\/operations\/[a-f0-9-]+$/),
})
export type Accepted = z.infer<typeof Accepted>
export const OperationState = z.enum([
  'queued',
  'running',
  'acceptance_unknown',
  'completed',
  'cancelled',
  'blocked',
  'unresolved',
  'failed',
])
export type OperationState = z.infer<typeof OperationState>
export const Operation = z.strictObject({
  operationId: OperationId,
  packageId: PackageId.nullable(),
  workspaceId: WorkspaceId,
  status: OperationState,
  canCancel: z.boolean().optional(),
  cancelRequested: z.boolean().optional(),
  // Ended runs: what the run charged, null when not known here (see the orders list).
  chargedCents: z.int().nonnegative().nullable().optional(),
  // Failed, blocked, unresolved or cancelled runs: the price of a new run, 0 when free.
  retryCents: z.int().nonnegative().nullable().optional(),
  // A crawl priced by our own computing (compute_price.sql). Absent or null: free.
  // The maximum was reserved at the start. Once the run ended, the pages and
  // rendered pages it checked are what it charged, rounded up once to whole cents.
  crawlCharge: z
    .strictObject({
      priceVersion: z.int().positive(),
      // A single maximum for pages, rendering and the Lighthouse sample.
      // Without this marker older runs reserved their sample separately.
      combined: z.literal(true).optional(),
      maximumCents: z.int().positive(),
      chargedCents: z.int().nonnegative().nullable(),
      pages: z.int().nonnegative().nullable(),
      renderedPages: z.int().nonnegative().nullable(),
      // A combined run includes this upper bound in its maximum and charges
      // only the difference to the page share. Null without a priced sample.
      lighthouse: z
        .strictObject({
          maximumCents: z.int().positive(),
          // Null until the measurement ends or when it never started.
          chargedCents: z.int().nonnegative().nullable(),
          // URLs this run measured, without reused measurements.
          urls: z.int().nonnegative().nullable(),
          // Covered by a confirmed reservation. A combined run may owe zero extra.
          reserved: z.boolean(),
          // The balance could not hold the share, so the measurement was left out.
          // Absent or false while the reservation is still to come.
          skipped: z.boolean().optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  createdAt: z.int().positive(),
  // Running crawl only: pages checked so far and pages known to the bounded queue.
  progress: z
    .strictObject({
      checked: z.int().nonnegative().max(ownedPageLimit),
      planned: z.int().nonnegative().max(ownedPageLimit),
    })
    .nullable()
    .optional(),
  auditId: AuditId.nullable(),
  reason: z
    .enum([
      'reconcile',
      'access_changed',
      'timed_out',
      'check_failed',
      'fetch_denied',
      'dns_failed',
      'redirect_foreign',
      'robots',
      'unreachable',
      'oversize',
      'unsupported',
      'busy',
      'interrupted',
    ])
    .nullable(),
})
export type Operation = z.infer<typeof Operation>
export const JobCounts = z.partialRecord(OperationState, z.int().nonnegative())
export type JobCounts = z.infer<typeof JobCounts>
export const JobCursor = z
  .string()
  .regex(
    /^(?:before|after)\.[01]\.[1-9][0-9]{0,14}\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[a-f0-9]{64}$/,
  )
export const JobQuery = z
  .strictObject({
    view: Site.shape.accessRevision,
    history: z.boolean(),
    organizationId: OrganizationId.optional(),
    workspaceId: WorkspaceId.optional(),
    cursor: JobCursor.optional(),
    status: OperationState.optional(),
    term: z
      .string()
      .trim()
      .max(254)
      .refine((v) => v.isWellFormed() && !v.includes('\0'))
      .optional(),
  })
  .refine((value) => !value.history || !!value.workspaceId)
export type JobQuery = z.infer<typeof JobQuery>
export const jobsPerPage = 20
export const JobPage = z.strictObject({
  total: z.int().nonnegative(),
  rows: z.array(Operation).max(jobsPerPage),
  previous: JobCursor.nullable(),
  next: JobCursor.nullable(),
})
export type JobPage = z.infer<typeof JobPage>
// Why a public HTML run ended, as a stable code for labels and comparisons.
// site_complete: every page found by links and the read sitemaps was checked.
// pages_skipped: complete, but robots.txt, size or trap rules skipped paths.
// page_limit: the page limit was reached. time_limit: the run time ran out.
// rate_limited: the host kept answering 429 or 503. unreachable: the host
// stopped answering. interrupted: published from progress saved before the
// worker stopped.
export const RunEnd = z.enum([
  'site_complete',
  'pages_skipped',
  'page_limit',
  'time_limit',
  'rate_limited',
  'unreachable',
  'interrupted',
])
export type RunEnd = z.infer<typeof RunEnd>
// The size of a run, so runs of different reach are labelled and compared fairly.
// `value` explains the end with a number where one exists: the limit for
// page_limit, rate limited answers for rate_limited, robots.txt refusals for
// pages_skipped and checked pages for site_complete. Click depth, incoming
// links and weak, orphan and unlinked pages describe the whole website only
// when linkMetrics is 'assessable': a complete links run without a selection.
export const CrawlExtent = z.strictObject({
  pageLimit: OwnedPageLimit,
  pagesChecked: z.int().nonnegative(),
  end: z.strictObject({ code: RunEnd, value: z.int().nonnegative().optional() }),
  linkMetrics: z.enum(['assessable', 'not_assessable']),
})
export type CrawlExtent = z.infer<typeof CrawlExtent>
export const AuditSummary = z.strictObject({
  auditId: AuditId,
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  revision: Revision,
  source: z.enum(['sample', 'http', 'export', 'rendered']),
  publicHttps: z.literal(true).optional(),
  renderFallback: z.literal(true).optional(),
  crawlLimits: z
    .strictObject({
      maxDepth: z.int().min(1).max(depthLimit).optional(),
      included: z.int().min(0).max(includeLimit),
      excluded: z.int().min(0).max(excludeLimit),
    })
    .optional(),
  checkedAt: z.int().positive(),
  pageLimit: OwnedPageLimit,
  pagesChecked: z.int().nonnegative(),
  findingCount: z.int().nonnegative(),
  warningCount: z.int().nonnegative(),
  coverage: z.enum(['complete', 'partial']),
  // Present only for a partial public HTML audit published from progress
  // saved before its worker stopped. Readers omit it in every other case.
  interrupted: z.literal(true).optional(),
  // Present for a public HTML run with a request log. Older runs omit it.
  extent: CrawlExtent.optional(),
  // Rule set 11. How a public HTML site crawl rendered its pages. Runs without
  // rendering omit it.
  render: RenderSummary.optional(),
  // Rule set 13. Which pages a public HTML site crawl also fetched as desktop and how
  // many differ. Older runs omit it.
  device: DeviceSummary.optional(),
  nextAction: z.enum(['review_findings', 'repeat_audit']),
})
export type AuditSummary = z.infer<typeof AuditSummary>
import { Feature, OverviewAreas } from './modules.ts'
import { RenderSummary } from './render.ts'
import { DeviceSummary } from './devices.ts'
const captured = z.strictObject({
  management: z
    .strictObject({
      provider: Provider,
      permitted: z.boolean(),
      restored: z.boolean(),
      failure: SourceFailure.nullable(),
      receivedAt: z.int().positive().nullable(),
    })
    .optional(),
  history: SavedPeriods.optional(),
  fetchedAt: z.int().nonnegative().nullable(),
  stale: z.boolean(),
})
export const SiteIndicators = z.strictObject({
  traffic: captured
    .extend({
      current: TrafficReport.shape.current.nullable(),
      previous: TrafficReport.shape.previous,
      measuredThrough: TrafficReport.shape.measuredThrough,
    })
    .optional(),
  search: captured
    .extend({
      current: GoogleReport.shape.current.nullable(),
      previous: GoogleReport.shape.previous,
      partial: z.boolean().optional(),
    })
    .optional(),
})
export const WorkspaceOverview = Site.extend({
  eurPerUsd: DecimalAmount.optional(),
  indicators: SiteIndicators.optional(),
  receivedAudits: z.array(AuditId).min(1).optional(),
  modules: z.array(Feature).optional(),
  // Areas without data the team no longer wants to be offered on the overview.
  overviewHidden: OverviewAreas.optional(),
  // May change the settings of the website, for example the areas above.
  canManage: z.literal(true).optional(),
  origin: z.url().max(280).nullable(),
  httpReady: z.boolean(),
  offline: z.literal(true).optional(),
  displayName: z.string().min(1).max(100).optional(),
  pageLimit: PageLimit.optional(),
  // Price of a crawl in euro cents per 1,000 pages. Null: crawls are free here.
  crawlCentsPer1000Pages: z.int().positive().nullable().optional(),
  // The same with rendering in a browser, and a performance measurement (Lighthouse)
  // per 100 URLs. Null together with crawlCentsPer1000Pages.
  renderedCentsPer1000Pages: z.int().positive().nullable().optional(),
  lighthouseCentsPer100Urls: z.int().nonnegative().nullable().optional(),
  // The price version a start refers to. Null: free.
  crawlPriceVersion: z.int().positive().nullable().optional(),
  lighthousePageLimit: LabPages.optional(),
  // A first audit up to this size is free. The start then confirms priceVersion null.
  freeAuditPages: z.int().positive().optional(),
  crawlRendering: z.literal(true).optional(),
  latest: AuditSummary.nullable(),
  operations: z.array(Operation),
  counts: JobCounts.optional(),
  canAddSite: z.literal(true).optional(),
  // Read only and out of every list (closure.ts).
  archived: z.literal(true).optional(),
})
export type WorkspaceOverview = z.infer<typeof WorkspaceOverview>

// The preview and admission use integer thousandths of a cent. Rendering
// replaces the plain page rate. Round only the sum (0082_audit_total.sql).
export function crawlMaximum(
  rates: { version: number; pagesPer1000: number; renderedPer1000: number; lighthousePer100: number },
  pageLimit: number,
  render: boolean,
  sample: number,
) {
  const lighthouseUrls = Math.min(pageLimit, sample)
  const pages = pageLimit * (render ? rates.renderedPer1000 : rates.pagesPer1000)
  const maximumCents = Math.ceil((pages + 10 * lighthouseUrls * rates.lighthousePer100) / 1000)
  return { priceVersion: rates.version, maximumCents, lighthouseUrls }
}

// The price a crawl start confirms: the version on screen, or null for the free first audit.
export function crawlConsent(site: WorkspaceOverview, pageLimit: number) {
  if (pageLimit <= (site.freeAuditPages ?? 0)) return { priceVersion: null }
  return site.crawlPriceVersion != null ? { priceVersion: site.crawlPriceVersion } : {}
}
// Null is a free offer. Incomplete prices cannot authorize a paid run.
export function crawlOffer(
  site: WorkspaceOverview,
  pageLimit: number,
  rendering: 'auto' | 'all' | 'off' = 'auto',
) {
  const {
    crawlPriceVersion: version,
    crawlCentsPer1000Pages: pagesPer1000,
    renderedCentsPer1000Pages: renderedPer1000,
    lighthouseCentsPer100Urls: lighthousePer100,
    lighthousePageLimit: sample,
  } = site
  if (pageLimit <= (site.freeAuditPages ?? 0)) return null
  if (version === null && pagesPer1000 == null && renderedPer1000 == null && lighthousePer100 == null)
    return null
  if (
    version == null ||
    pagesPer1000 == null ||
    renderedPer1000 == null ||
    lighthousePer100 == null ||
    sample === undefined
  )
    return undefined
  return crawlMaximum(
    { version, pagesPer1000, renderedPer1000, lighthousePer100 },
    pageLimit,
    rendering === 'all' || (rendering !== 'off' && !!site.crawlRendering),
    sample,
  )
}

export const Dashboard = z.strictObject({
  directory: Directory.optional(),
  appearance: StoredAppearance.optional(),
  balanceHidden: z.literal(true).optional(),
  aiHidden: z.literal(true).optional(),
  orgAccess: Site.shape.accessRevision.optional(),
  orgRevision: Site.shape.accessRevision.optional(),
  identity: Identity,
  sites: z.array(WorkspaceOverview),
  view: Site.shape.accessRevision.optional(),
})
export type Dashboard = z.infer<typeof Dashboard>

// What a run still stores (audit_retention_tiers.sql). full: everything.
// reduced: pages, findings and link metrics (depth, authority, linking pages),
// but no single links, link labels or link comparisons. none: the run summary
// for trend charts only. Absent from a server before that file.
export const RunRetention = z.enum(['full', 'reduced', 'none'])
export type RunRetention = z.infer<typeof RunRetention>
