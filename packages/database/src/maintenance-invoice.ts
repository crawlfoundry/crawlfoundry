import type { Client } from 'pg'
import type { Command } from './maintenance-command.ts'
import { workspaceOperator } from './maintenance-sites.ts'

export function invoiceRef(id: 'o.id' | 'r.id') {
  return `encode(sha256(convert_to(${id}::text,'UTF8')),'hex')`
}

// A check of any domain sends several requests under one order. What a request cost for
// certain is on its call. Requests stated at zero cost are on no invoice.
const checkOrders = (scope: string) => `
 SELECT 'check',c.id,c.maximum_cents,CASE c.payer WHEN 'wallet' THEN c.charged_cents ELSE 0 END,
    c.settled_at IS NULL OR k.open,k.usd::text,ceil(k.usd*c.eur_per_usd*100)::int,c.external_cents,c.eur_per_usd::text,
    CASE WHEN c.settled_at IS NOT NULL THEN k.usd<=c.external_usd END,k.lines
 FROM jobs.check_order c CROSS JOIN LATERAL (
   SELECT coalesce(bool_or(x.actual_usd IS NULL),false) AS open,
     CASE WHEN bool_and(x.actual_usd IS NOT NULL) THEN sum(x.actual_usd) END AS usd,
     jsonb_agg(jsonb_build_object('provider','dataforseo','external',x.task,'usd',x.actual_usd::text)) AS lines
   FROM jobs.check_call x WHERE x.order_id=c.id AND x.actual_usd IS DISTINCT FROM 0
 ) k
 WHERE c.organization_id=$1 AND ${scope} AND NOT c.simulated
   AND c.accepted_at>=$3 AND c.accepted_at<$4 AND (k.lines IS NOT NULL OR c.settled_at IS NULL)`

// Search volume of towns. One task per order at one price, whatever the number of keywords.
const volumeOrders = `
 SELECT 'volume',v.id,CASE WHEN v.plan ? 'wallet' THEN v.price ELSE 0 END,CASE WHEN v.plan ? 'wallet' THEN v.charged ELSE 0 END,
    v.settled_at IS NULL OR v.state='unresolved',v.receipt->>'externalUsd',
    ceil((v.receipt->>'externalUsd')::numeric*(v.plan#>>'{pricing,eurPerUsd}')::numeric*100)::int,
    ceil((v.plan#>>'{pricing,externalUsd}')::numeric*(v.plan#>>'{pricing,eurPerUsd}')::numeric*100)::int,
    v.plan#>>'{pricing,eurPerUsd}',
    CASE WHEN v.receipt IS NOT NULL THEN
      (v.receipt->>'externalUsd')::numeric<=(v.plan#>>'{pricing,externalUsd}')::numeric END,
    jsonb_build_array(jsonb_build_object('provider','dataforseo','external',v.receipt->>'taskId',
      'usd',v.receipt->>'externalUsd','base',v.plan#>>'{pricing,externalUsd}'))
 FROM jobs.local_volume_order v
 WHERE v.organization_id=$1 AND v.workspace_id=$2 AND v.plan->>'simulated'='false'
   AND v.accepted_at>=$3 AND v.accepted_at<$4 AND (v.sent_at IS NOT NULL OR v.settled_at IS NULL)`

const workspaceOrders = `
 -- An order paid from the balance keeps both prices: the customer's and our own.
 SELECT 'market',m.id,CASE WHEN m.plan ? 'wallet' THEN m.price ELSE 0 END,CASE WHEN m.plan ? 'wallet' THEN m.charged ELSE 0 END,
    m.settled_at IS NULL OR m.state='unresolved',m.receipt->>'externalUsd',
    CASE WHEN m.plan ? 'wallet' THEN ceil((m.receipt->>'externalUsd')::numeric*(m.plan#>>'{pricing,eurPerUsd}')::numeric*100)::int
      ELSE (m.receipt->>'chargedCents')::int END,
    CASE WHEN m.plan ? 'wallet' THEN ceil((m.plan#>>'{pricing,externalUsd}')::numeric*(m.plan#>>'{pricing,eurPerUsd}')::numeric*100)::int
      ELSE m.price END,m.plan#>>'{pricing,eurPerUsd}',
    CASE WHEN m.receipt IS NOT NULL THEN m.receipt->>'id'=m.id::text AND
      (m.receipt->>'externalUsd')::numeric<=(m.plan#>>'{pricing,externalUsd}')::numeric END,
    jsonb_build_array(jsonb_build_object('provider','dataforseo','external',m.receipt->>'taskId',
      'usd',m.receipt->>'externalUsd','base',m.plan#>>'{pricing,baseUsd}')
      || CASE WHEN m.kind='marketLinks' AND m.plan ? 'pricing' AND NOT (m.plan ? 'report') THEN
        jsonb_build_object('backlinks',jsonb_build_object('requested',m.plan->'rows','priceVersion',m.price_version,
          'state',m.state,'rowUsd',m.plan#>>'{pricing,rowUsd}','counts',m.receipt->'backlinkRows'))
      ELSE '{}'::jsonb END)
 FROM jobs.market_order m
 WHERE m.organization_id=$1 AND m.workspace_id=$2 AND m.plan->>'simulated'='false'
   AND m.accepted_at>=$3 AND m.accepted_at<$4 AND (m.sent_at IS NOT NULL OR m.settled_at IS NULL)
 UNION ALL
 SELECT 'keyword',k.id,k.price,k.charged,k.settled_at IS NULL OR k.state='unresolved',
    invoice.total_usd::text,invoice.exposure_cents,k.exposure,k.plan#>>'{rates,eurPerUsd}',
    CASE WHEN k.receipt IS NOT NULL THEN jobs.keyword_evidence(k,k.receipt,'[]') AND
      -- Cloud quotes hide the supplier price. One base fee covers all dispatched units,
      -- even if fewer readings were delivered. Check USD before rounding to cents.
      CASE WHEN k.plan#>>'{quote,channel}'='cloud' AND k.receipt->>'costUsd' IS NOT NULL THEN
        (k.plan#>>'{rates,channel}'='cloud'
         AND jsonb_array_length(k.tags) BETWEEN 1 AND 100
         AND jsonb_array_length(k.tags)=jsonb_array_length(k.plan->'purchases')
         AND (k.receipt->>'costUsd')::numeric<=CASE WHEN k.plan#>>'{quote,kind}'='metrics'
           THEN (k.plan#>>'{rates,metricsBase}')::numeric+jsonb_array_length(k.tags)*(k.plan#>>'{rates,metricsEach}')::numeric
           -- Ten results are one page. Protection costs one more page per lookup.
           ELSE jsonb_array_length(k.tags)*(CASE WHEN k.plan#>>'{quote,depth}'='100' THEN (k.plan#>>'{rates,serp100}')::numeric
               ELSE (k.plan#>>'{quote,depth}')::numeric/10*(k.plan#>>'{rates,serp10}')::numeric END
             +CASE WHEN k.plan#>'{quote,protect}'='true' THEN (k.plan#>>'{rates,serp10}')::numeric ELSE 0 END) END) IS TRUE
      -- The possible second measurement is an order of its own.
      ELSE (k.receipt->>'costUsd')::numeric<=(k.plan#>>'{quote,externalUsd}')::numeric
        -coalesce((k.plan#>>'{quote,recheck,externalUsd}')::numeric,0) END END,
    (SELECT jsonb_agg(jsonb_build_object('provider','dataforseo','external',t->>'taskId',
      'usd',t->>'costUsd','base',CASE WHEN k.plan#>>'{quote,kind}'='metrics' THEN k.plan#>>'{rates,metricsBase}' ELSE '0' END))
     FROM jsonb_array_elements(invoice.tickets) t)
 FROM jobs.keyword_order k
 CROSS JOIN LATERAL jobs.keyword_effective_invoice(k) invoice
 WHERE k.organization_id=$1 AND k.workspace_id=$2 AND k.plan#>>'{quote,simulated}'='false'
   -- The relay holds the supplier invoice and wallet postings for live Connect orders.
   AND k.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
   AND k.accepted_at>=$3 AND k.accepted_at<$4 AND (k.sent_at IS NOT NULL OR k.settled_at IS NULL)
 UNION ALL
 -- Area run costs include unconfirmed exposure. Only independently verified
 -- ticket prices belong in the final invoice total.
 SELECT 'area',r.id,CASE WHEN c.channel='cloud' THEN r.maximum_cents ELSE 0 END,
    CASE WHEN c.channel='cloud' THEN r.cost_cents ELSE 0 END,invoice.total_usd IS NULL,invoice.total_usd::text,
    ceil(invoice.total_usd*(c.approved_rates->>'eurPerUsd')::numeric*100)::int,r.maximum_cents,
    c.approved_rates->>'eurPerUsd',invoice.valid AND
      -- The customer pays for stored measurements, the operator for the rest.
      CASE WHEN c.channel='cloud' THEN r.cost_cents IN (0,jobs.area_cents(c,jobs.area_delivered_usd(r,c.points_count)))
        ELSE r.cost_cents=ceil(r.usd*(c.approved_rates->>'eurPerUsd')::numeric*100) END,invoice.lines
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
    -- OpenRouter also answers for other makers. The receipt names the account that sends the invoice.
    jsonb_build_array(jsonb_build_object('provider',coalesce(v.receipt#>>'{supplier,provider}',v.provider),
      'usd',proof.usd,'hash',v.receipt#>>'{supplier,hash}',
      'external',coalesce(v.receipt->>'taskId',v.receipt->>'responseId',v.receipt->>'messageId')))
 FROM data.visibility_run v JOIN app.workspace w ON w.id=v.workspace_id
 CROSS JOIN LATERAL (SELECT CASE WHEN v.receipt ? 'supplier' THEN v.receipt#>>'{supplier,usd}'
   WHEN v.provider IN ('google_ai_mode','google_ai_overview','openrouter') THEN v.receipt->>'costUsd' END usd) proof
 LEFT JOIN app.provider_usage u ON u.id=v.id
 WHERE w.organization_id=$1 AND v.workspace_id=$2 AND v.started_at>=$3 AND v.started_at<$4
   AND v.provider<>'local' AND v.receipt->>'simulated' IS DISTINCT FROM 'true'
   AND (v.sent_at IS NOT NULL OR v.finished_at IS NULL)
   -- Their supplier amount and the operator's meter belong to the call that ordered them.
   AND NOT jobs.visibility_app(v.provider)
 UNION ALL
 -- One call orders up to 100 app answers. Without a receipt its amount stays open.
 SELECT 'visibility',d.id,0,0,d.cost_usd IS NULL,trim_scale(d.cost_usd)::text,u.cost_cents,u.maximum_cents,k.rate,
    (d.meter_cents=0 OR u.id IS NOT NULL) AND (d.cost_usd IS NULL OR d.cost_usd=k.usd),k.lines
 FROM jobs.visibility_dispatch d JOIN jobs.visibility_batch b ON b.id=d.run_id
 CROSS JOIN LATERAL (SELECT max(v.eur_per_usd) rate,coalesce(sum(t.cost_usd),0) usd,
     bool_or(v.receipt->>'simulated' IS NOT DISTINCT FROM 'true') simulated,
     jsonb_agg(jsonb_build_object('provider','dataforseo','external',t.provider_id,'usd',trim_scale(t.cost_usd)::text)
       ORDER BY t.place) FILTER (WHERE t.state<>'rejected') lines
   FROM jobs.visibility_task t JOIN data.visibility_run v ON v.id=t.answer WHERE t.dispatch_id=d.id) k
 LEFT JOIN app.provider_usage u ON u.id=d.id
 WHERE b.organization_id=$1 AND b.workspace_id=$2 AND d.sent_at>=$3 AND d.sent_at<$4
   AND d.cost_usd IS DISTINCT FROM 0 AND NOT k.simulated
 UNION ALL
 -- A run over many questions is paid once. Its answers above carry the supplier receipts.
 -- Answers without a receipt can be booked a second time within a day, under an ID of their own.
 SELECT 'visibilityRun',x.id,x.maximum,x.charged,x.pending,NULL,NULL,NULL,NULL,
    b.cost_cents IS NULL OR b.cost_cents<=(SELECT ceil(coalesce(sum(a.actual_micros),0)/10000.0)
      FROM jobs.visibility_ask a WHERE a.run_id=b.id),NULL
 FROM jobs.visibility_batch b
 CROSS JOIN LATERAL (SELECT coalesce(sum(e.cents) FILTER(WHERE e.kind='reserve'),0)::int held,
     coalesce(sum(e.cents) FILTER(WHERE e.kind='capture'),0)::int captured
   FROM billing.ledger_event e WHERE e.organization_id=b.organization_id AND e.source='visibility'
     AND e.source_id=b.rest_id) rest
 CROSS JOIN LATERAL (VALUES
   (b.id,b.maximum_cents,b.cost_cents-rest.captured,b.state='running'),
   (b.rest_id,rest.held,CASE WHEN b.rest_cents IS NULL THEN rest.captured END,b.rest_cents IS NOT NULL)
 ) x(id,maximum,charged,pending)
 WHERE b.organization_id=$1 AND b.workspace_id=$2 AND b.payer='wallet'
   AND b.measured_at>=$3 AND b.measured_at<$4 AND x.maximum>0
 UNION ALL
 SELECT 'explorer',e.id,e.maximum_cents,e.charged_cents,e.state IN ('running','unresolved'),
    NULL,NULL,NULL,NULL,
    (e.charged_cents IS NULL OR e.charged_cents=(SELECT sum((x->>'chargedCents')::int) FROM jsonb_array_elements(e.results) x))
      AND (e.actual_usd IS NULL OR e.actual_usd::numeric=(SELECT coalesce(sum((x->>'actualUsd')::numeric),0)
        FROM jsonb_array_elements(e.results) x)),
    (SELECT jsonb_agg(jsonb_build_object('provider',coalesce(p.doc#>>'{supplier,provider}',x->>'provider'),
       'hash',p.doc#>>'{supplier,hash}',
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
     WHERE x->>'provider'<>'local' AND p.doc->>'simulated' IS DISTINCT FROM 'true'
       AND NOT EXISTS(SELECT FROM billing.connect_answer c WHERE c.ref=data.exploration_reference(e.id,x->>'provider')))
 FROM data.visibility_exploration e
 WHERE e.organization_id=$1 AND e.workspace_id=$2 AND e.created_at>=$3 AND e.created_at<$4
   AND EXISTS(SELECT FROM jsonb_array_elements(e.providers) x WHERE x->>'provider'<>'local'
     AND NOT EXISTS(SELECT FROM billing.connect_answer c WHERE c.ref=data.exploration_reference(e.id,x->>'provider')))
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
     LEFT JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id
       -- A Cloud instruction reserves before the final send check. Keep the wallet order
       -- but expect no supplier line if that reservation was cancelled at zero cost.
       AND (r.state='cancelled' AND r.failure='stopped' AND r.settled_at IS NOT NULL AND r.charged_cents=0
         AND d.channel='cloud' AND d.round=1 AND n.ref IS NULL
         AND u.kind='openrouter' AND u.cost_cents=0 AND u.receipt IS NULL AND a.ref IS NULL
         AND EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id)) IS NOT TRUE)
 FROM jobs.agent_run r
 WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.runner='platform'
   AND r.created_at>=$3 AND r.created_at<$4 AND (r.maximum_cents>0 OR EXISTS(
     SELECT FROM billing.agent_dispatch d WHERE d.run_id=r.id))
 UNION ALL
 -- Only scoped invoice fields survive research run cleanup.
 SELECT 'discovery',d.id,CASE WHEN app.service_mode()='cloud' THEN d.maximum_cents ELSE 0 END,
    CASE WHEN app.service_mode()='cloud' AND d.held_cents>0 THEN NULL
      WHEN app.service_mode()='cloud' THEN d.charged_cents ELSE 0 END,d.pending,
    NULL,d.operator_cents,d.maximum_cents,NULL,d.valid,d.lines
 FROM billing.discovery_invoices d
 WHERE d.organization_id=$1 AND d.workspace_id=$2 AND d.accepted_at>=$3 AND d.accepted_at<$4
 UNION ALL ${checkOrders('c.workspace_id=$2')}
 UNION ALL ${volumeOrders}`

// The customer pays for delivered units. The supplier ceiling covers all
// dispatched units, even after result cleanup or a late, failed delivery.
// Legacy grants have no verified rates. Do not recover them from rounded cents.
const relayOrders = `
 SELECT 'connect',s.id,s.maximum,s.charged,s.state IN ('sent','unresolved'),
    s.receipt->>'costUsd',
    CASE WHEN cost.actual BETWEEN 0 AND 2147483647 THEN cost.actual::int END,
    CASE WHEN cost.reserved BETWEEN 1 AND 500 THEN cost.reserved::int END,g.eur_per_usd,
    CASE WHEN s.state IN ('completed','failed') THEN coalesce(
      s.supplier_tag IS NOT NULL AND s.receipt @> jsonb_build_object(
        'saleId',s.id,'grantId',s.grant_id,'operation',s.operation_id,'fingerprint',s.fingerprint,
        'state',s.state,'settledAt',s.settled_at,'chargedCents',s.charged)
      AND pg_input_is_valid(s.receipt->>'supplierTask','uuid')
      AND s.receipt->>'supplierTask'<>'00000000-0000-0000-0000-000000000000'
      AND (s.receipt->>'delivered')::int BETWEEN 0 AND 100
      AND (s.state='completed')=((s.receipt->>'delivered')::int>0)
      AND (g.eur_per_usd IS NULL OR (jsonb_array_length(s.charges) BETWEEN 2 AND 101
        AND usd.actual<=usd.maximum AND cost.reserved=s.exposure))
      AND s.charges->-1=to_jsonb(s.maximum)
      AND s.charges->((s.receipt->>'delivered')::int)=to_jsonb(s.charged),false) END,
    jsonb_build_array(jsonb_build_object('provider','dataforseo','external',s.receipt->>'supplierTask',
      'usd',s.receipt->>'costUsd','base',g.metrics_base)),NULL::text
 FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
 CROSS JOIN LATERAL (SELECT (s.receipt->>'costUsd')::numeric AS actual,
    g.metrics_base::numeric+(jsonb_array_length(s.charges)-1)*g.metrics_each::numeric AS maximum) usd
 CROSS JOIN LATERAL (SELECT ceil(usd.actual*g.eur_per_usd::numeric*100) AS actual,
    ceil(usd.maximum*g.eur_per_usd::numeric*100) AS reserved) cost
 WHERE s.grant_id=$2 AND s.product IS NULL AND s.sent_at>=$3 AND s.sent_at<$4 AND s.state<>'denied'
   AND (s.supplier_tag IS NOT NULL OR s.receipt->>'supplierTask' IS NOT NULL OR s.state IN ('completed','unresolved')
     OR (s.state='failed' AND s.receipt->>'costUsd' IS DISTINCT FROM '0'))
 UNION ALL
 -- A lasting link sends several requests per order. Each one keeps its own supplier
 -- receipts, the customer pays the delivered ones together and rounded once.
 -- A request without a known outcome has no receipt and keeps the order open.
 SELECT 'connect',s.id,s.maximum,s.charged,s.state IN ('sent','unresolved') OR p.open>0,
    CASE WHEN p.open=0 AND s.supplier<>'seranking' THEN trim_scale(p.usd)::text END,s.supplier_cents,s.exposure,s.offer->>'eurPerUsd',
    CASE WHEN s.state IN ('completed','failed') THEN coalesce(p.matched AND (s.state='completed')=(p.delivered>0)
      AND (s.receipt->>'parts')::int=p.parts AND (s.receipt->>'chargedUsd')::numeric=p.sold
      AND (s.supplier<>'seranking' OR ((s.receipt->>'credits')::integer=p.credits
        AND s.supplier_cents=ceil(p.used*(s.offer#>>'{ranking,eurPer1000Units}')::numeric/10)
        AND s.charged=ceil(p.credits*(s.offer#>>'{ranking,eurPer1000Units}')::numeric*(100+billing.channel_markup('connect'))/1000))),false) END,
    (SELECT jsonb_agg(CASE WHEN s.supplier='seranking' THEN jsonb_build_object(
        'provider',s.supplier,'hash',l.r->>'id','credits',l.r->'credits','usd',NULL)
      ELSE jsonb_build_object('provider',s.supplier,'external',l.r->>'id','usd',l.r->>'usd','base',l.r->>'base') END)
     FROM billing.connect_part x CROSS JOIN LATERAL (
       SELECT r FROM jsonb_array_elements(x.receipts) r WHERE (r->>'usd')::numeric>0 OR (r->>'credits')::integer>0
       UNION ALL SELECT '{}'::jsonb WHERE x.state IN ('sent','lost')) l
     WHERE x.sale_id=s.id),
    CASE WHEN s.charged IS NOT NULL AND s.supplier<>'seranking' THEN trim_scale(p.sold)::text END
 FROM billing.connect_sale s CROSS JOIN LATERAL (
   SELECT count(*)::int parts,count(*) FILTER(WHERE x.state IN ('sent','lost')) open,
     count(*) FILTER(WHERE d.delivered) delivered,coalesce(sum(x.cost_usd),0) usd,
     coalesce(sum(x.cost_usd) FILTER(WHERE d.delivered),0) sold,
     coalesce(sum(x.used_credits) FILTER(WHERE d.delivered),0) credits,
     coalesce(sum(CASE WHEN x.state='lost' THEN x.maximum_credits ELSE x.used_credits END),0) used,
     coalesce(bool_and(x.cost_usd<=x.maximum_usd AND x.cost_usd=(SELECT coalesce(sum((r->>'usd')::numeric),0)
       FROM jsonb_array_elements(x.receipts) r)) FILTER(WHERE x.state IN ('answered','failed')),true) matched
   FROM billing.connect_part x CROSS JOIN LATERAL (SELECT x.state='answered'
     AND (x.served_at IS NOT NULL OR (s.supplier<>'seranking' AND s.product NOT IN ('text','agent')
       AND (s.receipt->>'expired')::boolean IS NOT TRUE)) delivered) d
   WHERE x.sale_id=s.id) p
 WHERE s.grant_id=$2 AND s.product IS NOT NULL AND s.sent_at>=$3 AND s.sent_at<$4 AND s.state<>'denied'
   -- An order that ended without any cost has nothing to compare.
   AND (s.state IN ('sent','unresolved') OR s.charged>0 OR p.open>0 OR p.usd>0 OR p.used>0)`

// Select exactly one source before counting orders and summing postings.
// A shared keyword task or a multi-model run must not multiply them.
const evidence = (orders: string, relay: boolean) => `
WITH orders(source,id,maximum,charged,pending,usd,operator,exposure,rate,valid,lines${relay ? ',sold' : ''}) AS (
${orders}
), sample AS MATERIALIZED (
 -- Paid from the balance at Crawl Foundry. No supplier bills this installation for it.
 SELECT * FROM orders o WHERE NOT EXISTS(SELECT FROM billing.connect_order c WHERE c.id=o.id)
   AND NOT EXISTS(SELECT FROM billing.connect_answer c WHERE c.ref=o.id)
 ORDER BY source,id LIMIT 501
), report AS (
 SELECT o.source,${invoiceRef('o.id')} AS ref,o.maximum,o.charged,o.pending,
   o.usd,o.operator,o.exposure,o.rate,o.valid,${relay ? 'o.sold,' : ''}l.reserved,l.captured,l.released,
   CASE WHEN o.source='agent' THEN (
     SELECT CASE
       WHEN EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN
         jsonb_build_object('type','instruction','cents',billing.instruction_cost(r))
       WHEN EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN
         jsonb_build_object('type','direct')
     END FROM jobs.agent_run r WHERE r.id=o.id
   ) END AS agent,
   CASE o.source
     WHEN 'connect' THEN o.charged IS NULL
     WHEN 'market' THEN EXISTS (SELECT FROM billing.market_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'check' THEN EXISTS (SELECT FROM billing.check_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'volume' THEN EXISTS (SELECT FROM billing.local_volume_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'keyword' THEN EXISTS (SELECT FROM billing.keyword_hold WHERE order_id=o.id AND NOT settled)
     WHEN 'visibility' THEN EXISTS (SELECT FROM billing.visibility_hold WHERE run_id=o.id AND NOT settled)
     WHEN 'visibilityRun' THEN EXISTS (SELECT FROM billing.visibility_batch_hold WHERE ref=o.id AND NOT settled)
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
     AND source=ANY(CASE WHEN o.source IN ('explorer','visibilityRun') THEN ARRAY['visibility']
       WHEN o.source='check' THEN ARRAY['market','visibility']
       WHEN o.source='volume' THEN ARRAY['local_volume'] ELSE ARRAY[o.source] END)
 ) l
)
SELECT (billing.reconciliation($1,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'matched')::boolean AS wallet,
   CASE WHEN (SELECT count(*)<=500 AND coalesce(sum(jsonb_array_length(lines)),0)<=5000 FROM sample)
     THEN (SELECT coalesce(jsonb_agg(to_jsonb(report) ORDER BY source,ref),'[]') FROM report) END AS orders`

export async function invoiceEvidence(
  db: Client,
  cmd: Extract<Command, { action: 'check-invoice' }>,
  epoch?: string,
) {
  const { organization, workspace, grant, checks, fromMs, untilMs } = cmd
  if (fromMs >= untilMs || untilMs - fromMs > 31 * 86400000) throw new Error('Choose up to 31 UTC days')
  if (grant) {
    // A payer workspace authorizes the operator. Sales belong to the grant,
    // including after revocation, never to the remote customer's workspace.
    const { org } = await workspaceOperator(db, workspace, cmd.email, 'read-only')
    if (org !== organization) throw new Error('Organization mismatch')
    const account = await db.query(
      // A lasting link keeps its ID when it is renewed or gets a new key. After a
      // restore of this Cloud its earlier sales carry the former epoch.
      `SELECT FROM billing.connect_grant g JOIN app.installation i ON i.epoch=$3
       WHERE g.id=$1 AND g.organization_id=$2 AND g.side='cloud'
         AND g.price_version>1 AND g.redeemed_at IS NOT NULL
         AND CASE g.term WHEN 2 THEN billing.channel_served(i.service_mode,'connect')
           ELSE g.epoch=i.epoch AND i.service_mode='connect-cloud'
             AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND g.agreement_until IS NOT NULL END
         AND NOT billing.test_profile()
         AND current_setting('transaction_read_only')='on'`,
      [grant, org, epoch],
    )
    if (account.rowCount !== 1) throw new Error('Connect invoice scope mismatch')
  }
  // Checks without a website belong to the organization. The website only authorizes the operator.
  const orders = grant
    ? relayOrders
    : checks
      ? checkOrders('$2::uuid IS NOT NULL AND c.workspace_id IS NULL')
      : workspaceOrders
  const result = await db.query<{ wallet: boolean; orders: unknown[] | null }>(
    evidence(orders, !!grant),
    [organization, grant ?? workspace, fromMs, untilMs],
  )
  const report = result.rows[0]!
  if (!report.orders) throw new Error('Choose a shorter invoice period')
  if (grant) return { ...report, grant }
  // Their sales are on the same supplier invoice, but each link is checked on its own.
  const links = await db.query<{ grant: string; label: string }>(
    `SELECT g.id AS grant,g.label FROM billing.connect_grant g
     WHERE g.organization_id=$1 AND g.side='cloud' AND g.term=2 AND EXISTS(
       SELECT FROM billing.connect_sale s WHERE s.grant_id=g.id AND s.product IS NOT NULL
         AND s.state<>'denied' AND s.sent_at>=$2 AND s.sent_at<$3)
     ORDER BY g.issued_at,g.id LIMIT 500`,
    [organization, fromMs, untilMs],
  )
  return links.rows.length ? { ...report, connections: links.rows } : report
}
