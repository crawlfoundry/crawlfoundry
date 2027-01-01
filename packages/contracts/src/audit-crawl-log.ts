import { z } from 'zod'
import { AuditId, OperationId, UrlId, WorkspaceId } from './access.ts'
import { ownedPageLimit, AuditSummary } from './audit.ts'
import { crawlConnections, CrawlPath, externalLinkLimit } from './fetch.ts'

const amount = z.int().nonnegative()
const millis = z.int().positive()
const duration = z.int().min(0).max(86_400_000)

// Keyset position in the request log: the fetch time in UTC ms (0 for a page
// of an older run without a log) and the report ordinal of the last row.
const LogCursor = z.string().regex(/^(?:0|[1-9][0-9]{0,14})-(?:0|[1-9][0-9]{0,4})$/)
// Position in the run history: check time and audit ID of the last row.
const HistoryCursor = z
  .string()
  .regex(/^[1-9][0-9]{0,14}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

export const crawlLogPageSize = 100
// Rows the app shows and loads at a time.
export const crawlLogRows = 20
export const crawlTimelinePoints = 120
export const crawlRecentLimit = 20
export const crawlHistoryPageSize = 500
export const crawlSeriesPoints = 200
// The crawl writes its live state about this often, never once per request.
export const crawlPulseEvery = 3000

export const CrawlLogQuery = z.discriminatedUnion('part', [
  // Published pages of one run in fetch order. `order` defaults to oldest first.
  z.strictObject({
    part: z.literal('pages'),
    auditId: AuditId,
    order: z.enum(['asc', 'desc']).optional(),
    cursor: LogCursor.optional(),
    // Rows per answer, crawlLogPageSize without it.
    size: z
      .string()
      .regex(/^(?:[1-9][0-9]?|100)$/)
      .optional(),
  }),
  z.strictObject({ part: z.literal('timeline'), auditId: AuditId }),
  z.strictObject({ part: z.literal('live'), operationId: OperationId }),
  z.strictObject({ part: z.literal('history'), cursor: HistoryCursor.optional() }),
])
export type CrawlLogQuery = z.infer<typeof CrawlLogQuery>

// One request of a published page. Request fields are null for runs before the
// log existed. `ms` is the time to the complete answer, `bytes` the HTML size,
// `depth` the shortest click path from the entry page (null when unreachable or
// the link graph is too large to walk), `hops` followed redirects and `tries`
// requests including rate limited repeats.
export const CrawlLogRow = z.strictObject({
  ordinal: amount,
  urlId: UrlId,
  path: CrawlPath,
  status: z.int().min(100).max(599),
  fetchedAt: millis.nullable(),
  ms: duration.nullable(),
  bytes: amount.nullable(),
  depth: amount.nullable(),
  tries: z.int().min(1).max(10_000).nullable(),
  hops: z.int().min(0).max(5).nullable(),
  rendered: z.boolean().nullable(),
})
export type CrawlLogRow = z.infer<typeof CrawlLogRow>
export const CrawlLogPage = z.strictObject({
  total: amount.max(ownedPageLimit),
  logged: amount.max(ownedPageLimit),
  rows: z.array(CrawlLogRow).max(crawlLogPageSize),
  next: LogCursor.nullable(),
})
export type CrawlLogPage = z.infer<typeof CrawlLogPage>

// How the run ended. Null for runs before the log and for runs without one.
export const CrawlSummary = z.strictObject({
  mode: z.enum(['links', 'sitemap', 'list']),
  stop: z.enum(['limit', 'time', 'throttled', 'unreachable', 'skipped']).nullable(),
  paused: duration.nullable(),
  throttled: amount.nullable(),
  blocked: amount,
  blockedPaths: z.array(z.string().min(1).max(600)).max(4),
  sitemapUnchecked: amount.nullable(),
  // Pages that failed after two retries or on a broken or foreign redirect. The run
  // went on. Absent for runs before crawl_leniency.sql.
  failed: amount.optional(),
  failedPages: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(600),
        reason: z.enum(['unreachable', 'dns', 'redirect']),
      }),
    )
    .max(50)
    .optional(),
  // Query variants of a path beyond queryVariantLimit (50) that were not checked.
  // Absent for runs before crawl_query.sql.
  variantsSkipped: amount.optional(),
})
export type CrawlSummary = z.infer<typeof CrawlSummary>

// Contiguous slots of `bucket` ms (whole minutes) from the first request.
// Pages per minute are pages * 60000 / bucket. Response times cover the pages
// of the slot. `redirected` ended with 200 after at least one redirect.
export const CrawlPoint = z.strictObject({
  at: millis,
  pages: amount,
  median: duration.nullable(),
  p90: duration.nullable(),
  ok: amount,
  redirected: amount,
  clientError: amount,
  serverError: amount,
})
export type CrawlPoint = z.infer<typeof CrawlPoint>
export const CrawlTimeline = z.strictObject({
  crawl: CrawlSummary.nullable(),
  logged: amount.max(ownedPageLimit),
  startedAt: millis.nullable(),
  endedAt: millis.nullable(),
  bucket: z.int().positive().multipleOf(60_000),
  median: duration.nullable(),
  p90: duration.nullable(),
  points: z.array(CrawlPoint).max(crawlTimelinePoints),
})
export type CrawlTimeline = z.infer<typeof CrawlTimeline>

const livePath = z.string().min(1).max(600)
const connections = z.int().min(0).max(crawlConnections.maximum)
// Parallel requests the crawl allows now and at most. `limited` names the brake
// while fewer requests run than allowed or the crawl waits: a rate limit
// answer (429, 503) or the host's crawl delay.
export const CrawlConcurrency = z.strictObject({
  current: connections,
  maximum: connections.min(1),
  limited: z.enum(['rate_limit', 'crawl_delay']).nullable(),
})
// Cumulative counts since the run started. ok answered below 400 without a
// redirect, redirected below 400 after at least one redirect, errors with
// HTTP 4xx or 5xx, failed without an answer.
export const CrawlOutcomes = z.strictObject({
  ok: amount.max(ownedPageLimit),
  redirected: amount.max(ownedPageLimit),
  errors: amount.max(ownedPageLimit),
  failed: amount.max(ownedPageLimit),
})
// One point of the run since its start: planned pages, answers below 400 and
// HTTP errors plus requests without an answer. Thinned to crawlSeriesPoints.
export const CrawlSeriesPoint = z.strictObject({
  at: millis,
  planned: amount.max(ownedPageLimit),
  ok: amount.max(ownedPageLimit),
  failed: amount.max(ownedPageLimit),
})
export type CrawlSeriesPoint = z.infer<typeof CrawlSeriesPoint>
// The external link check (rule set 10) after the page crawl: distinct targets
// checked so far of those chosen for the run (externalLinkLimit at most).
export const CrawlExternal = z
  .strictObject({ checked: amount.max(externalLinkLimit), total: amount.max(externalLinkLimit) })
  .refine((v) => v.checked <= v.total)
export type CrawlExternal = z.infer<typeof CrawlExternal>
// The live state a running crawl writes every crawlPulseEvery ms into one row
// per operation (audit_live_template.sql). `active` are the requests in flight
// with their start time in UTC ms. `external` is present once the page crawl
// ended and its external link targets are checked, the rest keeps the final crawl.
export const CrawlPulse = z.strictObject({
  v: z.literal(1),
  at: millis,
  active: z.array(z.strictObject({ path: livePath, startedAt: millis })).max(crawlConnections.maximum),
  concurrency: CrawlConcurrency,
  outcomes: CrawlOutcomes,
  series: z.array(CrawlSeriesPoint).max(crawlSeriesPoints),
  external: CrawlExternal.optional(),
})
export type CrawlPulse = z.infer<typeof CrawlPulse>

// A running confirmed public crawl above the journal threshold. Null for any
// other job state, smaller runs and before the first page is recorded.
// `errors` are HTTP 4xx and 5xx answers, `failed` requests without an answer.
// The live fields come from the crawl's last live state and are null before it
// was written: `active` with `ms` running until the read, `updatedAt` when the
// state was written.
export const CrawlLive = z.strictObject({
  pageLimit: z.int().min(1).max(ownedPageLimit),
  checked: amount.max(ownedPageLimit),
  planned: amount.max(ownedPageLimit),
  queued: amount.max(ownedPageLimit),
  errors: amount.max(ownedPageLimit),
  failed: amount.max(ownedPageLimit),
  startedAt: millis.nullable(),
  lastAt: millis.nullable(),
  perSecond: z.number().nonnegative().max(10_000),
  recent: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(600),
        status: z.int().min(100).max(599).nullable(),
        reason: z.string().max(40).nullable(),
        fetchedAt: millis.nullable(),
        ms: duration.nullable(),
        hops: z.int().min(0).max(5).nullable(),
      }),
    )
    .max(crawlRecentLimit),
  active: z
    .array(z.strictObject({ path: livePath, startedAt: millis, ms: duration }))
    .max(crawlConnections.maximum)
    .nullable(),
  concurrency: CrawlConcurrency.nullable(),
  outcomes: CrawlOutcomes.nullable(),
  series: z.array(CrawlSeriesPoint).max(crawlSeriesPoints).nullable(),
  updatedAt: millis.nullable(),
  // Present while the external link check runs (see CrawlPulse).
  external: CrawlExternal.optional(),
})
export type CrawlLive = z.infer<typeof CrawlLive>

// Newest first. Errors, warnings and hints count findings. Hints and the score
// need the stored run figures. The duration in ms runs from the first claim of
// the run's own job to its resolution, null for imported runs.
export const CrawlHistoryRun = z.strictObject({
  auditId: AuditId,
  checkedAt: millis,
  source: AuditSummary.shape.source,
  coverage: AuditSummary.shape.coverage,
  pagesChecked: amount,
  errors: amount,
  warnings: amount,
  hints: amount.nullable(),
  health: z.int().min(0).max(100).nullable(),
  duration: amount.nullable(),
})
export type CrawlHistoryRun = z.infer<typeof CrawlHistoryRun>

export const AuditCrawlLog = z.discriminatedUnion('part', [
  CrawlLogPage.extend({ part: z.literal('pages'), workspaceId: WorkspaceId, auditId: AuditId }),
  CrawlTimeline.extend({ part: z.literal('timeline'), workspaceId: WorkspaceId, auditId: AuditId }),
  z.strictObject({
    part: z.literal('live'),
    workspaceId: WorkspaceId,
    operationId: OperationId,
    progress: CrawlLive.nullable(),
  }),
  z.strictObject({
    part: z.literal('history'),
    workspaceId: WorkspaceId,
    runs: z.array(CrawlHistoryRun).max(crawlHistoryPageSize),
    next: HistoryCursor.nullable(),
  }),
])
export type AuditCrawlLog = z.infer<typeof AuditCrawlLog>
