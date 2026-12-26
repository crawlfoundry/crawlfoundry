import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { PgBoss } from 'pg-boss'
import { AuditId, Cents, OperationId, type PackageId } from '@crawlfoundry/contracts/access'
import type { ExportAnalysis } from '@crawlfoundry/contracts/evidence'
import {
  PublicStatus,
  SiteCrawlStatus,
  type PublicApproval,
  type AuditJobInput,
} from '@crawlfoundry/contracts/audit'
import { PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import { operations } from './schema.ts'
import { changed, type Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { enqueue } from './queue.ts'
import { randomUUID } from 'node:crypto'

const RequestState = z.strictObject({
  conflict: z.boolean(),
  operationId: OperationId.nullable(),
  rejected: z.boolean(),
})
export async function lockRequest(tx: Tx, s: Scope, key: string, hash: string) {
  const result = await tx.execute(sql`SELECT jobs.lock_request(${s.site},${key},${hash}) AS decision`)
  return RequestState.parse(result.rows[0]?.decision)
}
export async function replayImport(tx: Tx, s: Scope, key: string, hash: string) {
  const result = await tx.execute(sql`SELECT jobs.replay_import(${s.site},${key},${hash}) AS decision`)
  return RequestState.nullable().parse(result.rows[0]?.decision)
}
export async function publicStatus(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.public_https_status(${s.site}) AS value`)
  return PublicStatus.parse(result.rows[0]?.value)
}
export async function publicRecheckMatches(tx: Tx, s: Scope, task: PackageId, rendered: boolean) {
  const result = await tx.execute(
    sql`SELECT data.public_recheck_matches(${s.site},${task},${rendered}) AS ok`,
  )
  return z.boolean().parse(result.rows[0]?.ok)
}
export async function revokePublic(tx: Tx, s: Scope, p: PublicApproval) {
  const result = await tx.execute(
    sql`SELECT app.revoke_public_https(${s.site},${p.approvalId},${p.version},${p.origin}) AS ok`,
  )
  return z.boolean().parse(result.rows[0]?.ok)
}
export async function claimPublic(tx: Tx, s: Scope, p: PublicApproval, key: string) {
  const result = await tx.execute(
    sql`SELECT app.claim_public_https(${s.site},${p.approvalId},${p.version},${p.origin},${key}) AS value`,
  )
  return z
    .union([
      z.literal('limit'),
      z.strictObject({
        lease: z.uuid(),
        sourceId: z.uuid().nullable(),
        extended: z.literal(true).optional(),
      }),
    ])
    .nullable()
    .parse(result.rows[0]?.value)
}
export async function fileResult(tx: Tx, s: Scope, lease: string) {
  const result = await tx.execute(sql`SELECT app.file_result(${s.site},${lease}) AS state`)
  return z
    .enum(['pending', 'checking', 'verified', 'unavailable'])
    .nullable()
    .parse(result.rows[0]?.state)
}
export async function pendingPublic(tx: Tx, s: Scope, lease: string) {
  const result = await tx.execute(sql`SELECT app.pending_public_https(${s.site},${lease}) AS ok`)
  return z.boolean().parse(result.rows[0]?.ok)
}
export async function releasePublic(tx: Tx, s: Scope, lease: string) {
  await tx.execute(sql`SELECT app.release_public_https(${s.site},${lease})`)
}
// The site crawl of the calling member. The database derives the origin from the
// workspace and keeps or renews the member's internal site approval.
export async function claimSiteCrawl(tx: Tx, s: Scope, key: string) {
  const result = await tx.execute(sql`SELECT app.claim_site_crawl(${s.site},${key}) AS value`)
  return z
    .union([z.enum(['offline', 'unavailable', 'busy', 'limit']), z.strictObject({ lease: z.uuid() })])
    .parse(result.rows[0]?.value)
}
export async function siteCrawlRefusal(tx: Tx, s: Scope, feature?: 'content' | 'reports' | 'knowledge') {
  const allowed = feature ? sql`app.module_site(${feature},false)=${s.site}::uuid` : sql`true`
  const result = await tx.execute(
    sql`SELECT CASE WHEN ${allowed} THEN app.site_crawl_refusal() ELSE 'unavailable' END AS value`,
  )
  return z.enum(['unavailable', 'not_configured']).nullable().parse(result.rows[0]?.value)
}
const SiteCrawlRow = SiteCrawlStatus.extend({ origin: z.string().nullable() })
export async function siteCrawlStatus(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.site_crawl_status(${s.site}) AS value`)
  const row = SiteCrawlRow.parse(result.rows[0]?.value)
  // Only a public HTTPS name the fetch service accepts can be crawled.
  return SiteCrawlStatus.parse({
    ...row,
    origin: PublicHttpsOrigin.safeParse(row.origin).success ? row.origin : null,
  })
}
// The crawl of this website that is on its way. The next one has to wait for it.
export async function runningCrawl(tx: Tx, s: Scope) {
  const rows = await tx
    .select({ id: operations.id })
    .from(operations)
    .where(
      and(
        eq(operations.workspaceId, s.site),
        inArray(operations.status, ['queued', 'running', 'acceptance_unknown']),
        sql`${operations}.public_https_approval_id IS NOT NULL`,
      ),
    )
    .limit(1)
  return rows.map(({ id }) => id)
}
export async function pinPublic(tx: Tx, lease: string) {
  await tx.execute(sql`SELECT set_config('cf.public_lease',${lease},true)`)
}
// Plan 13a. Records that a just admitted public HTML crawl includes subdomains. The
// function refuses any other job (crawl_hosts.sql).
export async function includeSubdomains(tx: Tx, operationId: string) {
  await tx.execute(sql`SELECT jobs.include_subdomains(${operationId}::uuid)`)
}
export const ComputeRates = z.strictObject({
  version: z.int().positive(),
  pagesPer1000: z.int().positive(),
  renderedPer1000: z.int().positive(),
  lighthousePer100: z.int().nonnegative(),
})
export type ComputeRates = z.infer<typeof ComputeRates>
// The active price of our own computing. Null: crawls are free here.
export async function computeRates(tx: Tx) {
  const result = await tx.execute(sql`SELECT billing.compute_rates() AS value`)
  return ComputeRates.nullable().parse(result.rows[0]?.value ?? null)
}
const BudgetState = z.strictObject({
  price: Cents,
  priceVersion: z.int().positive(),
  available: Cents,
  limits: z.array(
    z.strictObject({
      id: z.uuid(),
      window: z.string(),
      unit: z.enum(['jobs', 'pages', 'cents']),
      remaining: z.int(),
    }),
  ),
  // The active price of our own computing, null when crawls are free (compute_price.sql).
  compute: ComputeRates.nullable(),
  // Page limit of the free first audit, null without one (welcome_live.sql).
  freePages: z.int().positive().nullable(),
})
export async function lockResources(tx: Tx, s: Scope, clock: () => number) {
  // Waiting for the wallet or a shared limit can cross UTC midnight.
  // The second pass holds all parent locks and selects the new counters.
  let now = clock()
  for (let attempt = 0; attempt < 2; attempt++) {
    const day = Math.floor(now / 86400000)
    const result = await tx.execute(
      sql`SELECT billing.admission_state(${s.site},${s.org},${s.customer},${now}) AS state`,
    )
    now = clock()
    if (day === Math.floor(now / 86400000)) return { ...BudgetState.parse(result.rows[0]?.state), day }
  }
  throw new Error('Unstable admission clock')
}
export async function decline(tx: Tx, s: Scope, key: string) {
  await tx.execute(sql`SELECT jobs.decide(${s.site},${key},NULL)`)
}
export async function stage(tx: Tx, s: Scope, id: OperationId, result: ExportAnalysis) {
  await tx.execute(sql`SELECT data.stage_export(${s.site},${id},${JSON.stringify(result)}::jsonb)`)
}
export async function record(
  tx: Tx,
  queue: PgBoss,
  s: Scope,
  key: string,
  input: AuditJobInput,
  now: number,
  state: z.infer<typeof BudgetState>,
  compute?: { priceVersion: number; maximumCents: number; labCents: number; lighthouseUrls: number },
) {
  const id = OperationId.parse(randomUUID())
  await tx.insert(operations).values({
    id,
    organizationId: s.org,
    workspaceId: s.site,
    customerId: s.customer,
    actor: s.actor,
    input,
    createdAt: now,
    status: 'queued',
    resultId: AuditId.parse(randomUUID()),
    price: state.price,
    priceVersion: state.priceVersion,
    ...(compute && {
      computeVersion: compute.priceVersion,
      computeMaximum: compute.maximumCents,
      computeLab: compute.labCents,
      computeLabUrls: compute.lighthouseUrls,
    }),
    accessRevision: s.stamp,
  })
  await tx.execute(sql`SELECT billing.reserve(${id})`)
  await tx.execute(sql`SELECT jobs.decide(${s.site},${key},${id})`)
  await changed(tx, s.site)
  await enqueue(tx, queue, id, input.mode === 'http')
  return id
}
