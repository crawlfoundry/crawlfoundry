-- Only new, explicitly bound calls have evidence of a current grant.
-- Leave older usage, agent and Discovery records untouched.
ALTER TABLE app.provider_usage ADD COLUMN visibility_binding jsonb CHECK (
 visibility_binding IS NULL OR (jsonb_typeof(visibility_binding)='object'
   AND visibility_binding ?& ARRAY['grantId','version','priceVersion','validUntil']
   AND length(visibility_binding::text)<=256
   AND (cost_cents IS NULL OR cost_cents<=maximum_cents))
);
CREATE TRIGGER fixed_visibility_usage BEFORE UPDATE ON app.provider_usage FOR EACH ROW
 WHEN (OLD.visibility_binding IS NOT NULL AND (
   (NEW.id,NEW.kind,NEW.maximum_cents,NEW.created_at,NEW.visibility_binding)
    IS DISTINCT FROM (OLD.id,OLD.kind,OLD.maximum_cents,OLD.created_at,OLD.visibility_binding)
   OR (OLD.cost_cents IS NOT NULL AND (NEW.cost_cents,NEW.settled_at)
    IS DISTINCT FROM (OLD.cost_cents,OLD.settled_at))))
 EXECUTE FUNCTION billing.immutable_posting();

-- Model settings carry no independent tariff. Their revision changes
-- whenever the model, credential, exchange rate or operator limits change.
CREATE FUNCTION app.visibility_grant_valid(p app.provider_setting,expected jsonb,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(p.kind IN ('dataforseo','openai','gemini','anthropic','perplexity','openrouter')
   AND expected=jsonb_build_object('grantId',p.grant_id,'version',p.version,
     'priceVersion',coalesce(p.price_version,p.version),'validUntil',p.valid_until)
   AND (p.kind<>'dataforseo' OR (p.settings->'aiSearch'='true'::jsonb AND p.valid_until>at_ms
     AND app.service_mode()='selfhost')),false)
$$;
REVOKE ALL ON FUNCTION app.visibility_grant_valid(app.provider_setting,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- A read-only preview reveals only whether the quoted maximum fits.
-- The locked reservation below still rechecks the installation allowance.
CREATE FUNCTION app.visibility_capacity(k text,maximum integer,expected jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user IN ('cf_app','cf_worker') AND app.ready() AND EXISTS(
   SELECT FROM app.provider_setting p,
     LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
   WHERE p.kind=k AND maximum BETWEEN 1 AND 100000000 AND app.visibility_grant_valid(p,expected,t.stamp)
     AND app.provider_spent(k,app.month_start(t.stamp))+maximum<=(p.settings->>'monthlyLimitCents')::bigint
     AND (k<>'dataforseo' OR app.provider_spent(k,t.stamp/86400000*86400000)+maximum
       <=(p.settings->>'dailyLimitCents')::bigint))
$$;
REVOKE ALL ON FUNCTION app.visibility_capacity(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visibility_capacity(text,integer,jsonb) TO cf_app,cf_worker;

-- Recheck after the caller's final authorization. Do not count this
-- reservation twice or allow a stale process cache to authorize a send.
CREATE FUNCTION app.visibility_current(k text,ref uuid,maximum integer,expected jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user IN ('cf_app','cf_worker') AND app.ready() AND EXISTS(
   SELECT FROM app.provider_usage u JOIN app.provider_setting p ON p.kind=u.kind
   WHERE u.id=ref AND u.kind=k AND u.maximum_cents=maximum AND u.cost_cents IS NULL
     AND u.visibility_binding=expected
     AND app.visibility_grant_valid(p,expected,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
$$;
REVOKE ALL ON FUNCTION app.visibility_current(text,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visibility_current(text,uuid,integer,jsonb) TO cf_app,cf_worker;

-- Keep the existing worker-only Discovery and agent contract. A web
-- process cannot choose the older path to bypass grant or expiry checks.
REVOKE EXECUTE ON FUNCTION app.reserve_provider_usage(text,uuid,integer) FROM cf_app;
CREATE FUNCTION app.reserve_provider_usage(k text,ref uuid,maximum integer,expected jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; previous app.provider_usage; decision text;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF ref IS NULL OR maximum IS NULL OR maximum NOT BETWEEN 1 AND 100000000 THEN RETURN 'conflict'; END IF;
 SELECT * INTO p FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_configured'; END IF;
 -- Settings writers already own this advisory lock before taking the
 -- row. Never wait on it in the opposite order while holding the row.
 IF k='dataforseo' AND NOT pg_try_advisory_xact_lock(hashtext('cf.provider.dataforseo'))
   THEN RETURN 'conflict'; END IF;
 SELECT * INTO previous FROM app.provider_usage WHERE id=ref FOR UPDATE;
 IF NOT app.visibility_grant_valid(p,expected,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
   THEN RETURN 'conflict'; END IF;
 IF previous.id IS NOT NULL THEN
   IF previous.cost_cents IS NULL AND (previous.kind,previous.maximum_cents,previous.visibility_binding)
      IS NOT DISTINCT FROM (k,maximum,expected) THEN RETURN 'ok'; END IF;
   RETURN 'conflict';
 END IF;
 decision:=app.reserve_provider_usage(k,ref,maximum);
 IF decision='ok' THEN
   UPDATE app.provider_usage SET visibility_binding=expected WHERE id=ref AND kind=k AND maximum_cents=maximum
     AND visibility_binding IS NULL AND cost_cents IS NULL;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END IF;
 RETURN decision;
END $$;
REVOKE ALL ON FUNCTION app.reserve_provider_usage(text,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_provider_usage(text,uuid,integer,jsonb) TO cf_app,cf_worker;

-- Keep the isolated agent fence from agent_worker_role.sql. Unknown or
-- excessive operator costs leave the original hold open for reconciliation.
CREATE OR REPLACE FUNCTION app.settle_provider_usage(ref uuid,cost integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker','cf_agent') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF cost IS NULL OR cost NOT BETWEEN 0 AND 100000000 THEN RETURN false; END IF;
 UPDATE app.provider_usage u SET cost_cents=cost,settled_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE u.id=$1 AND u.cost_cents IS NULL
   AND (cost<=u.maximum_cents OR (session_user='cf_worker' AND u.visibility_binding IS NULL))
   AND (session_user<>'cf_app' OR NOT EXISTS(SELECT FROM billing.agent_dispatch d WHERE d.ref=u.id))
   AND (session_user<>'cf_agent' OR (u.kind='openrouter' AND EXISTS (SELECT FROM billing.agent_dispatch d WHERE d.ref=u.id)));
 RETURN FOUND;
END $$;
