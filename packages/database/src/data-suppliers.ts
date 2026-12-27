import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  DataSources,
  type ChooseDataSource,
  type SuppliedData,
} from '@crawlfoundry/contracts/data-suppliers'
import { CreditPrice } from '@crawlfoundry/contracts/supplier-contract'
import { KeywordId, type Statistics } from '@crawlfoundry/contracts/keywords'
import { Preferences } from '@crawlfoundry/contracts/settings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Who delivers first and what the second supplier of SEO data brought (data_suppliers.sql).

// Without a website: the installation, for its operator.
export async function sources(tx: Tx, site: string | null) {
  const { rows } = await tx.execute(sql`SELECT app.data_sources(${site}::uuid) AS value`)
  return DataSources.parse(rows[0]?.value)
}
export async function choose(tx: Tx, site: string | null, { kind, supplier }: ChooseDataSource) {
  const { rows } = await tx.execute(
    sql`SELECT app.set_data_source(${site}::uuid,${kind},${supplier}) AS value`,
  )
  return z.enum(['ok', 'not_configured']).parse(rows[0]?.value)
}

// The account a price is bound to. SQL compares it again at admission and before every request.
export const Binding = z.strictObject({
  grantId: z.uuid(),
  version: z.int().positive(),
  priceVersion: z.int().positive(),
  validUntil: z.int().positive(),
  eurPer1000Units: z.string(),
  accountHash: z.string(),
  sale: CreditPrice.extend({ channel: z.enum(['cloud', 'connect']) }).optional(),
})
export type Binding = z.infer<typeof Binding>
const Offer = z.object({
  binding: Binding,
  epoch: z.uuid(),
  available: z.coerce.number().nullable().optional(),
})
export async function metricOffer(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.metric_offer(${s.site}) AS value`)
  return rows[0]?.value == null ? undefined : Offer.parse(rows[0].value)
}
// Undefined: no account, or this person may not buy here.
export async function offer(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.supplier_offer(${s.site}) AS value`)
  return rows[0]?.value == null ? undefined : Offer.parse(rows[0].value)
}

const Standing = z.object({
  id: KeywordId,
  phrase: z.string(),
  normalized: z.string(),
  market: Preferences.shape.market,
  local: z.boolean(),
  // A search volume of the first supplier or of the person is stored.
  filled: z.boolean(),
  // The latest answer of the second supplier and whether it had data.
  asked_at: z.coerce.number().nullable(),
  known: z.boolean().nullable(),
})
export type Standing = z.infer<typeof Standing>
export async function standing(tx: Tx, s: Scope, ids: readonly KeywordId[]) {
  const { rows } =
    await tx.execute(sql`WITH wanted AS MATERIALIZED (SELECT k.id,k.phrase,k.normalized,k.market,
      k.language,k.location,k.engine FROM data.keyword k WHERE k.workspace_id=${s.site} AND k.id=ANY(${sql.param([...ids])}::uuid[]))
    SELECT k.id,k.phrase,k.normalized,k.market,k.location<>'' AS local,
      m.volume OR EXISTS(SELECT FROM data.discovery_metric d WHERE d.workspace_id=${s.site} AND d.market=k.market
        AND d.language=k.language AND d.key=data.rank_fold(k.normalized) AND d.volume IS NOT NULL) AS filled,
      a.observed_at AS asked_at,a.known
    FROM wanted k LEFT JOIN LATERAL (SELECT coalesce(bool_or(r.value->>'volume' IS NOT NULL),false) AS volume
        FROM (SELECT value FROM data.keyword_reading WHERE workspace_id=${s.site} AND keyword_id=k.id AND kind='metrics'
          ORDER BY observed_at DESC,(source='provider') DESC LIMIT 1) r) m ON true
      LEFT JOIN LATERAL (SELECT v.observed_at,v.value IS NOT NULL AS known FROM data.keyword o
        JOIN data.supplier_metric v ON v.workspace_id=o.workspace_id AND v.keyword_id=o.id
        WHERE o.workspace_id=${s.site} AND o.normalized=k.normalized AND o.market=k.market AND o.language=k.language
          AND o.engine=k.engine AND o.location=k.location ORDER BY v.observed_at DESC LIMIT 1) a ON true
    ORDER BY k.normalized,k.id`)
  return z.array(Standing).parse(rows)
}
// Purchases of the second supplier that still deliver or are not cleared up yet.
export async function openPlans<T>(tx: Tx, s: Scope, kind: string, Plan: z.ZodType<T>) {
  const { rows } =
    await tx.execute(sql`SELECT t.plan FROM data.discovery_task t WHERE t.workspace_id=${s.site}
    AND t.kind=${kind} AND (t.state IN ('queued','running') OR (t.state='unresolved' AND t.held_until IS NOT NULL))
    ORDER BY t.accepted_at DESC,t.id LIMIT 100`)
  return z.array(z.object({ plan: Plan })).parse(rows)
}
// The IDs of those purchases, for a program that follows them.
export async function running(tx: Tx, s: Scope, kind: string) {
  const { rows } =
    await tx.execute(sql`SELECT t.id FROM data.discovery_task t WHERE t.workspace_id=${s.site}
    AND t.kind=${kind} AND t.state IN ('queued','running') ORDER BY t.accepted_at DESC,t.id LIMIT 50`)
  return rows.map(({ id }) => z.uuid().parse(id))
}
// Whether programs may buy and read it. Null: no second supplier is connected.
export async function shared(tx: Tx, s: Scope, kind: SuppliedData) {
  const { rows } = await tx.execute(sql`SELECT data.supplier_shared(${s.site},${kind}) AS value`)
  return z.boolean().nullable().parse(rows[0]?.value)
}
export async function leading(tx: Tx, s: Scope, kind: SuppliedData) {
  const { rows } = await tx.execute(sql`SELECT app.leading_supplier(${s.site},${kind}) AS value`)
  return z.enum(['dataforseo', 'seranking']).parse(rows[0]?.value)
}

// Worker side. Each call checks the lease of the task again.
export async function send(
  tx: Tx,
  task: string,
  lease: string,
  step: number,
  units: number,
  balance: number,
) {
  const { rows } = await tx.execute(
    sql`SELECT data.supplier_send(${task},${lease},${step},${units},${balance}) AS value`,
  )
  return z.enum(['ok', 'sent', 'lost', 'revoked']).parse(rows[0]?.value)
}
// What a request really used, with the balance that proves it. False: the lease is gone.
export async function settle(
  tx: Tx,
  task: string,
  lease: string,
  step: number,
  units: number,
  evidence: { after: number | null; measured: boolean; proof?: string },
) {
  const { rows } = await tx.execute(
    sql`SELECT data.supplier_settle(${task},${lease},${step},${units},${JSON.stringify(evidence)}::jsonb) AS ok`,
  )
  return rows[0]?.ok === true
}
export async function gaps(tx: Tx, task: string, lease: string) {
  const { rows } = await tx.execute(sql`SELECT data.supplier_gaps(${task},${lease}) AS value`)
  return z.object({ ids: z.array(KeywordId), failed: z.boolean() }).parse(rows[0]?.value)
}
export async function saveMetrics(
  tx: Tx,
  task: string,
  lease: string,
  values: { id: KeywordId; value: Statistics | null }[],
) {
  const { rows } = await tx.execute(
    sql`SELECT data.save_supplier_metrics(${task},${lease},${JSON.stringify(values)}::jsonb) AS saved`,
  )
  return z.int().parse(rows[0]?.saved)
}
