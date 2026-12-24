import type { Client } from 'pg'

// Only stable booking fields enter the journal. Quarantine changes worker
// generations and leases, and redelivery can replace documents and answers.
const area = `
 SELECT jsonb_build_array('area',r.id,r.organization_id,r.workspace_id,r.customer_id,r.epoch,
   r.schedule_id,r.approval_hash,r.accepted_at,r.maximum_cents,r.cost_cents,r.usd,
   b.first_unit,b.sent_at,b.tags,b.tickets,b.cost_usd,to_jsonb(b)->'confirmed_usd')
 FROM jobs.area_run r LEFT JOIN jobs.area_batch b ON b.run_id=r.id
 WHERE r.maximum_cents>0 OR b.run_id IS NOT NULL`

// A free ranking recheck can correct the invoice without changing the order or wallet.
const keywordAdjustment = `
 SELECT jsonb_build_array('keyword-adjustment',order_id,keyword_id,cost_usd,checked_at)
 FROM jobs.keyword_adjustment`

const adjustment = `
 SELECT jsonb_build_array('area-adjustment',run_id,first_unit,task_id,cost_usd,checked_at)
 FROM jobs.area_adjustment`

// visibility_safety.sql fixes a false zero for an outstanding operator
// request. Give the predecessor the same unknown amount during handoff.
const visibility = `
 SELECT jsonb_build_array('visibility',v.id,w.organization_id,v.workspace_id,v.provider,v.started_at,
   v.sent_at,v.maximum_cents,v.price_version,v.eur_per_usd,v.receipt,u.kind,u.maximum_cents,u.cost_cents,
   CASE WHEN (v.charged_cents IS NULL AND v.actual_usd IS NULL) OR
       (v.sent_at IS NOT NULL AND v.maximum_cents=0 AND v.actual_usd='0'
        AND v.failure IN ('interrupted','unavailable','invalid','revoked') AND u.cost_cents IS NULL
        AND u.kind=CASE WHEN v.provider IN ('google_ai_mode','google_ai_overview') THEN 'dataforseo' ELSE v.provider END)
     THEN NULL ELSE jsonb_build_array(v.charged_cents,v.actual_usd) END)
 FROM data.visibility_run v JOIN app.workspace w ON w.id=v.workspace_id
 LEFT JOIN app.provider_usage u ON u.id=v.id
 WHERE v.provider<>'local' AND v.receipt->>'simulated' IS DISTINCT FROM 'true'
   AND (v.sent_at IS NOT NULL OR v.finished_at IS NULL OR v.charged_cents>0)`

// One entry in the operator's meter pays for all app answers of a call.
const visibilityCalls = `
 SELECT jsonb_build_array('visibility-call',d.id,d.run_id,d.provider,d.account_hash,d.sent_at,d.maximum_usd,d.cost_usd,
   d.meter_cents,u.kind,u.maximum_cents,u.cost_cents)
 FROM jobs.visibility_dispatch d LEFT JOIN app.provider_usage u ON u.id=d.id`

// The send can precede both the reply and the reference saved with it.
function explorer(hasReference: boolean) {
  const ref = hasReference
    ? "data.exploration_reference(e.id,x->>'provider')"
    : `
   (SELECT encode(substring(set_byte(set_byte(bytes,6,(get_byte(bytes,6)&15)|64),
     8,(get_byte(bytes,8)&63)|128) FROM 1 FOR 16),'hex')::uuid
    FROM (SELECT sha256(convert_to('['||to_json(e.id)::text||','||to_json(x->>'provider')::text||']','UTF8')) bytes) h)`
  return `
 SELECT jsonb_build_array('explorer',e.id,e.organization_id,e.workspace_id,e.customer_id,e.created_at,
   e.sent_at,e.maximum_cents,e.charged_cents,e.price_version,e.eur_per_usd,e.actual_usd,
   x->>'provider',result->'chargedCents',result->'actualUsd',original,recovered->'receipt',
   u.id,u.kind,u.maximum_cents,u.cost_cents)
 FROM data.visibility_exploration e CROSS JOIN jsonb_array_elements(e.providers) x
 LEFT JOIN jsonb_array_elements(e.results) result ON result->>'provider'=x->>'provider'
 LEFT JOIN jsonb_array_elements(e.receipt->'items') original ON original->>'provider'=x->>'provider'
 LEFT JOIN jsonb_array_elements(e.receipt->'recovered') recovered ON recovered->>'provider'=x->>'provider'
 LEFT JOIN app.provider_usage u ON u.id=${ref}
 WHERE x->>'provider'<>'local'
   AND coalesce(recovered->'receipt',original)->>'simulated' IS DISTINCT FROM 'true'
   AND (e.sent_at IS NOT NULL OR e.finished_at IS NULL OR e.charged_cents>0)`
}

const agents = `
 SELECT jsonb_build_array('agent',r.id,r.organization_id,r.workspace_id,r.customer_id,r.created_at,
   r.maximum_cents,r.charged_cents,r.price_version,r.settled_at,d.ref,d.round,d.channel,d.account_id,
   d.eur_per_usd,d.prior_cents,d.maximum_cents,u.maximum_cents,u.cost_cents,to_jsonb(u)->'receipt',
   a.external_id,a.evidence,a.amount_usd,a.outcome,a.operator_cents,a.charged_cents,a.at_ms)
 FROM jobs.agent_run r LEFT JOIN billing.agent_dispatch d ON d.run_id=r.id
 LEFT JOIN billing.agent_receipt a ON a.ref=d.ref
 LEFT JOIN app.provider_usage u ON u.id=d.ref
 WHERE r.runner='platform' AND (r.maximum_cents>0 OR d.ref IS NOT NULL)`

// A bank statement can exist before a Cloud credit. Connect has a separate
// book, including its grant, handoff and continuation.
const bank = `
 SELECT jsonb_build_array('cloud-bank',id,organization_id,epoch,account_hash,payment_id,linked,
   kind,basis,bank_reference,evidence_hash,gross,net,tax,fee,tax_version,at)
 FROM billing.bank_entry WHERE channel='cloud'`

function ledger(cloud: boolean) {
  return `
 SELECT jsonb_build_array('posting',e.id,e.organization_id,e.kind,e.tranche,e.link,e.source,e.source_id,
   e.currency,e.cents,e.at,e.price_version,t.grant_id,t.debit,t.credit,t.cents,
   ${cloud ? 'c.bank_id,c.approval_id' : 'NULL,NULL'})
 FROM billing.ledger_event e LEFT JOIN billing.ledger_transfer t ON t.event_id=e.id AND t.organization_id=e.organization_id
 ${cloud ? 'LEFT JOIN billing.cloud_entry c ON c.ledger_id=e.id AND c.organization_id=e.organization_id' : ''}
 WHERE (e.source IN ('visibility','agent','brief') AND e.cents>0) ${cloud ? 'OR c.bank_id IS NOT NULL' : ''}`
}

export async function usageJournal(db: Client) {
  const result = await db.query<{
    area: boolean
    adjustments: boolean
    keywordAdjustments: boolean
    visibility: boolean
    calls: boolean
    reference: boolean
    agents: boolean
    bank: boolean
    cloud: boolean
    ledger: boolean
  }>(`SELECT to_regclass('jobs.area_batch') IS NOT NULL AS area,
   to_regclass('jobs.area_adjustment') IS NOT NULL AS adjustments,
   to_regclass('jobs.keyword_adjustment') IS NOT NULL AS "keywordAdjustments",
   to_regclass('data.visibility_exploration') IS NOT NULL AND to_regclass('app.provider_usage') IS NOT NULL AS visibility,
   to_regclass('jobs.visibility_dispatch') IS NOT NULL AS calls,
   to_regprocedure('data.exploration_reference(uuid,text)') IS NOT NULL AS reference,
   to_regclass('billing.agent_receipt') IS NOT NULL AS agents,
   to_regclass('billing.bank_entry') IS NOT NULL AS bank,
   to_regclass('billing.cloud_entry') IS NOT NULL AS cloud,
   to_regclass('billing.ledger_transfer') IS NOT NULL AS ledger`)
  const found = result.rows[0]!
  const sources = [
    found.area && area,
    found.adjustments && adjustment,
    found.keywordAdjustments && keywordAdjustment,
    found.visibility && visibility,
    found.calls && visibilityCalls,
    found.visibility && explorer(found.reference),
    found.agents && agents,
    found.bank && bank,
    found.ledger && ledger(found.cloud),
  ].filter(Boolean)
  if (!sources.length) return
  const digest = await db.query<{ value: string | null }>(`
   WITH records(body) AS (${sources.join('\n UNION ALL\n')}),
     digests AS (SELECT sha256(convert_to(body::text,'UTF8')) AS part FROM records)
   SELECT encode(sha256(string_agg(part,''::bytea ORDER BY part)),'hex') AS value FROM digests`)
  return digest.rows[0]?.value
}
