-- A second supplier of SEO data beside the first one (docs/adr/0022-data-suppliers.md). Its purchases
-- are tasks of the research engine with the meter seranking. The account behind them names no order and
-- no cost, so its free balance before and after a request is the receipt: one request at a time, a
-- lost answer is never asked again. Values keep their supplier and their date and never mix.

-- Allowed values. Selling through Cloud or Connect stays closed until an agreement is recorded.
ALTER TABLE app.provider_setting DROP CONSTRAINT provider_setting_bound;
ALTER TABLE app.provider_setting ADD CONSTRAINT provider_setting_bound CHECK (kind IN ('dataforseo','seranking','autocomplete',
   'openai','gemini','anthropic','perplexity','openrouter','crux','bing') AND jsonb_typeof(settings)='object'
  AND length(settings::text)<=8192 AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
  AND version>0 AND (price_version IS NULL OR price_version>0)
  AND (kind IN ('dataforseo','seranking'))=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
  AND ((kind='autocomplete' AND settings->>'mode'='direct') OR sealed IS NOT NULL)
  AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid')) AND (tested_at IS NULL)=(test_outcome IS NULL));
ALTER TABLE app.provider_usage DROP CONSTRAINT provider_usage_bound;
ALTER TABLE app.provider_usage ADD CONSTRAINT provider_usage_bound CHECK (kind IN ('dataforseo','seranking','openai','gemini',
   'anthropic','perplexity','openrouter','connect') AND maximum_cents BETWEEN 0 AND 100000000
  AND (cost_cents IS NULL OR cost_cents BETWEEN 0 AND 100000000) AND (cost_cents IS NULL)=(settled_at IS NULL));
ALTER TABLE billing.supplier_agreement DROP CONSTRAINT supplier_agreement_supplier_check;
ALTER TABLE billing.supplier_agreement ADD CONSTRAINT supplier_agreement_supplier_check CHECK (supplier IN ('dataforseo','seranking','openrouter'));
ALTER TABLE billing.purchase_channel DROP CONSTRAINT purchase_channel_supplier_check;
ALTER TABLE billing.purchase_channel ADD CONSTRAINT purchase_channel_supplier_check CHECK (supplier IN ('dataforseo','seranking','openrouter'));
ALTER TABLE billing.discovery_archive_line DROP CONSTRAINT discovery_archive_line_provider_check;
ALTER TABLE billing.discovery_archive_line ADD CONSTRAINT discovery_archive_line_provider_check CHECK (provider IN ('dataforseo','seranking',
  'openrouter','anthropic','openai','gemini','perplexity'));
-- An own account only exists where the installation belongs to its operator.
CREATE TRIGGER second_account_only BEFORE INSERT OR UPDATE ON app.provider_setting
 FOR EACH ROW WHEN (NEW.kind='seranking') EXECUTE FUNCTION app.guard_direct_account();

CREATE OR REPLACE FUNCTION app.store_provider_setting(k text, expected integer, s jsonb, secret text, secret_hint text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 pv int; until bigint; tariff text[]:=ARRAY['login','eurPerUsd','keywords','domainRows','linkRows','aiSearch','eurPer1000Units'];
BEGIN
 IF k='dataforseo' THEN PERFORM billing.lock_consent(); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.'||k));
 SELECT * INTO p FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF coalesce(p.version,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF k='autocomplete' AND s->>'mode'='direct' THEN
   secret:=NULL; secret_hint:=NULL;
 ELSIF secret IS NULL THEN
   IF p.sealed IS NULL OR p.settings->>'login' IS DISTINCT FROM s->>'login'
     OR p.settings->>'mode' IS DISTINCT FROM s->>'mode' OR p.settings->>'address' IS DISTINCT FROM s->>'address' OR p.settings->>'clientId' IS DISTINCT FROM s->>'clientId'
   THEN RETURN 'secret_required'; END IF;
   secret:=p.sealed; secret_hint:=p.hint;
 END IF;
 IF k IN ('dataforseo','seranking') THEN
   IF p.kind IS NULL OR EXISTS(SELECT FROM unnest(tariff) f WHERE p.settings->f IS DISTINCT FROM s->f)
     OR p.valid_until<=at_ms THEN
     pv:=coalesce(p.price_version,0)+1; until:=at_ms+31536000000;
   ELSE
     pv:=p.price_version; until:=p.valid_until;
   END IF;
 END IF;
 INSERT INTO app.provider_setting(kind,settings,sealed,hint,version,price_version,valid_until,updated_at)
 VALUES(k,s,secret,secret_hint,expected+1,pv,until,at_ms)
 ON CONFLICT (kind) DO UPDATE SET settings=excluded.settings,sealed=excluded.sealed,hint=excluded.hint,
   version=excluded.version,price_version=excluded.price_version,valid_until=excluded.valid_until,
   updated_at=excluded.updated_at,tested_at=NULL,test_outcome=NULL;
 INSERT INTO app.system_event(at,event) VALUES(at_ms,'provider_saved');
 RETURN 'ok';
END
$$;
CREATE OR REPLACE FUNCTION app.reserve_provider_usage(k text, ref uuid, maximum integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); prior text;
BEGIN
 IF (session_user NOT IN ('cf_app','cf_worker') AND NOT (session_user='cf_agent' AND k IS NOT DISTINCT FROM 'openrouter')) OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF k NOT IN ('dataforseo','seranking','openai','gemini','anthropic','perplexity','openrouter') OR maximum IS NULL
   OR maximum NOT BETWEEN 0 AND 100000000 THEN RETURN 'conflict'; END IF;
 IF k='dataforseo' THEN PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo')); END IF;
 SELECT settings INTO s FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF s IS NULL THEN RETURN 'not_configured'; END IF;
 SELECT u.kind INTO prior FROM app.provider_usage u WHERE u.id=ref;
 IF FOUND THEN RETURN CASE WHEN prior=k THEN 'ok' ELSE 'conflict' END; END IF;
 IF app.provider_spent(k,app.month_start(at_ms))+maximum>(s->>'monthlyLimitCents')::bigint
   OR (k IN ('dataforseo','seranking') AND app.provider_spent(k,at_ms/86400000*86400000)+maximum>(s->>'dailyLimitCents')::bigint)
 THEN RETURN 'limit'; END IF;
 IF k='dataforseo' AND app.connect_active() AND maximum>coalesce(billing.connect_left(
   (SELECT t.organization_id FROM data.discovery_task t WHERE t.id=ref),at_ms),0) THEN RETURN 'limit'; END IF;
 INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES(ref,k,maximum,at_ms);
 RETURN 'ok';
END
$$;

-- Who delivers first, for each kind of data. Without a row of the website the one of the installation
-- counts (workspace_id null), without both the supplier that is connected.
CREATE TABLE app.data_source(
 workspace_id uuid REFERENCES app.workspace(id) ON DELETE CASCADE,
 kind text NOT NULL,
 supplier text NOT NULL,
 changed_at bigint NOT NULL,
 changed_by text NOT NULL,
 CONSTRAINT data_source_once UNIQUE NULLS NOT DISTINCT(workspace_id,kind),
 CONSTRAINT data_source_bound CHECK (kind IN ('keywordMetrics','keywordDiscovery','domainSnapshot','marketLinks')
   AND supplier IN ('dataforseo','seranking') AND changed_at>0 AND length(changed_by) BETWEEN 1 AND 200)
);
-- One answer of a supplier for one keyword. Without a value the supplier has no data for it.
CREATE TABLE data.supplier_metric(
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 supplier text NOT NULL,
 observed_at bigint NOT NULL,
 value jsonb,
 task_id uuid REFERENCES data.discovery_task(id) ON DELETE SET NULL,
 account_hash text NOT NULL,
 CONSTRAINT supplier_metric_pk PRIMARY KEY(workspace_id,keyword_id,supplier,observed_at),
 CONSTRAINT supplier_metric_keyword FOREIGN KEY(workspace_id,keyword_id) REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT supplier_metric_bound CHECK (supplier='seranking' AND observed_at>0 AND account_hash~'^[0-9a-f]{64}$'
   AND (value IS NULL OR (jsonb_typeof(value)='object' AND octet_length(value::text)<=8192)))
);
CREATE INDEX supplier_metric_task ON data.supplier_metric(task_id) WHERE task_id IS NOT NULL;
ALTER TABLE app.data_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_source FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.data_source TO cf_migrate USING (true) WITH CHECK (true);
ALTER TABLE data.supplier_metric ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.supplier_metric FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.supplier_metric TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,''
FROM (VALUES (1,'data.supplier_metric'),(2,'app.data_source')) v(n,relation);

-- Whether values of this account may leave through the present way. In the app they always may,
-- programs need an agreement that names them.
CREATE FUNCTION billing.supplier_released(p_supplier text,p_account text,p_product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND (app.channel()='app' OR (app.channel() IN ('api','mcp')
   AND billing.agreement_covers('selfhost',p_supplier,p_account,p_product,app.channel()))),false) $$;
REVOKE ALL ON FUNCTION billing.supplier_released(text,text,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.supplier_released(text,text,text) TO cf_app;
CREATE POLICY supplier_metric_read ON data.supplier_metric FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false))
   AND ((SELECT app.channel())='app' OR billing.supplier_released(supplier,account_hash,'keywordMetrics')));
GRANT SELECT ON data.supplier_metric TO cf_app;

-- The account a purchase is bound to. Null while none may be used.
CREATE FUNCTION app.supplier_binding(k text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('grantId',p.grant_id,'version',p.version,'priceVersion',p.price_version,'validUntil',p.valid_until,
   'eurPer1000Units',p.settings->>'eurPer1000Units','accountHash',
   encode(sha256(convert_to('["'||k||'/installation/v1","'||p.grant_id::text||'"]','UTF8')),'hex'))
 FROM app.provider_setting p WHERE p.kind=k AND k='seranking' AND app.service_mode()='selfhost' AND app.supply_source('data')='own_key' $$;
CREATE FUNCTION app.leading_supplier(w uuid,data_kind text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN w IS NOT NULL AND app.permits(w,false) IS NOT TRUE THEN NULL WHEN app.supplier_binding('seranking') IS NULL THEN 'dataforseo' ELSE coalesce(
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id=w AND d.kind=data_kind),
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id IS NULL AND d.kind=data_kind),
   CASE WHEN EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo') THEN 'dataforseo' ELSE 'seranking' END) END $$;
REVOKE ALL ON FUNCTION app.leading_supplier(uuid,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.leading_supplier(uuid,text) TO cf_app;
-- Whoever was connected first stays first. A removed one no longer leads.
CREATE FUNCTION app.keep_first_supplier() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF current_setting('cf.supply_change',true) IS NOT DISTINCT FROM 'on' THEN RETURN NULL; END IF;
 IF TG_OP='DELETE' THEN DELETE FROM app.data_source WHERE supplier=OLD.kind; RETURN NULL; END IF;
 INSERT INTO app.data_source(workspace_id,kind,supplier,changed_at,changed_by)
 SELECT NULL,k,p.kind,billing.now_ms(),coalesce(app.mail_operator(),'installation')
 FROM app.provider_setting p CROSS JOIN unnest(ARRAY['keywordMetrics','keywordDiscovery','domainSnapshot','marketLinks']) k
 WHERE p.kind IN ('dataforseo','seranking') AND p.kind<>NEW.kind ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER keep_first_supplier AFTER INSERT ON app.provider_setting
 FOR EACH ROW WHEN (NEW.kind IN ('dataforseo','seranking')) EXECUTE FUNCTION app.keep_first_supplier();
CREATE TRIGGER drop_first_supplier AFTER DELETE ON app.provider_setting
 FOR EACH ROW WHEN (OLD.kind IN ('dataforseo','seranking')) EXECUTE FUNCTION app.keep_first_supplier();

-- What counts for the installation (w null, only its operator) or for one website.
CREATE FUNCTION app.data_sources(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR (CASE WHEN w IS NULL THEN app.mail_operator() IS NOT NULL ELSE app.permits(w,false) END) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('second',app.supplier_binding('seranking') IS NOT NULL,'kinds',(SELECT jsonb_agg(jsonb_build_object(
   'kind',k.kind,'leading',app.leading_supplier(w,k.kind),
   'own',(SELECT d.supplier FROM app.data_source d WHERE d.workspace_id=w AND d.kind=k.kind)) ORDER BY k.place)
   FROM unnest(ARRAY['keywordMetrics','keywordDiscovery','domainSnapshot','marketLinks']) WITH ORDINALITY k(kind,place)));
END $$;
REVOKE ALL ON FUNCTION app.data_sources(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.data_sources(uuid) TO cf_app;
-- chosen null: the website follows the installation again.
CREATE FUNCTION app.set_data_source(w uuid,data_kind text,chosen text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 IF w IS NULL THEN who:=app.operator_actor();
 ELSIF session_user='cf_app' AND app.permits(w,true) AND app.preferences(w)->>'canManage'='true' THEN who:=app.config('actor'); END IF;
 IF who IS NULL OR (w IS NULL AND chosen IS NULL) THEN RAISE insufficient_privilege; END IF;
 IF chosen='seranking' AND app.supplier_binding(chosen) IS NULL THEN RETURN 'not_configured'; END IF;
 IF chosen IS NULL THEN DELETE FROM app.data_source WHERE workspace_id=w AND kind=data_kind;
 ELSE INSERT INTO app.data_source(workspace_id,kind,supplier,changed_at,changed_by) VALUES(w,data_kind,chosen,billing.now_ms(),who)
   ON CONFLICT ON CONSTRAINT data_source_once DO UPDATE SET supplier=excluded.supplier,changed_at=excluded.changed_at,changed_by=excluded.changed_by;
 END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION app.set_data_source(uuid,text,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.set_data_source(uuid,text,text) TO cf_app;
-- The account for a price, for people and programs that may buy.
CREATE FUNCTION data.supplier_offer(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('binding',app.supplier_binding('seranking'),'epoch',app.config('epoch'))
 WHERE w=app.module_site('keywords',true) AND app.preferences(w)->>'canBuy'='true' AND app.supplier_binding('seranking') IS NOT NULL $$;
REVOKE ALL ON FUNCTION data.supplier_offer(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.supplier_offer(uuid) TO cf_app;

-- Purchases of the second supplier in the engine of research, one kind for each kind of data.
CREATE FUNCTION data.supplier_kind(kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(kind IN ('supplier_metrics','supplier_ideas','supplier_domain','supplier_links'),false) $$;
ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_run;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_run CHECK ((run_id IS NULL)=(kind IN ('serps','serp_history','target_check',
  'search_trends','business_profiles','business_reviews','supplier_metrics','supplier_ideas','supplier_domain','supplier_links')));
ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound CHECK ((kind IN ('collect', 'target_check', 'search_trends', 'business_profiles', 'business_reviews', 'serps', 'serp_history', 'metrics', 'related', 'competitor', 'fanout', 'supplier_metrics', 'supplier_ideas', 'supplier_domain', 'supplier_links') AND (state = ANY (ARRAY['quoted', 'queued', 'running', 'completed', 'partial', 'failed', 'unresolved', 'expired', 'cancelled'])) AND (jsonb_typeof(plan) = 'object') AND (octet_length(plan::text) <=
CASE kind
    WHEN 'target_check' THEN 1048576 WHEN 'supplier_metrics' THEN 1048576
    ELSE 262144
END) AND (jsonb_typeof(progress) = 'object') AND (octet_length(progress::text) <= 65536) AND ((maximum_cents >= 0) AND (maximum_cents <= 100000000)) AND ((charged_cents IS NULL) OR ((charged_cents >= 0) AND (charged_cents <= 100000000))) AND ((found >= 0) AND (found <= 5000)) AND ((attempts >= 0) AND (attempts <= 1000)) AND ((generation >= 0) AND (generation <= 1000)) AND ((kind = 'collect') = ((maximum_cents = 0) AND (expires_at IS NULL))) AND ((state <> 'quoted') OR ((kind <> 'collect') AND (accepted_at IS NULL) AND (idempotency IS NULL) AND (expires_at IS NOT NULL))) AND ((kind = 'collect') OR (state = ANY (ARRAY['quoted', 'expired'])) OR ((accepted_at IS NOT NULL) AND (idempotency IS NOT NULL))) AND ((lease IS NULL) = (lease_until IS NULL)) AND ((issue IS NULL) OR (issue = ANY (ARRAY['unavailable', 'busy', 'limit', 'not_exposed']))) AND ((request_hash IS NULL) OR (request_hash ~ '^[0-9a-f]{64}$')) AND ((held_cents >= 0) AND (held_cents <= 100000000)) AND ((held_cents = 0) OR ((state = 'unresolved') AND (held_until IS NOT NULL))) AND ((cancelled_at IS NULL) = (state <> 'cancelled')) AND ((cancelled_at IS NULL) = (cancelled_by IS NULL))));
CREATE OR REPLACE FUNCTION data.discovery_product(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind IN ('serps','serp_history') THEN 'organic'
  WHEN kind IN ('business_profiles','business_reviews') THEN 'businessProfiles'
  WHEN kind='supplier_metrics' THEN 'keywordMetrics' WHEN kind='supplier_domain' THEN 'domainSnapshot'
  WHEN kind='supplier_links' THEN 'marketLinks' ELSE 'keywordDiscovery' END
$$;
CREATE OR REPLACE FUNCTION data.discovery_lane(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'collect' THEN 'autocomplete' WHEN 'fanout' THEN 'ai' ELSE
  CASE WHEN data.supplier_kind(kind) THEN 'seranking' ELSE 'dataforseo' END END
$$;
-- A second source answers after the first one. An order that nobody confirmed ends with its price.
CREATE FUNCTION data.supplier_ready(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(t.plan->'after','[]')) a(id)
   JOIN jobs.keyword_order o ON o.id=a.id::uuid AND o.workspace_id=t.workspace_id
   WHERE o.settled_at IS NULL AND (o.accepted_at IS NOT NULL OR o.expires_at>extract(epoch FROM statement_timestamp())*1000)) $$;
CREATE OR REPLACE FUNCTION data.discovery_room(t data.discovery_task, now_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM data.discovery_task r WHERE r.state='running' AND r.lease_until>now_ms
     AND r.organization_id=t.organization_id)<2
   AND (SELECT count(*) FROM data.discovery_task r WHERE r.state='running' AND r.lease_until>now_ms
     AND data.discovery_lane(r.kind)=data.discovery_lane(t.kind))<CASE data.discovery_lane(t.kind) WHEN 'autocomplete' THEN 2 ELSE 4 END
   -- One request at a time for an account, so its balance proves what a request cost.
   AND (NOT data.supplier_kind(t.kind) OR (data.supplier_ready(t) AND NOT EXISTS(SELECT FROM data.discovery_task r
     WHERE r.id<>t.id AND r.state='running' AND data.supplier_kind(r.kind) AND (r.lease_until>now_ms
       OR EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=r.id AND s.state='sent')))))
$$;
-- The reservation, the account and the right of the buyer, checked at admission and again before sending.
CREATE FUNCTION data.supplier_funded(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(data.supplier_kind(t.kind) AND t.plan->>'meter'='seranking' AND t.plan->>'channel'='selfhost'
   AND t.plan->>'epoch'=app.config('epoch') AND t.plan->'binding'=app.supplier_binding('seranking')
   AND t.plan->'priceVersion'=t.plan#>'{binding,priceVersion}'
   AND (t.plan#>>'{binding,validUntil}')::bigint>extract(epoch FROM clock_timestamp())*1000
   AND (t.plan->>'maximumUnits')::integer BETWEEN 1 AND 5000000
   AND t.maximum_cents=ceil((t.plan->>'maximumUnits')::numeric*(t.plan#>>'{binding,eurPer1000Units}')::numeric/10)
   AND EXISTS(SELECT FROM app.provider_usage u WHERE u.id=t.id AND u.kind='seranking' AND u.maximum_cents=t.maximum_cents AND u.cost_cents IS NULL)
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable),false) $$;
CREATE OR REPLACE FUNCTION data.discovery_funded(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.supplier_kind(t.kind) THEN data.supplier_funded(t) ELSE coalesce((t.kind IN ('metrics','related','competitor') OR t.run_id IS NULL) AND data.discovery_sells(t) AND t.plan->>'meter'='dataforseo'
   AND (t.plan->>'channel'='selfhost' OR data.discovery_wallet(t.plan)) AND t.plan->>'epoch'=app.config('epoch')
   AND t.plan->'priceVersion'=t.plan#>'{binding,priceVersion}'
   AND t.plan->'eurPerUsd'=t.plan#>'{binding,eurPerUsd}'
   AND data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer ELSE 0 END)
   AND jsonb_array_length(t.plan->'requests')=jsonb_array_length(t.plan->'maximumUsd')
   AND t.maximum_cents=ceil((SELECT sum(x::numeric) FROM jsonb_array_elements_text(t.plan->'maximumUsd') x)
     *(t.plan->>'eurPerUsd')::numeric*(100+billing.channel_markup(t.plan->>'channel')))
   AND CASE WHEN data.discovery_wallet(t.plan) THEN EXISTS(SELECT FROM billing.ledger_event r
       WHERE r.organization_id=t.organization_id AND r.kind='reserve' AND r.source='discovery' AND r.source_id=t.id
         AND r.cents=t.maximum_cents AND r.beneficiary=t.actor AND r.price_version=(t.plan->>'priceVersion')::int
         AND r.at/86400000=floor(extract(epoch FROM statement_timestamp())/86400)
         AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id))
     ELSE EXISTS(SELECT FROM app.provider_usage u WHERE u.id=t.id AND u.kind='dataforseo'
     AND u.maximum_cents=t.maximum_cents AND u.cost_cents IS NULL
     AND u.created_at/86400000=floor(extract(epoch FROM statement_timestamp())/86400)) END
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
     WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable),false) END
$$;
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
 IF data.discovery_wallet(t.plan) THEN
   IF data.discovery_lock(t,t.plan#>>'{binding,accountHash}') IS NOT NULL
     OR billing.book_open(team) IS NOT TRUE THEN RETURN 'channel'; END IF;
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
   IF t.plan->>'meter' IN ('dataforseo','seranking') AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+held); END IF;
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
     IF t.plan->>'meter' IN ('dataforseo','seranking') AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+exposure); END IF;
     PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,false);
   END IF;
   UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=w AND id=t.run_id;
 END IF;
 RETURN app.cancellation('discovery',t.id,t.state,t.cancelled_at IS NOT NULL,t.charged_cents,
   CASE WHEN t.kind='collect' THEN 0 ELSE t.maximum_cents-coalesce(t.charged_cents,0)-t.held_cents END,t.held_cents);
END
$$;
CREATE OR REPLACE FUNCTION billing.discovery_needs(p_team uuid, p_order uuid) RETURNS TABLE(supplier text, product text, account_hash text, approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.supplier_kind(t.kind) THEN 'seranking' ELSE 'dataforseo' END,p.name,coalesce(billing.discovery_account(t.plan),''),false
 FROM data.discovery_task t CROSS JOIN LATERAL unnest(data.discovery_products(t.kind,t.plan)) p(name) WHERE t.id=p_order AND t.organization_id=p_team AND t.kind<>'fanout'
 -- next order of this source
$$;
CREATE OR REPLACE VIEW billing.discovery_lines WITH (security_invoker=true) AS
 SELECT s.task_id,s.step,s.part,s.cost_eur,s.operator_only,s.receipt,
  CASE WHEN d.kind='fanout' THEN d.plan->'models'->(s.step%nullif(jsonb_array_length(d.plan->'models'),0))->>'provider'
    WHEN data.supplier_kind(d.kind) THEN 'seranking' ELSE 'dataforseo' END AS provider,
  CASE WHEN d.kind='fanout' THEN s.eur_per_usd ELSE d.plan->>'eurPerUsd' END AS rate,
  CASE WHEN s.state='sent' THEN sha256(convert_to(s.sender::text,'UTF8')) END AS sender_hash,
  CASE WHEN s.state='sent' THEN s.maximum_eur END AS maximum_eur,
  CASE WHEN s.state='sent' THEN (d.plan->'maximumUsd'->>s.step)::numeric END AS maximum_usd
 FROM data.discovery_send s JOIN data.discovery_task d ON d.id=s.task_id;

-- The task of the calling worker, locked while its lease lasts.
CREATE FUNCTION data.supplier_task(task uuid,held_lease uuid) RETURNS data.discovery_task
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' AND data.supplier_kind(kind)
   AND lease_until>floor(extract(epoch FROM clock_timestamp())*1000) FOR UPDATE;
 RETURN t;
END $$;
-- Records a request right before it leaves, with the balance the account had. One request
-- at most answers a step, and all of them stay inside the confirmed maximum.
CREATE FUNCTION data.supplier_send(task uuid,held_lease uuid,at_step integer,units integer,balance bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease); rate numeric; spent numeric; decision text;
BEGIN
 IF t.id IS NULL THEN RETURN 'lost'; END IF;
 IF EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND (s.step=at_step OR s.state='sent')) THEN RETURN 'sent'; END IF;
 PERFORM FROM app.provider_setting WHERE kind='seranking' FOR SHARE;
 rate:=(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000;
 SELECT coalesce(sum(s.maximum_eur),0) INTO spent FROM data.discovery_send s WHERE s.task_id=task;
 IF (data.supplier_funded(t) AND data.supplier_ready(t) AND units>0 AND balance>=units
   AND spent+units*rate<=(t.plan->>'maximumUnits')::integer*rate) IS NOT TRUE THEN RETURN 'revoked'; END IF;
 decision:=data.discovery_record_intent(task,held_lease,at_step,0,units*rate);
 IF decision='ok' THEN
   UPDATE data.discovery_task SET progress=progress||jsonb_build_object('balance',jsonb_build_object('step',at_step,'before',balance)) WHERE id=task;
 END IF;
 RETURN decision;
END $$;
-- Settles a request with what it cost by the balance, never above its maximum. Zero: it was not carried out.
CREATE FUNCTION data.supplier_settle(task uuid,held_lease uuid,at_step integer,units integer,evidence jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease);
BEGIN
 IF t.id IS NULL OR units IS NULL OR units<0 THEN RETURN false; END IF;
 UPDATE data.discovery_send SET state='answered',answered_at=billing.now_ms(),
   cost_eur=least(maximum_eur,units*(t.plan#>>'{binding,eurPer1000Units}')::numeric/1000)
 WHERE task_id=task AND step=at_step AND part=0 AND state='sent';
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE data.discovery_task SET progress=progress||jsonb_build_object('balance',coalesce(progress->'balance','{}')||evidence) WHERE id=task;
 RETURN true;
END $$;
-- The keywords the first source left without a search volume. An order that delivered nothing opens
-- no gap (failed): the second source fills holes, it never replaces the first one unnoticed.
CREATE FUNCTION data.supplier_gaps(task uuid,held_lease uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' AND kind='supplier_metrics';
 RETURN (SELECT jsonb_build_object('ids',coalesce(jsonb_agg(g.id ORDER BY g.id) FILTER (WHERE NOT g.failed),'[]'),'failed',coalesce(bool_or(g.failed),false))
   FROM (SELECT k.id,EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(t.plan->'after','[]')) a(id)
       JOIN jobs.keyword_order o ON o.id=a.id::uuid AND o.workspace_id=t.workspace_id
       WHERE o.state NOT IN ('completed','partial') AND EXISTS(SELECT FROM jsonb_array_elements(o.plan#>'{quote,items}') i WHERE i->>'id'=x->>'id')) AS failed
     FROM jsonb_array_elements(t.plan->'targets') x JOIN data.keyword k ON k.workspace_id=t.workspace_id AND k.id=(x->>'id')::uuid
     WHERE (SELECT r.value->>'volume' FROM data.keyword_reading r WHERE r.workspace_id=t.workspace_id AND r.keyword_id=k.id AND r.kind='metrics'
         ORDER BY r.observed_at DESC,(r.source='provider') DESC LIMIT 1) IS NULL
       AND NOT EXISTS(SELECT FROM data.discovery_metric d WHERE d.workspace_id=k.workspace_id AND d.market=k.market AND d.language=k.language
         AND d.key=data.rank_fold(k.normalized) AND d.volume IS NOT NULL)) g);
END $$;
-- Stores what the supplier said about each ordered keyword. A keyword without a value was unknown to it.
-- Returns how many of the whole purchase have a value so far.
CREATE FUNCTION data.save_supplier_metrics(task uuid,held_lease uuid,rows_json jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease); saved integer; at_ms bigint:=billing.now_ms();
BEGIN
 IF t.id IS NULL OR t.kind<>'supplier_metrics' THEN RAISE insufficient_privilege; END IF;
 -- A person who lost the right in between still pays for what left, but nothing is published for them.
 IF NOT EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable) THEN RETURN 0; END IF;
 INSERT INTO data.supplier_metric(workspace_id,keyword_id,supplier,observed_at,value,task_id,account_hash)
 SELECT t.workspace_id,k.id,'seranking',at_ms,nullif(r->'value','null'),t.id,t.plan#>>'{binding,accountHash}'
 FROM jsonb_array_elements(rows_json) r JOIN data.keyword k ON k.workspace_id=t.workspace_id AND k.id=(r->>'id')::uuid
 WHERE EXISTS(SELECT FROM jsonb_array_elements(t.plan->'targets') x WHERE x->>'id'=r->>'id') ON CONFLICT DO NOTHING;
 SELECT count(*) INTO saved FROM data.supplier_metric WHERE task_id=t.id AND value IS NOT NULL;
 DELETE FROM data.supplier_metric m USING (SELECT o.keyword_id,o.observed_at,row_number() OVER (PARTITION BY o.keyword_id ORDER BY o.observed_at DESC) AS place
   FROM data.supplier_metric o WHERE o.workspace_id=t.workspace_id AND o.supplier='seranking'
     AND o.keyword_id IN (SELECT (r->>'id')::uuid FROM jsonb_array_elements(rows_json) r)) old
 WHERE m.workspace_id=t.workspace_id AND m.supplier='seranking' AND m.keyword_id=old.keyword_id AND m.observed_at=old.observed_at AND old.place>24;
 UPDATE app.workspace SET revision=revision+1 WHERE id=t.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION data.supplier_send(uuid,uuid,integer,integer,bigint),data.supplier_settle(uuid,uuid,integer,integer,jsonb),
 data.supplier_gaps(uuid,uuid),data.save_supplier_metrics(uuid,uuid,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.supplier_send(uuid,uuid,integer,integer,bigint),data.supplier_settle(uuid,uuid,integer,integer,jsonb),
 data.supplier_gaps(uuid,uuid),data.save_supplier_metrics(uuid,uuid,jsonb) TO cf_worker;
