import type { Client } from 'pg'
import { discoveryHolds, discoveryOrders } from './recovery-check.ts'

// A source can predate dispatch records, spending holds and the invoice archive.
// Never fence the installation forever on a historical gap with no active hold.
export async function pendingDiscovery(db: Client) {
  const available = await db.query<{
    holds: boolean
  }>(`SELECT to_regclass('billing.discovery_hold') IS NOT NULL AS holds
    WHERE to_regclass('data.discovery_task') IS NOT NULL`)
  if (!available.rowCount) return 0
  const holds = available.rows[0]?.holds ? discoveryHolds : ''
  const result = await db.query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM (${discoveryOrders}${holds}) active`,
  )
  return result.rows[0]!.pending
}

// These fields survive research cleanup. No seed, result, actor or usable lease
// enters the handoff. The local operator meter can settle before the receipt.
async function discoveryBooks(db: Client) {
  const available = await db.query<{
    questions: boolean
    archived: boolean
  }>(`SELECT to_regproc('billing.discovery_question_proof') IS NOT NULL AS questions,
    to_regclass('billing.discovery_proofs') IS NOT NULL AS archived
    WHERE to_regclass('data.discovery_send') IS NOT NULL`)
  if (!available.rowCount) return
  const archived = available.rows[0]!.archived
  const orders = archived
    ? '(SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive)'
    : 'data.discovery_task'
  const lines = archived
    ? 'billing.discovery_proofs'
    : `(SELECT s.task_id,s.step,s.part,s.cost_eur,false AS operator_only,
      to_jsonb(s)->'receipt' AS receipt FROM data.discovery_send s)`
  return {
    archived,
    questions: available.rows[0]!.questions,
    from: `${orders} d JOIN ${lines} s ON s.task_id=d.id`,
  }
}

export async function discoveryUnverified(db: Client) {
  const books = await discoveryBooks(db)
  if (!books) return
  const result = await db.query<{ withCost: number; zeroCost: number; unknownCost: number }>(`
    SELECT count(*) FILTER(WHERE s.cost_eur>0)::int AS "withCost",
      count(*) FILTER(WHERE s.cost_eur=0)::int AS "zeroCost",
      count(*) FILTER(WHERE s.cost_eur IS NULL)::int AS "unknownCost"
    FROM ${books.from}
    WHERE d.finished_at IS NOT NULL AND d.held_cents=0
      AND (s.cost_eur IS NULL OR s.receipt->>'hash' IS NULL OR s.receipt->>'usd' IS NULL)
      ${books.questions ? 'AND NOT billing.discovery_question_proof(s)' : ''}`)
  const gaps = result.rows[0]!
  return gaps.withCost || gaps.zeroCost || gaps.unknownCost ? gaps : undefined
}

export async function discoveryJournal(db: Client) {
  const books = await discoveryBooks(db)
  if (!books) return
  // The predecessor has no SQL helper for requestId(task,step).
  const meter = books.archived
    ? 'data.discovery_meter(s.task_id,s.step)'
    : `overlay(overlay(left(encode(sha256(convert_to(s.task_id::text||':'||s.step::text,'UTF8')),'hex'),32)
      placing '4' from 13) placing '8' from 17)::uuid`
  const result = await db.query<{ value: string | null }>(`
    SELECT encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(
      d.id,d.organization_id,d.workspace_id,d.customer_id,d.kind,d.state,d.accepted_at,d.finished_at,
      d.maximum_cents,d.charged_cents,s.step,s.part,s.cost_eur,s.operator_only,s.receipt,
      u.kind,u.maximum_cents,u.cost_cents
    )::text,'UTF8')),''::bytea ORDER BY d.id,s.step,s.part)),'hex') AS value
    FROM ${books.from}
    LEFT JOIN app.provider_usage u ON u.id=CASE WHEN d.kind='fanout' THEN ${meter} ELSE d.id END
    WHERE d.kind<>'collect' AND d.accepted_at IS NOT NULL`)
  return result.rows[0]?.value
}
