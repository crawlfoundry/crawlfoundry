ALTER TABLE app.provider_setting DROP CONSTRAINT provider_setting_bound;
ALTER TABLE app.provider_setting ADD CONSTRAINT provider_setting_bound CHECK (kind IN ('dataforseo','seranking','autocomplete',
   'openai','gemini','anthropic','perplexity','openrouter','crux','bing','google') AND jsonb_typeof(settings)='object'
  AND length(settings::text)<=8192 AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
  AND version>0 AND (price_version IS NULL OR price_version>0)
  AND (kind IN ('dataforseo','seranking'))=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
  AND ((kind='autocomplete' AND settings->>'mode'='direct') OR sealed IS NOT NULL)
  AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid')) AND (tested_at IS NULL)=(test_outcome IS NULL));

-- The existing seals already authenticate the public client ID. Older accounts
-- have no readable binding until the first preview or their next sign-in.
ALTER TABLE app.google_account ADD COLUMN client_id text, ADD COLUMN client_checked_at bigint;
CREATE TABLE app.oauth_check(
 step text PRIMARY KEY, epoch uuid NOT NULL, revision text NOT NULL, request_hash text, reason text, checked_at bigint NOT NULL
);
ALTER TABLE app.oauth_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_check FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.oauth_check FROM PUBLIC,cf_app,cf_worker;
CREATE POLICY maintenance ON app.oauth_check TO cf_migrate USING (true) WITH CHECK(true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'app.oauth_check','shared',NULL,NULL,NULL,'{}'::jsonb,'installation' FROM app.erasure_rule;

-- Failed opens rotate to the end so they cannot starve the next batch.
CREATE FUNCTION app.oauth_legacy(k text)
RETURNS TABLE(account uuid,org uuid,provider text,sealed text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR k IS NULL OR k NOT IN ('google','bing') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.provider.'||k));
 RETURN QUERY SELECT a.id,a.organization_id,a.provider,a.sealed FROM app.google_account a
 WHERE a.epoch=app.config('epoch')::uuid AND (a.provider='bing')=(k='bing') AND a.client_id IS NULL
 ORDER BY a.client_checked_at NULLS FIRST,a.id LIMIT 100 FOR UPDATE OF a SKIP LOCKED;
END $$;

CREATE FUNCTION app.oauth_bind_legacy(k text,bindings jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR k IS NULL OR k NOT IN ('google','bing')
   OR jsonb_array_length(bindings)>100 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.google_account a SET client_id=b.client,client_checked_at=floor(extract(epoch FROM statement_timestamp())*1000)
 FROM jsonb_to_recordset(bindings) b(account uuid,sealed text,client text)
 WHERE a.epoch=app.config('epoch')::uuid AND (a.provider='bing')=(k='bing') AND a.client_id IS NULL
   AND a.id=b.account AND a.sealed=b.sealed AND (b.client IS NULL OR length(b.client) BETWEEN 1 AND 256);
END $$;

CREATE FUNCTION app.oauth_impact(k text,target text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR k NOT IN ('google','bing') THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('accounts',count(DISTINCT a.id),'connections',count(g.source)+count(b.workspace_id))
   FROM app.google_account a LEFT JOIN data.google_binding g ON g.account=a.id
   LEFT JOIN data.bing_site b ON b.account=a.id
   WHERE a.epoch=app.config('epoch')::uuid AND (a.provider='bing')=(k='bing')
     AND (target IS NULL OR a.client_id IS DISTINCT FROM target));
END $$;

-- Recheck the preview while new sign-ins and edits wait for the same lock.
CREATE FUNCTION app.change_oauth(k text,expected int,s jsonb,secret text,file_client text,impact jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE previous text; target text; affected jsonb; outcome text;
BEGIN
 IF app.mail_operator() IS NULL OR k IS NULL OR k NOT IN ('google','bing') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.'||k));
 SELECT settings->>'clientId' INTO previous FROM app.provider_setting WHERE kind=k;
 previous:=coalesce(previous,file_client);
 target:=CASE WHEN s IS NULL THEN file_client ELSE s->>'clientId' END;
 affected:=app.oauth_impact(k,target);
 IF previous IS DISTINCT FROM target AND
   coalesce(impact,'{"accounts":0,"connections":0}'::jsonb) IS DISTINCT FROM affected THEN RETURN 'conflict'; END IF;
 IF s IS NULL THEN
   outcome:=app.remove_provider_setting(k,expected);
 ELSE
   outcome:=app.save_provider_setting(k,expected,s,secret,NULL);
 END IF;
 IF outcome='ok' THEN
   DELETE FROM app.oauth_check WHERE step LIKE k||'.%';
   -- Accounts of a client that returns work again, so their index checks go on.
   IF previous IS DISTINCT FROM target THEN
     UPDATE data.index_monitor m SET reason=NULL FROM data.google_binding g JOIN app.google_account a ON a.id=g.account
     WHERE m.reason='access' AND m.source=g.source AND a.provider='gsc' AND k='google'
       AND a.client_id=target AND a.epoch=app.config('epoch')::uuid;
   END IF;
 END IF;
 RETURN outcome;
END $$;

CREATE FUNCTION app.oauth_checks(k text,stamp text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR k NOT IN ('google','bing') THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_object_agg(split_part(step,'.',2),
   jsonb_build_object('checkedAt',checked_at,'reason',reason)) FROM app.oauth_check
   WHERE epoch=app.config('epoch')::uuid AND revision=stamp AND step LIKE k||'.%'
     AND NOT EXISTS(SELECT FROM app.google_request r WHERE r.digest=oauth_check.request_hash AND r.claimed)),'{}'::jsonb);
END $$;

-- Only the application can report an observation. A successful exchange needs
-- the claimed, unexpired request of this session. A denied API is independent.
-- An 'answer' only came through the browser and proves nothing about the client.
CREATE FUNCTION app.observe_oauth(k text,part text,stamp text,identity_id uuid,ver int,why text,request_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); name text:=k||'.'||part;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR k IS NULL OR k NOT IN ('google','bing')
   OR stamp IS NULL OR stamp!~'^[0-9a-f]{64}$' OR part IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.provider.'||k));
 IF NOT EXISTS(SELECT FROM app.provider_setting p WHERE p.kind=k AND p.grant_id=identity_id AND p.version=ver)
   AND (identity_id IS NOT NULL OR EXISTS(SELECT FROM app.provider_setting WHERE kind=k)) THEN RETURN false; END IF;
 IF part='client' THEN
   IF app.mail_operator() IS NULL OR why IS NULL OR why NOT IN ('invalid_client','check_unavailable','check_inconclusive')
     THEN RAISE insufficient_privilege; END IF;
 ELSIF part IN ('login','answer','attempt') THEN
   IF part='attempt' AND (k<>'google' OR why IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM app.google_request r WHERE r.digest=request_hash AND r.claimed=(part<>'attempt')
     AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
     AND (r.provider='bing')=(k='bing') AND r.expires_at>at_ms
     AND r.modules_stamp=app.module_stamp(r.organization_id) AND EXISTS(
       SELECT FROM app.sites(r.workspace_id) p WHERE p.org=r.organization_id AND p.actor=r.user_id
         AND p.stamp=r.access_stamp AND p.writable)) THEN RETURN false; END IF;
   IF part='attempt' THEN
     IF app.mail_operator() IS NULL THEN RETURN true; END IF;
   ELSIF why IS NOT NULL THEN
     IF why NOT IN ('cancelled','redirect_mismatch','invalid_client','missing_refresh','missing_scope',
       'grant_expired','unavailable') AND NOT (k='google' AND why='not_tester') THEN RAISE insufficient_privilege; END IF;
     IF app.mail_operator() IS NULL THEN RETURN true; END IF;
     name:=k||'.attempt';
     IF k='google' THEN
       -- A late failure cannot overwrite a newer start.
       UPDATE app.oauth_check c SET reason=why,request_hash=NULL,checked_at=at_ms
       WHERE c.step=name AND c.epoch=app.config('epoch')::uuid AND c.revision=stamp
         AND c.request_hash=observe_oauth.request_hash;
       RETURN true;
     END IF;
   ELSIF part='answer' THEN RAISE insufficient_privilege;
   ELSE
     DELETE FROM app.oauth_check c WHERE c.step=k||'.grant' OR
       (c.step=k||'.attempt' AND (c.request_hash IS NULL OR c.request_hash=observe_oauth.request_hash));
   END IF;
 ELSIF part='grant' THEN
   IF why IS NULL OR why NOT IN ('client_changed','invalid_client') THEN RAISE insufficient_privilege; END IF;
 ELSIF k<>'google' OR part NOT IN ('search_console','analytics_admin','analytics_data')
   OR (why IS NOT NULL AND why<>(part||'_disabled')) THEN RAISE insufficient_privilege;
 END IF;
 INSERT INTO app.oauth_check(step,epoch,revision,request_hash,reason,checked_at)
 VALUES(name,app.config('epoch')::uuid,stamp,CASE WHEN part='attempt' THEN observe_oauth.request_hash END,why,at_ms)
 ON CONFLICT(step) DO UPDATE SET epoch=excluded.epoch,revision=excluded.revision,request_hash=excluded.request_hash,
   reason=excluded.reason,checked_at=excluded.checked_at
 WHERE (oauth_check.epoch,oauth_check.revision,oauth_check.reason) IS DISTINCT FROM
   (excluded.epoch,excluded.revision,excluded.reason) OR why IS NOT NULL OR part='attempt';
 RETURN true;
END $$;

-- Same transaction as register_google or renew_google. Bind only the exact
-- account just sealed by its owner, never a shared account of somebody else.
CREATE FUNCTION app.oauth_account(account_id uuid,kind text,login text,client text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.google_account a SET client_id=client
 WHERE session_user='cf_app' AND app.ready() AND app.session_digest() IS NOT NULL
   AND a.epoch=app.config('epoch')::uuid AND a.organization_id=app.config('org')::uuid
   AND a.user_id=app.config('actor') AND a.id=account_id AND a.provider=kind
   AND a.sealed=login AND length(client) BETWEEN 1 AND 256;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 -- The index checks that stopped for want of this sign-in go on.
 UPDATE data.index_monitor m SET reason=NULL FROM data.google_binding g
 WHERE g.account=account_id AND m.source=g.source AND m.reason='access';
END $$;

REVOKE ALL ON FUNCTION app.oauth_legacy(text),app.oauth_bind_legacy(text,jsonb),
 app.oauth_impact(text,text),app.change_oauth(text,int,jsonb,text,text,jsonb),
 app.oauth_checks(text,text),app.observe_oauth(text,text,text,uuid,int,text,text),
 app.oauth_account(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.oauth_legacy(text),app.oauth_bind_legacy(text,jsonb),
 app.oauth_impact(text,text),app.change_oauth(text,int,jsonb,text,text,jsonb),
 app.oauth_checks(text,text),app.observe_oauth(text,text,text,uuid,int,text,text),
 app.oauth_account(uuid,text,text,text) TO cf_app;

-- Only the web process exchanges Google and Bing credentials.
DO $$
DECLARE source text; marker text:=$a$session_user<>'cf_agent' OR p.kind IN ('openrouter','dataforseo')$a$;
BEGIN
 source:=pg_get_functiondef('app.provider_runtime()'::regprocedure);
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of app.provider_runtime'; END IF;
 EXECUTE replace(source,marker,'('||marker||$a$) AND (session_user='cf_app' OR p.kind NOT IN ('google','bing'))$a$);
END $$;
