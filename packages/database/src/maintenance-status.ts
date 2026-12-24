import { z } from 'zod'
import type { Client } from 'pg'
import { OperatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import { pendingChecks } from './maintenance-checks.ts'
import { pendingLocalVolume } from './maintenance-local-volume.ts'
import { discoveryUnverified, pendingDiscovery } from './maintenance-discovery.ts'
import { connectSales, keywordOrders, marketOrders, recoveryCheckSql } from './recovery-check.ts'

// A stopped source may still have the schema preceding either purchase type.
// Neither a zero price nor an empty prepaid wallet proves provider settlement.
export async function hasKeywordOrders(db: Client) {
  return (await db.query("SELECT 1 WHERE to_regclass('jobs.keyword_order') IS NOT NULL")).rowCount === 1
}

export async function hasMarketOrders(db: Client) {
  return (await db.query("SELECT 1 WHERE to_regclass('jobs.market_order') IS NOT NULL")).rowCount === 1
}

export async function pendingKeywords(db: Client) {
  if (!(await hasKeywordOrders(db))) return 0
  const result = await db.query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM (${keywordOrders}) pending_orders`,
  )
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

export async function pendingMarket(db: Client) {
  if (!(await hasMarketOrders(db))) return 0
  const result = await db.query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM (${marketOrders}) pending_orders`,
  )
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

// Old sources and restored predecessors can predate live Connect. Expose
// only operational flags, never pairing credentials, terms or identifiers.
async function connectStatus(db: Client) {
  if (!(await db.query("SELECT 1 WHERE to_regclass('billing.connect_payment') IS NOT NULL")).rowCount)
    return undefined
  const result = await db.query(`SELECT billing.test_profile() AS simulation,
    EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo') AS direct,
    (SELECT count(*)::int ${connectSales}) AS pending,
    EXISTS(SELECT FROM billing.connect_grant g JOIN app.installation i ON i.epoch=g.epoch
      WHERE g.price_version>1 AND g.revoked_at IS NULL
        AND (g.side='cloud' OR g.redeemed_at IS NOT NULL)
        AND least(g.expires_at,g.agreement_until)>extract(epoch FROM statement_timestamp())*1000) AS approved`)
  return z
    .strictObject({
      simulation: z.boolean(),
      direct: z.boolean(),
      pending: z.int().nonnegative(),
      approved: z.boolean(),
    })
    .parse(result.rows[0])
}

// Other installations are connected, but nothing is sold: limit-connect is due.
async function connectLimitMissing(db: Client) {
  const known = await db.query(
    "SELECT 1 WHERE to_regprocedure('billing.connect_supply_missing()') IS NOT NULL",
  )
  if (!known.rowCount) return false
  const result = await db.query<{ missing: boolean }>(
    'SELECT billing.connect_supply_missing() AS missing',
  )
  return result.rows[0]?.missing === true
}

// Keep the existing operator entry point for older developer installations.
export async function requireKeywordIdle(db: Client) {
  if (await pendingKeywords(db))
    throw new OperatorRefusal(
      'review',
      'Reconcile pending keyword orders and reservations before continuing',
    )
  if (await pendingMarket(db))
    throw new OperatorRefusal(
      'review',
      'Reconcile pending market orders and reservations before continuing',
    )
  if (await pendingChecks(db))
    throw new OperatorRefusal(
      'review',
      'Reconcile pending domain checks and reservations before continuing',
    )
  if (await pendingLocalVolume(db))
    throw new OperatorRefusal(
      'review',
      'Reconcile pending orders for search volume of towns before continuing',
    )
  if (await pendingDiscovery(db))
    throw new OperatorRefusal(
      'review',
      'Reconcile pending Discovery orders and reservations before continuing',
    )
  if ((await connectStatus(db))?.pending)
    throw new OperatorRefusal('review', 'Reconcile pending Connect sales before continuing')
}

// The operator can reconcile a dispatch by its reference. Do not copy
// credentials, query terms, user identities or raw payloads into status.
async function keywordAlerts(db: Client) {
  if (!(await hasKeywordOrders(db))) return []
  const result =
    await db.query(`SELECT id AS reference,state,sent_at::text AS "sentAt",price AS "maximumCents",
    charged AS "chargedCents",receipt->>'costCents' AS "supplierCents",
    (SELECT count(DISTINCT record->>'taskId')::int FROM jsonb_array_elements(receipt->'tickets') record) AS tickets
    FROM jobs.keyword_order WHERE alerted OR state='unresolved' ORDER BY sent_at ASC LIMIT 10`)
  return z
    .array(
      z.strictObject({
        reference: z.uuid(),
        state: z.string(),
        sentAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
        supplierCents: z.string().nullable(),
        tickets: z.int(),
      }),
    )
    .parse(result.rows)
}

async function marketAlerts(db: Client) {
  if (!(await hasMarketOrders(db))) return []
  const result = await db.query(`SELECT id AS reference,sent_at::text AS "sentAt",
    price AS "maximumCents",CASE WHEN plan->>'simulated'='true' THEN charged END AS "chargedCents"
    FROM jobs.market_order WHERE state='unresolved' ORDER BY sent_at,id LIMIT 10`)
  return z
    .array(
      z.strictObject({
        reference: z.uuid(),
        sentAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
      }),
    )
    .parse(result.rows)
}

// Discovery tasks with a paid request without receipt. The task keeps the
// maximum in the operator ledger, the customer hold ends at heldUntil.
async function discoveryAlerts(db: Client) {
  const source = await db.query<{ archived: boolean }>(
    "SELECT to_regclass('billing.discovery_invoices') IS NOT NULL AS archived WHERE to_regclass('data.discovery_send') IS NOT NULL",
  )
  if (!source.rowCount) return { alerts: [], count: 0 }
  // Status also runs before an installation is upgraded.
  const orders = source.rows[0]?.archived
    ? 'billing.discovery_invoices'
    : `(SELECT d.*,true AS pending,(SELECT count(*)::int FROM data.discovery_send s WHERE s.task_id=d.id AND s.state='sent') AS open
       FROM data.discovery_task d WHERE d.state='unresolved')`
  const result = await db.query<{
    alert: unknown
    total: number
  }>(`SELECT count(*) OVER ()::int AS total,
    jsonb_build_object('reference',t.id,'kind',t.kind,'finishedAt',t.finished_at::text,
      'maximumCents',t.maximum_cents,'chargedCents',t.charged_cents,'heldCents',t.held_cents,
      'heldUntil',t.held_until::text,'open',t.open) AS alert
    FROM ${orders} t
    WHERE t.pending AND t.finished_at<extract(epoch FROM statement_timestamp())*1000-3600000
    ORDER BY t.finished_at DESC,t.id LIMIT 10`)
  const alerts = z
    .array(
      z.strictObject({
        reference: z.uuid(),
        kind: z.string(),
        finishedAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
        heldCents: z.int(),
        heldUntil: z.string().nullable(),
        open: z.int(),
      }),
    )
    .parse(result.rows.map((row) => row.alert))
  return { alerts, count: result.rows[0]?.total ?? 0 }
}

export async function status(db: Client, recovery = false) {
  const connect = await connectStatus(db)
  const limitMissing = await connectLimitMissing(db)
  const keywordPending = await pendingKeywords(db)
  const marketPending = await pendingMarket(db)
  const checkPending = await pendingChecks(db)
  const volumePending = await pendingLocalVolume(db)
  const discoveryPending = await pendingDiscovery(db)
  const unverified = await discoveryUnverified(db)
  const review = await keywordAlerts(db)
  const marketReview = await marketAlerts(db)
  const discoveryReview = await discoveryAlerts(db)
  const result = await db.query(`SELECT paused,operator_id IS NOT NULL AS installed,
    to_regclass('app.update_notice') IS NOT NULL AS "updateNotice",
    backup_at::text AS "backupAt",verified_at::text AS "verifiedAt",
    (SELECT max(at)::text FROM app.system_event WHERE event='backup_failed' AND at>=coalesce(recovered_at,0)) AS "failedAt",
    (SELECT count(*)::int FROM cf_schema.change) AS schema,
    (SELECT coalesce(bool_or(ready AND seen>extract(epoch FROM statement_timestamp())*1000-45000),false) FROM app.service_check WHERE name='worker') AS worker,
    (SELECT coalesce(bool_or(ready AND seen>extract(epoch FROM statement_timestamp())*1000-45000),false) FROM app.service_check WHERE name='browser') AS browser,
    (SELECT count(*)::int FROM auth."user") AS users,
    (SELECT count(*)::int FROM app.workspace) AS sites,
    (SELECT count(*)::int FROM data.audit) AS audits,
    (SELECT count(*)::int FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown')) AS pending,
    (SELECT coalesce(sum(reserved),0)::text FROM billing.wallet) AS reserved
    ${recovery ? `,(${recoveryCheckSql}) AS recovery` : ''}
    FROM app.installation`)
  const state = z
    .strictObject({
      paused: z.boolean(),
      installed: z.boolean(),
      updateNotice: z.boolean(),
      schema: z.int(),
      worker: z.boolean(),
      browser: z.boolean(),
      users: z.int(),
      sites: z.int(),
      audits: z.int(),
      pending: z.int(),
      reserved: z.string(),
      recovery: z.string().optional(),
      backupAt: z.string().nullable(),
      verifiedAt: z.string().nullable(),
      failedAt: z.string().nullable(),
    })
    .parse(result.rows[0])
  return {
    ...state,
    pending:
      state.pending +
      keywordPending +
      marketPending +
      checkPending +
      volumePending +
      discoveryPending +
      (connect?.pending ?? 0),
    ...(connect && { connect }),
    ...(limitMissing && { connectLimit: 'missing' as const }),
    ...(keywordPending ? { keywordPending } : {}),
    ...(marketPending ? { marketPending } : {}),
    ...(checkPending ? { checkPending } : {}),
    ...(volumePending ? { volumePending } : {}),
    ...(discoveryPending ? { discoveryPending } : {}),
    ...(unverified ? { discoveryUnverified: unverified } : {}),
    ...(review.length ? { keywordAlerts: review } : {}),
    ...(marketReview.length ? { marketAlerts: marketReview } : {}),
    ...(discoveryReview.alerts.length ? { discoveryAlerts: discoveryReview.alerts } : {}),
    ...(discoveryReview.count > discoveryReview.alerts.length
      ? { discoveryAlertCount: discoveryReview.count }
      : {}),
  }
}
