import { createHash } from 'node:crypto'
import type { Client } from 'pg'
import type { Command } from './maintenance-command.ts'
import { workspaceOperator } from './maintenance-sites.ts'

// Only the current owner can reconcile an older epoch, under the installation
// lock held by maintain. Never transfer its funding approval or worker lease.
export async function reconcileCloud(
  db: Client,
  epoch: string,
  cmd: Extract<Command, { action: 'reconcile-cloud' }>,
) {
  const { org, actor } = await workspaceOperator(db, cmd.workspace, cmd.email)
  if (org !== cmd.organization || epoch === cmd.epoch) throw new Error('Expected a restored Cloud order')
  const evidenceSha256 = cmd.evidenceHash
  const mark = createHash('sha256')
    .update(JSON.stringify(['cloud.invoice/v1', cmd.order, evidenceSha256]))
    .digest('hex')
    .slice(0, 32)
  const result = await db.query<{ state: string; same: boolean; proof: unknown }>(
    `SELECT j.state,p.proof,(j.receipt=p.proof AND e.id=$3::uuid) AS same
     FROM jobs.keyword_order j
     JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id AND w.customer_id=j.customer_id
     JOIN app.installation i ON i.epoch=$2 AND i.service_mode='cloud' AND i.recovered_at IS NOT NULL
     LEFT JOIN app.system_event e ON e.event='cloud_invoice_reconciled' AND e.target=j.id
     CROSS JOIN LATERAL (SELECT $1::jsonb AS b,j.plan->'quote' AS q,j.plan->'rates' AS r) input
     CROSS JOIN LATERAL (
       SELECT jsonb_build_object('costUsd',b->>'costUsd','costCents',b->'actualCents',
         'tickets',jsonb_agg(jsonb_build_object('id',s->>'id','tag',b->>'supplierTag',
             'taskId',b->>'supplierTask','costUsd',b->>'costUsd') ORDER BY n),
         'statuses',jsonb_agg(jsonb_build_object('id',s->>'id','state','failed') ORDER BY n)) AS proof
       FROM jsonb_array_elements(j.tags) WITH ORDINALITY AS t(s,n)
     ) p
     WHERE j.id=(b->>'order')::uuid AND j.workspace_id=(b->>'workspace')::uuid AND j.organization_id=(b->>'organization')::uuid
       AND j.epoch=(b->>'epoch')::uuid AND j.epoch<>i.epoch AND NOT billing.test_profile()
       AND EXISTS(SELECT FROM app.system_event WHERE event='restore_paused' AND target=i.epoch)
       AND ((j.state='unresolved' AND e.id IS NULL) OR (j.state='failed' AND e.id=$3::uuid))
       AND j.price>0 AND j.price_version=(b->>'priceVersion')::int AND j.charged=0 AND j.delivered=0
       AND j.result IS NULL AND j.accepted_at IS NOT NULL AND j.settled_at>=j.sent_at+86400000 AND j.session_hash IS NOT NULL
       AND NOT EXISTS(SELECT FROM billing.keyword_hold h WHERE h.order_id=j.id AND NOT h.settled)
       AND j.campaign_id IS NULL AND j.automation_schedule_id IS NULL
       AND q->>'kind'='metrics' AND q->>'id'=j.id::text AND q->>'workspaceId'=w.id::text AND q->>'organizationId'=w.organization_id::text
       AND q->>'channel'='cloud' AND r->>'channel'='cloud' AND NOT r ?| array['direct','connectTest']
       AND q->'simulated'='false'::jsonb AND r->'simulated'='false'::jsonb AND q->'externalUsd'='null'::jsonb
       AND q->>'maximumCents'=j.price::text AND q->>'priceVersion'=j.price_version::text AND r->>'priceVersion'=j.price_version::text
       AND r->>'accountId'=b->>'accountId' AND j.scope_key=j.plan->>'scope'
       AND EXISTS(SELECT FROM billing.cloud_approval a WHERE a.epoch=j.epoch AND a.organization_id=j.organization_id
         AND a.price_version=j.price_version AND a.account_id=(b->>'accountId')::uuid
         AND billing.cloud_metrics_profile(a.account_id)=j.scope_key AND a.issued_at<=j.created_at
         AND (a.revoked_at IS NULL OR a.revoked_at>=j.accepted_at))
       AND EXISTS(SELECT FROM billing.ledger_event h JOIN billing.ledger_event l ON l.link=h.id
         WHERE h.organization_id=j.organization_id AND h.source='keyword' AND h.source_id=j.id AND h.kind='reserve'
           AND h.beneficiary=j.actor AND h.at=j.accepted_at AND h.price_version=j.price_version AND h.cents=j.price
           AND l.organization_id=h.organization_id AND l.source=h.source AND l.source_id=h.source_id
           AND l.kind='return' AND l.cents=h.cents AND l.at=j.settled_at)
       AND (b->>'postedAtMs')::bigint BETWEEN (j.sent_at/1000*1000)-120000
         AND least(j.sent_at/1000*1000+600000,floor(extract(epoch FROM statement_timestamp())*1000))
       AND jsonb_array_length(j.tags) BETWEEN 1 AND 100
       AND jsonb_array_length(j.tags)=jsonb_array_length(j.plan->'purchases')
       AND b->'requests' ? (SELECT encode(sha256(convert_to(string_agg(k,'' ORDER BY k COLLATE "C"),'UTF8')),'hex')
         FROM jsonb_array_elements_text(j.plan->'purchases') k)
       AND (b->>'costUsd')::numeric<=(r->>'metricsBase')::numeric+jsonb_array_length(j.tags)*(r->>'metricsEach')::numeric
       AND r->>'eurPerUsd'=b->>'eurPerUsd' AND (b->>'actualCents')::int<=j.exposure
       AND (j.receipt->>'costUsd' IS NULL OR (j.receipt->>'costUsd')::numeric=(b->>'costUsd')::numeric)
       AND (j.receipt->>'costCents' IS NULL OR (j.receipt->>'costCents')::int=(b->>'actualCents')::int)
       AND NOT EXISTS(SELECT FROM jsonb_array_elements(j.receipt->'tickets') old
         WHERE old->>'taskId' IS DISTINCT FROM b->>'supplierTask' OR old->>'tag' IS DISTINCT FROM b->>'supplierTag'
           OR (old->>'costUsd')::numeric IS DISTINCT FROM (b->>'costUsd')::numeric)
       AND NOT EXISTS(SELECT FROM jobs.keyword_order other WHERE other.id<>j.id
         AND other.receipt->'tickets' @> jsonb_build_array(jsonb_build_object('taskId',b->>'supplierTask')))
       AND jobs.keyword_evidence(j,j.receipt,'[]') AND jobs.keyword_evidence(j,p.proof,'[]') FOR UPDATE OF j`,
    [cmd, epoch, mark],
  )
  const row = result.rows[0]
  if (!row || result.rowCount !== 1) throw new Error('No matching restored Cloud invoice')
  if (row.state === 'failed') {
    if (!row.same) throw new Error('Conflicting Cloud invoice')
    return { status: 'same', evidenceSha256 }
  }
  await db.query(
    "UPDATE jobs.keyword_order SET state='failed',receipt=$2,alerted=false,lease_until=NULL WHERE id=$1 AND workspace_id=$3 AND organization_id=$4",
    [cmd.order, row.proof, cmd.workspace, org],
  )
  await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1 AND organization_id=$2', [
    cmd.workspace,
    org,
  ])
  await db.query(
    `INSERT INTO app.system_event(id,at,event,actor,target)
     VALUES($1,floor(extract(epoch FROM clock_timestamp())*1000),'cloud_invoice_reconciled',$2,$3)`,
    [mark, actor, cmd.order],
  )
  await db.query("SELECT pg_notify('cf_changes','')")
  return { status: 'reconciled', evidenceSha256 }
}
