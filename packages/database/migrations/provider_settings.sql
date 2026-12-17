-- Installation-wide external providers (DataForSEO, web suggestions, AI models).
-- The application seals each secret before it reaches the database. Nobody but
-- cf_migrate reads the table directly. The operator view never returns a
-- secret. Only the application and supplier processes, which hold the key,
-- receive the sealed values through app.provider_runtime().
CREATE TABLE app.provider_setting (
 kind text PRIMARY KEY,
 settings jsonb NOT NULL,
 sealed text,
 hint text,
 grant_id uuid NOT NULL DEFAULT gen_random_uuid(),
 version integer NOT NULL,
 price_version integer,
 valid_until bigint,
 updated_at bigint NOT NULL,
 tested_at bigint,
 test_outcome text,
 CONSTRAINT provider_setting_bound CHECK (
   kind IN ('dataforseo','autocomplete','openai','gemini','anthropic','perplexity')
   AND jsonb_typeof(settings)='object' AND length(settings::text)<=8192
   AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
   AND version>0 AND (price_version IS NULL OR price_version>0)
   AND (kind='dataforseo')=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
   AND (kind='autocomplete' AND settings->>'mode'='direct' OR sealed IS NOT NULL)
   AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid'))
   AND (tested_at IS NULL)=(test_outcome IS NULL)
 )
);

-- Spend of operator-paid requests that are not market or keyword orders:
-- AI answers and DataForSEO AI search. An unsettled row counts at its maximum.
CREATE TABLE app.provider_usage (
 id uuid PRIMARY KEY,
 kind text NOT NULL,
 maximum_cents integer NOT NULL,
 cost_cents integer,
 created_at bigint NOT NULL,
 settled_at bigint,
 CONSTRAINT provider_usage_bound CHECK (
   kind IN ('dataforseo','openai','gemini','anthropic','perplexity')
   AND maximum_cents BETWEEN 0 AND 100000000 AND (cost_cents IS NULL OR cost_cents BETWEEN 0 AND 100000000)
   AND (cost_cents IS NULL)=(settled_at IS NULL)
 )
);
CREATE INDEX provider_usage_window ON app.provider_usage(kind,created_at);
CREATE INDEX provider_usage_open ON app.provider_usage(kind) WHERE cost_cents IS NULL;

ALTER TABLE app.provider_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_setting FORCE ROW LEVEL SECURITY;
ALTER TABLE app.provider_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.provider_setting TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON app.provider_usage TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.month_start(at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM date_trunc('month',to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC'))*1000)::bigint
$$;

-- Every direct DataForSEO commitment of the installation since from_ms, across
-- all organizations. Unresolved and unsettled orders count in every window.
CREATE FUNCTION billing.installation_direct_spent(from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(amount),0)::bigint FROM (
   SELECT billing.keyword_commitment(k) AS amount FROM jobs.keyword_order k
   WHERE k.plan#>>'{quote,channel}'='selfhost' AND k.plan#>'{rates,direct}' IS NOT NULL
     AND k.accepted_at IS NOT NULL AND (k.accepted_at>=from_ms OR k.settled_at IS NULL OR k.state='unresolved')
   UNION ALL
   SELECT CASE WHEN m.settled_at IS NULL OR m.state='unresolved'
       THEN greatest(m.price,(m.receipt->>'chargedCents')::bigint)
     ELSE billing.market_cost(m) END
   FROM jobs.market_order m
   WHERE m.plan#>>'{pricing,externalUsd}' IS NOT NULL AND m.accepted_at IS NOT NULL
     AND (m.accepted_at>=from_ms OR m.settled_at IS NULL OR m.state='unresolved')
   UNION ALL
   SELECT coalesce(u.cost_cents,u.maximum_cents) FROM app.provider_usage u
   WHERE u.kind='dataforseo' AND (u.created_at>=from_ms OR u.cost_cents IS NULL)
 ) t
$$;

CREATE FUNCTION app.provider_spent(k text,from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN k='dataforseo' THEN billing.installation_direct_spent(from_ms)
   ELSE (SELECT coalesce(sum(coalesce(u.cost_cents,u.maximum_cents)),0)::bigint FROM app.provider_usage u
     WHERE u.kind=k AND (u.created_at>=from_ms OR u.cost_cents IS NULL)) END
$$;

-- The operator's installation limits apply in addition to each workspace
-- allowance. One lock serializes admissions across workspaces.
ALTER FUNCTION billing.direct_remaining(uuid,uuid,uuid,bigint,bigint) RENAME TO direct_remaining_workspace;
CREATE FUNCTION billing.direct_remaining(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb; r bigint:=billing.direct_remaining_workspace(w,team,customer,cap,at_ms);
BEGIN
 SELECT p.settings INTO s FROM app.provider_setting p WHERE p.kind='dataforseo';
 IF s IS NULL THEN RETURN r; END IF;
 IF current_setting('transaction_read_only')='off' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 END IF;
 RETURN greatest(0,least(r,
   (s->>'dailyLimitCents')::bigint-billing.installation_direct_spent(at_ms/86400000*86400000),
   (s->>'monthlyLimitCents')::bigint-billing.installation_direct_spent(app.month_start(at_ms))));
END $$;

CREATE FUNCTION app.provider_view() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH clock AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at_ms)
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('kind',p.kind,'version',p.version,
   'settings',p.settings,'secretSet',p.sealed IS NOT NULL,'hint',p.hint,'updatedAt',p.updated_at,
   'priceVersion',p.price_version,'validUntil',p.valid_until,'testedAt',p.tested_at,'testOutcome',p.test_outcome,
   'usage',CASE WHEN p.kind='autocomplete' THEN jsonb_build_object('dayCents',0,'monthCents',0)
     ELSE jsonb_build_object('dayCents',app.provider_spent(p.kind,c.at_ms/86400000*86400000),
       'monthCents',app.provider_spent(p.kind,app.month_start(c.at_ms))) END) ORDER BY p.kind),'[]'::jsonb))
 FROM app.provider_setting p CROSS JOIN clock c
$$;

CREATE FUNCTION app.provider_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN app.provider_view();
END $$;

-- A changed login, gateway or mode needs the secret again, so a stored secret
-- cannot be redirected to another account or server. A changed tariff starts
-- a new price version, which invalidates open quotes and earlier approvals.
CREATE FUNCTION app.save_provider_setting(k text,expected int,s jsonb,secret text,secret_hint text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 pv int; until bigint; tariff text[]:=ARRAY['login','eurPerUsd','keywords','domainRows','linkRows','aiSearch'];
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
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

CREATE FUNCTION app.remove_provider_setting(k text,expected int) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting;
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.'||k));
 SELECT * INTO p FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_configured'; END IF;
 IF p.version<>expected THEN RETURN 'conflict'; END IF;
 DELETE FROM app.provider_setting WHERE kind=k;
 INSERT INTO app.system_event(at,event) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'provider_removed');
 RETURN 'ok';
END $$;

-- Only the operator records a connection test of the exact stored version.
CREATE FUNCTION app.record_provider_test(k text,expected int,outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE app.provider_setting SET tested_at=floor(extract(epoch FROM clock_timestamp())*1000),test_outcome=outcome
 WHERE kind=k AND version=expected;
 RETURN FOUND;
END $$;

-- Sealed values for the processes that hold the provider key. Never exposed
-- to a browser, an API client or the operator view.
CREATE FUNCTION app.provider_runtime() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('kind',p.kind,'version',p.version,'settings',p.settings,
   'sealed',p.sealed,'grantId',p.grant_id,'priceVersion',p.price_version,'validUntil',p.valid_until) ORDER BY p.kind)
   FROM app.provider_setting p),'[]'::jsonb);
END $$;

-- Workspaces the installation account may serve. Customer and organization
-- identify the derived per-workspace grant of the installation profile.
CREATE FUNCTION app.provider_scopes() RETURNS TABLE(workspace_id uuid,organization_id uuid,customer_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT a.id,a.organization_id,a.customer_id FROM app.workspace a ORDER BY a.id LIMIT 10000;
END $$;

-- Reserves the maximum of one operator-paid request before it is sent. The
-- row lock on the setting serializes concurrent requests. Repeating the same
-- reference returns the earlier decision without a second reservation.
CREATE FUNCTION app.reserve_provider_usage(k text,ref uuid,maximum integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); prior text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF k NOT IN ('dataforseo','openai','gemini','anthropic','perplexity') OR maximum IS NULL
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

-- Records the actual invoice once. A larger invoice than the maximum still counts in full.
CREATE FUNCTION app.settle_provider_usage(ref uuid,cost integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF cost IS NULL OR cost NOT BETWEEN 0 AND 100000000 THEN RETURN false; END IF;
 UPDATE app.provider_usage SET cost_cents=cost,settled_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE id=ref AND cost_cents IS NULL;
 RETURN FOUND;
END $$;

-- Tracking plans of operator-paid AI providers reserve no wallet funds.
ALTER TABLE data.visibility_plan DROP CONSTRAINT visibility_plan_bound;
ALTER TABLE data.visibility_plan ADD CONSTRAINT visibility_plan_bound CHECK (
  provider IN ('openai','gemini','perplexity','anthropic','google_ai_overview','google_ai_mode','local')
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

REVOKE ALL ON FUNCTION app.month_start(bigint),billing.installation_direct_spent(bigint),
 app.provider_spent(text,bigint),billing.direct_remaining(uuid,uuid,uuid,bigint,bigint),app.provider_view(),
 app.provider_settings(),app.save_provider_setting(text,int,jsonb,text,text),
 app.remove_provider_setting(text,int),app.record_provider_test(text,int,text),app.provider_runtime(),
 app.provider_scopes(),app.reserve_provider_usage(text,uuid,integer),app.settle_provider_usage(uuid,integer)
 FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.direct_remaining(uuid,uuid,uuid,bigint,bigint) FROM cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.provider_settings(),app.save_provider_setting(text,int,jsonb,text,text),
 app.remove_provider_setting(text,int),app.record_provider_test(text,int,text),
 app.reserve_provider_usage(text,uuid,integer),app.settle_provider_usage(uuid,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION app.provider_runtime(),app.provider_scopes() TO cf_app,cf_worker;
