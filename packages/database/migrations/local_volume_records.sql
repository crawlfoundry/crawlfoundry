-- Search volume per place in every list that names the order tables: ledger sources, limits, transfer,
-- outage, reports and activity. Needs local_volume_orders.sql, domain_checks_records.sql
-- and area_open_costs.sql, which gives every spending branch the column open_usd.
-- Only at the marker: company_brief_money.sql added 'brief' the same way, a whole body would drop it.
DO $$
DECLARE source text:=pg_get_functiondef('billing.order_needs(text,uuid,uuid)'::regprocedure);
 mark constant text:='-- next source';
BEGIN
 IF cardinality(string_to_array(source,mark))<>2 OR position('billing.local_volume_needs' IN source)<>0
   OR position('ELSE RAISE insufficient_privilege;' IN source)=0
 THEN RAISE EXCEPTION 'Unexpected definition of billing.order_needs'; END IF;
 EXECUTE replace(source,mark,'WHEN ''local_volume'' THEN RETURN QUERY SELECT * FROM billing.local_volume_needs(p_team,p_order);
  '||mark);
END $$;

-- The sources of the ledger. The same list is in billing.wallet_reserve below and in billing-schema.ts.
DO $$
DECLARE source text:=pg_get_constraintdef((SELECT oid FROM pg_constraint
   WHERE conrelid='billing.ledger_event'::regclass AND conname='ledger_event_source'));
 mark constant text:='''area''::text]';
BEGIN
 IF cardinality(string_to_array(source,mark))<>2 THEN RAISE EXCEPTION 'Unexpected ledger sources'; END IF;
 ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
 EXECUTE 'ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source '
   ||replace(source,mark,'''area''::text, ''local_volume''::text]');
END $$;

-- Daily and monthly limit of the own account. Until the settlement an order counts in every period with
-- its maximum, afterwards only on the day and in the month of its acceptance. Without a receipt the
-- maximum stays there and a late receipt corrects it. Simulated orders never count.
CREATE FUNCTION billing.local_volume_commitment(o jobs.local_volume_order) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN o.settled_at IS NULL THEN o.price ELSE coalesce(o.charged,o.price) END::bigint
$$;
ALTER FUNCTION billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint) RENAME TO remaining_before_local_volume;
CREATE FUNCTION billing.direct_remaining_workspace(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.remaining_before_local_volume(w,team,customer,cap,at_ms)
   -coalesce(sum(billing.local_volume_commitment(o)),0))::bigint
 FROM jobs.local_volume_order o WHERE o.workspace_id=w AND o.organization_id=team AND o.customer_id=customer
   AND o.plan->>'channel'='selfhost' AND o.plan->'simulated'='false'::jsonb AND o.accepted_at IS NOT NULL
   AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)
$$;
ALTER FUNCTION billing.installation_direct_spent(bigint) RENAME TO spent_before_local_volume;
CREATE FUNCTION billing.installation_direct_spent(from_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (billing.spent_before_local_volume(from_ms)+coalesce(sum(billing.local_volume_commitment(o)),0))::bigint
 FROM jobs.local_volume_order o WHERE o.plan->>'channel'='selfhost'
   AND o.plan->'simulated'='false'::jsonb AND o.accepted_at IS NOT NULL
   AND (o.accepted_at>=from_ms OR o.settled_at IS NULL)
$$;
REVOKE ALL ON FUNCTION billing.local_volume_commitment(jobs.local_volume_order),
 billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint),billing.installation_direct_spent(bigint)
 FROM PUBLIC,cf_app,cf_worker;

-- What a purchase leaves behind in the lists of the organization.
ALTER FUNCTION billing.supplier_invoices(uuid,bigint,bigint) RENAME TO invoices_before_local_volume;
CREATE FUNCTION billing.supplier_invoices(team uuid,from_ms bigint,until_ms bigint)
RETURNS TABLE(customer uuid,at bigint,service text,price_version integer,outcome text,usd numeric,eur numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.* FROM billing.invoices_before_local_volume(team,from_ms,until_ms) i
 UNION ALL
 SELECT o.customer_id,o.settled_at,'local_volume',o.price_version,
   CASE o.state WHEN 'complete' THEN 'delivered' WHEN 'lost' THEN 'undelivered' ELSE 'unclear' END,u.usd,
   u.usd*(o.plan#>>'{pricing,eurPerUsd}')::numeric
 FROM jobs.local_volume_order o CROSS JOIN LATERAL (SELECT (o.receipt->>'externalUsd')::numeric AS usd) u
 WHERE o.organization_id=team AND NOT billing.market_wallet(o.plan) AND o.sent_at IS NOT NULL
   AND o.settled_at>=from_ms AND o.settled_at<until_ms
$$;
CREATE FUNCTION billing.spending_local_volume(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric,open_usd numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.id,'localVolume',o.workspace_id,o.customer_id,o.actor,false,NULL::text,NULL::text,o.accepted_at,
   CASE WHEN o.settled_at<=as_of THEN o.settled_at END,
   CASE o.state WHEN 'complete' THEN 'delivered' WHEN 'cancelled' THEN 'cancelled' WHEN 'unresolved' THEN 'unclear' ELSE 'none' END,
   'keywords',o.ordered::bigint,d.direct,CASE WHEN d.direct THEN u.usd END,
   CASE WHEN d.direct THEN CASE WHEN o.state='complete' THEN 0 ELSE u.usd END END,NULL::numeric
 FROM jobs.local_volume_order o
 CROSS JOIN LATERAL (SELECT o.sent_at IS NOT NULL AND NOT billing.market_wallet(o.plan) AS direct,
   (o.receipt->>'externalUsd')::numeric AS usd) u CROSS JOIN LATERAL (SELECT u.direct) d
 WHERE o.organization_id=team AND o.state<>'quoted' AND o.accepted_at<=as_of AND (o.settled_at>=from_ms OR o.settled_at IS NULL)
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL)
$$;
CREATE FUNCTION app.activity_local_volume(team uuid,requested uuid,from_ms bigint)
RETURNS TABLE(part text,tag text,id uuid,site uuid,domain text,at bigint,who text,planned boolean,link text,client text,
 state text,target text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'jobs','localVolume',o.id,s.site,s.domain,o.accepted_at,o.actor,false,NULL::text,NULL::text,jobs.local_volume_status(o),NULL::text
 FROM app.activity_sites(team,requested) s JOIN jobs.local_volume_order o ON o.workspace_id=s.site AND o.customer_id=s.customer
   AND o.organization_id=team AND o.accepted_at>=from_ms
 WHERE 'keywords'=ANY(s.modules) AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL)
$$;
CREATE FUNCTION app.activity_volume(o jobs.local_volume_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('place',coalesce(p.label_de,p.name),'keywords',o.ordered,'delivered',o.delivered,'endedAt',o.settled_at,
   'maximumCents',o.price,'cents',o.charged) FROM data.market_place p WHERE p.code=o.place
$$;

-- Why the operator has to hear of an order, like jobs.market_notice. tariff, balance, rates and account:
-- it failed for that reason. rates as well when a receipt is above the confirmed maximum. receipt: the
-- supplier billed an answer that never arrived while the balance of the customer paid nothing.
CREATE FUNCTION jobs.local_volume_notice(oid uuid,reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.local_volume_order; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 day_start bigint:=at_ms-at_ms%86400000;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO o FROM jobs.local_volume_order l WHERE l.id=oid AND CASE reason
   WHEN 'receipt' THEN l.state='lost' AND l.plan ? 'wallet'
   WHEN 'rates' THEN l.failure IS NOT DISTINCT FROM 'rates'
     OR (l.receipt->>'externalUsd')::numeric>(l.plan#>>'{pricing,externalUsd}')::numeric
   ELSE l.failure IS NOT DISTINCT FROM reason AND reason IN ('tariff','balance','account') END;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('operator_notice:'||o.organization_id::text||':'||reason));
 IF reason<>'receipt' AND NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=o.organization_id
     AND e.action='operatorIssue' AND e.target=reason AND e.at>=day_start) THEN
   INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,before,after)
   VALUES(o.organization_id,at_ms,'operatorIssue',o.actor,o.workspace_id::text,reason,NULL,'market');
 END IF;
 RETURN jsonb_build_object('reason',reason,
   'day',to_char(to_timestamp(day_start/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
   'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id));
END $$;

-- Every place that names the order tables one by one: balance, transfer, change of the customer, service
-- mode, supplier outage, limits and reports. Transfer and customer wait only while next_check_at is set,
-- so at most 30 days after the sending.
DO $$
DECLARE step jsonb; target regprocedure; source text;
 steps constant jsonb:=jsonb_build_array(
  jsonb_build_array('billing.wallet_reserve(uuid,text,uuid,text,integer,integer,integer,bigint)',
   $a$'discovery','area')$a$,$b$'discovery','area','local_volume')$b$),
  jsonb_build_array('app.transfer_blocks(app.workspace,uuid,text)',
   $a$OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)$a$,
   $b$OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM jobs.local_volume_order WHERE workspace_id=s.id AND next_check_at IS NOT NULL)$b$),
  jsonb_build_array('app.transfer_blocks(app.workspace,uuid,text)',
   $a$OR EXISTS(SELECT FROM billing.budget b WHERE b.kind='workspace'$a$,
   $b$OR EXISTS(SELECT FROM jobs.local_volume_order j JOIN billing.local_volume_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM billing.budget b WHERE b.kind='workspace'$b$),
  -- Bought values never change the organization, like the national ones.
  jsonb_build_array('app.transfer_blocks(app.workspace,uuid,text)',
   $a$OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)$a$,
   $b$OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.local_volume WHERE workspace_id=s.id)$b$),
  jsonb_build_array('app.customer_context(uuid,text,integer,uuid,uuid)',
   $a$ IF details ? 'customer' AND EXISTS(SELECT FROM jobs.market_order o$a$,
   $b$ IF details ? 'customer' AND EXISTS(SELECT FROM jobs.local_volume_order o
   WHERE o.workspace_id=w AND o.organization_id=team AND o.next_check_at IS NOT NULL)
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF details ? 'customer' AND EXISTS(SELECT FROM jobs.market_order o$b$),
  jsonb_build_array('jobs.expire_site_quotes()',
   $a$ DELETE FROM jobs.keyword_order WHERE workspace_id=OLD.id AND state='quoted';$a$,
   $b$ DELETE FROM jobs.keyword_order WHERE workspace_id=OLD.id AND state='quoted';
 DELETE FROM jobs.local_volume_order WHERE workspace_id=OLD.id AND state='quoted';$b$),
  -- After an outage these orders look again at once, after a refused call no earlier than 180 seconds
  -- later. least: never later than planned, so never after send_by.
  jsonb_build_array('jobs.supplier_wake(bigint)',
   $a$ UPDATE jobs.keyword_order SET next_check_at=at_ms WHERE id IN (SELECT id FROM jobs.keyword_order$a$,
   $b$ UPDATE jobs.local_volume_order SET next_check_at=least(next_check_at,
   greatest(at_ms,coalesce(tried_at[cardinality(tried_at)],0)+180000)) WHERE id IN (SELECT id FROM jobs.local_volume_order
   WHERE settled_at IS NULL AND accepted_at IS NOT NULL AND sent_at IS NULL AND next_check_at>at_ms
     AND coalesce(lease_until,0)<=at_ms FOR UPDATE SKIP LOCKED);
 UPDATE jobs.keyword_order SET next_check_at=at_ms WHERE id IN (SELECT id FROM jobs.keyword_order$b$),
  jsonb_build_array('app.guard_service_mode()',
   $a$    OR EXISTS(SELECT FROM billing.market_hold WHERE NOT settled)$a$,
   $b$    OR EXISTS(SELECT FROM billing.market_hold WHERE NOT settled)
    OR EXISTS(SELECT FROM jobs.local_volume_order WHERE settled_at IS NULL AND state<>'quoted')
    OR EXISTS(SELECT FROM billing.local_volume_hold WHERE NOT settled)$b$),
  -- The first daily limit of an organization counts what is already ordered today.
  jsonb_build_array('billing.daily_limit_direct(uuid,text,integer,integer)',
   $a$     FROM jobs.market_order j WHERE j.organization_id=team
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000
   )$a$,
   $b$     FROM jobs.market_order j WHERE j.organization_id=team
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000
     UNION ALL
     SELECT j.price,billing.local_volume_cost(j),j.settled_at IS NULL
     FROM jobs.local_volume_order j WHERE j.organization_id=team
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000
   )$b$),
  jsonb_build_array('billing.daily_limit_direct(uuid,text,integer,integer)',
   $a$   INSERT INTO billing.market_hold(order_id,budget,"window",amount)$a$,
   $b$   INSERT INTO billing.local_volume_hold(order_id,budget,"window",amount)
     SELECT j.id,prior.id,bucket,j.price
     FROM jobs.local_volume_order j WHERE j.organization_id=team AND j.settled_at IS NULL
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000;
   INSERT INTO billing.market_hold(order_id,budget,"window",amount)$b$),
  jsonb_build_array('billing.booking_job(uuid,text,uuid)',
   $a$ SELECT r.id,r.workspace_id,NULL,'visibility' FROM data.visibility_run r WHERE origin='visibility' AND r.id=reference$a$,
   $b$ SELECT o.id,o.workspace_id,o.customer_id,'local_volume' FROM jobs.local_volume_order o
   WHERE origin='local_volume' AND o.id=reference AND o.organization_id=team
 UNION ALL
 SELECT r.id,r.workspace_id,NULL,'visibility' FROM data.visibility_run r WHERE origin='visibility' AND r.id=reference$b$),
  jsonb_build_array('billing.spending_rows(uuid,text,bigint)',
   $a$UNION ALL SELECT u.* FROM span s,billing.spending_usage(team,s.from_ms,as_of) u$a$,
   $b$UNION ALL SELECT u.* FROM span s,billing.spending_usage(team,s.from_ms,as_of) u
   UNION ALL SELECT l.* FROM span s,billing.spending_local_volume(team,s.from_ms,as_of) l$b$),
  -- The charge of a website that is gone keeps its name.
  jsonb_build_array('billing.spending_rows(uuid,text,bigint)',
   $a$SELECT m.id,CASE WHEN m.source='brief' THEN 'companyBrief'$a$,
   $b$SELECT m.id,CASE WHEN m.source='brief' THEN 'companyBrief' WHEN m.source='local_volume' THEN 'localVolume'$b$),
  jsonb_build_array('billing.spending_month(uuid,bigint)',
   $a$SELECT s.settled_at,s.charged FROM cap JOIN billing.connect_sale s$a$,
   $b$SELECT o.settled_at,billing.local_volume_cost(o) FROM cap JOIN jobs.local_volume_order o ON o.organization_id=team
     AND o.settled_at>=cap.from_ms JOIN billing.local_volume_hold h ON h.budget=cap.id AND h.order_id=o.id
   UNION ALL
   SELECT s.settled_at,s.charged FROM cap JOIN billing.connect_sale s$b$),
  jsonb_build_array('app.activity_entries(uuid,uuid,bigint)',
   $a$SELECT k.* FROM app.activity_checks(team,requested,from_ms) k$a$,
   $b$SELECT k.* FROM app.activity_checks(team,requested,from_ms) k
 UNION ALL
 SELECT l.* FROM app.activity_local_volume(team,requested,from_ms) l$b$),
  jsonb_build_array('app.activity_first(uuid)',
   $a$SELECT min(k.at) FROM app.activity_checks(team,NULL,0) k$a$,
   $b$SELECT min(k.at) FROM app.activity_checks(team,NULL,0) k
   UNION ALL
   SELECT min(l.at) FROM app.activity_local_volume(team,NULL,0) l$b$),
  jsonb_build_array('app.activity_days(uuid,jsonb)',
   $a$WHEN 'domainCheck' THEN$a$,
   $b$WHEN 'localVolume' THEN (SELECT jsonb_build_object('volume',app.activity_volume(o)) FROM jobs.local_volume_order o WHERE o.id=s.id)
       WHEN 'domainCheck' THEN$b$),
  jsonb_build_array('jobs.purchase_entries(uuid,uuid,boolean)',
   $a$ OR (s.links AND j.kind='marketLinks'))$a$,
   $b$ OR (s.links AND j.kind='marketLinks'))
 UNION ALL
 SELECT j.id,'localVolume',jobs.local_volume_status(j),j.accepted_at,j.actor=s.actor,'manual',
   concat_ws(' ','Suchvolumen am Ort Local search volume',p.name,p.label_de,t.phrases),
   jsonb_build_object('channel','localVolume','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'finishedAt',j.settled_at,'sentAt',j.sent_at,'nextCheckAt',j.next_check_at,'place',coalesce(p.label_de,p.name),
     'market',j.market,'language',j.language,'requested',j.ordered,'delivered',j.delivered,'failure',j.failure,
     'lost',j.state='lost','kept',j.answer IS NOT NULL,'searching',j.next_check_at IS NOT NULL)
   || jobs.local_volume_charges(j),
   NULL::uuid,NULL::text,NULL::text
 FROM scope s JOIN jobs.local_volume_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 JOIN data.market_place p ON p.code=j.place
 LEFT JOIN LATERAL (SELECT string_agg(x->>'phrase',' ') AS phrases FROM jsonb_array_elements(j.phrases) x WHERE lookup) t ON true
 WHERE s.keywords AND j.accepted_at IS NOT NULL AND (selected IS NULL OR selected=j.id)$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.supplier_invoices(uuid,bigint,bigint),billing.spending_local_volume(uuid,bigint,bigint),
 app.activity_local_volume(uuid,uuid,bigint),app.activity_volume(jobs.local_volume_order),jobs.local_volume_notice(uuid,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.local_volume_notice(uuid,text) TO cf_worker;
