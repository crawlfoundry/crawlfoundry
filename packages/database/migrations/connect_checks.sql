-- Installation side. The selected data tariff already includes the Connect markup.
-- Only connect_visibility_apps validates the final superset against old rows.
ALTER TABLE billing.connect_order DROP CONSTRAINT connect_order_source_check;
ALTER TABLE billing.connect_order ADD CONSTRAINT connect_order_source_check
 CHECK (source IN ('keyword','market','discovery','visibility','area','agent','text','check')) NOT VALID;

-- The tariff and offer apply at admission. Every dispatch still needs a live share.
CREATE FUNCTION billing.check_link(o jobs.check_order,admission boolean DEFAULT true) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.provider_setting p JOIN billing.connect_grant g ON g.id=p.grant_id
 JOIN billing.connect_local l ON l.grant_id=g.id
 JOIN billing.connect_share s ON s.grant_id=g.id AND s.organization_id=o.organization_id
 WHERE p.kind='dataforseo' AND p.settings->>'login'='connect.'||g.id AND app.supply_source('data')='connect'
   AND g.side='local' AND billing.connect_link_live(g) AND l.status->>'state'='active'
   AND s.monthly_limit>0 AND o.epoch=g.epoch AND o.scope_key=(billing.connect_accounts(g.id))[1]
   AND o.channel='selfhost' AND o.payer='operator' AND NOT o.simulated
   AND (NOT admission OR (p.price_version=o.price_version AND p.valid_until>billing.now_ms()
     AND (p.settings->>'eurPerUsd')::numeric=o.eur_per_usd
     AND p.settings#>'{link,priceVersion}'=l.status#>'{tariff,priceVersion}'
     AND p.settings->>'eurPerUsd'=l.status#>>'{tariff,eurPerUsd}'))
   AND ((NOT admission AND l.status#>>'{tariff,priceVersion}' IS NULL AND l.status->'products'='[]'::jsonb)
     OR (CASE WHEN o.kind='links' THEN billing.connect_offered(l.status,'marketLinks')
       ELSE billing.connect_answers_sold(l.status,'dataforseo') END))
$$;

-- Same net balance as a linked agent run, including reservations since the last update.
CREATE FUNCTION billing.check_room(team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT billing.agent_room(g,team,at_ms)
   FROM app.provider_setting p JOIN billing.connect_grant g ON g.id=p.grant_id
   JOIN billing.connect_share s ON s.grant_id=g.id AND s.organization_id=team
   WHERE p.kind='dataforseo' AND p.settings->>'login'='connect.'||g.id
     AND g.side='local' AND g.term=2 AND billing.connect_link_live(g)),0)
$$;
REVOKE ALL ON FUNCTION billing.check_room(uuid,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Keep the entire hold until the signed final charge arrives.
CREATE FUNCTION billing.finish_check_holds(oid uuid,cost integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 FOR h IN SELECT l.*,b.period FROM billing.check_hold l JOIN billing.budget b ON b.id=l.budget
   WHERE l.order_id=oid AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+cost
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.check_hold SET settled=true WHERE order_id=oid AND NOT settled;
END $$;
REVOKE ALL ON FUNCTION billing.check_link(jobs.check_order,boolean),billing.finish_check_holds(uuid,integer,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- Same projection for server and worker, independent of the own account's AI setting.
  ('app.measurement_runtime()',
   $a$jsonb_agg(p || CASE WHEN rates IS NULL$a$,
   $b$jsonb_agg(p || CASE WHEN p->>'kind'='dataforseo' AND p->'settings' ? 'link' THEN
     jsonb_build_object('checkAi',EXISTS(SELECT FROM billing.connect_local l JOIN billing.connect_grant g ON g.id=l.grant_id
       WHERE g.id=(p->>'grantId')::uuid AND g.side='local' AND billing.connect_link_live(g)
         AND l.status->>'state'='active' AND billing.connect_answers_sold(l.status,'dataforseo')))
     ELSE '{}'::jsonb END || CASE WHEN rates IS NULL$b$),
  ('jobs.quote_check(uuid,jsonb,jsonb)',
   $a$WHEN NOT o.simulated THEN billing.direct_remaining(w,team,client,o.daily_cents,at_ms)$a$,
   $b$WHEN NOT o.simulated AND app.connect_active() THEN
     least(billing.direct_remaining(w,team,client,o.daily_cents,at_ms),billing.check_room(team,at_ms))
   WHEN NOT o.simulated THEN billing.direct_remaining(w,team,client,o.daily_cents,at_ms)$b$),
  ('jobs.quote_check(uuid,jsonb,jsonb)',
   $a$'maximumCents',o.maximum_cents$a$,
   $b$'maximumCents',CASE WHEN app.connect_active() AND o.payer='operator' AND NOT o.simulated
     THEN o.external_cents ELSE o.maximum_cents END$b$),
  ('jobs.accept_check(uuid,uuid,integer,integer,text)',
   $a$confirmed_cents IS DISTINCT FROM o.maximum_cents$a$,
   $b$confirmed_cents IS DISTINCT FROM (CASE WHEN app.connect_active() AND o.payer='operator' AND NOT o.simulated
     THEN o.external_cents ELSE o.maximum_cents END)$b$),
  ('jobs.quote_check(uuid,jsonb,jsonb)',
   $a$'blocked',billing.purchase_block(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key)$a$,
   $b$'blocked',CASE WHEN app.connect_active() AND o.payer='operator' AND NOT o.simulated AND billing.check_link(o) IS NULL
      THEN 'revoked' ELSE billing.purchase_block(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key) END$b$),
  ('jobs.check_terms(uuid,text,text,text,uuid)',
   $a$'availableCents',CASE WHEN way<>'selfhost'$a$,
   $b$'availableCents',CASE WHEN way='selfhost' AND app.connect_active() AND (buys OR app.channel()='app')
     THEN billing.check_room(team,billing.now_ms()) WHEN way<>'selfhost'$b$),
  ('jobs.accept_check(uuid,uuid,integer,integer,text)',
   $a$blocked:=billing.purchase_lock(o.channel$a$,
   $b$IF o.channel='selfhost' AND NOT o.simulated THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
   IF app.connect_active() THEN
     PERFORM FROM billing.connect_grant g WHERE g.side='local' AND g.term=2 AND g.revoked_at IS NULL FOR UPDATE;
     IF billing.check_link(o) IS NULL THEN RETURN '{"state":"conflict"}'; END IF;
     IF billing.check_room(team,at_ms)<o.external_cents THEN RETURN '{"state":"limit"}'; END IF;
   ELSIF EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='local' AND o.scope_key=ANY(billing.connect_accounts(g.id)))
     THEN RETURN '{"state":"conflict"}';
   END IF;
 END IF;
 blocked:=billing.purchase_lock(o.channel$b$),
  ('billing.record_connect_order()',
   $a$WHEN 'keyword_order' THEN$a$,
   $b$WHEN 'check_order' THEN
   IF NEW.channel<>'selfhost' OR NEW.simulated THEN RETURN NULL; END IF;
   IF billing.check_link(NEW) IS NULL THEN RAISE insufficient_privilege; END IF;
   kind:='check'; wanted:=billing.check_product(NEW.kind); cents:=NEW.external_cents;
  WHEN 'keyword_order' THEN$b$),
  ('billing.record_connect_order()',
   $a$IF outcome<>'ok' THEN$a$,
   $b$IF kind='check' AND outcome='ok' THEN
   UPDATE billing.connect_order c SET usd=NEW.external_usd,price_version=(p.settings#>>'{link,priceVersion}')::integer
    FROM app.provider_setting p WHERE p.kind='dataforseo' AND p.grant_id=c.grant_id AND c.id=NEW.id
     AND c.organization_id=NEW.organization_id AND c.source='check';
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END IF;
 IF outcome<>'ok' THEN$b$),
  ('billing.connect_orders_due()',
   $a$WHEN 'visibility' THEN billing.connect_answers_open(o.id)$a$,
   $b$WHEN 'check' THEN EXISTS(SELECT FROM jobs.check_order j WHERE j.id=o.id AND j.organization_id=o.organization_id AND j.state='accepted')
   WHEN 'visibility' THEN billing.connect_answers_open(o.id)$b$),
  ('jobs.read_check_order(uuid)',
   $a$'externalUsd',o.external_usd::text$a$,
   $b$'externalUsd',o.external_usd::text,'connect',(SELECT jsonb_build_object(
     'active',coalesce(c.state='open' AND billing.check_link(o,false)=c.grant_id,false),
     'maximumCents',c.maximum,'priceVersion',c.price_version)
     FROM billing.connect_order c WHERE c.id=o.id AND c.source='check' AND c.organization_id=o.organization_id)$b$),
  -- Only one outstanding call. While it is open its number is the call count,
  -- even when the answer is collected by another generation of the worker.
  ('jobs.send_check(uuid,text,integer,numeric,uuid)',
   $a$DECLARE o jobs.check_order; spent numeric;$a$,
   $b$DECLARE o jobs.check_order; part integer; link uuid; spent numeric;$b$),
  ('jobs.send_check(uuid,text,integer,numeric,uuid)',
   $a$ -- Never twice, not even when the answer got lost.$a$,
   $b$ SELECT c.grant_id INTO link FROM billing.connect_order c WHERE c.id=oid AND c.source='check'
   AND c.organization_id=o.organization_id;
 IF link IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
   PERFORM FROM billing.connect_grant WHERE id=link FOR SHARE;
   IF billing.check_link(o,false) IS DISTINCT FROM link OR NOT EXISTS(SELECT FROM billing.connect_order c
      WHERE c.id=oid AND c.grant_id=link AND c.state='open' AND c.product=billing.check_product(o.kind)
       AND c.usd=o.external_usd AND c.maximum=o.external_cents) THEN RETURN '{"state":"access"}'; END IF;
   IF EXISTS(SELECT FROM jobs.check_call k WHERE k.order_id=oid AND k.state='sent')
     THEN RETURN '{"state":"wait"}'; END IF;
   SELECT count(*)+1 INTO part FROM jobs.check_call k WHERE k.order_id=oid;
   IF part>2000 THEN RETURN '{"state":"ceiling"}'; END IF;
 END IF;
 -- Never twice, not even when the answer got lost.$b$),
  ('jobs.send_check(uuid,text,integer,numeric,uuid)',
   $a$RETURN jsonb_build_object('state','send','id',call);$a$,
   $b$RETURN jsonb_strip_nulls(jsonb_build_object('state','send','id',call,'part',part));$b$),
  -- A terminal relay failure has no local receipt and must never be retried.
  ('jobs.receive_check(uuid,numeric,text,jsonb)',
   $a$IF NOT FOUND OR usd IS NULL THEN RETURN false; END IF;$a$,
   $b$IF NOT FOUND THEN RETURN false; END IF;
 IF usd IS NULL THEN
   UPDATE jobs.check_call SET state='unresolved',closed_at=at_ms
    WHERE id=call AND order_id=o.id AND state='sent' AND o.state='accepted'
      AND task_id IS NULL AND page IS NULL AND EXISTS(SELECT FROM billing.connect_order c
        WHERE c.id=o.id AND c.source='check' AND c.organization_id=o.organization_id);
   RETURN FOUND;
 END IF;$b$),
  -- installation_direct_spent calls this layer. Nothing was billed to the own account.
  ('billing.spent_before_local_volume(bigint)',
   $a$o.source NOT IN ('visibility','text','agent')$a$,
   $b$o.source NOT IN ('visibility','text','agent','check')$b$),
  ('billing.check_commitment(jobs.check_order)',
   $a$CASE WHEN o.settled_at IS NULL$a$,
   $b$CASE WHEN EXISTS(SELECT FROM billing.connect_order c WHERE c.id=o.id AND c.source='check'
     AND c.organization_id=o.organization_id) THEN 0 WHEN o.settled_at IS NULL$b$),
  -- After disconnection the worker may no longer have a key for fetch.
  -- Leave the receipt unknown. Closing the original operation still reconciles it.
  ('jobs.settle_check(uuid,text,text)',
   $a$AND sent_at<=at_ms-86400000;$a$,
   $b$AND (sent_at<=at_ms-86400000 OR (sent_at<=at_ms-90000 AND EXISTS(
     SELECT FROM billing.connect_order c WHERE c.id=oid AND c.source='check' AND c.organization_id=o.organization_id
       AND billing.check_link(o,false) IS DISTINCT FROM c.grant_id)));$b$),
  ('jobs.settle_check(uuid,text,text)',
   $a$ FOR h IN SELECT l.*,b.period FROM billing.check_hold l JOIN billing.budget b ON b.id=l.budget
   WHERE l.order_id=oid AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+cost
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.check_hold SET settled=true WHERE order_id=oid AND NOT settled;$a$,
   $b$ IF cost IS NOT NULL THEN PERFORM billing.finish_check_holds(oid,cost,at_ms); END IF;$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$sale_id=sale WHERE id=oid;$a$,
   $b$sale_id=sale WHERE id=oid;
 IF o.source='check' THEN
   IF NOT EXISTS(SELECT FROM jobs.check_order j WHERE j.id=oid AND j.organization_id=o.organization_id
     AND j.state='settled' AND j.external_cents=o.maximum) THEN RAISE check_violation; END IF;
   PERFORM billing.finish_check_holds(oid,cents,at_ms);
 END IF;$b$),
  ('jobs.check_costs(uuid,integer[])',
   $a$'spentCents',sum(CASE WHEN o.state='settled'$a$,
   $b$'spentCents',sum(CASE WHEN EXISTS(SELECT FROM billing.connect_order r WHERE r.id=o.id AND r.source='check'
       AND r.organization_id=team AND r.state<>'open') THEN billing.check_cost(o) WHEN o.state='settled'$b$),
  -- spending_between resolves direct orders by ID through connect_charge, including zero.
  ('billing.spending_checks(uuid,bigint,bigint)',
   $a$NOT o.simulated AND k.sent>0 AS direct$a$,
   $b$NOT o.simulated AND (k.sent>0 OR EXISTS(SELECT FROM billing.connect_order r WHERE r.id=o.id
      AND r.organization_id=team AND r.source='check')) AS direct$b$),
  ('billing.invoices_before_local_volume(uuid,bigint,bigint)',
   $a$WHERE o.organization_id=team AND o.payer='operator'$a$,
   $b$WHERE o.organization_id=team AND o.payer='operator'
   AND NOT EXISTS(SELECT FROM billing.connect_order r WHERE r.id=o.id AND r.source='check' AND r.organization_id=team)$b$),
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$FROM paid p JOIN jobs.keyword_order j ON p.source='keyword' AND j.id=p.id$a$,
   $b$FROM paid p JOIN jobs.keyword_order j ON p.source='keyword' AND j.id=p.id
 UNION ALL
 SELECT j.customer_id,p.settled_at,billing.check_source(j.kind),j.price_version,p.charged::bigint
 FROM paid p JOIN jobs.check_order j ON p.source='check' AND j.id=p.id AND j.organization_id=team$b$),
  -- The own account's local export exception cannot authorize a Connect delivery.
  ('data.check_released(uuid,integer,text)',
   $a$app.config('credential')::jsonb->>'kind'='session'$a$,
   $b$app.config('credential')::jsonb->>'kind'='session' AND NOT EXISTS(
     SELECT FROM jobs.check_order j JOIN billing.connect_order r ON r.id=j.id AND r.organization_id=team
      WHERE j.check_id=c.id AND j.organization_id=team AND r.source='check')$b$),
  ('data.check_page_released(data.domain_check,data.domain_check_page)',
   $a$WHEN o.id IS NOT NULL THEN o.simulated OR billing.supplier_permitted$a$,
   $b$WHEN o.id IS NOT NULL THEN o.simulated OR (NOT EXISTS(SELECT FROM billing.connect_order r
        WHERE r.id=o.id AND r.source='check') OR billing.connect_covers(o.scope_key,billing.check_product(o.kind),t.way))
       AND billing.supplier_permitted$b$),
  ('billing.adoption_permitted(uuid,uuid,text,uuid)',
   $a$AND (o.simulated OR billing.supplier_permitted(r.organization_id,w,o.epoch,o.scope_key$a$,
   $b$AND (NOT EXISTS(SELECT FROM billing.connect_order x WHERE x.id=o.id AND x.source='check')
         OR billing.connect_covers(o.scope_key,billing.check_product(o.kind),$3))
       AND (o.simulated OR billing.supplier_permitted(r.organization_id,w,o.epoch,o.scope_key$b$),
  ('data.ai_check_shared(uuid,integer)',
   $a$bool_and(o.simulated OR billing.supplier_permitted$a$,
   $b$bool_and(o.simulated OR (NOT EXISTS(SELECT FROM billing.connect_order r
      WHERE r.id=o.id AND r.source='check') OR billing.connect_covers(o.scope_key,billing.check_product(o.kind),app.sharing_channel()))
      AND billing.supplier_permitted$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

CREATE OR REPLACE FUNCTION billing.check_cost(o jobs.check_order) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.id IS NOT NULL THEN c.charged WHEN o.payer='operator' THEN ceil(o.supplier_usd*o.eur_per_usd*100)::integer
   ELSE o.charged_cents END
 FROM (SELECT 1) one LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=o.organization_id AND c.source='check'
$$;

CREATE TRIGGER connect_order_record AFTER UPDATE OF accepted_at ON jobs.check_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION billing.record_connect_order();
