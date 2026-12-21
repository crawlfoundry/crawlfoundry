import type { Client } from 'pg'
import type { Command } from './maintenance-command.ts'

// One statement gives the operator a consistent view while workers continue.
// Each order owns one wallet posting. Expand supplier tasks only after that
// decision, so a shared keyword task or a multi-model run cannot multiply it.
const evidence = `
WITH orders(source,id,maximum,charged,pending,usd,operator,exposure,rate,valid,lines) AS (
 SELECT 'market',m.id,0,0,m.settled_at IS NULL OR m.state='unresolved',
    m.receipt->>'externalUsd',(m.receipt->>'chargedCents')::int,m.price,m.plan#>>'{pricing,eurPerUsd}',
    CASE WHEN m.receipt IS NOT NULL THEN m.receipt->>'id'=m.id::text AND
      (m.receipt->>'externalUsd')::numeric<=(m.plan#>>'{pricing,externalUsd}')::numeric END,
    jsonb_build_array(jsonb_build_object('provider','dataforseo','external',m.receipt->>'taskId',
      'usd',m.receipt->>'externalUsd','base',m.plan#>>'{pricing,baseUsd}'))
 FROM jobs.market_order m
 WHERE m.organization_id=$1 AND m.workspace_id=$2 AND m.plan->>'simulated'='false'
   AND m.accepted_at>=$3 AND m.accepted_at<$4 AND (m.sent_at IS NOT NULL OR m.settled_at IS NULL)
 UNION ALL
 SELECT 'keyword',k.id,k.price,k.charged,k.settled_at IS NULL OR k.state='unresolved',
    invoice.total_usd::text,invoice.exposure_cents,k.exposure,k.plan#>>'{rates,eurPerUsd}',
    CASE WHEN k.receipt IS NOT NULL THEN jobs.keyword_evidence(k,k.receipt,'[]')
      AND (k.receipt->>'costUsd')::numeric<=(k.plan#>>'{quote,externalUsd}')::numeric END,
    (SELECT jsonb_agg(jsonb_build_object('provider','dataforseo','external',t->>'taskId',
      'usd',t->>'costUsd','base',CASE WHEN k.plan#>>'{quote,kind}'='metrics' THEN k.plan#>>'{rates,metricsBase}' ELSE '0' END))
     FROM jsonb_array_elements(invoice.tickets) t)
 FROM jobs.keyword_order k
 CROSS JOIN LATERAL jobs.keyword_effective_invoice(k) invoice
 WHERE k.organization_id=$1 AND k.workspace_id=$2 AND k.plan#>>'{quote,simulated}'='false'
   AND k.accepted_at>=$3 AND k.accepted_at<$4 AND (k.sent_at IS NOT NULL OR k.settled_at IS NULL)
 UNION ALL
 -- Area run costs include unconfirmed exposure. Only independently verified
 -- ticket prices belong in the final invoice total.
 SELECT 'area',r.id,0,0,invoice.total_usd IS NULL,invoice.total_usd::text,
    ceil(invoice.total_usd*(c.approved_rates->>'eurPerUsd')::numeric*100)::int,r.maximum_cents,
    c.approved_rates->>'eurPerUsd',invoice.valid AND
      r.cost_cents=ceil(r.usd*(c.approved_rates->>'eurPerUsd')::numeric*100),invoice.lines
 FROM jobs.area_run r
 CROSS JOIN LATERAL jobs.area_effective_invoice(r) invoice
 LEFT JOIN jobs.area_schedule c ON c.id=r.schedule_id AND c.workspace_id=r.workspace_id
   AND c.organization_id=r.organization_id AND c.approval_hash=r.approval_hash
 WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.accepted_at>=$3 AND r.accepted_at<$4
 UNION ALL
 SELECT 'visibility',v.id,v.maximum_cents,v.charged_cents,v.finished_at IS NULL OR v.failure IS NOT DISTINCT FROM 'unresolved',
    proof.usd,u.cost_cents,u.maximum_cents,v.eur_per_usd,
    (v.receipt->>'payer' IS DISTINCT FROM 'operator' OR u.id IS NOT NULL)
      AND (v.actual_usd IS NULL OR proof.usd IS NULL OR v.actual_usd::numeric=proof.usd::numeric),
    jsonb_build_array(jsonb_build_object('provider',v.provider,'usd',proof.usd,'hash',v.receipt#>>'{supplier,hash}',
      'external',coalesce(v.receipt->>'taskId',v.receipt->>'responseId',v.receipt->>'messageId')))
 FROM data.visibility_run v JOIN app.workspace w ON w.id=v.workspace_id
 CROSS JOIN LATERAL (SELECT CASE WHEN v.receipt ? 'supplier' THEN v.receipt#>>'{supplier,usd}'
   WHEN v.provider IN ('google_ai_mode','google_ai_overview','openrouter') THEN v.receipt->>'costUsd' END usd) proof
 LEFT JOIN app.provider_usage u ON u.id=v.id
 WHERE w.organization_id=$1 AND v.workspace_id=$2 AND v.started_at>=$3 AND v.started_at<$4
   AND v.provider<>'local' AND v.receipt->>'simulated' IS DISTINCT FROM 'true'
   AND (v.sent_at IS NOT NULL OR v.finished_at IS NULL)
 UNION ALL
 SELECT 'explorer',e.id,e.maximum_cents,e.charged_cents,e.state IN ('running','unresolved'),
    NULL,NULL,NULL,NULL,
    (e.charged_cents IS NULL OR e.charged_cents=(SELECT sum((x->>'chargedCents')::int) FROM jsonb_array_elements(e.results) x))
      AND (e.actual_usd IS NULL OR e.actual_usd::numeric=(SELECT coalesce(sum((x->>'actualUsd')::numeric),0)
        FROM jsonb_array_elements(e.results) x)),
    (SELECT jsonb_agg(jsonb_build_object('provider',x->>'provider','hash',p.doc#>>'{supplier,hash}',
       'usd',CASE WHEN p.doc ? 'supplier' THEN p.doc#>>'{supplier,usd}'
         WHEN x->>'provider' IN ('google_ai_mode','google_ai_overview','openrouter') THEN p.doc->>'costUsd' END,
       'external',coalesce(p.doc->>'taskId',p.doc->>'responseId',p.doc->>'messageId'),
       'operator',u.cost_cents,'exposure',u.maximum_cents,'metered',p.doc->>'payer'='operator',
       'recorded',(p.doc->>'costCents')::int))
     FROM jsonb_array_elements(e.results) x
     LEFT JOIN LATERAL (
       SELECT coalesce(recovered->'receipt',original) doc, coalesce(recovered,original)->>'subRequestId' ref
       FROM (SELECT x->>'provider' provider) key
       LEFT JOIN jsonb_array_elements(e.receipt->'items') original ON original->>'provider'=key.provider
       LEFT JOIN jsonb_array_elements(e.receipt->'recovered') recovered ON recovered->>'provider'=key.provider
     ) p ON true LEFT JOIN app.provider_usage u ON u.id=p.ref::uuid
     WHERE x->>'provider'<>'local' AND p.doc->>'simulated' IS DISTINCT FROM 'true')
 FROM data.visibility_exploration e
 WHERE e.organization_id=$1 AND e.workspace_id=$2 AND e.created_at>=$3 AND e.created_at<$4
   AND EXISTS(SELECT FROM jsonb_array_elements(e.providers) x WHERE x->>'provider'<>'local')
 UNION ALL
 SELECT 'agent',r.id,r.maximum_cents,r.charged_cents,r.settled_at IS NULL,NULL,NULL,NULL,NULL,
    NOT EXISTS (SELECT FROM billing.agent_dispatch d LEFT JOIN billing.agent_receipt a ON a.ref=d.ref
      WHERE d.run_id=r.id AND ((a.ref IS NOT NULL AND r.charged_cents IS DISTINCT FROM a.charged_cents)
        OR (d.round=1 AND d.prior_cents<>0))),
    (SELECT jsonb_agg(jsonb_build_object('provider','openrouter','external',a.external_id,
      'hash',u.receipt->>'hash','usd',coalesce(u.receipt->>'usd',a.amount_usd),
      'operator',u.cost_cents,'exposure',u.maximum_cents,'rate',d.eur_per_usd,
      'metered',a.ref IS NOT NULL,'recorded',a.operator_cents,
      'channel',d.channel,'prior',d.prior_cents,'following',n.prior_cents,'maximum',d.maximum_cents,'version',r.price_version))
     FROM billing.agent_dispatch d LEFT JOIN billing.agent_receipt a ON a.ref=d.ref
     LEFT JOIN billing.agent_dispatch n ON n.run_id=d.run_id AND n.round=d.round+1
     LEFT JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id)
 FROM jobs.agent_run r
 WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.runner='platform'
   AND r.created_at>=$3 AND r.created_at<$4 AND (r.maximum_cents>0 OR EXISTS(
     SELECT FROM billing.agent_dispatch d WHERE d.run_id=r.id))
 UNION ALL
 -- No USD inference from EUR or the held maximum. A step can have two
 -- independent receipts (native search and the separately stated queries).
 SELECT 'discovery',d.id,0,0,d.finished_at IS NULL OR d.state='unresolved',
    NULL,d.charged_cents,d.maximum_cents,NULL,
    d.charged_cents IS NULL OR (d.charged_cents=least(d.maximum_cents,ceil(100*(d.progress->>'confirmedEur')::numeric))
      AND (d.progress->>'confirmedEur')::numeric=(SELECT coalesce(sum(s.cost_eur),0) FROM data.discovery_send s WHERE s.task_id=d.id)
      AND (d.kind='fanout' OR (u.id IS NOT NULL AND (u.cost_cents=d.charged_cents+d.held_cents OR d.state='unresolved')))),
    (SELECT jsonb_agg(jsonb_build_object(
       'provider',CASE WHEN d.kind='fanout' THEN d.plan->'models'->(s.step%jsonb_array_length(d.plan->'models'))->>'provider' ELSE 'dataforseo' END,
       'hash',s.receipt->>'hash','usd',s.receipt->>'usd','eur',s.cost_eur::text,'rate',d.plan->>'eurPerUsd'))
     FROM data.discovery_send s WHERE s.task_id=d.id)
 FROM data.discovery_task d
 LEFT JOIN app.provider_usage u ON u.id=d.id
 WHERE d.organization_id=$1 AND d.workspace_id=$2 AND d.accepted_at>=$3 AND d.accepted_at<$4
   AND d.kind<>'collect' AND EXISTS (SELECT FROM data.discovery_send s WHERE s.task_id=d.id)
), sample AS MATERIALIZED (
 SELECT * FROM orders ORDER BY source,id LIMIT 501
), report AS (
 SELECT o.source,encode(sha256(convert_to(o.id::text,'UTF8')),'hex') AS ref,o.maximum,o.charged,o.pending,
   o.usd,o.operator,o.exposure,o.rate,o.valid,l.reserved,l.captured,l.released,
   CASE o.source
     WHEN 'market' THEN EXISTS (SELECT FROM billing.market_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'keyword' THEN EXISTS (SELECT FROM billing.keyword_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'visibility' THEN EXISTS (SELECT FROM billing.visibility_hold WHERE run_id=o.id AND NOT settled)
     WHEN 'explorer' THEN EXISTS (SELECT FROM billing.visibility_exploration_hold WHERE exploration_id=o.id AND NOT settled)
     WHEN 'agent' THEN EXISTS (SELECT FROM billing.agent_hold WHERE run_id=o.id AND NOT settled)
     WHEN 'discovery' THEN EXISTS (SELECT FROM billing.discovery_hold WHERE task_id=o.id AND NOT settled)
   END AS "budgetOpen",
   (SELECT jsonb_agg((item-'external')||jsonb_build_object(
       'provider',CASE WHEN item->>'provider' IN ('google_ai_mode','google_ai_overview') THEN 'dataforseo' ELSE item->>'provider' END,
       'hash',coalesce(item->>'hash',encode(sha256(convert_to(item->>'external','UTF8')),'hex')))
       ORDER BY item->>'provider',item->>'external',item->>'hash',item->>'batch')
     FROM jsonb_array_elements(o.lines) item) AS lines
 FROM sample o CROSS JOIN LATERAL (
   SELECT coalesce(sum(cents) FILTER(WHERE kind='reserve'),0)::int reserved,
     coalesce(sum(cents) FILTER(WHERE kind='capture'),0)::int captured,
     coalesce(sum(cents) FILTER(WHERE kind='return'),0)::int released
   FROM billing.ledger_event WHERE organization_id=$1 AND source_id=o.id
     AND source=CASE o.source WHEN 'explorer' THEN 'visibility' ELSE o.source END
 ) l
)
SELECT (billing.reconciliation($1,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'matched')::boolean AS wallet,
   CASE WHEN (SELECT count(*)<=500 AND coalesce(sum(jsonb_array_length(lines)),0)<=5000 FROM sample)
     THEN (SELECT coalesce(jsonb_agg(to_jsonb(report) ORDER BY source,ref),'[]') FROM report) END AS orders`

export async function invoiceEvidence(db: Client, cmd: Extract<Command, { action: 'check-invoice' }>) {
  const { organization, workspace, fromMs, untilMs } = cmd
  if (fromMs >= untilMs || untilMs - fromMs > 31 * 86400000) throw new Error('Choose up to 31 UTC days')
  const result = await db.query<{ wallet: boolean; orders: unknown[] | null }>(evidence, [
    organization,
    workspace,
    fromMs,
    untilMs,
  ])
  const report = result.rows[0]!
  if (!report.orders) throw new Error('Choose a shorter invoice period')
  return report
}
