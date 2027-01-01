-- @online
CREATE INDEX operator_gift_accounts ON billing.ledger_event(organization_id,id) WHERE kind='gift';

-- Group each receipt once. The daily report needs only the overall amounts.
CREATE FUNCTION billing.operator_totals(from_ms bigint,until_ms bigint,summary_only boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF ((session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL))
    OR (app.mail_operator() IS NOT NULL AND app.config('credential')::jsonb->>'kind'='session')) IS NOT TRUE
   OR (from_ms>=0 AND until_ms>from_ms AND until_ms-from_ms<=2678400000) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH invoices AS MATERIALIZED (
   SELECT id,accepted_at,finished_at,maximum_cents,state,charged_cents
   FROM (SELECT id,accepted_at,finished_at,maximum_cents,state,charged_cents FROM billing.discovery_live
     UNION ALL SELECT id,accepted_at,finished_at,maximum_cents,state,charged_cents FROM billing.discovery_archive) i
   WHERE accepted_at IS NOT NULL AND (finished_at IS NULL OR state='unresolved'
     OR (finished_at>=from_ms AND finished_at<until_ms) OR id IN (SELECT task_id FROM billing.operator_proof_gaps))
 ), proofs AS (
   -- Same pending test as discovery_invoices, without constructing its JSON lines.
   SELECT task_id,bool_or(operator_only) AS supplement,
     count(*) FILTER(WHERE sender_hash IS NOT NULL OR (cost_eur>0 AND billing.operator_incomplete(cost_eur,receipt,provider))) AS open,
     sum(cost_eur) FILTER(WHERE sender_hash IS NULL)*100 AS cost,
     sum(cost_eur) FILTER(WHERE sender_hash IS NULL AND operator_only)*100 AS loss
   FROM billing.discovery_proofs WHERE task_id IN (SELECT id FROM invoices) GROUP BY task_id
 ), receipts(id,channel,product,stamp,cost,ceiling,pending,loss,opened) AS (
  SELECT * FROM billing.operator_order_receipts(from_ms,until_ms)
  UNION ALL
  SELECT * FROM billing.operator_ai_receipts(from_ms,until_ms)
  UNION ALL
  SELECT i.id,CASE WHEN (SELECT app.service_mode())='cloud' THEN 'cloud' ELSE 'selfhost' END,
    'discovery',coalesce(i.finished_at,i.accepted_at),CASE WHEN i.charged_cents IS NOT NULL AND p.open=0 THEN p.cost END,
    i.maximum_cents,i.finished_at IS NULL OR p.open>0 OR (i.state='unresolved' AND NOT p.supplement),
    CASE WHEN i.charged_cents IS NOT NULL AND p.open=0 THEN p.loss END,i.accepted_at
   FROM invoices i JOIN proofs p ON p.task_id=i.id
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
 ), gifts AS (
   SELECT g.organization_id,
     sum(CASE WHEN t.credit IN ('available','reserved','blocked') THEN t.cents ELSE 0 END
       - CASE WHEN t.debit IN ('available','reserved','blocked') THEN t.cents ELSE 0 END) AS remaining
   FROM billing.ledger_event g JOIN billing.ledger_transfer t
    ON t.organization_id=g.organization_id AND t.grant_id=g.id
   WHERE g.kind='gift' GROUP BY g.organization_id
 ), balances AS (
   SELECT jsonb_build_object('balanceCents',coalesce(sum(w.balance),0),
     'reservedCents',coalesce(sum(w.reserved),0),
     'balanceGiftCents',coalesce(sum(least(w.balance,greatest(0,g.remaining))) FILTER(WHERE w.balance>0),0)) AS amounts
   FROM billing.wallet w LEFT JOIN gifts g ON g.organization_id=w.organization_id
 ), totals AS (
  SELECT day,channel,product,jsonb_build_object('revenueCents',coalesce(sum(revenue),0),
    'giftCents',coalesce(sum(gifts),0),'supplierCents',coalesce(ceil(sum(cost)),0),
    'refundCents',coalesce(sum(refunds),0),'chargebackCents',coalesce(sum(chargebacks),0),
    'restoredCents',coalesce(sum(restored),0),'uncoveredCents',coalesce(sum(uncovered),0),
    'paymentFeeCents',coalesce(sum(fee),0),
    'marginCents',coalesce(sum(revenue-uncovered-fee)-ceil(sum(cost)),0),'lostCents',coalesce(ceil(sum(lost)),0),
    'openCount',count(opened),'oldestOpenAt',min(opened),'openMaximumCents',coalesce(sum(ceiling),0)) AS figures
  FROM movement GROUP BY GROUPING SETS ((),(channel,product),(day,channel,product))
  HAVING grouping(channel)=1 OR (NOT summary_only AND (grouping(day)=1 OR day IS NOT NULL))
 )
 SELECT CASE WHEN summary_only THEN (SELECT figures FROM totals WHERE channel IS NULL)
 ELSE (SELECT amounts FROM balances) || (SELECT jsonb_build_object('from',from_ms,'until',until_ms,
   'total',(SELECT figures FROM totals WHERE channel IS NULL),
   'products',coalesce(jsonb_agg(figures||jsonb_build_object('channel',channel,'product',product)
      ORDER BY channel,product) FILTER(WHERE day IS NULL AND channel IS NOT NULL),'[]'::jsonb),
   'daily',coalesce(jsonb_agg(figures||jsonb_build_object('day',day,'channel',channel,'product',product)
      ORDER BY day,channel,product) FILTER(WHERE day IS NOT NULL),'[]'::jsonb))
  FROM totals) END);
END $$;

REVOKE ALL ON FUNCTION billing.operator_totals(bigint,bigint,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION billing.operator_totals(from_ms bigint,until_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.operator_totals($1,$2,false)
$$;

-- Compute the organization's summary and its list from one scan.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- A customer waits from the moment the amount was put on hold.
  ('billing.operator_payments()',
   $a$'seller',c.seller,'paidAt',c.paid_at,$a$,
   $b$'seller',c.seller,'paidAt',c.paid_at,'requestedAt',(SELECT h.at FROM billing.ledger_event h
      WHERE h.id=c.refund_hold AND h.organization_id=c.organization_id),$b$),
  ('app.operator_report()',
   $a$billing.operator_totals(start_ms,stop_ms)->'total'$a$,
   $b$billing.operator_totals(start_ms,stop_ms,true)$b$),
  ('billing.operator_welcome()',
   $a$'claimed',r.claimed$a$,
   $b$'claimed',r.claimed,'reason',CASE WHEN r.claimed THEN 'refund' ELSE 'address' END$b$),
  ('app.operator_organization(uuid)',
   $a$RETURN (SELECT jsonb_build_object('id',o.id$a$,
   $b$RETURN (WITH budget_usage AS MATERIALIZED (
   SELECT b.unit,b.period,b.maximum,billing.used(b,stamp) AS used FROM billing.budget b
    WHERE b.kind='organization' AND b.subject=$1::text
 ), pending AS MATERIALIZED (
   SELECT r.* FROM jobs.operator_entries(NULL,true,$1) r WHERE r.team=$1 AND r.state<>'failed'
 ) SELECT jsonb_build_object('id',o.id,'open',(SELECT jsonb_build_object(
   'runs',count(*),'maximumCents',coalesce(sum(maximum),0)) FROM pending)$b$),
  ('app.operator_organization(uuid)',
   $a$'monthCents',(SELECT coalesce(max(billing.used(b,stamp)),0) FROM billing.budget b
      WHERE b.kind='organization' AND b.subject=o.id::text AND b.unit='cents' AND b.period='monthly'),
   'limits',(SELECT coalesce(jsonb_agg(jsonb_build_object('unit',b.unit,'period',b.period,
      'maximum',b.maximum,'used',billing.used(b,stamp)) ORDER BY b.unit,b.period),'[]'::jsonb)
      FROM billing.budget b WHERE b.kind='organization' AND b.subject=o.id::text),$a$,
   $b$'monthCents',(SELECT coalesce(max(used),0) FROM budget_usage WHERE unit='cents' AND period='monthly'),
   'limits',(SELECT coalesce(jsonb_agg(jsonb_build_object('unit',unit,'period',period,
      'maximum',maximum,'used',used) ORDER BY unit,period),'[]'::jsonb) FROM budget_usage),$b$),
  ('app.operator_organization(uuid)',
   $a$FROM jobs.operator_entries(NULL,true,o.id) r WHERE r.team=o.id AND r.state<>'failed'$a$,
   $b$FROM pending r$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE FUNCTION jobs.operator_causes(since_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=billing.now_ms();
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 IF (since_ms BETWEEN stamp-2678400000 AND stamp) IS NOT TRUE THEN RETURN '{"error":"invalid_request"}'; END IF;
 RETURN (WITH issues AS (
   SELECT CASE WHEN e.state='unresolved' THEN 1 WHEN e.state='failed' THEN 2 ELSE 3 END AS priority,
     e.reason,e.team,e.started,e.maximum
   FROM jobs.operator_entries(since_ms,true) e
   WHERE e.state='unresolved' OR (e.started>=since_ms AND
     (e.state='failed' OR (e.state IN ('queued','running') AND e.started<=stamp-3600000)))
 ), groups AS (
   SELECT priority,reason,count(*) AS runs,count(DISTINCT team) AS organizations,
     min(started) AS oldest,nullif(sum(maximum),0) AS maximum
   FROM issues GROUP BY priority,reason ORDER BY priority,runs DESC,reason LIMIT 50
 )
 SELECT jsonb_build_object('since',since_ms,'items',coalesce(jsonb_agg(jsonb_build_object(
   'state',CASE priority WHEN 1 THEN 'unresolved' WHEN 2 THEN 'failed' ELSE 'stalled' END,
   'reason',reason,'runs',runs,'organizations',organizations,'oldestAt',oldest,'maximumCents',maximum)
   ORDER BY priority,runs DESC,reason),'[]'::jsonb)) FROM groups);
END $$;

-- Only cause details include unresolved work before the selected period.
CREATE FUNCTION jobs.operator_runs(state text,since_ms bigint,cursor_at bigint,
 cursor_id uuid,cursor_kind text,reason_filter text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=billing.now_ms();
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 RETURN (WITH page AS (
  SELECT e.* FROM jobs.operator_entries(since_ms,$1='unresolved' AND reason_filter IS NOT NULL) e
  WHERE ($1='all' OR e.state=$1 OR ($1='stalled' AND e.state IN ('queued','running') AND e.started<=stamp-3600000))
   AND (reason_filter IS NULL OR coalesce(e.reason,'none')=reason_filter)
   AND (cursor_at IS NULL OR (e.started,e.id,e.kind)<(cursor_at,cursor_id,cursor_kind))
  ORDER BY e.started DESC,e.id DESC,e.kind DESC LIMIT 51
 ), shown AS (SELECT * FROM page ORDER BY started DESC,id DESC,kind DESC LIMIT 50)
 SELECT jsonb_build_object('more',(SELECT count(*)>50 FROM page),'items',coalesce(jsonb_agg(
    jsonb_build_object('id',s.id,'kind',s.kind,'organizationId',s.team,'organization',o.name,'startedAt',s.started,
      'ageMs',greatest(0,stamp-s.started),'state',s.state,'reason',s.reason,'maximumCents',s.maximum)
   ORDER BY s.started DESC,s.id DESC,s.kind DESC),'[]'::jsonb))
  FROM shown s JOIN app.organization o ON o.id=s.team);
END $$;

CREATE OR REPLACE FUNCTION jobs.operator_runs(state text,since_ms bigint,cursor_at bigint DEFAULT NULL,
 cursor_id uuid DEFAULT NULL,cursor_kind text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.operator_runs($1,$2,$3,$4,$5,NULL)
$$;

CREATE FUNCTION billing.operator_stop_all() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale record; closed integer:=0;
BEGIN
 PERFORM app.operator_actor();
 -- Serialize with FOR SHARE even when a single approval has no switch yet.
 LOCK TABLE billing.purchase_channel IN EXCLUSIVE MODE;
 FOR sale IN
   SELECT ch.channel,p.supplier FROM app.installation i
   CROSS JOIN (VALUES ('cloud'),('connect')) ch(channel)
   CROSS JOIN (VALUES ('dataforseo'),('seranking'),('openrouter')) p(supplier)
   LEFT JOIN billing.purchase_channel c ON c.channel=ch.channel AND c.supplier=p.supplier AND c.epoch=i.epoch
   WHERE billing.channel_served(i.service_mode,ch.channel)
     AND (c.open OR (c.open IS NULL AND i.service_mode IN ('cloud','connect-cloud')))
   ORDER BY ch.channel,p.supplier
 LOOP
   IF (billing.operator_stop_sales(sale.channel,sale.supplier)->>'changed')::boolean THEN
     closed:=closed+1;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('closed',closed);
END $$;

REVOKE ALL ON FUNCTION jobs.operator_causes(bigint),jobs.operator_runs(text,bigint,bigint,uuid,text,text),
 billing.operator_stop_all() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.operator_causes(bigint),jobs.operator_runs(text,bigint,bigint,uuid,text,text),
 billing.operator_stop_all() TO cf_app;
