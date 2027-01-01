import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { AuditJobInput, Operation } from '@crawlfoundry/contracts/audit'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { SnapshotInfo } from '@crawlfoundry/contracts/documents'
import { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { MarketReport } from '@crawlfoundry/contracts/market-reports'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const instant = z.coerce.number().int()
const purchase = z.object({
  key: z.string(),
  kind: z.enum(['domainSnapshot', 'marketLinks']),
  status: z.enum(['queued', 'checking', 'completed', 'failed', 'unresolved', 'cancelled']),
  at: instant,
  detail: z.object({
    domain: SnapshotInfo.shape.domain,
    market: SnapshotInfo.shape.market,
    from: z.iso.date(),
    to: z.iso.date(),
    rows: z.int(),
    report: MarketReport.optional(),
    failure: MarketFailure.nullable(),
    sentAt: z.int().nullable(),
    finishedAt: z.int().nullable(),
    maximumCents: z.int(),
    chargedCents: z.int().nullable(),
    actualUsd: z.string().nullish(),
    budget: z.object({ usedCents: z.int().nullable() }).nullish(),
    bundle: OrderBundle.optional(),
  }),
})
const ranking = z.object({
  operation_id: z.uuid(),
  at: instant,
  kind: z.enum(['serp', 'tracking']),
  depth: RankDepth,
  running: z.boolean(),
  charged: z.int().nullable(),
  external: z.string().nullable(),
  // How many keywords the order had, and its dollars in euros at the rate of that order.
  ordered: z.int().nullable(),
  used: z.int().nullable(),
  items: z.array(
    z.object({ id: KeywordId, version: z.int(), phrase: z.string(), tracked: z.boolean() }),
  ),
})
const crawl = z.object({
  at: instant,
  status: Operation.shape.status,
  reason: Operation.shape.reason,
  input: AuditJobInput,
  free: z.boolean(),
})
const outage = z.strictObject({ since: z.int(), nextAt: z.int() }).nullable()
export async function supplierOutage(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT jobs.supplier_outage() AS value`)
  return outage.parse(rows[0]?.value ?? null)
}
export type MissedPurchase = z.infer<typeof purchase>
export type MissedRanking = z.infer<typeof ranking>
export type MissedCrawl = z.infer<typeof crawl>

// The projections of the order list decide who sees a purchase, so a reader or a
// disabled module gets none here either. Only data that failed at least once in
// the period is returned, with every order for it, newest first.
export async function orderAttention(tx: Tx, s: Scope, since: number) {
  const purchases = await tx.execute(sql`
    SELECT key,kind,status,created_at AS at,detail FROM (
      SELECT *,bool_or(status='failed') OVER (PARTITION BY key) AS missed FROM (
        SELECT kind,status,created_at,operation_id,detail,concat_ws(' ',kind,detail->>'domain',detail->'report',
          CASE WHEN kind='domainSnapshot' OR detail->>'simulated'='true' THEN detail->'market' END) AS key
        FROM jobs.purchase_entries(${s.site}::uuid,NULL,false)
        WHERE kind IN ('domainSnapshot','marketLinks') AND created_at>=${since}) entries) grouped
    WHERE missed ORDER BY key,created_at DESC,operation_id DESC`)
  const rankings = await tx.execute(sql`
    WITH gaps AS MATERIALIZED (SELECT * FROM jobs.ranking_gaps(${s.site}::uuid,${since}))
    SELECT g.operation_id,g.accepted_at AS at,g.kind,g.depth,g.running,g.charged,g.external,g.items,
      (e.detail->>'requested')::integer AS ordered,(e.detail#>>'{budget,usedCents}')::integer AS used
    FROM gaps g LEFT JOIN LATERAL jobs.purchase_entries(${s.site}::uuid,g.operation_id,false) e
      ON e.operation_id=g.operation_id
    ORDER BY g.accepted_at DESC,g.operation_id,g.running`)
  // The newest crawl decides. While one runs, the one before tells what it replaces.
  const crawls = s.writable
    ? await tx.execute(sql`
        SELECT created_at AS at,status,reason,input,
          price=0 AND public_https_approval_id IS NOT NULL AND https_approval_id IS NULL AS free
        FROM jobs.operation WHERE workspace_id=${s.site}::uuid AND created_at>=${since}
          AND input->>'mode'='http' AND NOT input ? 'packageId'
        ORDER BY created_at DESC,id DESC LIMIT 2`)
    : { rows: [] }
  return {
    purchases: z.array(purchase).parse(purchases.rows),
    rankings: z.array(ranking).parse(rankings.rows),
    crawls: z.array(crawl).parse(crawls.rows),
  }
}
