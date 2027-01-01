-- The installation buys only the products named by its current signed offer.
ALTER TABLE billing.connect_order DROP CONSTRAINT connect_order_source_check;
ALTER TABLE billing.connect_order ADD CONSTRAINT connect_order_source_check
 CHECK (source IN ('keyword','market','discovery','visibility','area','agent','text','check','local_volume')) NOT VALID;

CREATE FUNCTION billing.data_link(account text,wanted text) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.provider_setting p JOIN billing.connect_grant g ON g.id=p.grant_id
 JOIN billing.connect_local l ON l.grant_id=g.id
 WHERE p.kind='dataforseo' AND p.settings->>'login'='connect.'||g.id
   AND app.supply_source('data')='connect' AND g.epoch=app.config('epoch')::uuid
   AND g.side='local' AND g.term=2 AND billing.connect_link_live(g)
   AND account=(billing.connect_accounts(g.id))[1] AND l.status->>'state'='active'
   AND p.valid_until>billing.now_ms() AND p.valid_until=(l.status#>>'{tariff,validUntil}')::bigint
   AND p.settings#>'{link,priceVersion}'=l.status#>'{tariff,priceVersion}'
   AND p.settings->>'eurPerUsd'=l.status#>>'{tariff,eurPerUsd}'
   AND billing.connect_offered(l.status,wanted) AND EXISTS(SELECT FROM jsonb_array_elements(l.status->'products') x
     WHERE x->>'product'=wanted AND x->>'supplier'='dataforseo' AND x->'blocked'='false')
$$;

CREATE OR REPLACE FUNCTION jobs.local_volume_closed(plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.local_volume_terms(plan,(plan->>'maximumCents')::integer,plan->>'scope') IS NOT TRUE
   OR CASE WHEN plan ? 'linked' THEN NOT EXISTS(
     SELECT FROM app.provider_setting p
     WHERE p.kind='dataforseo' AND p.grant_id=billing.data_link(plan->>'scope','localKeywordMetrics')
       AND p.price_version=(plan->>'priceVersion')::int AND p.valid_until=(plan->>'validUntil')::bigint
       AND plan->>'channel'='selfhost' AND plan->'simulated'='false' AND NOT plan ? 'wallet'
       AND (plan#>>'{pricing,externalUsd}')::numeric=0.09
       AND plan#>>'{pricing,eurPerUsd}'=p.settings->>'eurPerUsd')
    ELSE app.supply_source('data') IS NOT DISTINCT FROM 'connect'
      OR (plan ? 'wallet' AND billing.purchase_block(plan#>>'{wallet,channel}','dataforseo','localKeywordMetrics',
        plan->>'scope') IS NOT NULL) END
$$;

CREATE OR REPLACE FUNCTION jobs.area_sold(wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.supply_source('data')='connect' THEN EXISTS(
   SELECT FROM app.provider_setting p WHERE p.kind='dataforseo'
     AND p.grant_id=billing.data_link((billing.connect_accounts(p.grant_id))[1],wanted))
 ELSE NOT app.connect_active() END
$$;

-- An order has one reservation per product. Only a mixed bulk comparison needs two.
CREATE FUNCTION data.relay_parts(oid uuid,kind text,plan jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH items AS (
   SELECT n,CASE WHEN kind='target_check' THEN CASE WHEN r->>'product'='bulkTraffic' THEN 'domainSnapshot' ELSE 'marketLinks' END
     ELSE data.discovery_product(kind) END AS product,(plan->'maximumUsd'->>(n::int-1))::numeric AS usd
   FROM jsonb_array_elements(plan->'requests') WITH ORDINALITY t(r,n)
 ), priced AS (
   SELECT n,product,CASE WHEN product=first_value(product) OVER(ORDER BY n) THEN oid
     ELSE data.exploration_reference(oid,'bulk/'||product) END AS operation,
     trim_scale(sum(usd) OVER(PARTITION BY product))::text AS total FROM items
 )
 SELECT jsonb_agg(jsonb_build_object('product',product,'operation',operation,'totalUsd',total) ORDER BY n) FROM priced
$$;

CREATE FUNCTION data.relay_orders(plan jsonb) RETURNS TABLE(operation uuid,product text,cents integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT (r->>'operation')::uuid,r->>'product',
   ceil((r->>'totalUsd')::numeric*(plan->>'eurPerUsd')::numeric*100)::integer
 FROM jsonb_array_elements(plan->'relayParts') r
$$;

CREATE FUNCTION data.relay_available(kind text,plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_local l JOIN app.provider_setting p ON p.grant_id=l.grant_id
   WHERE p.kind='dataforseo' AND plan->>'channel'='selfhost' AND plan->>'epoch'=app.config('epoch')
     AND plan->'binding'=jsonb_build_object('grantId',p.grant_id,'version',p.version,'priceVersion',p.price_version,
       'validUntil',p.valid_until,'eurPerUsd',p.settings->>'eurPerUsd')
     -- The extended catalogue also lists blocked products. Earlier relays offered only the old paths.
     AND EXISTS(SELECT FROM jsonb_array_elements(l.status->'products') x WHERE x->>'product' IN
       ('businessProfiles','areaMaps','localKeywordMetrics','visibility_app'))
     AND NOT EXISTS(SELECT FROM unnest(data.discovery_products($1,plan)) wanted
       WHERE billing.data_link(plan->>'account',wanted) IS DISTINCT FROM l.grant_id))
$$;

CREATE FUNCTION data.connect_terms(w uuid,oid uuid,kind text,plan jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user='cf_app' AND app.ready() AND w=app.module_site('keywords',false)
    AND app.preferences(w)->>'canBuy'='true'
    AND kind IN ('serps','serp_history','business_profiles','business_reviews','target_check','search_trends')
    AND data.relay_available(kind,plan) THEN (
   SELECT jsonb_build_object('parts',parts,'maximumCents',cost,'short',cost>room,
     'availableCents',CASE WHEN billing.available(team) IS NOT NULL THEN room END)
   FROM (SELECT data.relay_parts(oid,kind,plan) AS parts,app.config('org')::uuid AS team) t
   CROSS JOIN LATERAL (SELECT sum(cents) AS cost FROM data.relay_orders(jsonb_build_object(
     'relayParts',parts,'eurPerUsd',plan->'eurPerUsd'))) q
   CROSS JOIN LATERAL (SELECT billing.connect_left(team,billing.now_ms()) AS room) r) END
$$;

CREATE FUNCTION billing.record_data_parts(t data.discovery_task) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE item record; total integer:=0;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 PERFORM FROM billing.connect_grant WHERE id=(t.plan#>>'{binding,grantId}')::uuid AND side='local' FOR UPDATE;
 IF t.kind NOT IN ('serps','serp_history','business_profiles','business_reviews','target_check','search_trends')
   OR t.plan->'relayParts' IS DISTINCT FROM data.relay_parts(t.id,t.kind,t.plan)
   OR NOT data.relay_available(t.kind,t.plan) THEN RAISE SQLSTATE 'CF021'; END IF;
 FOR item IN SELECT * FROM data.relay_orders(t.plan) LOOP
   total:=total+item.cents;
   IF billing.connect_order_open(item.operation,t.organization_id,'discovery',item.product,item.cents,t.accepted_at)<>'ok'
     THEN RAISE SQLSTATE 'CF021'; END IF;
 END LOOP;
 IF total<>t.maximum_cents THEN RAISE SQLSTATE 'CF021'; END IF;
END $$;

REVOKE ALL ON FUNCTION billing.data_link(text,text),data.relay_parts(uuid,text,jsonb),data.relay_orders(jsonb),
 data.relay_available(text,jsonb),data.connect_terms(uuid,uuid,text,jsonb),billing.record_data_parts(data.discovery_task)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.connect_terms(uuid,uuid,text,jsonb) TO cf_app;

-- A mixed comparison has two receipts, each rounded separately by Connect.
CREATE FUNCTION data.relay_totals(t data.discovery_task)
RETURNS TABLE(paid integer,pending integer,spent integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(ceil(customer*100)),0)::integer,coalesce(sum(ceil(outstanding*100)),0)::integer,
   coalesce(sum(ceil(supplier*100)),0)::integer
 FROM (
   SELECT sum(s.cost_eur) FILTER (WHERE NOT s.operator_only) AS customer,
     sum(s.maximum_eur) FILTER (WHERE s.state='sent') AS outstanding,sum(s.cost_eur) AS supplier
   FROM data.discovery_send s WHERE s.task_id=t.id GROUP BY t.plan->'relayParts'->s.step->>'operation'
 ) lines
$$;
REVOKE ALL ON FUNCTION data.relay_totals(data.discovery_task) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.finish_volume_holds(oid uuid,cost integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 FOR h IN SELECT l.*,b.period FROM billing.local_volume_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=oid AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+CASE WHEN h.period='parallel' THEN 0 ELSE cost END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.local_volume_hold SET settled=true WHERE order_id=oid AND NOT settled;
END $$;
REVOKE ALL ON FUNCTION billing.finish_volume_holds(uuid,integer,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('data.close_discovery(uuid,text,integer,text,jsonb,bigint)',
   $a$IF t.kind='collect' THEN charged:=NULL; held:=0;$a$,
   $b$IF t.kind='collect' THEN charged:=NULL; held:=0;
 ELSIF t.kind='target_check' AND t.plan ? 'relayParts' THEN
   SELECT least(t.maximum_cents,paid),least(t.maximum_cents-paid,pending) INTO charged,held FROM data.relay_totals(t);$b$),
  ('data.cancel_discovery(uuid,uuid)',
   $a$IF t.kind='collect' THEN charged:=NULL;$a$,
   $b$IF t.kind='collect' THEN charged:=NULL;
   ELSIF t.kind='target_check' AND t.plan ? 'relayParts' THEN
     SELECT least(t.maximum_cents,paid),least(t.maximum_cents-paid,pending) INTO charged,exposure FROM data.relay_totals(t);$b$),
  ('data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb)',
   $a$actual:=ceil(total*100)::integer;$a$,
   $b$actual:=ceil(total*100)::integer;
 IF NOT archived AND t.kind='target_check' AND t.plan ? 'relayParts' THEN
   SELECT paid,spent INTO charged,actual FROM data.relay_totals(t);
 END IF;$b$),
  ('jobs.offer_local_volume(uuid,jsonb)',
   $a$short:=CASE WHEN billing.market_wallet(plan)$a$,
   $b$short:=CASE WHEN plan ? 'linked' AND billing.connect_left(team,at_ms)<j.price THEN 'balance'
       WHEN billing.market_wallet(plan)$b$),
  ('jobs.accept_local_volume(uuid,jsonb)',
   $a$IF app.supply_source('data') IS NOT DISTINCT FROM 'connect' THEN RETURN 'conflict'; END IF;$a$,
   $b$PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 IF j.plan ? 'linked' THEN
   PERFORM FROM billing.connect_grant WHERE side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 END IF;
 IF jobs.local_volume_closed(j.plan) THEN RETURN 'conflict'; END IF;$b$),
  ('jobs.accept_local_volume(uuid,jsonb)',
   $a$CASE WHEN billing.market_wallet(j.plan) THEN '{}'::jsonb$a$,
   $b$CASE WHEN billing.market_wallet(j.plan) OR j.plan ? 'linked' THEN '{}'::jsonb$b$),
  ('jobs.local_volume_allowed(jobs.local_volume_order)',
   $a$IF jobs.agent_may_send('local_volume',j.id)$a$,
   $b$IF j.plan ? 'linked' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
   PERFORM FROM billing.connect_grant WHERE side='local' AND term=2 AND revoked_at IS NULL FOR SHARE;
   IF jobs.local_volume_closed(j.plan) OR NOT EXISTS(
     SELECT FROM billing.connect_order o JOIN billing.connect_share s ON s.grant_id=o.grant_id AND s.organization_id=o.organization_id
     WHERE o.id=j.id AND o.organization_id=j.organization_id AND o.product='localKeywordMetrics'
       AND o.grant_id=billing.data_link(j.scope_key,o.product) AND o.source='local_volume' AND o.state='open'
       AND o.maximum=j.price AND s.monthly_limit>0) THEN RETURN false; END IF;
 END IF;
 IF jobs.agent_may_send('local_volume',j.id)$b$),
  ('jobs.claim_local_volume(uuid,text)',
   $a$'phrases',CASE WHEN j.sent_at IS NULL THEN j.phrases$a$,
   $b$'phrases',CASE WHEN j.sent_at IS NULL OR (j.plan ? 'linked' AND j.settled_at IS NULL) THEN j.phrases$b$),
  ('jobs.save_local_volume(uuid,integer,jsonb,jsonb)',
   $a$j.id IS NULL OR j.state<>'sending'$a$,
   $b$j.id IS NULL OR j.settled_at IS NOT NULL OR (j.state<>'sending' AND NOT (j.state='unresolved' AND j.plan ? 'linked'))$b$),
  ('jobs.settle_local_volume(uuid,integer,text,text,jsonb,text)',
   $a$j.state NOT IN ('queued','sending')$a$,
   $b$(j.state NOT IN ('queued','sending') AND NOT (j.state='unresolved' AND j.plan ? 'linked' AND j.settled_at IS NULL))$b$),
  ('jobs.settle_local_volume(uuid,integer,text,text,jsonb,text)',
   $a$answer=coalesce(content,answer)$a$,
   $b$answer=CASE WHEN NOT j.plan ? 'linked' THEN coalesce(content,answer) END$b$),
  ('jobs.close_local_volume(jobs.local_volume_order,text,text,jsonb,bigint)',
   $a$CASE WHEN status='unresolved' THEN at_ms+3600000 END$a$,
   $b$CASE WHEN status='unresolved' AND NOT j.plan ? 'linked' THEN at_ms+3600000 END$b$),
  ('billing.local_volume_settle(jobs.local_volume_order,integer,integer,bigint)',
   $a$ FOR h IN SELECT l.*,b.period FROM billing.local_volume_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+CASE WHEN h.period='parallel' THEN 0 ELSE cost END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.local_volume_hold SET settled=true WHERE order_id=j.id AND NOT settled;$a$,
   $b$ IF NOT j.plan ? 'linked' THEN PERFORM billing.finish_volume_holds(j.id,cost,at_ms); END IF;$b$),
  ('billing.local_volume_settle(jobs.local_volume_order,integer,integer,bigint)',
   $a$DECLARE h record;$a$,
   $b$$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$sale_id=sale WHERE id=oid;$a$,
   $b$sale_id=sale WHERE id=oid;
 IF o.source='local_volume' THEN
   UPDATE jobs.local_volume_order j SET charged=cents WHERE j.id=oid AND j.organization_id=o.organization_id
     AND j.settled_at IS NOT NULL AND j.price=o.maximum AND j.plan ? 'linked';
   IF NOT FOUND THEN RAISE check_violation; END IF;
   PERFORM billing.finish_volume_holds(oid,cents,at_ms);
 END IF;$b$),
  ('jobs.local_volume_charges(jobs.local_volume_order)',
   $a$'chargedCents',o.charged)
   ||CASE WHEN billing.market_wallet(o.plan)$a$,
   $b$'chargedCents',CASE WHEN o.plan ? 'linked' THEN
     (SELECT c.charged FROM billing.connect_order c WHERE c.id=o.id AND c.organization_id=o.organization_id)
     ELSE o.charged END)
   ||CASE WHEN o.plan ? 'linked' OR billing.market_wallet(o.plan)$b$),
  ('billing.spent_before_local_volume(bigint)',
   $a$o.source NOT IN ('visibility','text','agent','check')$a$,
   $b$o.source NOT IN ('visibility','text','agent','check','local_volume')$b$),
  ('billing.local_volume_commitment(jobs.local_volume_order)',
   $a$SELECT CASE WHEN o.settled_at$a$,
   $b$SELECT CASE WHEN o.plan ? 'linked' THEN 0 WHEN o.settled_at$b$),
  ('billing.supplier_invoices(uuid,bigint,bigint)',
   $a$WHERE o.organization_id=team AND NOT billing.market_wallet(o.plan)$a$,
   $b$WHERE o.organization_id=team AND NOT o.plan ? 'linked' AND NOT billing.market_wallet(o.plan)$b$),
  ('billing.record_connect_order()',
   $a$WHEN 'keyword_order' THEN$a$,
   $b$WHEN 'local_volume_order' THEN
   IF NOT NEW.plan ? 'linked' OR jobs.local_volume_closed(NEW.plan) THEN RAISE insufficient_privilege; END IF;
   kind:='local_volume'; wanted:='localKeywordMetrics'; cents:=NEW.price;
  WHEN 'keyword_order' THEN$b$),
  ('billing.record_connect_order()',
   $a$kind:='discovery'; wanted:='keywordDiscovery'; cents:=NEW.maximum_cents;$a$,
   $b$IF NEW.plan ? 'relayParts' THEN PERFORM billing.record_data_parts(NEW); RETURN NULL; END IF;
   IF NEW.kind IN ('serps','serp_history','business_profiles','business_reviews','target_check','search_trends')
     THEN RAISE SQLSTATE 'CF021'; END IF;
   kind:='discovery'; wanted:='keywordDiscovery'; cents:=NEW.maximum_cents;$b$),
  ('data.discovery_funded(data.discovery_task)',
   $a$t.maximum_cents=ceil((SELECT sum(x::numeric) FROM jsonb_array_elements_text(t.plan->'maximumUsd') x)
     *(t.plan->>'eurPerUsd')::numeric*(100+billing.channel_markup(t.plan->>'channel')))$a$,
   $b$CASE WHEN t.plan ? 'relayParts' THEN
     data.relay_available(t.kind,t.plan) AND t.plan->'relayParts'=data.relay_parts(t.id,t.kind,t.plan)
     AND t.maximum_cents=(SELECT sum(r.cents) FROM data.relay_orders(t.plan) r)
     AND NOT EXISTS(SELECT FROM data.relay_orders(t.plan) r WHERE NOT EXISTS(
       SELECT FROM billing.connect_order o JOIN billing.connect_share s ON s.grant_id=o.grant_id AND s.organization_id=o.organization_id
       WHERE o.id=r.operation AND o.organization_id=t.organization_id AND o.source='discovery' AND o.product=r.product
         AND o.grant_id=(t.plan#>>'{binding,grantId}')::uuid AND o.maximum=r.cents AND o.state='open' AND s.monthly_limit>0))
     ELSE t.maximum_cents=ceil((SELECT sum(x::numeric) FROM jsonb_array_elements_text(t.plan->'maximumUsd') x)
     *(t.plan->>'eurPerUsd')::numeric*(100+billing.channel_markup(t.plan->>'channel'))) END$b$),
  ('data.discovery_funded(data.discovery_task)',
   $a$AND data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer ELSE 0 END)$a$,
   $b$AND data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer WHEN t.plan ? 'relayParts' THEN -1 ELSE 0 END)$b$),
  ('billing.connect_orders_due()',
   $a$WHEN 'discovery' THEN EXISTS(SELECT FROM data.discovery_task d WHERE d.id=o.id AND d.finished_at IS NULL)$a$,
   $b$WHEN 'local_volume' THEN EXISTS(SELECT FROM jobs.local_volume_order j WHERE j.id=o.id
      AND j.organization_id=o.organization_id AND j.settled_at IS NULL)
   WHEN 'discovery' THEN EXISTS(SELECT FROM data.discovery_task d WHERE d.organization_id=o.organization_id AND d.finished_at IS NULL
      AND (d.id=o.id OR (d.kind='target_check' AND d.plan->'relayParts' @> jsonb_build_array(jsonb_build_object('operation',o.id)))))$b$),
  ('billing.connect_charge(uuid)',
   $a$SELECT order_key AS id UNION ALL$a$,
   $b$SELECT order_key AS id
   UNION ALL SELECT r.operation FROM data.discovery_task t CROSS JOIN LATERAL data.relay_orders(t.plan) r
     WHERE t.id=order_key AND t.kind='target_check' AND r.operation<>order_key
   UNION ALL$b$),
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$coalesce(v.batch_id,x.id,c.id) AS job$a$,
   $b$coalesce(v.batch_id,x.id,(SELECT t.id FROM data.discovery_task t
     WHERE t.organization_id=team AND c.source='discovery' AND t.kind='target_check'
       AND t.plan->'relayParts' @> jsonb_build_array(jsonb_build_object('operation',c.id))),c.id) AS job$b$),
  ('data.discovery_profile(jsonb,integer)',
   $a$p.settings->'keywords'='true'::jsonb$a$,
   $b$(p.settings->'keywords'='true'::jsonb OR (domain_rows=-1 AND app.connect_login(p.settings->>'login')))$b$),
  ('data.discovery_profile(jsonb,integer)',
   $a$domain_rows=0 OR domain_rows BETWEEN$a$,
   $b$domain_rows=0 OR (domain_rows=-1 AND app.connect_login(p.settings->>'login')) OR domain_rows BETWEEN$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

CREATE TRIGGER connect_order_record AFTER UPDATE OF accepted_at ON jobs.local_volume_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION billing.record_connect_order();
