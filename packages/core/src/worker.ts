import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Cents, type OperationId } from '@crawlfoundry/contracts/access'
import {
  AuditSummary,
  CrawlMode,
  CrawlStop,
  ownedPageLimit,
  auditRunBudget,
  type AuditJobInput,
} from '@crawlfoundry/contracts/audit'
import { work, type Database, type Tx } from '@crawlfoundry/database'

import {
  AuditProfiles,
  CrawlData,
  RenderSummary,
  slowResponseMs,
} from '@crawlfoundry/contracts/evidence'
import type { AssetProof } from '@crawlfoundry/contracts/page-relations'
import { ContentFeatures } from '@crawlfoundry/contracts/agent/content'
import { DeviceSummary } from '@crawlfoundry/contracts/devices'
import { ExternalTargets } from '@crawlfoundry/contracts/external-links'
import type { CrawlPulse } from '@crawlfoundry/contracts/audit-crawl-log'
import {
  AssetRequestPath,
  assetKey,
  assetRequestLimit,
  FetchFailure,
  CrawlPath,
  withinCrawl,
} from '@crawlfoundry/contracts/fetch'
import { check } from './rules.ts'
import { deriveLinks } from './audit-network.ts'
import {
  blockedExamples,
  failedExamples,
  journalAbove,
  summarize,
  type Journal,
  type JournalEntry,
} from './crawl.ts'
export {
  collect,
  failureStreakLimit,
  requestLimit,
  retryPauses,
  summarize,
  throttleBudget,
  type CrawlOutcome,
  type FetchLog,
  normalization,
  ruleVersion,
  type Discovery,
  type Journal,
  type JournalEntry,
  type Observation,
} from './crawl.ts'
export {
  analyze,
  comparisonView,
  check,
  inspectHtml,
  PageBudgetExceeded,
  parserNodeLimit,
  scriptPaths,
} from './rules.ts'
export { alternatePair } from './alternates.ts'
export { emptyTrash } from './trash.ts'
export { expireExports, printExport } from './exports.ts'
export { printReport } from './report-print.ts'
export {
  compareRender,
  pathPattern,
  quickReasons,
  rawSignals,
  RenderPlanner,
  type RawSignals,
} from './render-sampling.ts'
export { compareDevices, desktopFacts, deviceRules, type DeviceView } from './device-rules.ts'
export { applyExternal, applyHttp, externalTargets, type ExternalResult } from './external.ts'
export { httpStep, type HttpHop } from './host-rules.ts'
const FailedFetch = z.strictObject({ id: z.uuid(), effectId: z.uuid(), failure: FetchFailure })
// How the crawl went: its final mode, the first reason for unchecked pages, the
// time spent waiting for a rate limited host and one request entry per report page.
const CrawlReport = z.strictObject({
  mode: CrawlMode,
  stop: CrawlStop.optional(),
  paused: z.int().min(0).max(86_400_000).nullable(),
  throttled: z.int().min(0).max(1_000_000).nullable(),
  log: z
    .array(
      z
        .tuple([
          z.int().min(0),
          z.int().min(0).max(86_400_000),
          z.int().min(0).max(5),
          z.int().min(1).max(10_000),
        ])
        .nullable(),
    )
    .max(ownedPageLimit),
  blocked: z.int().min(0).max(1_000_000),
  blockedPaths: z.array(CrawlPath).max(blockedExamples),
  // Pages that failed after their retries. Absent for older workers.
  failed: z.int().min(0).max(1_000_000).optional(),
  failedPages: z
    .array(z.strictObject({ path: CrawlPath, reason: z.enum(['unreachable', 'dns', 'redirect']) }))
    .max(failedExamples)
    .optional(),
  // Query variants beyond 50 per path. Absent for older workers.
  variantsSkipped: z.int().min(0).max(1_000_000).optional(),
  sitemapUnchecked: z.int().min(0).max(1_000_000).optional(),
})
export type CrawlReport = z.infer<typeof CrawlReport>
const Profile = z.strictObject({ features: ContentFeatures })
// The score is secondary. A damaged profile never costs the report it belongs to.
function validProfile(raw: string | null) {
  if (raw === null) return true
  try {
    return Buffer.byteLength(raw) <= 5000 && Profile.safeParse(JSON.parse(raw)).success
  } catch {
    return false
  }
}
export const Receipt = z.strictObject({
  id: z.uuid(),
  effectId: z.uuid(),
  charge: Cents,
  details: CrawlData.optional(),
  profiles: AuditProfiles.transform((rows) =>
    rows.map((raw) => (validProfile(raw) ? raw : null)),
  ).optional(),
  crawl: CrawlReport.optional(),
  // Rule set 11. How the site crawl rendered its pages.
  render: RenderSummary.optional(),
  // Rule set 13. Which pages the site crawl also fetched as desktop.
  device: DeviceSummary.optional(),
  // Rule set 10. Every external address of the run with its status and linking pages.
  external: ExternalTargets.optional(),
  metrics: AuditSummary.pick({
    pagesChecked: true,
    coverage: true,
    findingCount: true,
    warningCount: true,
  }),
})
export type Receipt = z.input<typeof Receipt>
export type AuditTarget = Pick<
  work.LeasedJob,
  | 'organizationId'
  | 'workspaceId'
  | 'domain'
  | 'accessRevision'
  | 'origin'
  | 'sampleTitle'
  | 'sampleDescription'
> & { approvalId?: string | null; publicApprovalId?: string | null; subdomains?: boolean }
export type AuditSource = {
  run: (
    effectId: string,
    input: AuditJobInput,
    signal: AbortSignal,
    target: AuditTarget,
    canFetch?: () => Promise<boolean>,
    // Present only for a confirmed free public HTML audit. Keeps a verified interim report.
    save?: (details: CrawlData) => Promise<boolean>,
    // Present only for a confirmed free public HTML audit. Stops fetching at stopAt so
    // the run can still publish a partial report. Runs above 25 pages also keep a
    // journal and continue an earlier attempt of the same effect. Journaled runs
    // write their live state with pulse.
    crawl?: {
      journal?: Journal | undefined
      stopAt: number
      pulse?: ((state: CrawlPulse) => Promise<unknown>) | undefined
    },
  ) => Promise<Receipt | z.infer<typeof FailedFetch> | null>
  lookup: (effectId: string, signal: AbortSignal) => Promise<Receipt | null>
}
const minute = 60_000,
  hour = 60 * minute,
  deadline = 24 * hour
// Status-only retry policy. An unresolved send is never sent a second time.
export function reconciliation(since: number, now: number) {
  const age = now - since
  const next =
    [minute, 5 * minute, 30 * minute, hour].find((delay) => delay > age) ??
    (Math.floor(age / hour) + 1) * hour
  return { expires: age >= deadline, alert: age >= hour, next: since + Math.min(next, deadline) }
}

const localRead = (job: work.LeasedJob) =>
  job.price === 0 && ['http', 'sample', 'export'].includes(job.input.mode)
// Only a confirmed free public HTML audit may publish an interim report after an interruption.
const resumable = (job: work.LeasedJob) =>
  job.input.mode === 'http' &&
  job.price === 0 &&
  job.publicApprovalId != null &&
  job.approvalId == null &&
  !job.input.render &&
  !job.input.packageId

function sameMeasurement(a: AssetProof, b: AssetProof) {
  return (
    a.httpStatus === b.httpStatus &&
    a.bytes === b.bytes &&
    a.unchecked === b.unchecked &&
    a.delivery?.type === b.delivery?.type &&
    a.delivery?.cache === b.delivery?.cache &&
    a.delivery?.ttfb === b.delivery?.ttfb
  )
}

type Metrics = z.infer<typeof Receipt>['metrics']
// Resource statuses exist only for a chosen public HTML audit, on safe file paths within
// the selection, with one value per path and at most the requested number of files.
// A measured page of the same path fixes the status and needed no extra request.
// Each decoded NFC file allows one request, never under a visited page or a second spelling.
// Without the option, scan only for unexpected status fields.
export function forgedAssets(input: AuditJobInput, details: CrawlData | undefined) {
  const allowed = input.mode === 'http' && input.assets && !input.render && !input.packageId
  const pages = allowed
    ? new Map(details?.pages.filter((page) => !page.host).map((page) => [page.path, page.status]))
    : null
  const claimed = new Set(pages ? [...pages.keys()].map(assetKey) : [])
  const results = new Map<string, AssetProof>()
  let requested = 0
  for (const page of details?.pages ?? [])
    for (const file of page.facts?.relations?.assets ?? []) {
      const { path, httpStatus, bytes, unchecked, delivery } = file
      if (unchecked && httpStatus !== null) return true
      if ((bytes !== undefined || delivery) && (httpStatus !== 200 || pages?.has(path))) return true
      if (httpStatus === undefined) continue
      if (page.host || !pages) return true
      const prior = results.get(path)
      if (prior) {
        if (!sameMeasurement(prior, file)) return true
        continue
      }
      results.set(path, file)
      if (httpStatus === null) continue
      if (!AssetRequestPath.safeParse(path).success || !withinCrawl(input.scope, path)) return true
      const measured = pages.get(path)
      if (measured !== undefined) {
        if (measured !== httpStatus) return true
        continue
      }
      const key = assetKey(path)
      if (claimed.has(key) || ++requested > assetRequestLimit) return true
      claimed.add(key)
    }
  return false
}
function invalidSelection(
  input: AuditJobInput,
  metrics: Metrics,
  details: CrawlData | undefined,
  crawl?: CrawlReport,
) {
  const listed =
    input.sitemap || input.crawl === 'sitemap' || (!input.crawl && crawl?.mode === 'sitemap')
  return (
    (crawl && (input.crawl ? crawl.mode !== input.crawl : crawl.mode === 'list')) ||
    (crawl && details && crawl.log.length !== details.pages.length) ||
    (crawl && (crawl.paused === null) !== (crawl.throttled === null)) ||
    (crawl?.paused === null && metrics.coverage !== 'partial') ||
    (input.urls &&
      (metrics.coverage !== 'partial' || (details?.pages.length ?? 0) > input.urls.length)) ||
    forgedAssets(input, details) ||
    !!input.render !== !!details?.rendering ||
    (input.scope &&
      (metrics.coverage !== 'partial' ||
        details?.pages.some((p) => !withinCrawl(input.scope, p.path)))) ||
    (details?.rendering === 'fallback' && metrics.coverage !== 'partial') ||
    (details?.rendering === 'rendered' && !details.pages.some((page) => page.facts)) ||
    (!listed &&
      details?.pages.some(
        (page) =>
          page.facts?.fromSitemap ||
          page.facts?.sitemap ||
          page.facts?.inSitemap ||
          page.facts?.unlisted ||
          page.facts?.listing ||
          page.facts?.sitemapTargetsChecked !== undefined ||
          page.facts?.listedRedirects ||
          page.facts?.failedRedirects?.listed,
      ))
  )
}

function invalidPageEvidence(input: AuditJobInput, details: CrawlData | undefined) {
  const publicHtml = input.mode === 'http' && !input.render && !input.packageId
  return (
    // Plan 13a. Further hosts come only from a public HTML crawl of links.
    (details?.hosts && (!publicHtml || !!input.crawl)) ||
    // Rule set 12. http facts come only from a public HTML site crawl.
    (!publicHtml && details?.pages.some((page) => page.facts?.http)) ||
    // Rule set 10. External link statuses come only from a public HTML site crawl.
    (!publicHtml && details?.pages.some((page) => page.facts?.external?.checked !== undefined)) ||
    (details?.pages.some((page) => page.facts?.renderFailure) && details.rendering !== 'fallback') ||
    // Rule set 13. Desktop versions come only from a public HTML site crawl.
    (!publicHtml && details?.pages.some((page) => page.facts?.device)) ||
    // Rule set 11. Render facts come only from a public HTML crawl that renders.
    ((!publicHtml || input.rendering === 'off' || details?.rendering !== undefined) &&
      details?.pages.some((page) => page.facts?.render))
  )
}

// A report must match its job, the stored rules and its own totals. Sitemap URLs
// appear only when the job read sitemaps or a links run fell back to them.
function rejected(
  input: AuditJobInput,
  metrics: Metrics,
  details: CrawlData | undefined,
  crawl?: CrawlReport,
  profiles?: Receipt['profiles'],
) {
  const computed = details ? summarize(details, metrics.coverage) : null
  return (
    invalidSelection(input, metrics, details, crawl) ||
    invalidPageEvidence(input, details) ||
    (profiles && profiles.length !== details?.pages.length) ||
    ((input.mode !== 'sample' || input.packageId) && !details) ||
    (computed &&
      (computed.findingCount !== metrics.findingCount ||
        computed.warningCount !== metrics.warningCount ||
        computed.pagesChecked !== metrics.pagesChecked)) ||
    details?.pages.some((page) => {
      if (!page.facts) return false
      if (page.facts.technical?.previousTtfb !== undefined) return true
      // A queued static export retains the observations and rules from capture time.
      const expected = check(page.facts, details.ruleVersion)
      return (
        expected.length !== page.issues.length ||
        expected.some((issue, index) => issue.rule !== page.issues[index]?.rule)
      )
    }) ||
    metrics.pagesChecked < 1 ||
    metrics.pagesChecked > input.pageLimit ||
    metrics.warningCount > metrics.findingCount
  )
}

// Only the worker supplies the earlier measurement, after validating the receipt.
async function confirmResponses(tx: Tx, lease: work.Lease, details: CrawlData) {
  if (details.ruleVersion < 15) return
  const slow = details.pages.filter(
    (p) =>
      !p.path.startsWith('//') && (p.facts?.technical?.response?.ttfb ?? 0) > slowResponseMs.warning,
  )
  if (!slow.length) return
  const previous = await work.previousResponse(
    tx,
    lease,
    slow.map((p) => p.path),
  )
  for (const page of slow) {
    const ms = previous.get(page.path)
    if (ms === undefined || !page.facts?.technical) continue
    page.facts.technical.previousTtfb = ms
    page.issues = check(page.facts, details.ruleVersion)
  }
}

// Publishes the stored interim report of the current effect as a partial,
// interrupted result. Nothing is fetched again. Anything unverifiable ends as before.
// A later generation reads the checkpoint. The writing generation passes its own
// confirmed copy instead, and the database accepts it only if it equals the checkpoint.
async function publishInterim(
  tx: Tx,
  lease: work.Lease,
  job: work.LeasedJob,
  now: number,
  receipt: string,
  own?: CrawlData,
) {
  if (!job.dispatch || !resumable(job) || !job.allowed || job.cancelRequested) return false
  const { effectId } = job.dispatch
  try {
    // Savepoints keep a damaged record from blocking the terminal fallback.
    const stored = own ?? (await tx.transaction((inner) => work.readProgress(inner, lease, effectId)))
    const details = stored && CrawlData.safeParse(stored).data
    if (!details) return false
    const metrics = summarize(details, 'partial')
    if (rejected(job.input, metrics, details)) return false
    await tx.transaction((inner) =>
      work.publish(inner, lease, job, now, metrics, receipt, 0, details, true, undefined, deriveLinks),
    )
    return true
  } catch {
    return false
  }
}

// A site crawl keeps its place while the fetch service is away, within its own run
// budget. A started one is checked again shortly, a new one after its short lease.
async function waits(tx: Tx, lease: work.Lease, job: work.LeasedJob, now: number) {
  if (
    job.allowed ||
    job.cancelRequested ||
    !resumable(job) ||
    now - job.started >= auditRunBudget(job.input) ||
    !(await work.crawlWaiting(tx, lease))
  )
    return false
  if (job.dispatch) await work.defer(tx, lease, now, now + 5000, false)
  return true
}

export async function prepare(db: Database, lease: work.Lease, now: number) {
  return work.locked(db, lease, async (tx, job) => {
    // A metered intent still needs proof of acceptance or expiry.
    if (job.cancelRequested && (!job.dispatch || localRead(job))) {
      await work.stop(tx, lease, now, 'cancelled', null)
      return null
    }
    if (await waits(tx, lease, job, now)) return null
    if (job.dispatch) {
      const { effectId } = job.dispatch
      // A lost process or a controlled shutdown leaves the journal of a confirmed
      // public HTML audit. Continue the same effect within its own run budget.
      // A run without a journal fetches nothing again (ADR 0001).
      if (
        resumable(job) &&
        job.input.pageLimit > journalAbove &&
        job.allowed &&
        !job.cancelRequested &&
        now - job.started < auditRunBudget(job.input) &&
        (await tx.transaction((inner) => work.resumeCrawl(inner, lease, effectId)).catch(() => false))
      ) {
        const replay = await work.readCrawlBatch(tx, lease, effectId, 0)
        return {
          action: 'run',
          effectId,
          input: job.input,
          resumable: true,
          replay,
          started: job.started,
          target: target(job),
        } as const
      }
      if (localRead(job)) {
        // A lost process leaves at most a stored interim report of the same effect.
        if (await publishInterim(tx, lease, job, now, randomUUID())) return null
        await work.interruptLocal(tx, lease, now)
        return null
      }
      if (reconciliation(job.dispatch.since, now).expires) {
        await work.stop(tx, lease, now, 'unresolved', 'timed_out')
        return null
      }
      return { action: 'lookup', effectId: job.dispatch.effectId, input: job.input } as const
    }
    if (!job.allowed || now - job.started >= hour) {
      await work.stop(tx, lease, now, 'blocked', job.allowed ? 'timed_out' : 'access_changed')
      return null
    }
    if (job.input.packageId && !(await work.canCompare(tx, lease))) {
      await work.stop(tx, lease, now, 'failed', 'check_failed')
      return null
    }
    const effectId = randomUUID()
    if (job.input.mode === 'export') {
      const data = await work.readExport(tx, lease)
      if (!data) {
        await work.stop(tx, lease, now, 'failed', 'timed_out')
        return null
      }
      await work.dispatch(tx, lease, now, effectId)
      return { action: 'export', effectId, data } as const
    }
    await work.dispatch(tx, lease, now, effectId)
    return {
      action: 'run',
      effectId,
      freeSample: job.price === 0 && job.input.mode === 'sample',
      input: job.input,
      resumable: resumable(job),
      replay: [] as Record<string, unknown>[],
      started: job.started,
      target: target(job),
    } as const
  })
}
function target(job: work.LeasedJob): AuditTarget {
  const {
    workspaceId,
    organizationId,
    domain,
    accessRevision,
    origin,
    approvalId,
    publicApprovalId,
    sampleTitle,
    sampleDescription,
    subdomains,
  } = job
  return {
    subdomains,
    workspaceId,
    organizationId,
    domain,
    accessRevision,
    origin,
    approvalId,
    publicApprovalId,
    sampleTitle,
    sampleDescription,
  }
}

export function complete(db: Database, lease: work.Lease, now: number, value: unknown) {
  return finish(db, lease, now, value)
}
// `stopped` holds this worker's last confirmed checkpoint after its own shutdown or
// time limit. It never comes from a receipt or a database read.
function finish(db: Database, lease: work.Lease, now: number, value: unknown, stopped?: CrawlData) {
  return work.locked(db, lease, async (tx, job) => {
    const intent = job.dispatch
    if (!intent) throw new Error('Missing dispatch')
    if (job.cancelRequested && localRead(job)) {
      await work.stop(tx, lease, now, 'cancelled', null)
      return
    }
    const schedule = reconciliation(intent.since, now)
    if (schedule.expires) {
      await work.stop(tx, lease, now, 'unresolved', 'timed_out')
      return
    }
    if (job.input.mode === 'http' && job.price === 0) {
      const result = FailedFetch.safeParse(value)
      if (result.success && intent.effectId === result.data.effectId) {
        // The journal keeps the fetched pages for the next worker.
        if (await waits(tx, lease, job, now)) return
        if (!job.allowed) {
          await work.stop(tx, lease, now, 'blocked', 'access_changed', result.data.id)
          return
        }
        if (stopped && (await publishInterim(tx, lease, job, now, result.data.id, stopped))) return
        const reason = result.data.failure
        await work.stop(
          tx,
          lease,
          now,
          'failed',
          reason === 'denied'
            ? 'fetch_denied'
            : reason === 'dns'
              ? 'dns_failed'
              : reason === 'redirect'
                ? 'redirect_foreign'
                : reason,
          result.data.id,
        )
        return
      }
    }
    const parsed = Receipt.safeParse(value)
    if (!parsed.success || parsed.data.effectId !== intent.effectId || parsed.data.charge > job.price) {
      if (localRead(job)) {
        await work.interruptLocal(tx, lease, now)
        return
      }
      await work.defer(tx, lease, now, schedule.next, schedule.alert && !intent.alerted)
      return
    }
    const { metrics, charge, id, details, crawl, render, device, external } = parsed.data
    if (job.cancelRequested) {
      await work.stop(tx, lease, now, 'cancelled', null, id, charge)
      return
    }
    if (!job.allowed) {
      await work.stop(tx, lease, now, 'blocked', 'access_changed', id, charge)
      return
    }
    if (job.input.packageId && !(await work.canCompare(tx, lease))) {
      await work.stop(tx, lease, now, 'failed', 'check_failed', id, charge)
      return
    }
    // Resource checks additionally need the confirmed public approval of this job.
    if (
      rejected(job.input, metrics, details, crawl, parsed.data.profiles) ||
      (job.input.assets && (job.publicApprovalId == null || job.approvalId != null))
    ) {
      await work.stop(tx, lease, now, 'failed', 'check_failed', id, charge)
      return
    }
    if (details && job.input.mode === 'http' && !job.input.render) {
      await confirmResponses(tx, lease, details)
      Object.assign(metrics, summarize(details, metrics.coverage))
    }
    await work.publish(
      tx,
      lease,
      job,
      now,
      metrics,
      id,
      charge,
      details,
      false,
      crawlLog(details, crawl),
      deriveLinks,
      details && render && !job.input.render ? render : undefined,
      details && device && !job.input.render && !job.input.packageId ? device : undefined,
      external,
      parsed.data.profiles,
    )
  })
}

// The stored request log: mode, stop reason and pauses of the run and per page
// [fetched at, duration, redirects, tries, rendered]. Only for a report with pages.
function crawlLog(details: CrawlData | undefined, crawl: CrawlReport | undefined) {
  if (!details || !crawl) return undefined
  const rendered = details.rendering === 'rendered'
  return {
    mode: crawl.mode,
    stop: crawl.stop ?? null,
    paused: crawl.paused,
    throttled: crawl.throttled,
    blocked: crawl.blocked,
    blockedPaths: crawl.blockedPaths,
    failed: crawl.failed ?? 0,
    failedPages: crawl.failedPages ?? [],
    variantsSkipped: crawl.variantsSkipped ?? 0,
    sitemapUnchecked: crawl.sitemapUnchecked ?? null,
    pages: crawl.log.map((entry, index) =>
      entry ? [...entry, rendered && !details.pages[index]?.facts?.renderFailure ? 1 : 0] : null,
    ),
  }
}
export async function processAudit(
  db: Database,
  source: AuditSource,
  id: OperationId,
  clock: () => number = Date.now,
  shutdown?: AbortSignal,
) {
  const lease = await work.claim(db, id, clock())
  if (!lease) return
  const step = await prepare(db, lease, clock())
  if (!step) return
  if (step.action === 'export') {
    const { details, coverage, profiles } = step.data
    await complete(db, lease, clock(), {
      id: randomUUID(),
      effectId: step.effectId,
      charge: 0,
      details,
      profiles,
      metrics: summarize(details, coverage),
    } satisfies Receipt)
    return
  }
  const http = step.action === 'run' && step.input.mode === 'http'
  const cancel = new AbortController()
  // The run budget counts from the first claim. A continued run keeps the remainder.
  const remaining =
    step.action === 'run' && http
      ? Math.max(1000, step.started + auditRunBudget(step.input) - clock())
      : 5000
  const timeout = AbortSignal.timeout(remaining)
  const signal = AbortSignal.any([cancel.signal, timeout, ...(shutdown ? [shutdown] : [])])
  const saving: Promise<boolean>[] = []
  // The validated copy of the last checkpoint the database confirmed for this generation.
  let confirmed: CrawlData | undefined
  const run = step.action === 'run' && step.resumable ? step : undefined
  // Each fetched path is written in queue order. A lost process repeats at most
  // the requests in flight, one per parallel connection.
  const crawl = run
    ? {
        journal:
          run.input.pageLimit > journalAbove
            ? {
                replay: run.replay,
                read: (seq: number) =>
                  db.process((tx) => work.readCrawlBatch(tx, lease, run.effectId, seq)),
                record: (seq: number, entry: JournalEntry) =>
                  work
                    .saveCrawl(db, lease, run.effectId, seq, entry)
                    .catch(() => false)
                    .then(async (kept) => {
                      if (!kept && !signal.aborted && !(await work.renew(db, lease).catch(() => false)))
                        cancel.abort()
                      return kept
                    }),
              }
            : undefined,
        // One row per operation, overwritten about every three seconds.
        pulse:
          run.input.pageLimit > journalAbove
            ? (state: CrawlPulse) =>
                work.saveCrawlPulse(db, lease, run.effectId, state).catch(() => false)
            : undefined,
        // Leave time for the last request, the analysis and the publication.
        stopAt: clock() + Math.max(0, remaining - 30_000),
      }
    : undefined
  // A failed save continues within the existing limits. A lost lease or permission stops the run.
  const save = run
    ? (value: CrawlData) => {
        if (signal.aborted) return Promise.resolve(false)
        const parsed = CrawlData.safeParse(value).data
        const pending = (
          parsed && !rejected(run.input, summarize(parsed, 'partial'), parsed)
            ? work.saveProgress(db, lease, run.effectId, parsed)
            : Promise.resolve(false)
        )
          .catch(() => false)
          .then(async (kept) => {
            if (kept) confirmed = parsed
            else if (!signal.aborted && !(await work.renew(db, lease).catch(() => false))) cancel.abort()
            return kept
          })
        saving.push(pending)
        return pending
      }
    : undefined
  let refreshing: Promise<void> | undefined
  const keepAlive = http
    ? setInterval(() => {
        if (signal.aborted) return
        refreshing ??= work
          .renew(db, lease)
          .then((extended) => {
            if (!extended) cancel.abort()
          })
          .catch(() => cancel.abort())
          .finally(() => {
            refreshing = undefined
          })
      }, 2000)
    : undefined
  let receipt: unknown
  let action: Promise<unknown> | undefined
  let stopped = false
  // Keep the lease bounded even when an adapter ignores cancellation.
  const interrupted = Promise.withResolvers<never>()
  const abort = () => interrupted.reject(new Error('Audit stopped'))
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    action =
      step.action === 'run'
        ? source.run(
            step.effectId,
            step.input,
            signal,
            step.target,
            () => (signal.aborted ? Promise.resolve(false) : work.renew(db, lease)),
            save,
            crawl,
          )
        : source.lookup(step.effectId, signal)
    receipt = await Promise.race([action, interrupted.promise])
  } catch {
    // Only this worker's own shutdown or time limit may publish a stored interim report.
    stopped = http && !cancel.signal.aborted && (timeout.aborted || !!shutdown?.aborted)
    receipt = http
      ? {
          id: randomUUID(),
          effectId: step.effectId,
          failure: shutdown?.aborted ? 'interrupted' : 'unreachable',
        }
      : null
  } finally {
    signal.removeEventListener('abort', abort)
    clearInterval(keepAlive)
    await refreshing
    await Promise.all(saving)
  }
  // A controlled shutdown leaves a confirmed public HTML audit to the next worker,
  // which continues the journal of the same effect without fetching it again.
  if (crawl?.journal && shutdown?.aborted && !cancel.signal.aborted && !timeout.aborted) return
  // Without a confirmed checkpoint, or after a lost lease or permission, a stopped run ends as before.
  const publish = () =>
    finish(db, lease, clock(), receipt, stopped && !cancel.signal.aborted ? confirmed : undefined)
  if (!('freeSample' in step && step.freeSample)) return publish()
  try {
    await work.finishSample(db, lease, step.effectId, clock, publish)
  } finally {
    // Aborting a source does not prove that it stopped using its slot.
    if (signal.aborted) await action?.catch(() => undefined)
  }
}
// Link metrics of runs published before they were stored (audit_link_metrics.sql).
export function fillLinkMetrics(db: Database) {
  return work.fillLinkMetrics(db, deriveLinks)
}
export async function reconcile(db: Database, source: AuditSource, clock: () => number = Date.now) {
  const skipped: OperationId[] = []
  const errors: unknown[] = []
  for (;;) {
    const batch = await work.due(db, clock(), skipped)
    for (const id of batch) {
      try {
        await processAudit(db, source, id, clock)
      } catch (error) {
        errors.push(error)
      }
      skipped.push(id)
    }
    if (batch.length < 50) break
  }
  if (errors.length) throw new AggregateError(errors, 'Reconciliation incomplete')
}

export {
  processKeywordOrder,
  resumeKeywordOrders,
  resumeAccountOrders,
  checkedSource,
  type KeywordSource,
} from './keyword-worker.ts'
export { finishPurchases } from './purchase-stop.ts'
export { reviewDiscoveryReceipt } from './keyword-discovery-review.ts'
export { redeliverBlockedOrder, redeliverKeywordOrder } from './keyword-redelivery.ts'
export { reconcileKeywordReceipt } from './keyword-reconciliation.ts'
export { processAreaSchedule, redeliverAreaRun } from './area-dispatch.ts'
export { processVisibilityApps, type AppAccounts } from './visibility-app-orders.ts'
export {
  enqueueDueAutomationDeliveries,
  processAutomationDelivery,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from './automation.ts'
export {
  noticeLostVolume,
  noticeOperator,
  noticeVisibility,
  noticeWebmasters,
  reportOutage,
  warnAgreements,
  sendOperatorReport,
  warnSupply,
  operatorMail,
  operatorRemedies,
} from './operator-notice.ts'
