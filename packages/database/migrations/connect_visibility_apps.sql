-- One order per batch for both apps. Each dispatch gets a durable part number.
ALTER TABLE billing.connect_order DROP CONSTRAINT connect_order_source_check;
ALTER TABLE billing.connect_order ADD CONSTRAINT connect_order_source_check
 CHECK (source IN ('keyword','market','discovery','visibility','area','agent','text','check','local_volume','visibility_app')) NOT VALID;
-- @online
ALTER TABLE billing.connect_order VALIDATE CONSTRAINT connect_order_source_check;

CREATE FUNCTION billing.app_link(expected jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.grant_id FROM app.provider_setting p
 WHERE p.kind='dataforseo' AND p.grant_id=billing.data_link((billing.connect_accounts(p.grant_id))[1],'visibility_app')
   AND expected=jsonb_build_object('grantId',p.grant_id,'version',p.version,
     'priceVersion',p.price_version,'validUntil',p.valid_until)
$$;

CREATE FUNCTION billing.app_part(call uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('relay',jsonb_build_object('operation',o.id,'part',a.part,
    'maximumCents',o.maximum,'priceVersion',v.price_version,'usd',trim_scale(v.usd)::text))
   FROM billing.connect_answer a JOIN billing.connect_visibility v ON v.order_id=a.order_id
   JOIN billing.connect_order o ON o.id=v.order_id JOIN jobs.visibility_batch b ON b.id=v.batch_id
   JOIN jobs.visibility_dispatch d ON d.id=a.ref AND d.run_id=b.id
   WHERE a.ref=call AND o.source='visibility_app' AND o.organization_id=b.organization_id),'{}')
$$;

-- A private account still uses the existing meter. The choice never changes during an order.
CREATE FUNCTION billing.app_dispatch(b jobs.visibility_batch,d jobs.visibility_dispatch,offer jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE gid uuid; oid uuid; n integer; cap integer; tariff numeric; revision integer; o billing.connect_order;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 IF NOT app.connect_active() THEN
   IF EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='local' AND d.account_hash=ANY(billing.connect_accounts(g.id)))
     THEN RETURN 'conflict'; END IF;
   RETURN app.reserve_provider_usage('dataforseo',d.id,d.meter_cents,offer->'binding');
 END IF;
 SELECT g.id,(l.status#>>'{tariff,eurPerUsd}')::numeric,(l.status#>>'{tariff,priceVersion}')::int
 INTO gid,tariff,revision FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
 JOIN billing.connect_share s ON s.grant_id=g.id AND s.organization_id=b.organization_id
 WHERE g.id=billing.app_link(offer->'binding') AND g.id=billing.data_link(d.account_hash,'visibility_app')
   AND s.monthly_limit>0 AND d.account_hash=b.account_hash FOR UPDATE OF g;
 IF gid IS NULL OR tariff IS DISTINCT FROM (offer->>'eurPerUsd')::numeric OR b.payer<>'operator'
   OR (offer->>'maximumUsd')::numeric IS DISTINCT FROM (CASE d.queue WHEN 'standard' THEN 0.0012 ELSE 0.0024 END)
   THEN RETURN 'conflict'; END IF;
 oid:=data.exploration_reference(b.id,'connect/visibility_app');
 SELECT * INTO o FROM billing.connect_order WHERE id=oid;
 IF NOT FOUND THEN
   SELECT least(b.maximum_cents,ceil(sum(a.maximum_micros)/10000.0))::int INTO cap FROM jobs.visibility_ask a
     WHERE a.run_id=b.id AND jobs.visibility_app(a.provider) AND a.state IN ('waiting','ordered');
   IF cap<d.meter_cents OR cap>billing.connect_left(b.organization_id,d.sent_at)
      OR billing.connect_order_open(oid,b.organization_id,'visibility_app','visibility_app',cap,d.sent_at)<>'ok'
     THEN RETURN 'limit'; END IF;
   INSERT INTO billing.connect_visibility VALUES(oid,b.id,'dataforseo',
     trim_scale(div(cap::numeric*10000000000000000,tariff)*0.000000000000000001),revision);
 ELSIF o.organization_id<>b.organization_id OR o.grant_id<>gid OR o.state<>'open' OR o.source<>'visibility_app'
   OR NOT EXISTS(SELECT FROM billing.connect_visibility v WHERE v.order_id=oid AND v.batch_id=b.id AND v.price_version=revision)
   THEN RETURN 'conflict';
 END IF;
 SELECT coalesce(max(x.part),0)+1 INTO n FROM billing.connect_answer x WHERE x.order_id=oid;
 IF n>2000 OR (SELECT coalesce(sum(x.maximum_usd),0) FROM billing.connect_answer a
    JOIN jobs.visibility_dispatch x ON x.id=a.ref WHERE a.order_id=oid AND x.state<>'rejected')+d.maximum_usd
      >(SELECT v.usd FROM billing.connect_visibility v WHERE v.order_id=oid) THEN RETURN 'limit'; END IF;
 INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at,visibility_binding)
   VALUES(d.id,'connect',d.meter_cents,d.sent_at,offer->'binding');
 INSERT INTO billing.connect_answer VALUES(d.id,oid,n);
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION billing.app_link(jsonb),billing.app_part(uuid),
 billing.app_dispatch(jobs.visibility_batch,jobs.visibility_dispatch,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION billing.connect_rounding(agreed jsonb) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,count(DISTINCT CASE
    WHEN jobs.visibility_app(l->>'provider') AND app.supply_source('data')='connect' THEN 'visibility_app'
    WHEN billing.connect_seller(l->>'provider')='dataforseo' AND app.supply_source('data')='connect' THEN 'dataforseo'
    WHEN billing.connect_seller(l->>'provider')='openrouter' AND app.supply_source('answers')='connect' THEN 'openrouter'
  END)-1)::integer FROM jsonb_array_elements(agreed->'lines') l
  WHERE agreed->>'payer'='operator' AND app.service_mode()='selfhost'
$$;

-- Orders from a previous installation epoch cannot be collected here.
CREATE FUNCTION billing.release_restored_orders() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o billing.connect_order; j jobs.local_volume_order; at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 FOR o IN SELECT x.* FROM billing.connect_order x JOIN billing.connect_grant g ON g.id=x.grant_id
   WHERE g.side='local' AND g.epoch<>app.config('epoch')::uuid
     AND x.source IN ('check','local_volume','visibility_app') AND x.state='open'
     AND x.sale_id IS NULL AND x.charged IS NULL AND x.accepted_at<=at_ms-8*86400000
   ORDER BY x.accepted_at,x.id LIMIT 20 FOR UPDATE OF x,g SKIP LOCKED LOOP
   IF o.source='check' THEN
     IF NOT EXISTS(SELECT FROM jobs.check_order c WHERE c.id=o.id AND c.organization_id=o.organization_id
       AND c.external_cents=o.maximum AND c.payer='operator') THEN RAISE check_violation; END IF;
     IF jobs.settle_check(o.id,'failed','revoked') IS NULL THEN CONTINUE; END IF;
   ELSIF o.source='local_volume' THEN
     SELECT * INTO STRICT j FROM jobs.local_volume_order v WHERE v.id=o.id AND v.organization_id=o.organization_id
       AND v.price=o.maximum AND v.plan ? 'linked' FOR UPDATE;
     IF j.settled_at IS NULL THEN
       IF j.sent_at IS NULL THEN PERFORM jobs.close_local_volume(j,'failed','expired',NULL,at_ms);
       ELSE PERFORM jobs.close_local_volume(j,'unresolved',NULL,NULL,at_ms); END IF;
     END IF;
   ELSE
     PERFORM app.settle_provider_usage(a.ref,0)
       FROM billing.connect_answer a JOIN billing.connect_visibility v ON v.order_id=a.order_id
       JOIN jobs.visibility_batch b ON b.id=v.batch_id AND b.organization_id=o.organization_id
       JOIN jobs.visibility_dispatch d ON d.id=a.ref AND d.run_id=b.id
       JOIN app.provider_usage u ON u.id=a.ref AND u.kind='connect' AND u.cost_cents IS NULL
       WHERE a.order_id=o.id;
   END IF;
   PERFORM billing.connect_order_close(o.id,NULL,0,'unresolved',at_ms);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION billing.release_restored_orders() FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('jobs.close_company_briefs()',
   $a$FOR ref IN SELECT o.id FROM billing.connect_order o$a$,
   $b$PERFORM billing.release_restored_orders();
 FOR ref IN SELECT o.id FROM billing.connect_order o$b$),
  ('app.measurement_runtime()',
   $a$jsonb_build_object('checkAi',EXISTS($a$,
   $b$jsonb_build_object('checkApps',billing.data_link((billing.connect_accounts((p->>'grantId')::uuid))[1],'visibility_app') IS NOT NULL,
       'checkAi',EXISTS($b$),
  ('app.visibility_capacity(text,integer,jsonb)',
   $a$SELECT CASE WHEN k<>'connect' THEN$a$,
   $b$SELECT CASE WHEN k='visibility_app' THEN session_user='cf_app' AND app.ready() AND maximum>0 AND billing.app_link(expected) IS NOT NULL
   AND billing.connect_left(app.config('org')::uuid,billing.now_ms())>=maximum WHEN k<>'connect' THEN$b$),
  ('jobs.visibility_closed_suppliers(uuid,uuid,text)',
   $a$RETURN to_jsonb(jobs.visibility_closed(purchase IS NOT NULL,account));$a$,
   $b$IF app.supply_source('data')='connect' AND billing.data_link(account,'visibility_app') IS NULL
     THEN RETURN '["visibility_app"]'::jsonb; END IF;
 RETURN to_jsonb(jobs.visibility_closed(purchase IS NOT NULL,account));$b$),
  ('jobs.visibility_closed_lines(jsonb,text)',
   $a$IF agreed->>'payer'='wallet' THEN names:=jobs.visibility_closed(true,account); END IF;$a$,
   $b$IF agreed->>'payer'='wallet' THEN names:=jobs.visibility_closed(true,account);
 ELSIF app.supply_source('data')='connect' AND billing.data_link(account,'visibility_app') IS NULL THEN names:=ARRAY['visibility_app']; END IF;$b$),
  ('jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint,text)',
   $a$IF apps AND account IS NULL THEN RETURN 'conflict'; END IF;$a$,
   $b$IF apps AND account IS NULL THEN RETURN 'conflict'; END IF;
 IF apps AND app.supply_source('data')='connect' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
   PERFORM FROM billing.connect_grant WHERE id=billing.data_link(account,'visibility_app') FOR UPDATE;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
   IF NOT EXISTS(SELECT FROM app.workspace x WHERE x.id=w AND billing.connect_left(x.organization_id,at_ms)>=
     least(maximum,(SELECT ceil(first_count*sum((l->>'maximumMicros')::numeric)/10000)
       FROM jsonb_array_elements(agreed->'lines') l WHERE jobs.visibility_app(l->>'provider'))))
     THEN RETURN 'limit'; END IF;
 END IF;$b$),
  ('jobs.visibility_app_order(uuid,text,uuid,jsonb,text,boolean)',
   $a$decision:=app.reserve_provider_usage('dataforseo',d.id,d.meter_cents,offer->'binding');$a$,
   $b$decision:=billing.app_dispatch(b,d,offer);$b$),
  ('jobs.visibility_app_order(uuid,text,uuid,jsonb,text,boolean)',
   $a$'maximumUsd',d.maximum_usd::text,'tasks',tasks);$a$,
   $b$'maximumUsd',d.maximum_usd::text,'tasks',tasks)||billing.app_part(d.id);$b$),
  ('jobs.visibility_app_claim(uuid,uuid,text[])',
   $a$RETURN jsonb_build_object('provider',d.provider,'queue',d.queue,$a$,
   $b$RETURN billing.app_part(d.id)||CASE WHEN d.state='unclear' AND billing.app_part(d.id) ? 'relay'
   THEN jsonb_build_object('original',(SELECT jsonb_agg(jsonb_build_object('answer',t.answer,'text',t.question,
      'market',t.market,'language',t.language) ORDER BY t.place) FROM jobs.visibility_task t WHERE t.dispatch_id=d.id))
   ELSE '{}'::jsonb END ||jsonb_build_object('provider',d.provider,'queue',d.queue,$b$),
  ('jobs.visibility_app_step(uuid,uuid,text,jsonb)',
   $a$IF d.id IS NULL THEN RETURN false; END IF;$a$,
   $b$IF d.id IS NULL THEN RETURN false; END IF;
 IF action='authorize' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
   RETURN d.state='intent' AND d.lease_until>billing.now_ms() AND EXISTS(
     SELECT FROM jobs.visibility_batch b JOIN billing.connect_visibility v ON v.batch_id=b.id
     JOIN billing.connect_order o ON o.id=v.order_id AND o.organization_id=b.organization_id
     JOIN billing.connect_answer a ON a.order_id=o.id AND a.ref=d.id
     JOIN app.provider_usage u ON u.id=a.ref AND u.kind='connect' AND u.cost_cents IS NULL
     JOIN billing.connect_share s ON s.grant_id=o.grant_id AND s.organization_id=b.organization_id
     WHERE b.id=d.run_id AND b.state='running' AND jobs.visibility_batch_stop(b) IS NULL
       AND b.account_hash=d.account_hash AND o.source='visibility_app' AND o.product='visibility_app'
       AND o.state='open' AND s.monthly_limit>0 AND o.grant_id=billing.app_link(u.visibility_binding)
       AND o.grant_id=billing.data_link(d.account_hash,o.product));
 END IF;$b$),
  ('jobs.visibility_app_step(uuid,uuid,text,jsonb)',
   $a$AND d.state<>'intent' THEN RETURN false; END IF;$a$,
   $b$AND d.state<>'intent'
   AND NOT (d.state='unclear' AND action IN ('receipt','refused') AND billing.app_part(d.id) ? 'relay')
   THEN RETURN false; END IF;$b$),
  ('jobs.visibility_batch_micros(uuid,boolean)',
   $a$CASE WHEN a.supplier='connect' THEN billing.connect_seller(a.provider) END AS seller$a$,
   $b$CASE WHEN a.supplier='connect' THEN billing.connect_seller(a.provider)
     WHEN NOT pending AND jobs.visibility_app(a.provider) AND EXISTS(SELECT FROM billing.connect_visibility v JOIN billing.connect_order o ON o.id=v.order_id
       WHERE v.batch_id=a.run_id AND o.source='visibility_app') THEN 'visibility_app' END AS seller$b$),
  ('billing.connect_orders_due()',
   $a$WHEN 'visibility' THEN billing.connect_answers_open(o.id)$a$,
   $b$WHEN 'visibility_app' THEN billing.connect_answers_open(o.id) OR EXISTS(
     SELECT FROM billing.connect_visibility v JOIN jobs.visibility_dispatch d ON d.run_id=v.batch_id
     WHERE v.order_id=o.id AND d.state IN ('intent','unclear','accepted'))
   WHEN 'visibility' THEN billing.connect_answers_open(o.id)$b$),
  ('billing.spent_before_local_volume(bigint)',
   $a$o.source NOT IN ('visibility','text','agent','check','local_volume')$a$,
   $b$o.source NOT IN ('visibility','text','agent','check','local_volume','visibility_app')$b$),
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$WITH paid AS (SELECT c.id,c.source,c.settled_at$a$,
   $b$WITH paid AS (SELECT c.id,CASE WHEN c.source='visibility_app' THEN 'visibility' ELSE c.source END AS source,c.settled_at$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
