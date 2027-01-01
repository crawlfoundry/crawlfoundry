import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { ExportAnalysis, CrawlData, RenderSummary } from '@crawlfoundry/contracts/evidence'
import { DeviceSummary } from '@crawlfoundry/contracts/devices'
import type { ExternalTargets } from '@crawlfoundry/contracts/external-links'
import { OperationId } from '@crawlfoundry/contracts/access'
import { CrawlPulse } from '@crawlfoundry/contracts/audit-crawl-log'
import { AuditJobInput, type Operation, type AuditSummary } from '@crawlfoundry/contracts/audit'
import { sqlState, StorageError, type Database, type Tx } from './connection.ts'
import { operations, intents, workspaces, results } from './schema.ts'
import { changed } from './access.ts'
import { reachSchema } from './audit-insights.ts'

export type Lease = { id: OperationId; generation: number }
export async function due(db: Database, now: number, skip: OperationId[] = []) {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT id FROM jobs.due(${now},${JSON.stringify(skip)}::jsonb)`)
    return result.rows.map((row) => OperationId.parse(row.id))
  })
}
async function claimIn(tx: Tx, id: OperationId, now: number) {
  const result = await tx.execute(sql`SELECT jobs.claim(${id},${now}) AS generation`)
  const generation = z.int().positive().nullable().parse(result.rows[0]?.generation)
  return generation === null ? null : { id, generation }
}
export function claim(db: Database, id: OperationId, now: number) {
  return db.process((tx) => claimIn(tx, id, now))
}
export async function cleanup(db: Database) {
  // Open registrations after seven days, attempt counters after a day (registration.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT app.sweep_registration()`)
  })
  // Programs that registered and never got a connection (agent_oauth.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT app.sweep_oauth()`)
  })
  // The record of calls by programs after 90 days (agent_connections.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT app.sweep_grant_calls()`)
  })
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT billing.sweep_welcome()`)
  })
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT data.sweep()`)
  })
  // Competitor sums of changed ranking days and result retention (rankings_model.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT data.rank_maintain()`)
  })
  // Domain profile retention: 36 months of figures, raw documents compacted (domain_profile.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT data.domain_maintain()`)
  })
  // The same for result pages, checks, trends and reviews bought without a research (market_retention.sql).
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT data.market_maintain()`)
  })
  // Undecided requests, used codes and retired keys of connected installations.
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT billing.connect_links_sweep()`)
  })
  // Release workspace locks before taking a payer and its beneficiary locks.
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT billing.expire_due_gifts()`)
  })
}
// The fetch service accepts per-job origins of site crawls. Sent with every heartbeat.
export async function markSiteCrawl(db: Database, ready: boolean) {
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT app.mark_site_crawl(${ready})`)
  })
}
export async function canCompare(tx: Tx, lease: Lease) {
  const query = await tx.execute(sql`SELECT jobs.can_compare(${lease.id}) AS permitted`)
  return query.rows[0]?.permitted === true
}
export async function renew(db: Database, lease: Lease) {
  return db.process(async (tx) =>
    z
      .boolean()
      .parse(
        (await tx.execute(sql`SELECT jobs.extend_http(${lease.id},${lease.generation}) AS extended`))
          .rows[0]?.extended,
      ),
  )
}
async function inspect(tx: Tx, lease: Lease) {
  const bound = await tx.execute(sql`SELECT jobs.bind(${lease.id},${lease.generation}) AS allowed`)
  const allowed = z.boolean().parse(bound.rows[0]?.allowed)
  const [job] = await tx
    .select({
      workspaceId: operations.workspaceId,
      domain: workspaces.domain,
      origin: sql<
        string | null
      >`case when ${operations.publicHttpsApprovalId} is not null then 'https://' || ${workspaces.domain} else ${workspaces.origin} end`,
      approvalId: operations.httpsApprovalId,
      publicApprovalId: operations.publicHttpsApprovalId,
      sampleTitle: workspaces.sampleTitle,
      sampleDescription: workspaces.sampleDescription,
      // Plan 13a. The member chose to include subdomains (crawl_hosts.sql).
      subdomains: sql<boolean>`coalesce(jobs.crawl_subdomains(${operations.id}), false)`,
      organizationId: operations.organizationId,
      accessRevision: operations.accessRevision,
      resultId: operations.resultId,
      input: operations.input,
      price: operations.price,
      started: operations.startedAt,
      cancelRequested: sql<boolean>`${operations.cancelRequestedAt} is not null`,
      dispatch: {
        effectId: intents.effectId,
        since: intents.createdAt,
        attempts: intents.attempts,
        alerted: intents.alerted,
      },
    })
    .from(operations)
    .innerJoin(workspaces, eq(workspaces.id, operations.workspaceId))
    .leftJoin(intents, eq(intents.operationId, operations.id))
    .where(eq(operations.id, lease.id))
  if (!job || job.started === null) throw new Error('Missing leased operation')
  const input = AuditJobInput.parse(job.input)
  const permitted =
    allowed &&
    (!(input.render || input.sitemap || input.scope || input.assets) ||
      (job.publicApprovalId !== null && job.approvalId === null)) &&
    // Subdomains belong only to a free, owner-confirmed public HTML crawl of links.
    (!job.subdomains ||
      (job.publicApprovalId !== null &&
        job.approvalId === null &&
        job.price === 0 &&
        input.mode === 'http' &&
        !input.render &&
        !input.packageId &&
        !input.crawl))
  return { ...job, allowed: permitted, started: job.started, input }
}
export type LeasedJob = Awaited<ReturnType<typeof inspect>>
export async function locked<T>(
  db: Database,
  lease: Lease,
  run: (tx: Tx, job: LeasedJob) => Promise<T>,
) {
  return db.process(async (tx) => run(tx, await inspect(tx, lease)))
}
export async function readExport(tx: Tx, lease: Lease) {
  const result = await tx.execute(sql`SELECT data.read_export(${lease.id},${lease.generation}) AS value`)
  return ExportAnalysis.nullable().parse(result.rows[0]?.value)
}
export async function dispatch(tx: Tx, lease: Lease, now: number, effectId: string) {
  await tx.execute(sql`SELECT jobs.dispatch(${lease.id},${lease.generation},${now},${effectId})`)
}
export async function interruptLocal(tx: Tx, lease: Lease, now: number) {
  await tx.execute(sql`SELECT jobs.interrupt_local(${lease.id},${lease.generation},${now})`)
}
// Only retry the rolled-back publication, never the source. If the lease
// really expired, claim and close that exact free sample in one transaction
// before the worker hands its slot to the next delivery.
export async function finishSample(
  db: Database,
  lease: Lease,
  effect: string,
  clock: () => number,
  publish: () => Promise<void>,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await publish()
    } catch (error) {
      const cancelled = sqlState(error) === '57014'
      if (cancelled && attempt === 0) continue
      if (!cancelled && !(error instanceof StorageError && error.code === 'forbidden')) throw error
      return db.process(async (tx) => {
        const now = clock()
        const next = await claimIn(tx, lease.id, now)
        if (!next || next.generation !== lease.generation + 1) throw error
        const job = await inspect(tx, next)
        if (job.price !== 0 || job.input.mode !== 'sample' || job.dispatch?.effectId !== effect)
          throw error
        if (job.cancelRequested) await stop(tx, next, now, 'cancelled', null)
        else await interruptLocal(tx, next, now)
      })
    }
  }
}
export async function defer(tx: Tx, lease: Lease, now: number, next: number, alert: boolean) {
  await tx.execute(sql`SELECT jobs.defer(${lease.id},${lease.generation},${now},${next},${alert})`)
}
export async function stop(
  tx: Tx,
  lease: Lease,
  now: number,
  status: 'blocked' | 'failed' | 'unresolved' | 'cancelled',
  reason: Operation['reason'],
  receipt: string | null = null,
  actual = 0,
) {
  await tx.execute(
    sql`SELECT jobs.finish(${lease.id},${lease.generation},${status},${reason},${now},${receipt},${actual})`,
  )
}
// Encode bounded slices instead of holding a second report-sized JS string.
// PostgreSQL still receives a single document in the publishing transaction.
function reportBytes({ pages, links, ...header }: CrawlData) {
  const parts = [Buffer.from(JSON.stringify(header).slice(0, -1))]
  function append(name: string, rows: readonly unknown[]) {
    parts.push(Buffer.from(',"' + name + '":['))
    for (let i = 0; i < rows.length; i += 512) {
      const body = JSON.stringify(rows.slice(i, i + 512)).slice(1, -1)
      parts.push(Buffer.from(i ? ',' + body : body))
    }
    parts.push(Buffer.from(']'))
  }
  append('pages', pages)
  append('links', links)
  parts.push(Buffer.from('}'))
  return Buffer.concat(parts)
}

// Keeps the single checkpoint of a confirmed free public HTML audit. Any other
// job, effect, generation or lost authorization stores nothing and returns false.
export async function saveProgress(db: Database, lease: Lease, effectId: string, details: CrawlData) {
  const report = CrawlData.safeParse(details)
  if (!report.success || !z.uuid().safeParse(effectId).success) return false
  return db.process(async (tx) => {
    const saved = await tx.execute(
      sql`SELECT jobs.save_progress(${lease.id},${lease.generation},${effectId},convert_from(${reportBytes(report.data)}::bytea,'UTF8')::jsonb) AS saved`,
    )
    return saved.rows[0]?.saved === true
  })
}
// Only a later generation of the same operation and active effect gets the checkpoint.
export async function readProgress(tx: Tx, lease: Lease, effectId: string) {
  if (!z.uuid().safeParse(effectId).success) return null
  const stored = await tx.execute(
    sql`SELECT jobs.read_progress(${lease.id},${lease.generation},${effectId}) AS details`,
  )
  return CrawlData.safeParse(stored.rows[0]?.details).data ?? null
}
// One crawl journal entry per fetched path of a confirmed free public HTML audit.
// Idempotent per position. Any other job, effect or lost authorization stores nothing.
export async function saveCrawl(
  db: Database,
  lease: Lease,
  effectId: string,
  position: number,
  entry: object,
) {
  if (!z.uuid().safeParse(effectId).success || !Number.isInteger(position)) return false
  return db.process(async (tx) => {
    const saved = await tx.execute(
      sql`SELECT jobs.save_crawl(${lease.id},${lease.generation},${effectId},${position},${JSON.stringify(entry)}::jsonb) AS saved`,
    )
    return saved.rows[0]?.saved === true
  })
}
// The live state of a journaled crawl, one row per operation. Same checks as the
// journal. Any other job, effect, generation or lost authorization stores nothing.
export async function saveCrawlPulse(db: Database, lease: Lease, effectId: string, state: CrawlPulse) {
  const parsed = CrawlPulse.safeParse(state)
  if (!parsed.success || !z.uuid().safeParse(effectId).success) return false
  return db.process(async (tx) => {
    const saved = await tx.execute(
      sql`SELECT jobs.save_crawl_pulse(${lease.id},${lease.generation},${effectId},${JSON.stringify(parsed.data)}::jsonb) AS saved`,
    )
    return saved.rows[0]?.saved === true
  })
}
// Only the fetch service of a site crawl is missing, for example right after a
// restart. Every other reason to refuse the job answers false.
export async function crawlWaiting(tx: Tx, lease: Lease) {
  const result = await tx.execute(
    sql`SELECT jobs.crawl_waiting(${lease.id},${lease.generation}) AS waiting`,
  )
  return result.rows[0]?.waiting === true
}
// Returns a reclaimed confirmed public HTML audit to running for the same open effect.
// Without a stored page it starts again, a bounded number of times.
export async function resumeCrawl(tx: Tx, lease: Lease, effectId: string) {
  if (!z.uuid().safeParse(effectId).success) return false
  const result = await tx.execute(
    sql`SELECT jobs.resume_crawl(${lease.id},${lease.generation},${effectId}) AS resumed`,
  )
  return result.rows[0]?.resumed === true
}
// Fetch the next journal window only after consuming the previous one.
export async function readCrawlBatch(tx: Tx, lease: Lease, effectId: string, start: number) {
  if (!z.uuid().safeParse(effectId).success || !Number.isInteger(start)) return []
  const stored = await tx.execute(
    sql`SELECT entry FROM jobs.crawl_batch(${lease.id},${lease.generation},${effectId},${start}) AS batch(entry)`,
  )
  return stored.rows.map(({ entry }) => z.record(z.string(), z.unknown()).parse(entry))
}
// The recorded entries of the same open effect in fetch order, for any bound generation.
export async function readCrawl(tx: Tx, lease: Lease, effectId: string) {
  if (!z.uuid().safeParse(effectId).success) return []
  const stored = await tx.execute(
    sql`SELECT jobs.read_crawl(${lease.id},${lease.generation},${effectId}) AS entries`,
  )
  return z
    .array(z.record(z.string(), z.unknown()))
    .catch([])
    .parse(stored.rows[0]?.entries ?? [])
}
export type CrawlLog = {
  mode: 'links' | 'sitemap' | 'list'
  stop: 'limit' | 'time' | 'throttled' | 'unreachable' | 'skipped' | null
  paused: number | null
  throttled: number | null
  blocked: number
  blockedPaths: string[]
  // Pages that failed after their retries, with up to 50 examples (crawl_leniency.sql).
  failed: number
  failedPages: { path: string; reason: 'unreachable' | 'dns' | 'redirect' }[]
  // Query variants beyond 50 per path that were not checked (crawl_query.sql).
  variantsSkipped: number
  sitemapUnchecked: number | null
  // [fetched at (UTC ms), duration (ms), redirects, tries, rendered 0 or 1] per page.
  pages: (number[] | null)[]
}
type Metrics = Pick<AuditSummary, 'coverage' | 'findingCount' | 'warningCount' | 'pagesChecked'>
// The link network of a published run, null beyond 500,000 links or 10,000
// pages, and the metrics the worker derives from it (audit_link_metrics.sql):
// [ordinal, click depth, click path parent, authority in tenths] for pages
// with a depth or an authority.
export type LinkGraph = Extract<z.infer<typeof reachSchema>, { overflow: false }>
export type LinkMetricsDoc = {
  overflow: boolean
  pages: [number, number | null, number | null, number | null][]
}
export type DeriveLinks = (graph: LinkGraph | null) => LinkMetricsDoc
function network(value: unknown) {
  const parsed = reachSchema.parse(value)
  return parsed.overflow ? null : parsed
}
// Runs published before audit_link_metrics.sql, newest first, a few per call.
// Each run is read and stored in its own transaction. Returns the stored count.
export async function fillLinkMetrics(db: Database, derive: DeriveLinks, size = 3) {
  const backlog = await db.process((tx) =>
    tx.execute(sql`SELECT workspace_id AS w,audit_id AS a FROM data.link_backlog(${size})`),
  )
  let stored = 0
  for (const row of backlog.rows) {
    const { w, a } = z.object({ w: z.uuid(), a: z.uuid() }).parse(row)
    const graph = await db.process((tx) =>
      tx.execute(sql`SELECT data.backfill_link_graph(${w},${a}) AS value`),
    )
    const value = graph.rows[0]?.value
    if (value == null) continue
    const doc = derive(network(value))
    const saved = await db.process((tx) =>
      tx.execute(
        sql`SELECT data.backfill_link_metrics(${w},${a},${JSON.stringify(doc)}::jsonb) AS saved`,
      ),
    )
    if (saved.rows[0]?.saved === true) stored++
  }
  return stored
}
export async function previousResponse(tx: Tx, lease: Lease, paths: string[]) {
  const result = await tx.execute(sql`SELECT path,ms FROM jobs.previous_response(
    ${lease.id},${lease.generation},${sql.param(paths)}::text[])`)
  return new Map(result.rows.map((r) => [z.string().parse(r.path), z.int().parse(r.ms)]))
}
export async function publish(
  tx: Tx,
  lease: Lease,
  job: LeasedJob,
  now: number,
  metrics: Metrics,
  receipt: string,
  capture: number,
  details?: CrawlData,
  interrupted = false,
  // Request log of the published pages in report order. See data.store_crawl.
  crawl?: CrawlLog,
  // Derives click depth, click path and authority once per run.
  links?: DeriveLinks,
  // Rule set 11. How the site crawl rendered its pages. See data.store_render.
  render?: RenderSummary,
  // Rule set 13. Which pages the site crawl also fetched as desktop. See data.store_device.
  device?: DeviceSummary,
  // Rule set 10. Every external address with its status. See data.store_external.
  external?: ExternalTargets,
  profiles?: (string | null)[],
) {
  if (!job.dispatch) throw new Error('Missing capture time')
  if (interrupted && !details) throw new Error('Missing interim report')
  // Large runs publish longer than a lease lasts. See jobs.hold_publication.
  if (details) await tx.execute(sql`SELECT jobs.hold_publication(${lease.id},${lease.generation})`)
  const revision = await changed(tx, job.workspaceId)
  await tx.insert(results).values({
    id: job.resultId,
    operationId: lease.id,
    workspaceId: job.workspaceId,
    domain: job.domain,
    revision,
    source: details?.rendering === 'rendered' ? 'rendered' : job.input.mode,
    checkedAt: job.dispatch.since,
    pageLimit: job.input.pageLimit,
    nextAction: metrics.findingCount ? 'review_findings' : 'repeat_audit',
    pagesChecked: metrics.pagesChecked,
    coverage: metrics.coverage,
    findingCount: metrics.findingCount,
    warningCount: metrics.warningCount,
    internalTrace: receipt,
    ruleVersion: details?.ruleVersion ?? null,
    normalization: details?.normalization ?? null,
    interrupted,
  })
  if (details) {
    await tx.execute(
      sql`SELECT data.store_pages(${lease.id},convert_from(${reportBytes(details)}::bytea,'UTF8')::jsonb)`,
    )
    // Metrics are derived data. A failure leaves the run to the backfill.
    if (links)
      await tx
        .transaction(async (inner) => {
          const graph = await inner.execute(sql`SELECT data.link_graph(${lease.id}) AS value`)
          const doc = links(network(graph.rows[0]?.value))
          await inner.execute(
            sql`SELECT data.store_link_metrics(${lease.id},${JSON.stringify(doc)}::jsonb)`,
          )
        })
        .catch(() => undefined)
  }
  await tx.execute(
    sql`SELECT data.store_content_scores(${lease.id},${lease.generation},${JSON.stringify(profiles ?? [])}::jsonb)`,
  )
  // The log is secondary. A rejected log never blocks the report it describes.
  if (details && crawl && !interrupted)
    await tx
      .transaction((inner) =>
        inner.execute(sql`SELECT data.store_crawl(${lease.id},${JSON.stringify(crawl)}::jsonb)`),
      )
      .catch(() => undefined)
  // The render summary is secondary like the log. Per-page differences are page facts.
  const summary = render && RenderSummary.safeParse(render).data
  if (details && summary && !interrupted)
    await tx
      .transaction((inner) =>
        inner.execute(sql`SELECT data.store_render(${lease.id},${JSON.stringify(summary)}::jsonb)`),
      )
      .catch(() => undefined)
  const devices = device && DeviceSummary.safeParse(device).data
  if (details && devices && !interrupted)
    await tx
      .transaction((inner) =>
        inner.execute(sql`SELECT data.store_device(${lease.id},${JSON.stringify(devices)}::jsonb)`),
      )
      .catch(() => undefined)
  if (details && external && !interrupted)
    await tx
      .transaction((inner) =>
        inner.execute(sql`SELECT data.store_external(${lease.id},${JSON.stringify(external)}::jsonb)`),
      )
      .catch(() => undefined)
  await tx.execute(
    sql`SELECT jobs.finish(${lease.id},${lease.generation},'completed',NULL,${now},${receipt},${capture})`,
  )
}
export async function lateReceipt(db: Database, effect: string, receipt: string, cost: number) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.late_receipt(${effect},${receipt},${cost}) AS stored`,
    )
    return z.boolean().parse(result.rows[0]?.stored)
  })
}
