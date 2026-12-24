import { z } from 'zod'
import type { Client } from 'pg'
import { checkOrders } from './recovery-check.ts'

// A stopped source can predate checks of any domain (docs/domain-checks.md).
async function hasChecks(db: Client) {
  return (await db.query("SELECT 1 WHERE to_regclass('jobs.check_order') IS NOT NULL")).rowCount === 1
}

export async function pendingChecks(db: Client) {
  if (!(await hasChecks(db))) return 0
  const result = await db.query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM (${checkOrders}) pending_orders`,
  )
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

// Bookings and receipts only. Removing a check keeps its order, so the link to it stays out.
export async function checkJournal(db: Client) {
  if (!(await hasChecks(db))) return
  const result = await db.query<{ value: string | null }>(`
    SELECT encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(
      o.id,o.organization_id,o.workspace_id,o.customer_id,o.epoch,o.kind,o.payer,o.channel,o.scope_key,
      o.price_version,o.eur_per_usd,o.external_usd,o.maximum_cents,o.simulated,o.state,o.accepted_at,
      o.settled_at,o.charged_cents,o.supplier_usd,
      (SELECT jsonb_agg(jsonb_build_array(k.id,k.module,k.step,k.maximum_usd,k.sent_at,k.state,k.actual_usd,k.task) ORDER BY k.id)
        FROM jobs.check_call k WHERE k.order_id=o.id),
      (SELECT jsonb_agg(jsonb_build_array(e.id,e.kind,e.cents,e.at,e.price_version) ORDER BY e.id)
        FROM billing.ledger_event e WHERE e.organization_id=o.organization_id AND e.source_id=o.id
          AND e.source=billing.check_source(o.kind))
    )::text,'UTF8')),''::bytea ORDER BY o.id)),'hex') AS value
    FROM jobs.check_order o WHERE o.accepted_at IS NOT NULL`)
  return result.rows[0]?.value
}
