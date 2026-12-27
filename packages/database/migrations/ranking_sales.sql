-- One successful paid export per operator account, channel and tariff. No Connect key is stored here.
CREATE TABLE billing.ranking_probe (
 channel text PRIMARY KEY CHECK (channel IN ('cloud','connect')),
 epoch uuid NOT NULL,
 grant_id uuid NOT NULL DEFAULT gen_random_uuid(),
 account_hash text UNIQUE NOT NULL CHECK (account_hash~'^[0-9a-f]{64}$'),
 key_hash text UNIQUE NOT NULL CHECK (key_hash~'^[0-9a-f]{64}$'),
 sealed text CHECK ((channel='cloud')=(sealed IS NOT NULL) AND length(sealed) BETWEEN 50 AND 2048),
 price_version integer NOT NULL DEFAULT 1 CHECK (price_version>0),
 basis text NOT NULL CHECK (basis IN ('export','row')),
 credits integer NOT NULL CHECK (credits BETWEEN 1 AND 5000),
 eur text NOT NULL CHECK (eur~'^[0-9]{1,2}([.][0-9]{1,7})?$' AND eur::numeric>0),
 consumed integer NOT NULL CHECK (consumed=credits),
 proof text NOT NULL CHECK (proof~'^[0-9a-f]{64}$'),
 checked_at bigint NOT NULL CHECK (checked_at>0)
);
ALTER TABLE billing.ranking_probe ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.ranking_probe FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.ranking_probe TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.ranking_probe FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'billing.ranking_probe','shared',NULL,NULL,NULL,'{}'::jsonb,'installation' FROM app.erasure_rule;

-- Test balances never bypass the supplier agreement or the switch.
CREATE FUNCTION billing.ranking_price(side text,account text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('basis',p.basis,'credits',p.credits,'eurPer1000Units',p.eur,
   'priceVersion',p.price_version,'validUntil',least(p.checked_at+31536000000,a.ends_at))
 FROM billing.ranking_probe p JOIN app.installation i ON i.epoch=p.epoch
 JOIN billing.purchase_channel c ON c.channel=p.channel AND c.supplier='seranking' AND c.epoch=i.epoch AND c.open
 JOIN billing.supplier_agreement a ON a.epoch=p.epoch AND a.channel=p.channel AND a.supplier=c.supplier AND a.account_hash=p.account_hash
 WHERE p.channel=side AND p.account_hash=account AND i.enabled AND NOT i.paused
   AND (i.service_mode='cloud' OR (i.service_mode='connect-cloud' AND side='connect'))
   AND p.checked_at+31536000000>billing.now_ms() AND a.revoked_at IS NULL
   AND 'keywordMetrics'=ANY(a.products) AND 'wallet'=ANY(a.uses)
   AND (side<>'connect' OR a.uses @> ARRAY['connect','app','export'])
   AND a.starts_at<=billing.now_ms() AND (a.ends_at IS NULL OR a.ends_at>billing.now_ms())
 ORDER BY a.ends_at DESC,a.id LIMIT 1
$$;
CREATE FUNCTION billing.ranking_relay(account text,fingerprint text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.ranking_price('connect',account) FROM billing.ranking_probe p
 WHERE session_user='cf_app' AND app.ready() AND p.channel='connect' AND p.key_hash=fingerprint AND p.account_hash=account
$$;
REVOKE ALL ON FUNCTION billing.ranking_price(text,text),billing.ranking_relay(text,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.ranking_relay(text,text) TO cf_app;

CREATE FUNCTION app.ranking_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind','seranking','grantId',p.grant_id,'version',p.price_version,
   'priceVersion',p.price_version,'validUntil',p.checked_at+31536000000,'sealed',p.sealed,
   'settings',jsonb_build_object('eurPer1000Units',p.eur,'dailyLimitCents',100000000,'monthlyLimitCents',100000000))),'[]')
 FROM billing.ranking_probe p WHERE session_user='cf_worker' AND app.ready() AND app.service_mode()='cloud'
   AND p.channel='cloud' AND p.epoch=app.config('epoch')::uuid
$$;
REVOKE ALL ON FUNCTION app.ranking_runtime() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ranking_runtime() TO cf_worker,cf_app;

-- Own-key suppliers keep their existing binding and product scope.
CREATE FUNCTION app.metric_binding() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.supplier_binding('seranking'),(
   SELECT jsonb_build_object('grantId',b.id,'accountHash',b.account,'version',b.price->'priceVersion',
      'priceVersion',b.price->'priceVersion','validUntil',b.price->'validUntil','eurPer1000Units',b.price->'eurPer1000Units',
      'sale',(b.price-'priceVersion'-'validUntil')||jsonb_build_object('channel',b.channel))
   FROM (
    SELECT p.grant_id AS id,p.account_hash AS account,p.channel,billing.ranking_price(p.channel,p.account_hash) AS price
    FROM billing.ranking_probe p WHERE app.service_mode()='cloud' AND p.channel='cloud'
    UNION ALL
    SELECT g.id,billing.installation_account('seranking/connect',g.id),'connect',l.status->'ranking'
    FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
    WHERE app.service_mode()='selfhost' AND app.connect_active() AND app.supply_source('data')='connect'
      AND g.side='local' AND g.term=2 AND g.revoked_at IS NULL AND billing.connect_link_live(g)
      AND l.status->>'state'='active' AND l.status_at>billing.now_ms()-600000
   ) b WHERE (b.price->>'validUntil')::bigint>billing.now_ms()
 ))
$$;
CREATE FUNCTION data.metric_offer(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('binding',b.value,'epoch',app.config('epoch'),'available',CASE b.value#>>'{sale,channel}'
   WHEN 'cloud' THEN coalesce((billing.purchase_funds(app.config('org')::uuid,billing.now_ms())->>'availableCents')::bigint,0)
   WHEN 'connect' THEN (SELECT CASE WHEN l.status->>'stopped' IS NULL THEN
      least(billing.connect_left(app.config('org')::uuid,billing.now_ms()),coalesce((l.status->>'availableCents')::bigint,0))
      ELSE 0 END FROM billing.connect_local l WHERE l.grant_id=(b.value->>'grantId')::uuid) END)
 FROM (SELECT app.metric_binding() AS value) b
 WHERE w=app.module_site('keywords',false) AND app.preferences(w)->>'canBuy'='true' AND b.value IS NOT NULL
   AND (NOT (b.value?'sale') OR app.channel()='app')
$$;
REVOKE ALL ON FUNCTION app.metric_binding(),data.metric_offer(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.metric_offer(uuid) TO cf_app;

CREATE OR REPLACE FUNCTION app.first_supplier(w uuid,data_kind text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.supplier_binding('seranking') IS NULL AND (data_kind<>'keywordMetrics' OR app.metric_binding() IS NULL) THEN 'dataforseo' ELSE coalesce(
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id=w AND d.kind=data_kind),
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id IS NULL AND d.kind=data_kind),
   CASE WHEN app.service_mode()='cloud' OR EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo') THEN 'dataforseo' ELSE 'seranking' END) END $$;

CREATE OR REPLACE FUNCTION app.data_sources(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR (CASE WHEN w IS NULL THEN app.mail_operator() IS NOT NULL ELSE app.permits(w,false) END) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 RETURN (CASE WHEN app.metric_binding()?'sale' THEN '{"metricsOnly":true}'::jsonb ELSE '{}'::jsonb END)
   ||jsonb_build_object('second',app.metric_binding() IS NOT NULL,'kinds',(SELECT jsonb_agg(jsonb_build_object(
   'kind',k.kind,'leading',app.leading_supplier(w,k.kind),
   'own',(SELECT d.supplier FROM app.data_source d WHERE d.workspace_id=w AND d.kind=k.kind)) ORDER BY k.place)
   FROM unnest(ARRAY['keywordMetrics','keywordDiscovery','domainSnapshot','marketLinks']) WITH ORDINALITY k(kind,place)));
END $$;

CREATE OR REPLACE FUNCTION app.set_data_source(w uuid,data_kind text,chosen text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 IF w IS NULL THEN who:=app.operator_actor();
 ELSIF session_user='cf_app' AND app.permits(w,true) AND app.preferences(w)->>'canManage'='true' THEN who:=app.config('actor'); END IF;
 IF who IS NULL OR (w IS NULL AND chosen IS NULL) THEN RAISE insufficient_privilege; END IF;
 IF chosen='seranking' AND app.supplier_binding(chosen) IS NULL AND (data_kind<>'keywordMetrics' OR app.metric_binding() IS NULL) THEN RETURN 'not_configured'; END IF;
 IF chosen IS NULL THEN DELETE FROM app.data_source WHERE workspace_id=w AND kind=data_kind;
 ELSE INSERT INTO app.data_source(workspace_id,kind,supplier,changed_at,changed_by) VALUES(w,data_kind,chosen,billing.now_ms(),who)
   ON CONFLICT ON CONSTRAINT data_source_once DO UPDATE SET supplier=excluded.supplier,changed_at=excluded.changed_at,changed_by=excluded.changed_by;
 END IF;
 RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION data.discovery_wallet(plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(plan->>'channel'='cloud' AND plan->>'meter' IN ('dataforseo','seranking') AND app.service_mode()='cloud',false)
$$;

CREATE OR REPLACE FUNCTION data.discovery_lock(t data.discovery_task,account text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE part text; refusal text;
BEGIN
 FOREACH part IN ARRAY data.discovery_products(t.kind,t.plan) LOOP
   refusal:=billing.purchase_lock('cloud',CASE WHEN t.kind='supplier_metrics' THEN 'seranking' ELSE 'dataforseo' END,part,account);
   IF refusal IS NOT NULL THEN RETURN refusal; END IF;
 END LOOP;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION data.supplier_funded(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(data.supplier_kind(t.kind) AND t.plan->>'meter'='seranking' AND data.supplier_run_held(t)
   AND t.plan->>'epoch'=app.config('epoch') AND t.plan->'binding'=CASE WHEN t.kind='supplier_metrics' THEN app.metric_binding() ELSE app.supplier_binding('seranking') END
   AND t.plan->>'channel'=coalesce(t.plan#>>'{binding,sale,channel}','selfhost')
   AND t.plan->'priceVersion'=t.plan#>'{binding,priceVersion}'
   AND (t.plan#>>'{binding,validUntil}')::bigint>extract(epoch FROM clock_timestamp())*1000
   AND (t.plan->>'maximumUnits')::integer BETWEEN 1 AND 5000000
   AND t.maximum_cents=data.discovery_cents(t.plan,(t.plan->>'maximumUnits')::numeric*(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000)
   AND CASE WHEN data.discovery_wallet(t.plan) THEN EXISTS(SELECT FROM billing.ledger_event r
       WHERE r.organization_id=t.organization_id AND r.kind='reserve' AND r.source='discovery' AND r.source_id=t.id
         AND r.cents=t.maximum_cents AND r.beneficiary=t.actor AND r.price_version=(t.plan->>'priceVersion')::int
         AND r.at/86400000=floor(extract(epoch FROM statement_timestamp())/86400)
         AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id))

     WHEN t.plan->>'channel'='connect' THEN EXISTS(SELECT FROM billing.connect_order o WHERE o.id=t.id
       AND o.grant_id=(t.plan#>>'{binding,grantId}')::uuid AND o.organization_id=t.organization_id
       AND o.maximum=t.maximum_cents AND o.source='discovery' AND o.product='keywordMetrics' AND o.state='open')
     ELSE EXISTS(SELECT FROM app.provider_usage u WHERE u.id=t.id AND u.kind='seranking' AND u.maximum_cents=t.maximum_cents AND u.cost_cents IS NULL) END
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable),false) $$;

CREATE OR REPLACE FUNCTION data.admit_discovery_budget(w uuid, task uuid, idem uuid, confirm_max integer, price_version integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; prior data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 hash text; decision text; b billing.budget; bucket text; amount integer;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF w IS NULL OR task IS NULL OR idem IS NULL OR confirm_max IS NULL OR price_version IS NULL THEN RETURN 'conflict'; END IF;
 hash:=encode(sha256(convert_to(jsonb_build_array(w,task,confirm_max,price_version)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND OR t.kind='collect' THEN RETURN 'not_found'; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,t.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 IF 'marketLinks'=ANY(data.discovery_products(t.kind,t.plan)) THEN PERFORM app.lock_module(w,'backlinks'); END IF;
 -- A concurrent first use of the key commits while this call waits for the locks.
 IF prior.id IS NULL THEN
   SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 END IF;
 IF prior.id IS NOT NULL THEN
   RETURN CASE WHEN prior.id=task AND prior.request_hash=hash THEN 'replay' ELSE 'conflict' END;
 END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.idempotency IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF t.state<>'quoted' OR t.expires_at<=now_ms THEN RETURN 'expired'; END IF;
 IF t.maximum_cents<>confirm_max OR (t.plan->>'priceVersion')::int IS DISTINCT FROM price_version THEN
   RETURN 'conflict';
 END IF;
 IF t.kind='supplier_metrics' AND t.plan->>'channel' IN ('cloud','connect') THEN
   IF app.channel() IS DISTINCT FROM 'app' THEN RETURN 'channel'; END IF;
   IF t.plan->>'channel'='cloud' THEN
     PERFORM FROM billing.ranking_probe WHERE channel='cloud' FOR SHARE;
   ELSE
     PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
     PERFORM FROM billing.connect_grant WHERE id=(t.plan#>>'{binding,grantId}')::uuid AND side='local' FOR UPDATE;
   END IF;
   IF t.plan->'binding' IS DISTINCT FROM app.metric_binding() THEN RETURN 'conflict'; END IF;
 END IF;
 IF data.discovery_wallet(t.plan) THEN
   IF data.discovery_lock(t,t.plan#>>'{binding,accountHash}') IS NOT NULL
     OR billing.book_open(team) IS NOT TRUE THEN RETURN 'channel'; END IF;
 ELSIF t.kind='supplier_metrics' AND t.plan->>'channel'='connect' THEN
   IF t.maximum_cents>billing.connect_left(team,now_ms) OR NOT EXISTS(
     SELECT FROM billing.connect_local l WHERE l.grant_id=(t.plan#>>'{binding,grantId}')::uuid
       AND l.status->>'stopped' IS NULL AND (l.status->>'availableCents')::bigint>=t.maximum_cents
   ) THEN RETURN 'limit'; END IF;
 ELSIF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel'; END IF;
 IF data.discovery_wallet(t.plan) THEN PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE; END IF;
 BEGIN
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,t.customer_id,who) k ON k.id=x.id
     WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,now_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (now_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN t.maximum_cents ELSE 1 END;
     IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
       ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
       WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.discovery_hold(task_id,budget,"window",amount) VALUES(t.id,b.id,bucket,amount);
   END LOOP;
   IF data.discovery_wallet(t.plan) THEN
     IF billing.purchase_reserve(team,'discovery',t.id,who,t.maximum_cents,price_version,now_ms)<>'ok'
       THEN RAISE SQLSTATE 'CF001'; END IF;
   ELSIF t.kind='supplier_metrics' AND t.plan->>'channel'='connect' THEN
     IF billing.connect_order_open(t.id,team,'discovery','keywordMetrics',t.maximum_cents,now_ms)<>'ok'
       THEN RAISE SQLSTATE 'CF001'; END IF;
   ELSIF t.plan->>'meter' IN ('dataforseo','seranking') THEN
     decision:=app.reserve_provider_usage(t.plan->>'meter',t.id,t.maximum_cents);
     IF decision<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 END;
 UPDATE data.discovery_task SET state='queued',idempotency=idem,request_hash=hash,accepted_at=now_ms,actor=who
 WHERE id=t.id;
 RETURN 'ok';
END
$$;

CREATE OR REPLACE FUNCTION data.supplier_send(task uuid,held_lease uuid,at_step integer,units integer,balance bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease); rate numeric; spent numeric; decision text;
BEGIN
 IF t.id IS NULL THEN RETURN 'lost'; END IF;
 IF EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND (s.step=at_step OR s.state='sent')) THEN RETURN 'sent'; END IF;
 IF data.discovery_wallet(t.plan) THEN
   PERFORM FROM billing.ranking_probe WHERE channel='cloud' FOR SHARE;
   IF data.discovery_lock(t,t.plan#>>'{binding,accountHash}') IS NOT NULL THEN RETURN 'revoked'; END IF;
 ELSIF t.plan->>'channel'='connect' THEN
   PERFORM FROM billing.connect_grant WHERE id=(t.plan#>>'{binding,grantId}')::uuid FOR SHARE;
 ELSE
   PERFORM FROM app.provider_setting WHERE kind='seranking' FOR SHARE;
 END IF;
 rate:=(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000;
 SELECT coalesce(sum(s.maximum_eur),0) INTO spent FROM data.discovery_send s WHERE s.task_id=task;
 IF (data.supplier_funded(t) AND data.supplier_ready(t) AND units>0 AND (t.plan->>'channel'<>'selfhost' OR balance>=units)
   AND spent+units*rate<=(t.plan->>'maximumUnits')::integer*rate) IS NOT TRUE THEN RETURN 'revoked'; END IF;
 decision:=data.discovery_record_intent(task,held_lease,at_step,0,units*rate);
 IF decision='ok' AND t.plan->>'channel'='selfhost' THEN
   UPDATE data.discovery_task SET progress=progress||jsonb_build_object('balance',jsonb_build_object('step',at_step,'before',balance)) WHERE id=task;
 END IF;
 RETURN decision;
END $$;

CREATE OR REPLACE FUNCTION data.close_discovery(task uuid, outcome text, found_count integer, problem text, extra jsonb, now_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 first_open bigint; charged integer; held integer; final text;
BEGIN
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
   count(*) FILTER (WHERE state='sent'),count(*),min(sent_at) FILTER (WHERE state='sent')
 INTO confirmed,unknown,open_sends,total_sends,first_open FROM data.discovery_send WHERE task_id=task;
 IF t.kind='collect' THEN charged:=NULL; held:=0;
 ELSE
   charged:=least(t.maximum_cents,data.discovery_cents(t.plan,confirmed))::integer;
   held:=least(t.maximum_cents-charged,data.discovery_cents(t.plan,unknown))::integer;
 END IF;
 final:=CASE WHEN open_sends>0 THEN 'unresolved' ELSE outcome END;
 UPDATE data.discovery_task SET state=final,charged_cents=charged,held_cents=held,
   held_until=CASE WHEN held>0 THEN first_open+86400000 END,
   found=least(5000,greatest(0,found_count)),
   issue=CASE WHEN open_sends>0 THEN 'busy' WHEN problem='provider' THEN 'busy' ELSE problem END,
   progress=progress||coalesce(extra,'{}'::jsonb)||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
   finished_at=now_ms,lease=NULL,lease_until=NULL
 WHERE id=task;
 IF t.kind<>'collect' THEN
   IF t.plan->>'meter' IN ('dataforseo','seranking') AND (t.kind<>'supplier_metrics' OR t.plan->>'channel' IS DISTINCT FROM 'connect') AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+held); END IF;
   PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,held>0);
 END IF;
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN jsonb_build_object('state',final,'chargedCents',charged,'heldCents',held);
END
$$;

CREATE OR REPLACE FUNCTION data.cancel_discovery(w uuid, task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 now_ms bigint; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 charged integer; exposure integer:=0;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF t.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- Waits for a worker transaction that holds the lease (data.hold_discovery_lease).
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.state IN ('quoted','expired') THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF t.state IN ('queued','running') THEN
   now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
     count(*) FILTER (WHERE state='sent'),count(*)
   INTO confirmed,unknown,open_sends,total_sends FROM data.discovery_send WHERE task_id=task;
   IF t.kind='collect' THEN charged:=NULL;
   ELSE
     charged:=least(t.maximum_cents,data.discovery_cents(t.plan,confirmed))::integer;
     exposure:=least(t.maximum_cents-charged,data.discovery_cents(t.plan,unknown))::integer;
   END IF;
   UPDATE data.discovery_task SET state='cancelled',charged_cents=charged,held_cents=0,held_until=NULL,issue=NULL,
     progress=progress||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
     finished_at=now_ms,lease=NULL,lease_until=NULL,cancelled_at=now_ms,cancelled_by=who
   WHERE id=task RETURNING * INTO STRICT t;
   IF t.kind<>'collect' THEN
     IF t.plan->>'meter' IN ('dataforseo','seranking') AND (t.kind<>'supplier_metrics' OR t.plan->>'channel' IS DISTINCT FROM 'connect') AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+exposure); END IF;
     PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,false);
   END IF;
   UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=w AND id=t.run_id;
 END IF;
 RETURN app.cancellation('discovery',t.id,t.state,t.cancelled_at IS NOT NULL,t.charged_cents,
   CASE WHEN t.kind='collect' THEN 0 ELSE t.maximum_cents-coalesce(t.charged_cents,0)-t.held_cents END,t.held_cents);
END
$$;

CREATE OR REPLACE FUNCTION billing.valid_provider_receipt(proof jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN proof->>'provider'='seranking' THEN coalesce(
   proof-ARRAY['provider','hash','credits','eurPer1000Units']='{}'::jsonb
   AND jsonb_typeof(proof->'eurPer1000Units')='string' AND proof->>'eurPer1000Units'~'^[0-9]{1,2}([.][0-9]{1,7})?$'
   AND (proof->>'eurPer1000Units')::numeric>0 AND jsonb_typeof(proof->'hash')='string' AND proof->>'hash'~'^[0-9a-f]{64}$'
   AND jsonb_typeof(proof->'credits')='number' AND proof->>'credits'~'^[1-9][0-9]{0,6}$',false)
 ELSE jsonb_typeof(proof)='object' AND proof ?& ARRAY['provider','hash','usd']
   AND proof-ARRAY['provider','hash','usd']='{}'::jsonb
   AND jsonb_typeof(proof->'provider')='string'
   AND proof->>'provider' IN ('dataforseo','openrouter','anthropic','openai','gemini','perplexity')
   AND (proof->'hash'='null' OR (jsonb_typeof(proof->'hash')='string' AND proof->>'hash'~'^[0-9a-f]{64}$'))
   AND (proof->'usd'='null' OR (jsonb_typeof(proof->'usd')='string'
     AND proof->>'usd'~'^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$')) END
$$;

CREATE OR REPLACE FUNCTION data.supplier_settle(task uuid,held_lease uuid,at_step integer,units integer,evidence jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease);
BEGIN
 IF t.id IS NULL OR units IS NULL OR units<0 THEN RETURN false; END IF;
 IF t.plan->>'channel'<>'selfhost' AND units>0 AND (evidence->>'proof'~'^[0-9a-f]{64}$') IS NOT TRUE THEN RETURN false; END IF;
 UPDATE data.discovery_send SET state='answered',answered_at=billing.now_ms(),
   receipt=CASE WHEN t.plan->>'channel'<>'selfhost' AND units>0 THEN jsonb_build_object(
     'provider','seranking','credits',units,'hash',evidence->>'proof','eurPer1000Units',t.plan#>>'{binding,eurPer1000Units}') ELSE receipt END,
   cost_eur=least(maximum_eur,units*(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000)
 WHERE task_id=task AND step=at_step AND part=0 AND state='sent'
   AND (t.plan->>'channel'='selfhost' OR units*(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000<=maximum_eur);
 IF NOT FOUND THEN RETURN false; END IF;
 IF t.plan->>'channel'<>'selfhost' THEN RETURN true; END IF;
 UPDATE data.discovery_task SET progress=progress||jsonb_build_object('balance',coalesce(progress->'balance','{}')||evidence) WHERE id=task;
 RETURN true;
END $$;

CREATE OR REPLACE VIEW billing.discovery_invoices WITH (security_invoker=true) AS
 SELECT d.id,d.organization_id,d.workspace_id,d.kind,d.accepted_at,d.finished_at,d.maximum_cents,
   d.charged_cents,d.held_cents,d.held_until,parts.open,
   d.finished_at IS NULL OR parts.open>0 OR (d.state='unresolved' AND NOT parts.supplement) AS pending,
   CASE WHEN d.charged_cents IS NOT NULL AND parts.open=0 THEN ceil(parts.total*100)::integer END AS operator_cents,
   d.charged_cents IS NULL OR (d.charged_cents=least(d.maximum_cents,ceil(parts.confirmed*(100+CASE WHEN app.service_mode()='cloud' AND d.kind<>'fanout'
       THEN billing.channel_markup('cloud') ELSE 0 END)))
     AND d.confirmed=parts.confirmed
     AND (d.kind='fanout' OR app.service_mode()='cloud' OR (u.id IS NOT NULL AND (u.cost_cents=ceil(100*parts.total) OR parts.open>0)))) IS TRUE AS valid,
   parts.lines
 FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
 LEFT JOIN app.provider_usage u ON u.id=d.id
 CROSS JOIN LATERAL (
   SELECT count(*) FILTER (WHERE s.sender_hash IS NOT NULL OR (s.cost_eur>0 AND
       (s.receipt->>'hash' IS NULL OR s.receipt->>'provider'<>s.provider OR CASE WHEN s.provider='seranking' THEN
          s.cost_eur IS DISTINCT FROM (s.receipt->>'credits')::numeric*(s.receipt->>'eurPer1000Units')::numeric/1000
          ELSE s.receipt->>'usd' IS NULL END)))::int AS open,
     bool_or(s.operator_only) AS supplement,coalesce(sum(s.cost_eur),0) AS total,
     coalesce(sum(s.cost_eur) FILTER (WHERE NOT s.operator_only),0) AS confirmed,
     jsonb_agg(jsonb_build_object('provider',s.provider,'eur',s.cost_eur::text,'rate',s.rate,
       'hash',CASE WHEN s.receipt->>'provider'=s.provider THEN s.receipt->>'hash' END,
       'usd',CASE WHEN s.sender_hash IS NULL AND s.receipt->>'provider'=s.provider AND s.receipt->>'hash' IS NOT NULL
         THEN s.receipt->>'usd' END) || CASE WHEN s.receipt->>'provider'='seranking' THEN
           jsonb_build_object('credits',s.receipt->'credits') ELSE '{}'::jsonb END ORDER BY s.step,s.part) AS lines
   FROM billing.discovery_proofs s WHERE s.task_id=d.id HAVING count(*)>0
 ) parts;

-- The Connect ledger stays in EUR. Credits are never posted as USD.
ALTER TABLE billing.connect_sale DROP CONSTRAINT connect_sale_supplier_check;
ALTER TABLE billing.connect_sale ADD CONSTRAINT connect_sale_supplier_check
 CHECK (supplier IN ('dataforseo','seranking','openrouter'));
ALTER TABLE billing.connect_part
 ADD COLUMN maximum_credits integer CHECK (maximum_credits BETWEEN 1 AND 5000000),
 ADD COLUMN used_credits integer,
 DROP CONSTRAINT connect_part_maximum_usd_check,
 ADD CONSTRAINT connect_part_maximum_usd_check CHECK (
   (maximum_credits IS NULL AND maximum_usd>0 AND used_credits IS NULL) OR
   (maximum_credits IS NOT NULL AND maximum_usd=0 AND coalesce(cost_usd,0)=0
     AND (used_credits IS NOT NULL)=(state IN ('answered','failed')) AND (used_credits IS NULL OR used_credits BETWEEN 0 AND maximum_credits)));

CREATE FUNCTION billing.ranking_sale_live(s billing.connect_sale) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF s.supplier<>'seranking' THEN RETURN true; END IF;
 PERFORM FROM billing.ranking_probe WHERE channel='connect' FOR SHARE;
 RETURN coalesce(s.product='keywordMetrics' AND s.offer->'ranking'=billing.ranking_price('connect',s.account_hash),false);
END $$;
REVOKE ALL ON FUNCTION billing.ranking_sale_live(billing.connect_sale) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.connect_sale_open(gid uuid,installation_id uuid,key text,op uuid,body_hash text,
 p_product text,p_supplier text,p_account text,p_offer jsonb,price integer,supply integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; at_ms bigint; reason text; cap billing.budget;
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL
    OR (price>0 AND supply BETWEEN 1 AND price AND CASE WHEN p_supplier='seranking' THEN
      p_product='keywordMetrics' AND (p_offer->>'maximumCredits')::integer BETWEEN 1 AND 5000000
      AND p_offer->>'supplier'=p_supplier AND p_offer->'priceVersion'=p_offer#>'{ranking,priceVersion}'
      AND price=ceil((p_offer->>'maximumCredits')::integer*(p_offer#>>'{ranking,eurPer1000Units}')::numeric*(100+billing.channel_markup('connect'))/1000)
      AND supply=ceil((p_offer->>'maximumCredits')::integer*(p_offer#>>'{ranking,eurPer1000Units}')::numeric/10)
    ELSE (p_offer->>'externalUsd')::numeric>0 AND NOT (p_offer?'ranking') END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid FOR UPDATE;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op;
 IF FOUND THEN
  IF s.fingerprint<>body_hash THEN RAISE unique_violation; END IF;
  RETURN jsonb_build_object('state','repeat','saleId',s.id,'sale',s.state);
 END IF;
 IF NOT billing.connect_link_live(g) THEN RETURN '{"state":"refused","reason":"link"}'; END IF;
 IF p_supplier='seranking' THEN
   PERFORM FROM billing.ranking_probe WHERE channel='connect' FOR SHARE;
   IF (p_offer->'ranking'=billing.ranking_price('connect',p_account)) IS NOT TRUE THEN RETURN '{"state":"refused","reason":"price"}'; END IF;
 END IF;
 reason:=billing.purchase_lock('connect',p_supplier,p_product,p_account);
 IF reason IS NOT NULL THEN RETURN jsonb_build_object('state','refused','reason',reason); END IF;
 PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 at_ms:=billing.now_ms();
 IF billing.connect_link_room(g,at_ms)<price THEN RETURN '{"state":"refused","reason":"limit"}'; END IF;
 IF NOT billing.connect_supply_open(at_ms,supply) THEN
  PERFORM billing.connect_supply_refused(at_ms);
  RETURN '{"state":"refused","reason":"supply"}';
 END IF;
 -- Any refusal from here on takes the sale and every counter back with it.
 BEGIN
  INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,touched_at,state,product,supplier,account_hash,offer)
  VALUES(gen_random_uuid(),gid,op,body_hash,price,supply,at_ms,at_ms,'sent',p_product,p_supplier,p_account,p_offer) RETURNING * INTO s;
  SELECT * INTO cap FROM billing.budget WHERE kind='organization' AND subject=g.organization_id::text
    AND unit='cents' AND period='daily' FOR UPDATE;
  IF cap.id IS NOT NULL AND NOT billing.hold_counter(cap,(at_ms/86400000)::text,price)
  THEN RAISE EXCEPTION 'limit' USING ERRCODE='CF402'; END IF;
  IF billing.purchase_reserve(g.organization_id,'connect',s.id,g.approver,price,g.price_version,at_ms) IS DISTINCT FROM 'ok'
  THEN
   -- With enough balance the month of the organization is used up. Adding funds would not help.
   RAISE EXCEPTION '%',CASE WHEN (billing.purchase_funds(g.organization_id,at_ms)->>'availableCents')::bigint>=price
     THEN 'limit' ELSE 'balance' END USING ERRCODE='CF402';
  END IF;
 EXCEPTION WHEN SQLSTATE 'CF402' THEN RETURN jsonb_build_object('state','refused','reason',SQLERRM);
 END;
 RETURN jsonb_build_object('state','open','saleId',s.id);
END $$;

CREATE OR REPLACE FUNCTION billing.connect_part_open(gid uuid,installation_id uuid,key text,op uuid,part integer,body_hash text,
 p_path text,own_tags text[],usd numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant; p billing.connect_part; at_ms bigint;
BEGIN
 s:=billing.connect_own_sale(gid,installation_id,key,op);
 IF s.id IS NULL THEN RETURN '{"state":"unknown"}'; END IF;
 SELECT * INTO p FROM billing.connect_part WHERE sale_id=s.id AND n=part;
 IF FOUND THEN
  IF p.request_hash<>body_hash THEN RAISE unique_violation; END IF;
  RETURN '{"state":"repeat"}';
 END IF;
 IF s.state<>'sent' THEN RETURN '{"state":"closed"}'; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid;
 IF NOT billing.ranking_sale_live(s) OR NOT billing.connect_link_live(g) OR billing.purchase_lock('connect',s.supplier,s.product,s.account_hash) IS NOT NULL
 THEN RETURN '{"state":"refused"}'; END IF;
 IF s.supplier='seranking' THEN
  IF (p_path='keywords/export' AND cardinality(own_tags)=0 AND usd=trunc(usd) AND usd>0
     AND usd+(SELECT coalesce(sum(x.maximum_credits),0) FROM billing.connect_part x WHERE x.sale_id=s.id)
       <=(s.offer->>'maximumCredits')::integer) IS NOT TRUE THEN RETURN '{"state":"budget"}'; END IF;
 ELSIF (usd>0 AND usd+(SELECT coalesce(sum(coalesce(x.cost_usd,x.maximum_usd)),0) FROM billing.connect_part x WHERE x.sale_id=s.id)
    <=(s.offer->>'externalUsd')::numeric) IS NOT TRUE THEN RETURN '{"state":"budget"}'; END IF;
 at_ms:=billing.now_ms();
 INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,maximum_credits,state,sent_at,review_at)
  VALUES(s.id,part,body_hash,p_path,own_tags,CASE WHEN s.supplier='seranking' THEN 0 ELSE usd END,
    CASE WHEN s.supplier='seranking' THEN usd::integer END,'sent',at_ms,at_ms+240000);
 UPDATE billing.connect_sale SET touched_at=at_ms WHERE id=s.id;
 RETURN jsonb_build_object('state','send','saleId',s.id);
END $$;

CREATE OR REPLACE FUNCTION billing.connect_sale_ready(sale uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE id=sale AND state='sent' AND product IS NOT NULL;
 SELECT * INTO g FROM billing.connect_grant WHERE id=s.grant_id;
 RETURN g.id IS NOT NULL AND billing.ranking_sale_live(s) AND billing.connect_link_live(g)
   AND billing.purchase_lock('connect',s.supplier,s.product,s.account_hash) IS NULL;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_part_close(sale uuid,part integer,outcome text,cost numeric,supplier_receipts jsonb,data text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR (outcome IN ('answered','failed','lost') AND (outcome='answered')=(data IS NOT NULL)) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF outcome='answered' AND EXISTS(SELECT FROM billing.connect_sale WHERE id=sale AND supplier='seranking')
   AND (cost>0 AND cost=trunc(cost) AND jsonb_array_length(supplier_receipts)=1
     AND supplier_receipts#>>'{0,id}'=encode(sha256(convert_to(data,'UTF8')),'hex')
     AND (supplier_receipts#>>'{0,credits}')::numeric=cost) IS NOT TRUE THEN RAISE check_violation; END IF;
 UPDATE billing.connect_part SET state=outcome,
   used_credits=CASE WHEN maximum_credits IS NOT NULL THEN cost::integer END,
   cost_usd=CASE WHEN maximum_credits IS NOT NULL AND cost IS NOT NULL THEN 0 ELSE cost END,receipts=supplier_receipts,answer=data,closed_at=at_ms,review_at=NULL
  WHERE sale_id=sale AND n=part AND state='sent';
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE billing.connect_sale SET touched_at=at_ms WHERE id=sale;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_sale_view(s billing.connect_sale) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('saleId',s.id,'operation',s.operation_id,'state',s.state,'product',s.product,'offer',s.offer,'maximumCents',s.maximum,
   'chargedCents',s.charged,'receipt',s.receipt,'parts',(SELECT coalesce(jsonb_agg(jsonb_build_object('n',p.n,'state',p.state,
     'served',p.served_at IS NOT NULL,'costUsd',trim_scale(p.cost_usd)::text,'maximumUsd',trim_scale(p.maximum_usd)::text)
     ||CASE WHEN p.maximum_credits IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
       'maximumCredits',p.maximum_credits,'usedCredits',p.used_credits) END ORDER BY p.n),'[]')
     FROM billing.connect_part p WHERE p.sale_id=s.id)) WHERE s.id IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION billing.connect_sale_close(sale uuid,outcome text,charge integer,cost integer,charged_usd numeric,expired boolean,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; payer uuid; at_ms bigint; due numeric; parts bigint; pending bigint;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() OR (outcome IN ('completed','failed','unresolved') AND proof IS NOT NULL
    AND expired IS NOT NULL AND (outcome='completed' OR charge=0) AND (outcome='unresolved')=(cost IS NULL)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT g.organization_id INTO payer FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
  WHERE x.id=sale AND x.product IS NOT NULL;
 IF payer IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=payer FOR UPDATE;
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF s.state<>'sent' THEN
  IF s.state='unresolved' AND cost IS NOT NULL THEN
   IF s.supplier_cents IS NULL THEN UPDATE billing.connect_sale SET supplier_cents=cost WHERE id=sale;
   ELSIF s.supplier_cents<>cost THEN RAISE unique_violation; END IF;
  ELSIF (s.state,s.charged,s.supplier_cents) IS DISTINCT FROM (outcome,charge,cost) THEN RAISE unique_violation; END IF;
  RETURN false;
 END IF;
 at_ms:=greatest(billing.now_ms(),s.sent_at);
 SELECT count(*),count(*) FILTER(WHERE p.state='sent'),coalesce(sum(p.cost_usd) FILTER(WHERE p.state='answered' AND (NOT expired OR p.served_at IS NOT NULL)),0)
  INTO parts,pending,due FROM billing.connect_part p WHERE p.sale_id=sale;
 IF pending>0 OR due IS DISTINCT FROM charged_usd OR (expired AND s.touched_at>at_ms-CASE WHEN parts=0 THEN 3600000 ELSE 604800000 END) THEN RETURN NULL; END IF;
 IF s.supplier='seranking' THEN
   -- An answer nobody collected is free, also when the installation gave up early.
   SELECT coalesce(sum(p.used_credits) FILTER(WHERE p.state='answered' AND p.served_at IS NOT NULL),0)
    INTO due FROM billing.connect_part p WHERE p.sale_id=sale;
   IF (proof->>'credits')::numeric IS DISTINCT FROM due OR charge IS DISTINCT FROM
      least(s.maximum,ceil(due*(s.offer#>>'{ranking,eurPer1000Units}')::numeric*(100+billing.channel_markup('connect'))/1000))
     THEN RETURN NULL; END IF;
 END IF;
 IF NOT billing.purchase_settle(payer,'connect',sale,charge,at_ms) THEN RAISE serialization_failure; END IF;
 UPDATE billing.counter c SET reserved=c.reserved-s.maximum,consumed=c.consumed+charge FROM billing.budget b
  WHERE c.budget=b.id AND b.kind='organization' AND b.subject=payer::text AND b.unit='cents' AND b.period='daily'
    AND c."window"=(s.sent_at/86400000)::text;
 IF s.monthly_budget IS NOT NULL THEN
  PERFORM billing.roll_period(s.monthly_budget,at_ms);
  UPDATE billing.counter SET reserved=reserved-s.maximum,consumed=consumed+charge WHERE budget=s.monthly_budget AND "window"='monthly';
 END IF;
 UPDATE billing.connect_sale SET state=outcome,charged=charge,settled_at=at_ms,supplier_cents=cost,receipt=proof WHERE id=sale;
 UPDATE billing.connect_part SET answer=NULL WHERE sale_id=sale AND answer IS NOT NULL;
 RETURN true;
END $$;

-- The limits of the own DataForSEO access leave out what the balance at Crawl Foundry pays.
-- Purchases from the second supplier never counted there, so nothing is taken off for them.
CREATE OR REPLACE FUNCTION billing.spent_before_local_volume(from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.spent_before_connect(from_ms)-coalesce((SELECT sum(coalesce(o.charged,o.maximum)+CASE WHEN o.source='keyword'
    THEN billing.recheck_withheld(o.id,coalesce(o.charged,o.maximum)) ELSE 0 END) FROM billing.connect_order o
  WHERE o.source<>'visibility' AND (o.accepted_at>=from_ms OR o.state IN ('open','unresolved'))
    AND (o.source<>'discovery' OR EXISTS(SELECT FROM app.provider_usage u WHERE u.id=o.id AND u.kind='dataforseo'))),0))::bigint
$$;

-- The rights cover the data of the first supplier. An agreement with the second one must not
-- change them. Its own uses are checked with every price (billing.ranking_price).
CREATE OR REPLACE FUNCTION billing.connect_link_status(gid uuid,installation_id uuid,key text,offers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid;
 RETURN jsonb_build_object('at',at_ms,'slug',(SELECT o.slug FROM app.organization o WHERE o.id=g.organization_id),
  'availableCents',(billing.purchase_funds(g.organization_id,at_ms)->>'availableCents')::bigint,
  'stopped',billing.connect_stop(g.organization_id,at_ms),
  'monthlyLimit',g.monthly_limit,'dailyLimit',g.daily_limit,
  'monthCents',(SELECT coalesce(sum(coalesce(s.charged,s.maximum)),0) FROM billing.connect_sale s WHERE s.grant_id=gid AND s.sent_at>=billing.month_start(at_ms)),
  'supplyCents',billing.connect_supply_left(at_ms),
  'products',(SELECT coalesce(jsonb_agg(jsonb_build_object('product',o->>'product','supplier',o->>'supplier','blocked',
     billing.purchase_block('connect',o->>'supplier',o->>'product',o->>'accountHash') IS NOT NULL) ORDER BY i),'[]') FROM jsonb_array_elements(offers) WITH ORDINALITY x(o,i)),
  -- Each contract is one version. A better right also covers earlier purchases,
  -- a weaker one only those made from its date on.
  'rights',(SELECT coalesce(jsonb_agg(jsonb_build_object('link',gid,'product',r.product,'version',r.version,'effectiveFrom',
      CASE WHEN (r.keep OR NOT coalesce(r.old_keep,false)) AND (r.export OR NOT coalesce(r.old_export,false)) THEN 0 ELSE r.created_at END,
      'keep',r.keep,'export',r.export) ORDER BY r.product,r.version),'[]')
    FROM (SELECT v.*,row_number() OVER w AS version,lag(v.keep) OVER w AS old_keep,lag(v.export) OVER w AS old_export FROM (
       SELECT p.product,a.id,a.created_at,'app'=ANY(a.uses) AS keep,'export'=ANY(a.uses) AS export
       FROM billing.supplier_agreement a CROSS JOIN LATERAL unnest(a.products) p(product) WHERE a.channel='connect' AND a.supplier<>'seranking') v
      WINDOW w AS (PARTITION BY v.product ORDER BY v.created_at,v.id)) r));
END $$;
