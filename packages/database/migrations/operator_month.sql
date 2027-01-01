-- @online
CREATE INDEX operator_ledger_period ON billing.ledger_event(kind,at)
 WHERE kind IN ('capture','paid','reverse','reinstate','return');
-- @online
CREATE INDEX operator_explorer_period ON data.visibility_exploration(finished_at);
-- @online
CREATE INDEX operator_usage_period ON app.provider_usage(settled_at);
-- @online
CREATE INDEX operator_visibility_period ON data.visibility_run(finished_at);
-- @online
CREATE INDEX operator_dispatch_period ON jobs.visibility_dispatch(sent_at);
-- @online
CREATE INDEX operator_sale_period ON billing.connect_sale(settled_at);
-- @online
CREATE INDEX operator_connect_period ON billing.connect_order(settled_at);

-- Admission counters include commitments and markups. Only receipts are costs.
CREATE FUNCTION billing.operator_order_receipts(from_ms bigint,until_ms bigint)
RETURNS TABLE(id uuid,channel text,product text,stamp bigint,cost numeric,ceiling numeric,
 pending boolean,loss numeric,opened bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 WITH sales AS MATERIALIZED (
   SELECT id,grant_id,product,supplier,settled_at,sent_at,supplier_cents,receipt,exposure,state,offer->>'eurPerUsd' AS rate
   FROM billing.connect_sale s WHERE s.state<>'denied' AND (s.settled_at IS NULL
     OR (s.settled_at>=from_ms AND s.settled_at<until_ms) OR s.state='unresolved'
     OR (s.supplier='openrouter' AND s.id IN (SELECT sale_id FROM billing.connect_part WHERE state='lost')))
 ), parts AS (
   SELECT s.id,sum(p.cost_usd)*s.rate::numeric*100 AS known,
     ceil(sum(p.maximum_usd) FILTER(WHERE p.state='lost')*s.rate::numeric*100) AS missing
   FROM sales s JOIN billing.connect_part p ON p.sale_id=s.id
   WHERE s.supplier='openrouter' AND s.state='completed' GROUP BY s.id,s.rate
 ), checks AS (
   SELECT k.order_id,sum(k.actual_usd) AS usd,bool_or(k.state='unresolved' AND k.actual_usd IS NULL) AS unclear,
     bool_or(k.state='stored') AS delivered FROM jobs.check_call k GROUP BY k.order_id
 ), orders(id,channel,product,stamp,cost,ceiling,pending,lost,opened) AS (
  SELECT s.id,'connect',coalesce(s.product,'keywordMetrics'),coalesce(s.settled_at,s.sent_at),
    coalesce(parts.known,s.supplier_cents,CASE WHEN s.product IS NULL THEN
     (s.receipt->>'costUsd')::numeric*g.eur_per_usd::numeric*100 END),coalesce(parts.missing,s.exposure),
    s.state='sent' OR (s.state='unresolved' AND s.supplier_cents IS NULL) OR parts.missing IS NOT NULL,s.state IN ('failed','unresolved'),s.sent_at
   FROM sales s JOIN billing.connect_grant g ON g.id=s.grant_id LEFT JOIN parts ON parts.id=s.id
  UNION ALL
  SELECT k.id,k.plan#>>'{quote,channel}',billing.keyword_product(k.plan#>>'{quote,kind}'),
    coalesce(k.settled_at,k.accepted_at),(k.receipt->>'costCents')::bigint,k.exposure,
    k.settled_at IS NULL OR k.state='unresolved',k.state NOT IN ('completed','partial'),k.accepted_at
   FROM jobs.keyword_order k WHERE k.accepted_at IS NOT NULL
  UNION ALL
  SELECT m.id,coalesce(m.plan#>>'{wallet,channel}',m.plan->>'channel','selfhost'),m.kind,coalesce(m.settled_at,m.accepted_at),
    (m.receipt->>'externalUsd')::numeric*(m.plan#>>'{pricing,eurPerUsd}')::numeric*100,
    coalesce(ceil((m.plan#>>'{pricing,externalUsd}')::numeric*(m.plan#>>'{pricing,eurPerUsd}')::numeric*100),m.price),
    m.settled_at IS NULL OR m.state='unresolved',m.state<>'complete',m.accepted_at
   FROM jobs.market_order m WHERE m.accepted_at IS NOT NULL AND m.plan ? 'pricing'
  UNION ALL
  SELECT l.id,l.plan->>'channel','localVolume',coalesce(l.settled_at,l.accepted_at),
    (l.receipt->>'externalUsd')::numeric*(l.plan#>>'{pricing,eurPerUsd}')::numeric*100,
    l.price,l.settled_at IS NULL OR l.state='unresolved',l.state='lost',l.accepted_at
   FROM jobs.local_volume_order l WHERE l.accepted_at IS NOT NULL
  UNION ALL
  SELECT o.id,o.channel,billing.check_source(o.kind),coalesce(o.settled_at,o.accepted_at),
    x.usd*o.eur_per_usd*100,o.external_cents,o.settled_at IS NULL OR coalesce(x.unclear,false),NOT x.delivered,o.accepted_at
   FROM jobs.check_order o LEFT JOIN checks x ON x.order_id=o.id
   WHERE o.accepted_at IS NOT NULL
  UNION ALL
  SELECT r.id,c.channel,'area',coalesce(r.settled_at,r.accepted_at),
    CASE WHEN r.settled_at IS NOT NULL THEN r.usd*(c.approved_rates->>'eurPerUsd')::numeric*100 END,
    r.maximum_cents,r.settled_at IS NULL OR r.state='unresolved',r.state='failed',r.accepted_at
   FROM jobs.area_run r JOIN jobs.area_schedule c ON c.id=r.schedule_id
 )
  SELECT id,channel,product,stamp,cost,ceiling,pending,CASE WHEN lost THEN cost END,opened FROM orders
   WHERE pending OR (stamp>=from_ms AND stamp<until_ms)
  UNION ALL
  SELECT o.id,'selfhost','connect',coalesce(o.settled_at,o.accepted_at),o.charged,o.maximum,
    o.state IN ('open','unresolved'),CASE WHEN o.state='failed' THEN o.charged END,o.accepted_at
   FROM billing.connect_order o WHERE o.state IN ('open','unresolved') OR
     (o.settled_at>=from_ms AND o.settled_at<until_ms)
$$;

CREATE FUNCTION billing.operator_ai_receipts(from_ms bigint,until_ms bigint)
RETURNS TABLE(id uuid,channel text,product text,stamp bigint,cost numeric,ceiling numeric,
 pending boolean,loss numeric,opened bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 WITH explorations AS (
   SELECT id,maximum_cents,created_at,finished_at,state,actual_usd,eur_per_usd,providers,results
   FROM data.visibility_exploration
   WHERE finished_at IS NULL OR state='unresolved' OR (finished_at>=from_ms AND finished_at<until_ms)
 ), explorer_lines AS (
   SELECT e.id,e.eur_per_usd,e.state='running' AS running,p.item AS picked,r.item AS result,
     data.exploration_reference(e.id,p.item->>'provider') AS ref
   FROM explorations e CROSS JOIN LATERAL jsonb_array_elements(e.providers) p(item)
   LEFT JOIN (
     SELECT x.id,j.item FROM explorations x CROSS JOIN LATERAL jsonb_array_elements(x.results) j(item)
   ) r ON r.id=e.id AND r.item->>'provider'=p.item->>'provider'
 ), discovery_refs AS (
   SELECT id AS ref FROM billing.discovery_live
   UNION ALL SELECT id FROM billing.discovery_archive
   UNION ALL SELECT data.discovery_meter(s.task_id,s.step) FROM data.discovery_send s
     JOIN data.discovery_task t ON t.id=s.task_id WHERE t.kind='fanout'
   UNION ALL SELECT data.discovery_meter(s.task_id,s.step) FROM billing.discovery_archive_line s
     JOIN billing.discovery_archive t ON t.id=s.task_id WHERE t.kind='fanout'
 ), dispatch AS (
   SELECT x.id,x.run_id,x.sent_at,x.cost_usd,x.maximum_usd,x.state,max(v.eur_per_usd::numeric) AS rate,
     bool_and(v.failure IS NOT NULL) AS lost
   FROM jobs.visibility_dispatch x JOIN jobs.visibility_task t ON t.dispatch_id=x.id
   JOIN data.visibility_run v ON v.id=t.answer
   WHERE x.cost_usd IS NULL OR (x.sent_at>=from_ms AND x.sent_at<until_ms)
   GROUP BY x.id
 )
  -- One app call can cover multiple answers.
  SELECT x.id,CASE WHEN b.payer='wallet' THEN 'cloud' ELSE 'selfhost' END,'visibility',x.sent_at,
    x.cost_usd*x.rate*100,ceil(x.maximum_usd*x.rate*100),
    x.cost_usd IS NULL AND x.state<>'rejected',CASE WHEN x.lost THEN x.cost_usd*x.rate*100 END,x.sent_at
   FROM dispatch x JOIN jobs.visibility_batch b ON b.id=x.run_id WHERE x.rate IS NOT NULL
  UNION ALL
  SELECT v.id,CASE WHEN b.payer='wallet' OR v.maximum_cents>0 THEN 'cloud' ELSE 'selfhost' END,'visibility',
   coalesce(u.settled_at,v.finished_at,v.started_at),p.cost,
   coalesce(u.maximum_cents,ceil(v.external_usd::numeric*v.eur_per_usd::numeric*100),v.maximum_cents),
   v.finished_at IS NULL OR v.failure IS NOT DISTINCT FROM 'unresolved' OR (u.id IS NOT NULL AND u.cost_cents IS NULL),
   CASE WHEN v.failure IS NOT NULL THEN p.cost END,v.started_at
   FROM data.visibility_run v LEFT JOIN jobs.visibility_batch b ON b.id=v.plan
   LEFT JOIN app.provider_usage u ON u.id=v.id
   CROSS JOIN LATERAL (SELECT coalesce(v.actual_usd::numeric*v.eur_per_usd::numeric*100,u.cost_cents) AS cost) p
   WHERE v.provider<>'local' AND (v.finished_at IS NULL OR v.failure='unresolved' OR
     (v.finished_at>=from_ms AND v.finished_at<until_ms) OR (u.settled_at>=from_ms AND u.settled_at<until_ms)
     OR (u.id IS NOT NULL AND u.cost_cents IS NULL))
    AND NOT EXISTS(SELECT FROM jobs.visibility_task t WHERE t.answer=v.id)
    AND NOT EXISTS(SELECT FROM billing.connect_answer a WHERE a.ref=v.id)
  UNION ALL
  -- Match each Explorer line by its deterministic reference, including direct accounts.
  SELECT e.id,CASE WHEN e.maximum_cents>0 THEN 'cloud' ELSE 'selfhost' END,'visibility',
   coalesce(e.finished_at,e.created_at),coalesce(p.cost,e.actual_usd::numeric*e.eur_per_usd::numeric*100),
   coalesce(p.cap,e.maximum_cents),e.state IN ('running','unresolved') OR coalesce(p.pending,false),
   CASE WHEN e.state='failed' THEN coalesce(p.cost,e.actual_usd::numeric*e.eur_per_usd::numeric*100)
     ELSE p.loss END,e.created_at
   FROM explorations e LEFT JOIN (
     SELECT l.id,sum(q.amount) AS cost,sum(q.amount) FILTER(WHERE l.result->>'state'<>'completed') AS loss,
      sum(coalesce(u.maximum_cents,(l.picked->>'externalMaximumCents')::integer,
        (l.picked->>'maximumCents')::integer)) FILTER(WHERE l.running OR l.result IS NULL OR l.result->>'state'='unresolved'
        OR (u.id IS NOT NULL AND u.cost_cents IS NULL)) AS cap,
      bool_or(u.id IS NOT NULL AND u.cost_cents IS NULL) AS pending
     FROM explorer_lines l LEFT JOIN app.provider_usage u ON u.id=l.ref
     CROSS JOIN LATERAL (SELECT coalesce((l.result->>'actualUsd')::numeric*
       coalesce(l.picked->>'eurPerUsd',l.eur_per_usd)::numeric*100,u.cost_cents) AS amount) q
     WHERE NOT EXISTS(SELECT FROM billing.connect_answer a WHERE a.ref=l.ref)
     GROUP BY l.id
   ) p ON p.id=e.id WHERE e.maximum_cents>0 OR p.cost IS NOT NULL OR p.pending
  UNION ALL
  SELECT coalesce(d.run_id,u.id),coalesce(d.channel,CASE WHEN b.price_version IS NOT NULL THEN 'cloud' ELSE 'selfhost' END),
    CASE WHEN d.ref IS NOT NULL THEN 'agent' WHEN b.source='review' THEN 'reviewAnswer'
      WHEN b.source='analysis' THEN 'websiteAnalysis' WHEN b.id IS NOT NULL THEN 'companyBrief'
      ELSE u.kind END,
    coalesce(u.settled_at,u.created_at),u.cost_cents,u.maximum_cents,u.cost_cents IS NULL,
    CASE WHEN b.result='failed' OR r.state='failed' THEN u.cost_cents END,u.created_at
   FROM app.provider_usage u LEFT JOIN billing.agent_dispatch d ON d.ref=u.id
   LEFT JOIN jobs.agent_run r ON r.id=d.run_id LEFT JOIN jobs.company_brief b ON b.id=u.id
   WHERE (u.settled_at IS NULL OR (u.settled_at>=from_ms AND u.settled_at<until_ms))
     AND NOT EXISTS(SELECT FROM data.visibility_run v WHERE v.id=u.id)
     AND NOT EXISTS(SELECT FROM jobs.visibility_dispatch x WHERE x.id=u.id)
     AND NOT EXISTS(SELECT FROM explorer_lines l WHERE l.ref=u.id)
     AND NOT EXISTS(SELECT FROM discovery_refs f WHERE f.ref=u.id)
     AND NOT EXISTS(SELECT FROM billing.connect_answer a WHERE a.ref=u.id)
$$;
REVOKE ALL ON FUNCTION billing.operator_order_receipts(bigint,bigint),billing.operator_ai_receipts(bigint,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- This private function is also used inside the worker's fixed daily summary.
CREATE FUNCTION billing.operator_totals(from_ms bigint,until_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF ((session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL))
    OR (app.mail_operator() IS NOT NULL AND app.config('credential')::jsonb->>'kind'='session')) IS NOT TRUE
   OR (from_ms>=0 AND until_ms>from_ms AND until_ms-from_ms<=2678400000) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH receipts(id,channel,product,stamp,cost,ceiling,pending,loss,opened) AS (
  SELECT * FROM billing.operator_order_receipts(from_ms,until_ms)
  UNION ALL
  SELECT * FROM billing.operator_ai_receipts(from_ms,until_ms)
  UNION ALL
  SELECT i.id,CASE WHEN app.service_mode()='cloud' THEN 'cloud' ELSE 'selfhost' END,
    'discovery',coalesce(i.finished_at,i.accepted_at),CASE WHEN i.operator_cents IS NOT NULL THEN p.cost END,
    i.maximum_cents,i.pending,CASE WHEN i.operator_cents IS NOT NULL THEN p.loss END,i.accepted_at
   FROM billing.discovery_invoices i CROSS JOIN LATERAL (
     SELECT sum(s.cost_eur)*100 AS cost,sum(s.cost_eur) FILTER(WHERE s.operator_only)*100 AS loss
     FROM billing.discovery_proofs s WHERE s.task_id=i.id AND s.sender_hash IS NULL
   ) p WHERE i.accepted_at IS NOT NULL
 ), costs AS (
  SELECT r.* FROM receipts r WHERE (r.pending OR (r.stamp>=from_ms AND r.stamp<until_ms))
   AND r.channel IN ('cloud','connect','selfhost') AND r.product IS NOT NULL
   AND (r.product='connect' OR NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=r.id))
 ), captures AS (
  SELECT e.at,CASE WHEN e.source='connect' THEN 'connect' ELSE 'cloud' END AS channel,
    CASE e.source WHEN 'connect' THEN coalesce(s.product,'keywordMetrics')
     WHEN 'keyword' THEN coalesce(billing.keyword_product(k.plan#>>'{quote,kind}'),'keyword')
     WHEN 'market' THEN coalesce(m.kind,'market') WHEN 'local_volume' THEN 'localVolume'
     WHEN 'brief' THEN CASE b.source WHEN 'analysis' THEN 'websiteAnalysis' WHEN 'review' THEN 'reviewAnswer' ELSE 'companyBrief' END
     ELSE e.source END AS product,
    CASE WHEN g.kind='paid' THEN t.cents ELSE 0 END AS revenue,
    CASE WHEN g.kind='gift' THEN t.cents ELSE 0 END AS gifts
   FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id AND t.organization_id=e.organization_id
   JOIN billing.ledger_event g ON g.id=t.grant_id AND g.organization_id=e.organization_id
   LEFT JOIN billing.connect_sale s ON e.source='connect' AND s.id=e.source_id
   LEFT JOIN jobs.keyword_order k ON e.source='keyword' AND k.id=e.source_id AND k.organization_id=e.organization_id
   LEFT JOIN jobs.market_order m ON e.source='market' AND m.id=e.source_id AND m.organization_id=e.organization_id
   LEFT JOIN jobs.company_brief b ON e.source='brief' AND b.id=e.source_id AND b.organization_id=e.organization_id
   WHERE e.kind='capture' AND e.at>=from_ms AND e.at<until_ms
 ), payments AS (
  SELECT e.at,
   CASE WHEN e.kind='paid' THEN coalesce(e.fee,0) ELSE 0 END AS fee,
   CASE WHEN e.kind='reverse' AND coalesce(x.receipt->>'action'='refund',NOT e.forced) THEN t.cents ELSE 0 END AS refunds,
   CASE WHEN e.kind='reverse' AND NOT coalesce(x.receipt->>'action'='refund',NOT e.forced) THEN t.cents ELSE 0 END AS chargebacks,
   CASE WHEN e.kind='reinstate' THEN t.cents ELSE 0 END AS restored,
   CASE WHEN t.debit='debt' THEN t.cents WHEN t.credit='debt' THEN -t.cents ELSE 0 END AS uncovered
  FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id AND t.organization_id=e.organization_id
  JOIN billing.ledger_event g ON g.id=t.grant_id AND g.organization_id=e.organization_id AND g.kind='paid'
  LEFT JOIN billing.checkout_event x ON x.id=e.id AND x.checkout_id=e.tranche
  WHERE e.kind IN ('paid','reverse','reinstate','return') AND e.at>=from_ms AND e.at<until_ms
    AND (e.kind<>'return' OR t.credit='debt')
 ), movement AS (
  SELECT at/86400000*86400000 AS day,channel,product,revenue,gifts,0 AS cost,0 AS lost,
    NULL::bigint AS opened,0 AS ceiling,0 AS refunds,0 AS chargebacks,0 AS restored,0 AS uncovered,0 AS fee FROM captures
  UNION ALL
  SELECT at/86400000*86400000,'cloud','payments',0,0,0,0,NULL,0,refunds,chargebacks,restored,uncovered,fee
    FROM payments WHERE fee+refunds+chargebacks+restored>0 OR uncovered<>0
  UNION ALL
  SELECT stamp/86400000*86400000,channel,product,0,0,cost,coalesce(loss,0),NULL,0,0,0,0,0,0
    FROM costs WHERE stamp>=from_ms AND stamp<until_ms AND cost>0
  UNION ALL
  SELECT NULL,channel,product,0,0,0,0,opened,ceiling,0,0,0,0,0 FROM costs WHERE pending
 ), totals AS (
  SELECT day,channel,product,jsonb_build_object('revenueCents',coalesce(sum(revenue),0),
    'giftCents',coalesce(sum(gifts),0),'supplierCents',coalesce(ceil(sum(cost)),0),
    'refundCents',coalesce(sum(refunds),0),'chargebackCents',coalesce(sum(chargebacks),0),
    'restoredCents',coalesce(sum(restored),0),'uncoveredCents',coalesce(sum(uncovered),0),
    'paymentFeeCents',coalesce(sum(fee),0),
    'marginCents',coalesce(sum(revenue-uncovered-fee)-ceil(sum(cost)),0),'lostCents',coalesce(ceil(sum(lost)),0),
    'openCount',count(opened),'oldestOpenAt',min(opened),'openMaximumCents',coalesce(sum(ceiling),0)) AS figures
  FROM movement GROUP BY GROUPING SETS ((),(channel,product),(day,channel,product))
  HAVING grouping(day)=1 OR day IS NOT NULL
 )
 SELECT jsonb_build_object('from',from_ms,'until',until_ms,
   'balanceCents',(SELECT coalesce(sum(balance),0) FROM billing.wallet),
   'reservedCents',(SELECT coalesce(sum(reserved),0) FROM billing.wallet),
   'total',(SELECT figures FROM totals WHERE channel IS NULL),
   'products',coalesce(jsonb_agg(figures||jsonb_build_object('channel',channel,'product',product)
      ORDER BY channel,product) FILTER(WHERE day IS NULL AND channel IS NOT NULL),'[]'::jsonb),
   'daily',coalesce(jsonb_agg(figures||jsonb_build_object('day',day,'channel',channel,'product',product)
      ORDER BY day,channel,product) FILTER(WHERE day IS NOT NULL),'[]'::jsonb))
 FROM totals);
END $$;

CREATE FUNCTION billing.operator_month(from_ms bigint,until_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.operator_totals(from_ms,until_ms)
 WHERE app.mail_operator() IS NOT NULL AND app.config('credential')::jsonb->>'kind'='session'
$$;
REVOKE ALL ON FUNCTION billing.operator_totals(bigint,bigint),billing.operator_month(bigint,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.operator_month(bigint,bigint) TO cf_app;
