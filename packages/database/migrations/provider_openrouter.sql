-- OpenRouter as a further AI provider, operator-paid tracking plans and the
-- provider import of the installation command line (docs/providers.md).

ALTER TABLE app.provider_setting DROP CONSTRAINT provider_setting_bound;
ALTER TABLE app.provider_setting ADD CONSTRAINT provider_setting_bound CHECK (
   kind IN ('dataforseo','autocomplete','openai','gemini','anthropic','perplexity','openrouter')
   AND jsonb_typeof(settings)='object' AND length(settings::text)<=8192
   AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
   AND version>0 AND (price_version IS NULL OR price_version>0)
   AND (kind='dataforseo')=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
   AND (kind='autocomplete' AND settings->>'mode'='direct' OR sealed IS NOT NULL)
   AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid'))
   AND (tested_at IS NULL)=(test_outcome IS NULL)
 );
ALTER TABLE app.provider_usage DROP CONSTRAINT provider_usage_bound;
ALTER TABLE app.provider_usage ADD CONSTRAINT provider_usage_bound CHECK (
   kind IN ('dataforseo','openai','gemini','anthropic','perplexity','openrouter')
   AND maximum_cents BETWEEN 0 AND 100000000 AND (cost_cents IS NULL OR cost_cents BETWEEN 0 AND 100000000)
   AND (cost_cents IS NULL)=(settled_at IS NULL)
 );

CREATE OR REPLACE FUNCTION app.reserve_provider_usage(k text,ref uuid,maximum integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); prior text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF k NOT IN ('dataforseo','openai','gemini','anthropic','perplexity','openrouter') OR maximum IS NULL
   OR maximum NOT BETWEEN 0 AND 100000000 THEN RETURN 'conflict'; END IF;
 SELECT settings INTO s FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF s IS NULL THEN RETURN 'not_configured'; END IF;
 IF k='dataforseo' THEN PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo')); END IF;
 SELECT u.kind INTO prior FROM app.provider_usage u WHERE u.id=ref;
 IF FOUND THEN RETURN CASE WHEN prior=k THEN 'ok' ELSE 'conflict' END; END IF;
 IF app.provider_spent(k,app.month_start(at_ms))+maximum>(s->>'monthlyLimitCents')::bigint
   OR (k='dataforseo' AND app.provider_spent(k,at_ms/86400000*86400000)+maximum>(s->>'dailyLimitCents')::bigint)
 THEN RETURN 'limit'; END IF;
 INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES(ref,k,maximum,at_ms);
 RETURN 'ok';
END $$;

ALTER TABLE data.visibility_plan DROP CONSTRAINT visibility_plan_bound;
ALTER TABLE data.visibility_plan ADD CONSTRAINT visibility_plan_bound CHECK (
  provider IN ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','local')
  AND interval_days IN (1,7)
  AND remaining BETWEEN 0 AND 30
  AND (remaining=0)=(next_at IS NULL)
  AND length(model) BETWEEN 1 AND 100
  AND maximum_cents BETWEEN 0 AND 1000000
  AND (price_version IS NULL OR price_version>0)
  AND (provider<>'local' OR maximum_cents=0)
  AND authority ~ '^[0-9a-f]{64}$'
  AND profile ~ '^[0-9a-f]{64}$'
);
ALTER TABLE data.visibility_run DROP CONSTRAINT visibility_run_bound;
ALTER TABLE data.visibility_run ADD CONSTRAINT visibility_run_bound CHECK (
  (request IS NULL)<>(plan IS NULL)
  AND provider IN ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','local')
  AND length(model) BETWEEN 1 AND 100
  AND authority ~ '^[0-9a-f]{64}$'
  AND profile ~ '^[0-9a-f]{64}$'
  AND maximum_cents BETWEEN 0 AND 1000000
  AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND maximum_cents)
  AND (price_version IS NULL OR price_version>0)
  AND (failure IS NULL OR (finished_at IS NOT NULL AND failure IN ('unavailable','invalid','interrupted','revoked','unresolved')))
);

-- A tracking plan of an operator-paid provider reserves no wallet funds. The
-- application offers a zero maximum only for such a provider.
CREATE OR REPLACE FUNCTION data.set_visibility_plan(
  w uuid,p uuid,revision integer,expected uuid,provider_name text,configured text,
  model_name text,max_cents integer,ver integer,days integer,runs integer
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); previous uuid; current_authority text;
 used integer; team uuid; wallet_ver integer; next_time bigint;
BEGIN
 PERFORM data.lock_visibility(w,subject,false);
 SELECT version INTO previous FROM data.visibility_plan
   WHERE workspace_id=w AND prompt=p AND provider=provider_name FOR UPDATE;
 IF previous IS DISTINCT FROM expected OR NOT EXISTS(
   SELECT FROM data.document WHERE workspace_id=w AND id=p AND kind='prompt' AND version=revision
     AND (runs=0 OR body->>'tracked'='true')) THEN RETURN 'conflict'; END IF;
 IF runs=0 THEN
   UPDATE data.visibility_plan SET version=gen_random_uuid(),remaining=0,next_at=NULL
     WHERE workspace_id=w AND prompt=p AND provider=provider_name AND version=expected;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 ELSE
   SELECT count(*)::integer INTO used FROM data.document
     WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true';
   IF used>200 THEN RETURN 'quota'; END IF;
   current_authority:=data.visibility_authority(w,p,subject);
   IF current_authority IS NULL OR configured IS NULL OR model_name IS NULL
     OR provider_name NOT IN ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','local')
     OR days NOT IN (1,7) OR runs NOT BETWEEN 1 AND 30 OR max_cents IS NULL OR max_cents<0
     OR (provider_name='local' AND max_cents<>0) OR (provider_name<>'local' AND ver IS NULL)
   THEN RAISE insufficient_privilege; END IF;
   IF max_cents>0 THEN
     SELECT a.organization_id INTO team FROM app.workspace a WHERE a.id=w;
     SELECT price_version INTO wallet_ver FROM billing.wallet WHERE organization_id=team FOR SHARE;
     IF wallet_ver IS DISTINCT FROM ver THEN RETURN 'conflict'; END IF;
   END IF;
   next_time:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint+days*86400000;
   INSERT INTO data.visibility_plan(workspace_id,prompt,provider,actor,authority,profile,model,maximum_cents,price_version,interval_days,remaining,next_at)
   VALUES(w,p,provider_name,subject,current_authority,configured,model_name,max_cents,ver,days,runs,next_time)
   ON CONFLICT(workspace_id,prompt,provider) DO UPDATE SET
     version=excluded.version,actor=excluded.actor,authority=excluded.authority,
     profile=excluded.profile,model=excluded.model,maximum_cents=excluded.maximum_cents,
     price_version=excluded.price_version,interval_days=excluded.interval_days,
     remaining=excluded.remaining,next_at=excluded.next_at;
 END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- The Prompt Explorer may ask every one of the eight providers at once.
CREATE OR REPLACE FUNCTION data.start_exploration(
  w uuid,request_id uuid,prompt_text text,brand_name text,mkt text,lang text,
  selection_json jsonb,max_cents integer,ver integer,eur_usd text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 team uuid; customer uuid; eid uuid; prior data.visibility_exploration; res text; wallet_ver integer;
 initial_results jsonb;
BEGIN
 PERFORM data.lock_visibility(w,subject,false);
 SELECT organization_id,customer_id INTO STRICT team,customer FROM app.workspace WHERE id=w;
 IF selection_json IS NULL OR jsonb_typeof(selection_json)<>'array' OR jsonb_array_length(selection_json) NOT BETWEEN 1 AND 8
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM data.visibility_exploration WHERE workspace_id=w AND request=request_id FOR UPDATE;
 IF FOUND THEN
   IF (prior.prompt_text,prior.brand,prior.market,prior.language,prior.providers,prior.maximum_cents)
     IS DISTINCT FROM (prompt_text,brand_name,mkt,lang,selection_json,max_cents) THEN RETURN NULL; END IF;
   RETURN jsonb_build_object('status','replay','exploration',data.explorer_row(prior));
 END IF;
 IF max_cents>0 THEN
   SELECT price_version INTO wallet_ver FROM billing.wallet WHERE organization_id=team FOR SHARE;
   IF wallet_ver IS DISTINCT FROM ver THEN RETURN jsonb_build_object('status','conflict'); END IF;
 END IF;
 SELECT jsonb_agg(jsonb_build_object(
   'provider',s->>'provider',
   'label',s->>'label',
   'model',s->>'model',
   'state','failed',
   'response',NULL,
   'citations','[]'::jsonb,
   'sources','[]'::jsonb,
   'followUps','[]'::jsonb,
   'brands','[]'::jsonb,
   'mentioned',false,
   'cited',false,
   'maximumCents',(s->>'maximumCents')::integer,
   'chargedCents',NULL,
   'actualUsd',NULL
 )) INTO initial_results FROM jsonb_array_elements(selection_json) s;
 eid:=gen_random_uuid();
 INSERT INTO data.visibility_exploration(
   id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
   providers,maximum_cents,price_version,eur_per_usd,state,results,created_at
 ) VALUES(
   eid,w,team,customer,subject,request_id,prompt_text,brand_name,mkt,lang,
   selection_json,max_cents,CASE WHEN max_cents>0 THEN ver END,eur_usd,'running',initial_results,at_ms
 );
 res:=billing.visibility_reserve_budget(w,team,customer,subject,eid,true,max_cents,ver,at_ms);
 IF res<>'ok' THEN
   DELETE FROM billing.visibility_exploration_hold WHERE exploration_id=eid;
   DELETE FROM data.visibility_exploration WHERE id=eid;
   RETURN jsonb_build_object('status',res);
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('status','ok','id',eid);
END $$;

-- One stored write for the operator view and the installation import.
CREATE FUNCTION app.store_provider_setting(k text,expected int,s jsonb,secret text,secret_hint text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 pv int; until bigint; tariff text[]:=ARRAY['login','eurPerUsd','keywords','domainRows','linkRows','aiSearch'];
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.'||k));
 SELECT * INTO p FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF coalesce(p.version,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF k='autocomplete' AND s->>'mode'='direct' THEN
   secret:=NULL; secret_hint:=NULL;
 ELSIF secret IS NULL THEN
   IF p.sealed IS NULL OR p.settings->>'login' IS DISTINCT FROM s->>'login'
     OR p.settings->>'mode' IS DISTINCT FROM s->>'mode' OR p.settings->>'address' IS DISTINCT FROM s->>'address'
   THEN RETURN 'secret_required'; END IF;
   secret:=p.sealed; secret_hint:=p.hint;
 END IF;
 IF k='dataforseo' THEN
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
END $$;

CREATE OR REPLACE FUNCTION app.save_provider_setting(k text,expected int,s jsonb,secret text,secret_hint text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN app.store_provider_setting(k,expected,s,secret,secret_hint);
END $$;

-- The installation command line holds the migration role and the installation
-- key. It seals each secret in the application code like the operator view.
CREATE FUNCTION app.import_provider_setting(k text,expected int,s jsonb,secret text,secret_hint text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_migrate' OR secret IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN app.store_provider_setting(k,expected,s,secret,secret_hint);
END $$;

REVOKE ALL ON FUNCTION app.store_provider_setting(text,int,jsonb,text,text),
 app.import_provider_setting(text,int,jsonb,text,text) FROM PUBLIC;
