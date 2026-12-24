import { z } from 'zod'
import type { Client } from 'pg'
import { localVolumeOrders } from './recovery-check.ts'

// A stopped source can predate search volume of towns.
async function hasOrders(db: Client) {
  return (
    (await db.query("SELECT 1 WHERE to_regclass('jobs.local_volume_order') IS NOT NULL")).rowCount === 1
  )
}

export async function pendingLocalVolume(db: Client) {
  if (!(await hasOrders(db))) return 0
  const result = await db.query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM (${localVolumeOrders}) pending_orders`,
  )
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

// Bookings and receipts only, never keywords or places.
export async function localVolumeJournal(db: Client) {
  if (!(await hasOrders(db))) return
  const result = await db.query<{ value: string | null }>(`
    SELECT encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(
      o.id,o.organization_id,o.workspace_id,o.customer_id,o.epoch,o.scope_key,o.state,o.plan->'simulated',
      o.ordered,o.price_version,o.price,o.charged,o.accepted_at,o.sent_at,o.tried_at,o.settled_at,o.receipt,
      (SELECT jsonb_agg(jsonb_build_array(e.id,e.kind,e.cents,e.at,e.price_version) ORDER BY e.id)
        FROM billing.ledger_event e WHERE e.organization_id=o.organization_id AND e.source_id=o.id
          AND e.source='local_volume')
    )::text,'UTF8')),''::bytea ORDER BY o.id)),'hex') AS value
    FROM jobs.local_volume_order o WHERE o.accepted_at IS NOT NULL`)
  return result.rows[0]?.value
}
