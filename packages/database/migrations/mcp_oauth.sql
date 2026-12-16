-- Add OAuth 2.1 client registration, authorization requests, codes, rotating
-- refresh tokens and short-lived access tokens bound to app.access_grant rows.
-- Static durable keys in app.access_grant keep working alongside OAuth grants,
-- while all grant locks, revocations and authority invalidations apply equally.

CREATE TABLE app.oauth_client (
 client_id text PRIMARY KEY CHECK (client_id ~ '^cfc_[a-f0-9]{32}$'),
 client_name text NOT NULL CHECK (client_name <> '' AND length(client_name) <= 80 AND client_name !~ '[[:cntrl:]]'),
 client_secret_hash text CHECK (client_secret_hash IS NULL OR client_secret_hash ~ '^[a-f0-9]{64}$'),
 token_endpoint_auth_method text NOT NULL CHECK (token_endpoint_auth_method IN ('none','client_secret_post','client_secret_basic')),
 redirect_uris jsonb NOT NULL CHECK (jsonb_typeof(redirect_uris)='array' AND jsonb_array_length(redirect_uris) BETWEEN 1 AND 10),
 grant_types jsonb NOT NULL CHECK (jsonb_typeof(grant_types)='array'),
 response_types jsonb NOT NULL CHECK (jsonb_typeof(response_types)='array'),
 scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 256),
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT oauth_client_secret_pair CHECK (
   (token_endpoint_auth_method='none' AND client_secret_hash IS NULL)
   OR (token_endpoint_auth_method IN ('client_secret_post','client_secret_basic') AND client_secret_hash IS NOT NULL)
 )
);
ALTER TABLE app.oauth_client ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_client FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_client TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE app.oauth_auth_request (
 request_hash text PRIMARY KEY CHECK (request_hash ~ '^[a-f0-9]{64}$'),
 client_id text NOT NULL REFERENCES app.oauth_client(client_id) ON DELETE CASCADE,
 redirect_uri text NOT NULL CHECK (length(redirect_uri) BETWEEN 1 AND 512),
 resource text NOT NULL CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp$' AND length(resource) <= 512),
 scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 256),
 state text CHECK (state IS NULL OR (length(state) BETWEEN 1 AND 512 AND state !~ '[[:cntrl:]]')),
 code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
 code_challenge_method text NOT NULL CHECK (code_challenge_method='S256'),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX oauth_auth_request_expires ON app.oauth_auth_request(expires_at);
ALTER TABLE app.oauth_auth_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_auth_request FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_auth_request TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE app.oauth_connection (
 grant_id uuid PRIMARY KEY REFERENCES app.access_grant(id) ON DELETE CASCADE,
 client_id text NOT NULL REFERENCES app.oauth_client(client_id),
 client_name text NOT NULL CHECK (client_name <> '' AND length(client_name) <= 80 AND client_name !~ '[[:cntrl:]]'),
 epoch uuid NOT NULL,
 family_id uuid NOT NULL UNIQUE,
 scope text NOT NULL CHECK (scope='audit:read offline_access'),
 revoked boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX oauth_connection_client ON app.oauth_connection(client_id, created_at);
ALTER TABLE app.oauth_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_connection FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_connection TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE app.oauth_code (
 code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
 grant_id uuid NOT NULL REFERENCES app.oauth_connection(grant_id) ON DELETE CASCADE,
 client_id text NOT NULL REFERENCES app.oauth_client(client_id),
 redirect_uri text NOT NULL CHECK (length(redirect_uri) BETWEEN 1 AND 512),
 resource text NOT NULL CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp$' AND length(resource) <= 512),
 scope text NOT NULL CHECK (scope='audit:read offline_access'),
 code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX oauth_code_grant ON app.oauth_code(grant_id);
ALTER TABLE app.oauth_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_code FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_code TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE app.oauth_refresh_token (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 grant_id uuid NOT NULL REFERENCES app.oauth_connection(grant_id) ON DELETE CASCADE,
 family_id uuid NOT NULL,
 parent_id uuid REFERENCES app.oauth_refresh_token(id),
 token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 revoked boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX oauth_refresh_token_grant ON app.oauth_refresh_token(grant_id);
CREATE INDEX oauth_refresh_token_family ON app.oauth_refresh_token(family_id);
ALTER TABLE app.oauth_refresh_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_refresh_token FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_refresh_token TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE app.oauth_access_token (
 token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
 grant_id uuid NOT NULL REFERENCES app.oauth_connection(grant_id) ON DELETE CASCADE,
 resource text NOT NULL CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp$' AND length(resource) <= 512),
 epoch uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 revoked boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX oauth_access_token_grant ON app.oauth_access_token(grant_id);
ALTER TABLE app.oauth_access_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.oauth_access_token FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.oauth_access_token TO cf_migrate USING (true) WITH CHECK (true);

-- Cascade any grant revocation (owner revoke, membership/role/assignment change,
-- workspace update or policy change) into OAuth connection and tokens.
CREATE FUNCTION app.oauth_cascade_revoke() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.revoked AND NOT OLD.revoked THEN
   UPDATE app.oauth_connection SET revoked=true WHERE grant_id=NEW.id AND NOT revoked;
   UPDATE app.oauth_refresh_token SET revoked=true WHERE grant_id=NEW.id AND NOT revoked;
   UPDATE app.oauth_access_token SET revoked=true WHERE grant_id=NEW.id AND NOT revoked;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER oauth_grant_revoked AFTER UPDATE OF revoked ON app.access_grant
 FOR EACH ROW WHEN (NEW.revoked AND NOT OLD.revoked)
 EXECUTE FUNCTION app.oauth_cascade_revoke();

-- Static keys resolve by 64-hex token_hash; OAuth access tokens resolve by
-- 'oauth:<grant_id>:<token_hash>' while preserving live owner authority.
CREATE OR REPLACE FUNCTION app.identity()
RETURNS TABLE(actor text, granted_site uuid, granted_org uuid, binding text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH c AS (SELECT app.config('credential')::jsonb AS value)
 SELECT s."userId", NULL::uuid, NULL::uuid, 'user:'||s."userId"
 FROM auth.session s,c WHERE session_user='cf_app' AND app.ready() AND c.value->>'kind'='session'
   AND c.value->>'sessionId'=s.id AND c.value->>'subject'=s."userId" AND s."expiresAt">statement_timestamp()
 UNION ALL
 SELECT g.user_id,g.workspace_id,g.organization_id,'grant:'||g.id::text
 FROM app.access_grant g,c WHERE session_user='cf_app' AND app.ready()
   AND (c.value->>'digest') ~ '^[a-f0-9]{64}$'
   AND g.kind=c.value->>'kind' AND g.token_hash=c.value->>'digest' AND g.client=c.value->>'client'
   AND g.resource=c.value->>'resource' AND g.scope='audit:read' AND NOT g.revoked
   AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp()
 UNION ALL
 SELECT g.user_id,g.workspace_id,g.organization_id,'grant:'||g.id::text
 FROM app.oauth_access_token t
 JOIN app.oauth_connection oc ON oc.grant_id=t.grant_id
 JOIN app.access_grant g ON g.id=t.grant_id
 JOIN app.membership m ON m.user_id=g.user_id AND m.organization_id=g.organization_id
 CROSS JOIN c
 WHERE session_user='cf_app' AND app.ready()
   AND c.value->>'kind'='mcp'
   AND c.value->>'digest' ~ '^oauth:[0-9a-f-]{36}:[a-f0-9]{64}$'
   AND t.grant_id::text=split_part(c.value->>'digest',':',2)
   AND t.token_hash=split_part(c.value->>'digest',':',3)
   AND g.kind='mcp' AND g.client=c.value->>'client'
   AND t.resource=c.value->>'resource' AND g.resource=c.value->>'resource'
   AND g.scope='audit:read'
   AND NOT t.revoked AND NOT oc.revoked AND NOT g.revoked
   AND t.epoch::text=app.config('epoch') AND oc.epoch::text=app.config('epoch') AND g.epoch::text=app.config('epoch')
   AND t.expires_at>statement_timestamp() AND g.expires_at>statement_timestamp()
   AND m.active AND m.role='owner'
$$;

CREATE FUNCTION app.oauth_register_client(
 p_client_id text,
 p_client_name text,
 p_secret_hash text,
 p_auth_method text,
 p_redirect_uris jsonb,
 p_grant_types jsonb,
 p_response_types jsonb,
 p_scope text,
 p_metadata jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued_at bigint:=floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p_client_id !~ '^cfc_[a-f0-9]{32}$'
    OR p_client_name IS NULL OR p_client_name='' OR length(p_client_name)>80 OR p_client_name ~ '[[:cntrl:]]'
    OR p_auth_method NOT IN ('none','client_secret_post','client_secret_basic')
    OR ((p_auth_method='none') IS DISTINCT FROM (p_secret_hash IS NULL))
    OR (p_secret_hash IS NOT NULL AND p_secret_hash !~ '^[a-f0-9]{64}$')
    OR jsonb_typeof(p_redirect_uris) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_redirect_uris) NOT BETWEEN 1 AND 10
    OR jsonb_typeof(p_grant_types) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_response_types) IS DISTINCT FROM 'array'
    OR p_scope IS NULL OR length(p_scope) NOT BETWEEN 1 AND 256
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.oauth_client(client_id,client_name,client_secret_hash,token_endpoint_auth_method,
   redirect_uris,grant_types,response_types,scope,metadata)
 VALUES(p_client_id,p_client_name,p_secret_hash,p_auth_method,p_redirect_uris,p_grant_types,
   p_response_types,p_scope,coalesce(p_metadata,'{}'::jsonb));
 RETURN jsonb_build_object('client_id',p_client_id,'client_id_issued_at',issued_at);
END $$;

CREATE FUNCTION app.oauth_begin_authorize(
 p_request_hash text,
 p_client_id text,
 p_redirect_uri text,
 p_resource text,
 p_scope text,
 p_state text,
 p_code_challenge text,
 p_code_challenge_method text,
 p_expires_at bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_client app.oauth_client;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p_request_hash !~ '^[a-f0-9]{64}$' OR p_client_id !~ '^cfc_[a-f0-9]{32}$'
    OR p_redirect_uri IS NULL OR length(p_redirect_uri) NOT BETWEEN 1 AND 512
    OR p_resource !~ '^https?://[^/@?#[:space:]]+/mcp$' OR length(p_resource)>512
    OR p_scope IS NULL OR length(p_scope) NOT BETWEEN 1 AND 256
    OR (p_state IS NOT NULL AND (length(p_state) NOT BETWEEN 1 AND 512 OR p_state ~ '[[:cntrl:]]'))
    OR p_code_challenge !~ '^[A-Za-z0-9_-]{43,128}$' OR p_code_challenge_method IS DISTINCT FROM 'S256'
    OR p_expires_at IS NULL OR to_timestamp(p_expires_at/1000.0)<=clock_timestamp()
 THEN RETURN jsonb_build_object('error','invalid_request'); END IF;
 SELECT * INTO v_client FROM app.oauth_client WHERE client_id=p_client_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid_client'); END IF;
 IF NOT EXISTS(SELECT FROM jsonb_array_elements_text(v_client.redirect_uris) u(uri) WHERE u.uri=p_redirect_uri) THEN
   RETURN jsonb_build_object('error','invalid_redirect_uri');
 END IF;
 INSERT INTO app.oauth_auth_request(request_hash,client_id,redirect_uri,resource,scope,state,
   code_challenge,code_challenge_method,expires_at)
 VALUES(p_request_hash,p_client_id,p_redirect_uri,p_resource,p_scope,p_state,
   p_code_challenge,p_code_challenge_method,to_timestamp(p_expires_at/1000.0));
 RETURN jsonb_build_object('ok',true,'client_name',v_client.client_name);
END $$;

CREATE FUNCTION app.oauth_preview_request(p_request_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN r.request_hash IS NULL THEN jsonb_build_object('error','not_found')
   WHEN r.consumed_at IS NOT NULL OR r.expires_at<=statement_timestamp() THEN jsonb_build_object('error','expired')
   ELSE jsonb_build_object(
     'clientId',r.client_id,
     'clientName',c.client_name,
     'redirectUri',r.redirect_uri,
     'resource',r.resource,
     'scope',r.scope,
     'expiresAt',floor(extract(epoch FROM r.expires_at)*1000)::bigint
   ) END
 FROM app.identity() i
 LEFT JOIN app.oauth_auth_request r ON r.request_hash=p_request_hash
 LEFT JOIN app.oauth_client c ON c.client_id=r.client_id
 WHERE session_user='cf_app' AND app.ready()
   AND coalesce(app.config('credential')::jsonb->>'kind','')='session'
   AND i.granted_site IS NULL AND p_request_hash ~ '^[a-f0-9]{64}$'
$$;

CREATE FUNCTION app.oauth_owner_sites() RETURNS TABLE(site uuid, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id, w.display_name
 FROM app.identity() id
 CROSS JOIN LATERAL app.authority(id.actor, NULL) a
 JOIN app.workspace w ON w.id=a.site
 JOIN app.membership m ON m.user_id=id.actor AND m.organization_id=a.org
 WHERE session_user='cf_app' AND id.granted_site IS NULL
   AND coalesce(app.config('credential')::jsonb->>'kind','')='session'
   AND m.active AND m.role='owner' AND a.writable
$$;

CREATE FUNCTION app.oauth_site_measurements(w uuid) RETURNS TABLE(feature text, binding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.feature,
   CASE WHEN v.source IS NULL THEN 'true'::jsonb ELSE to_jsonb(data.period_binding(s)) END
 FROM app.readable_measurements(w) v
 LEFT JOIN data.measurement_source s ON s.id=v.source
 WHERE session_user='cf_app' AND (v.source IS NULL OR data.period_management(s))
$$;

CREATE FUNCTION app.oauth_decide_request(
 p_request_hash text,
 p_decision text,
 p_workspace_id uuid,
 p_organization_id uuid,
 p_domain text,
 p_market boolean,
 p_approvals jsonb,
 p_lifetime_days integer,
 p_grant_salt text,
 p_code_hash text,
 p_code_expires_at bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 subject text;
 v_req record;
 team uuid;
 key_id uuid:=gen_random_uuid();
 family uuid:=gen_random_uuid();
 until_at timestamptz;
 v_slug text;
 v_handle text;
 chosen record;
 source_id uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready()
    OR coalesce(app.config('credential')::jsonb->>'kind','')<>'session'
    OR p_request_hash !~ '^[a-f0-9]{64}$' OR p_decision NOT IN ('approve','deny')
 THEN RAISE insufficient_privilege; END IF;
 SELECT id.actor INTO subject FROM app.identity() id WHERE id.granted_site IS NULL;
 IF subject IS NULL THEN RAISE insufficient_privilege; END IF;

 IF p_decision='approve' THEN
   IF p_workspace_id IS NULL OR p_organization_id IS NULL OR p_domain IS NULL
      OR p_grant_salt IS NULL OR p_code_hash !~ '^[a-f0-9]{64}$'
      OR p_code_expires_at IS NULL OR (p_lifetime_days IS NOT NULL AND p_lifetime_days NOT IN (30,90,365))
   THEN RAISE insufficient_privilege; END IF;
   PERFORM app.lock_management(p_workspace_id, true);
   SELECT a.org INTO team
   FROM app.authority(subject, p_workspace_id) a
   JOIN app.membership m ON m.user_id=subject AND m.organization_id=a.org AND m.role='owner' AND m.active
   WHERE a.site=p_workspace_id AND a.org=p_organization_id AND a.writable;
   IF team IS NULL OR NOT EXISTS(SELECT FROM app.workspace WHERE id=p_workspace_id AND domain=p_domain) THEN
     RAISE insufficient_privilege;
   END IF;
 END IF;

 SELECT r.*, c.client_name INTO v_req
 FROM app.oauth_auth_request r
 JOIN app.oauth_client c ON c.client_id=r.client_id
 WHERE r.request_hash=p_request_hash
 FOR UPDATE OF r;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF v_req.consumed_at IS NOT NULL OR v_req.expires_at<=clock_timestamp() THEN
   RETURN jsonb_build_object('error','expired');
 END IF;

 IF p_decision='deny' THEN
   UPDATE app.oauth_auth_request SET consumed_at=clock_timestamp() WHERE request_hash=p_request_hash;
   RETURN jsonb_build_object('decision','deny','redirect_uri',v_req.redirect_uri,'state',v_req.state);
 END IF;

 -- Abuse guard shared with durable keys: at most 20 live grants per person and website.
 IF (SELECT count(*) FROM app.access_grant g WHERE g.workspace_id=p_workspace_id AND g.user_id=subject
    AND g.expires_at>clock_timestamp() AND NOT g.revoked)>=20
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;

 UPDATE app.oauth_auth_request SET consumed_at=clock_timestamp() WHERE request_hash=p_request_hash;

 until_at:=CASE WHEN p_lifetime_days IS NULL THEN 'infinity'::timestamptz
   ELSE clock_timestamp()+p_lifetime_days*interval '1 day' END;
 v_slug:=btrim(regexp_replace(v_req.client_name,'[^A-Za-z0-9._-]+','-','g'),'.-');
 IF v_slug='' THEN v_slug:='oauth'; END IF;
 v_handle:=left(v_slug,71)||'.'||left(replace(key_id::text,'-',''),8);

 INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at)
 VALUES(key_id,subject,p_workspace_id,team,'mcp',v_handle,v_req.resource,'audit:read',
   'oauth:'||encode(sha256(convert_to(key_id::text||':'||p_grant_salt,'UTF8')),'hex'),
   app.config('epoch')::uuid,until_at);

 IF coalesce(p_market,false) THEN
   INSERT INTO app.market_reader(grant_id) VALUES(key_id);
 END IF;

 IF p_approvals IS NOT NULL THEN
   IF jsonb_typeof(p_approvals) IS DISTINCT FROM 'object' OR p_approvals='{}'::jsonb
      OR p_approvals-ARRAY['googleSearch','monitoring','visibility','content']<>'{}'::jsonb
   THEN RAISE insufficient_privilege; END IF;
   FOR chosen IN SELECT * FROM jsonb_each(p_approvals) LOOP
     SELECT v.source INTO source_id FROM app.readable_measurements(p_workspace_id) v
     LEFT JOIN data.measurement_source s ON s.id=v.source
     WHERE v.feature=chosen.key AND CASE WHEN v.source IS NULL THEN chosen.value='true'::jsonb
       ELSE to_jsonb(data.period_binding(s))=chosen.value AND data.period_management(s) END;
     IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
     INSERT INTO app.measurement_reader(grant_id,feature,source) VALUES(key_id,chosen.key,source_id);
   END LOOP;
 END IF;

 INSERT INTO app.oauth_connection(grant_id,client_id,client_name,epoch,family_id,scope)
 VALUES(key_id,v_req.client_id,v_req.client_name,app.config('epoch')::uuid,family,'audit:read offline_access');

 INSERT INTO app.oauth_code(code_hash,grant_id,client_id,redirect_uri,resource,scope,code_challenge,expires_at)
 VALUES(p_code_hash,key_id,v_req.client_id,v_req.redirect_uri,v_req.resource,'audit:read offline_access',
   v_req.code_challenge,to_timestamp(p_code_expires_at/1000.0));

 INSERT INTO app.system_event(at,event,actor,target)
 VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_created',subject,key_id);
 UPDATE app.workspace SET revision=revision+1 WHERE id=p_workspace_id;
 PERFORM pg_notify('cf_changes','');

 RETURN jsonb_build_object('decision','approve','grant_id',key_id,'redirect_uri',v_req.redirect_uri,'state',v_req.state);
END $$;

CREATE FUNCTION app.oauth_exchange_code(
 p_code_hash text,
 p_client_id text,
 p_auth_method text,
 p_secret_hash text,
 p_redirect_uri text,
 p_resource text,
 p_code_verifier text,
 p_access_hash text,
 p_refresh_hash text,
 p_access_ttl_sec integer,
 p_refresh_ttl_ms bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_code app.oauth_code;
 v_client app.oauth_client;
 v_conn app.oauth_connection;
 v_grant app.access_grant;
 v_computed text;
 v_access_exp timestamptz;
 v_refresh_exp timestamptz;
 v_expires_in integer;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p_code_hash !~ '^[a-f0-9]{64}$' OR p_client_id !~ '^cfc_[a-f0-9]{32}$'
    OR p_auth_method NOT IN ('none','client_secret_post','client_secret_basic')
    OR p_access_hash !~ '^[a-f0-9]{64}$' OR p_refresh_hash !~ '^[a-f0-9]{64}$'
    OR p_access_ttl_sec IS NULL OR p_access_ttl_sec<=0 OR p_refresh_ttl_ms IS NULL OR p_refresh_ttl_ms<=0
 THEN RETURN jsonb_build_object('error','invalid_request'); END IF;

 SELECT * INTO v_code FROM app.oauth_code WHERE code_hash=p_code_hash FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;

 SELECT * INTO v_client FROM app.oauth_client WHERE client_id=v_code.client_id;
 SELECT * INTO v_conn FROM app.oauth_connection WHERE grant_id=v_code.grant_id FOR UPDATE;
 SELECT * INTO v_grant FROM app.access_grant WHERE id=v_code.grant_id FOR UPDATE;

 IF p_client_id<>v_client.client_id OR v_client.token_endpoint_auth_method<>p_auth_method
    OR (v_client.token_endpoint_auth_method<>'none' AND (p_secret_hash IS NULL OR p_secret_hash<>v_client.client_secret_hash))
    OR (v_client.token_endpoint_auth_method='none' AND p_secret_hash IS NOT NULL)
 THEN RETURN jsonb_build_object('error','invalid_client'); END IF;

 -- Authorization code replay invalidates the whole grant and token chain.
 IF v_code.consumed_at IS NOT NULL THEN
   IF NOT v_grant.revoked THEN
     UPDATE app.access_grant SET revoked=true WHERE id=v_grant.id AND NOT revoked;
     INSERT INTO app.system_event(at,event,actor,target)
     VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_revoked',v_grant.user_id,v_grant.id);
     UPDATE app.workspace SET revision=revision+1 WHERE id=v_grant.workspace_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 IF v_code.expires_at<=clock_timestamp() OR v_code.redirect_uri IS DISTINCT FROM p_redirect_uri THEN
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 IF p_resource IS NOT NULL AND p_resource IS DISTINCT FROM v_code.resource THEN
   RETURN jsonb_build_object('error','invalid_target');
 END IF;

 IF p_code_verifier IS NULL OR p_code_verifier !~ '^[A-Za-z0-9._~-]{43,128}$' THEN
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;
 v_computed:=replace(replace(replace(rtrim(encode(sha256(convert_to(p_code_verifier,'UTF8')),'base64'),'='),'+','-'),'/','_'),E'\n','');
 IF v_computed IS DISTINCT FROM v_code.code_challenge THEN
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 IF v_conn.revoked OR v_grant.revoked OR v_grant.expires_at<=clock_timestamp() OR v_grant.epoch::text<>app.config('epoch') THEN
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 IF NOT EXISTS(
   SELECT FROM app.authority(v_grant.user_id, v_grant.workspace_id) a
   JOIN app.membership m ON m.user_id=v_grant.user_id AND m.organization_id=a.org AND m.role='owner' AND m.active
   WHERE a.site=v_grant.workspace_id AND a.org=v_grant.organization_id
 ) THEN
   UPDATE app.access_grant SET revoked=true WHERE id=v_grant.id AND NOT revoked;
   UPDATE app.workspace SET revision=revision+1 WHERE id=v_grant.workspace_id;
   PERFORM pg_notify('cf_changes','');
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 UPDATE app.oauth_code SET consumed_at=clock_timestamp() WHERE code_hash=p_code_hash;

 v_access_exp:=least(clock_timestamp()+p_access_ttl_sec*interval '1 second',v_grant.expires_at);
 v_refresh_exp:=least(clock_timestamp()+p_refresh_ttl_ms*interval '1 millisecond',v_grant.expires_at);
 v_expires_in:=greatest(1,floor(extract(epoch FROM (v_access_exp-clock_timestamp())))::integer);

 INSERT INTO app.oauth_refresh_token(grant_id,family_id,parent_id,token_hash,expires_at)
 VALUES(v_grant.id,v_conn.family_id,NULL,p_refresh_hash,v_refresh_exp);

 INSERT INTO app.oauth_access_token(token_hash,grant_id,resource,epoch,expires_at)
 VALUES(p_access_hash,v_grant.id,v_code.resource,v_grant.epoch,v_access_exp);

 RETURN jsonb_build_object('ok',true,'expires_in',v_expires_in,'scope',v_code.scope);
END $$;

CREATE FUNCTION app.oauth_refresh(
 p_refresh_hash text,
 p_client_id text,
 p_auth_method text,
 p_secret_hash text,
 p_resource text,
 p_scope text,
 p_new_access_hash text,
 p_new_refresh_hash text,
 p_access_ttl_sec integer,
 p_refresh_ttl_ms bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_rt app.oauth_refresh_token;
 v_conn app.oauth_connection;
 v_grant app.access_grant;
 v_client app.oauth_client;
 v_access_exp timestamptz;
 v_refresh_exp timestamptz;
 v_expires_in integer;
 v_tok text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p_refresh_hash !~ '^[a-f0-9]{64}$'
    OR (p_client_id IS NOT NULL AND p_client_id !~ '^cfc_[a-f0-9]{32}$')
    OR p_auth_method NOT IN ('none','client_secret_post','client_secret_basic')
    OR p_new_access_hash !~ '^[a-f0-9]{64}$' OR p_new_refresh_hash !~ '^[a-f0-9]{64}$'
    OR p_access_ttl_sec IS NULL OR p_access_ttl_sec<=0 OR p_refresh_ttl_ms IS NULL OR p_refresh_ttl_ms<=0
 THEN RETURN jsonb_build_object('error','invalid_request'); END IF;

 SELECT * INTO v_rt FROM app.oauth_refresh_token WHERE token_hash=p_refresh_hash FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;

 SELECT * INTO v_conn FROM app.oauth_connection WHERE grant_id=v_rt.grant_id FOR UPDATE;
 SELECT * INTO v_grant FROM app.access_grant WHERE id=v_rt.grant_id FOR UPDATE;
 SELECT * INTO v_client FROM app.oauth_client WHERE client_id=v_conn.client_id;

 IF (p_client_id IS NOT NULL AND p_client_id<>v_client.client_id)
    OR (v_client.token_endpoint_auth_method<>'none' AND (
      p_client_id IS DISTINCT FROM v_client.client_id
      OR v_client.token_endpoint_auth_method<>p_auth_method
      OR p_secret_hash IS NULL OR p_secret_hash<>v_client.client_secret_hash))
    OR (v_client.token_endpoint_auth_method='none' AND (p_auth_method<>'none' OR p_secret_hash IS NOT NULL))
 THEN RETURN jsonb_build_object('error','invalid_client'); END IF;

 -- Reuse or revoked token immediately invalidates the entire family and grant.
 IF v_rt.used_at IS NOT NULL OR v_rt.revoked OR v_conn.revoked OR v_grant.revoked THEN
   IF NOT v_grant.revoked THEN
     UPDATE app.access_grant SET revoked=true WHERE id=v_grant.id AND NOT revoked;
     INSERT INTO app.system_event(at,event,actor,target)
     VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_revoked',v_grant.user_id,v_grant.id);
     UPDATE app.workspace SET revision=revision+1 WHERE id=v_grant.workspace_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
   UPDATE app.oauth_connection SET revoked=true WHERE grant_id=v_grant.id AND NOT revoked;
   UPDATE app.oauth_refresh_token SET revoked=true WHERE family_id=v_rt.family_id AND NOT revoked;
   UPDATE app.oauth_access_token SET revoked=true WHERE grant_id=v_grant.id AND NOT revoked;
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 IF p_resource IS NOT NULL AND p_resource IS DISTINCT FROM v_grant.resource THEN
   RETURN jsonb_build_object('error','invalid_target');
 END IF;

 IF p_scope IS NOT NULL THEN
   FOR v_tok IN SELECT unnest(regexp_split_to_array(btrim(p_scope),'\s+')) LOOP
     IF v_tok<>'' AND v_tok NOT IN ('audit:read','offline_access') THEN
       RETURN jsonb_build_object('error','invalid_scope');
     END IF;
   END LOOP;
 END IF;

 IF v_rt.expires_at<=clock_timestamp() OR v_grant.expires_at<=clock_timestamp()
    OR v_grant.epoch::text<>app.config('epoch')
    OR NOT EXISTS(
      SELECT FROM app.authority(v_grant.user_id, v_grant.workspace_id) a
      JOIN app.membership m ON m.user_id=v_grant.user_id AND m.organization_id=a.org AND m.role='owner' AND m.active
      WHERE a.site=v_grant.workspace_id AND a.org=v_grant.organization_id
    )
 THEN
   UPDATE app.access_grant SET revoked=true WHERE id=v_grant.id AND NOT revoked;
   UPDATE app.workspace SET revision=revision+1 WHERE id=v_grant.workspace_id;
   PERFORM pg_notify('cf_changes','');
   RETURN jsonb_build_object('error','invalid_grant');
 END IF;

 UPDATE app.oauth_refresh_token SET used_at=clock_timestamp() WHERE id=v_rt.id;

 v_access_exp:=least(clock_timestamp()+p_access_ttl_sec*interval '1 second',v_grant.expires_at);
 v_refresh_exp:=least(clock_timestamp()+p_refresh_ttl_ms*interval '1 millisecond',v_grant.expires_at);
 v_expires_in:=greatest(1,floor(extract(epoch FROM (v_access_exp-clock_timestamp())))::integer);

 INSERT INTO app.oauth_refresh_token(grant_id,family_id,parent_id,token_hash,expires_at)
 VALUES(v_grant.id,v_conn.family_id,v_rt.id,p_new_refresh_hash,v_refresh_exp);

 INSERT INTO app.oauth_access_token(token_hash,grant_id,resource,epoch,expires_at)
 VALUES(p_new_access_hash,v_grant.id,v_grant.resource,v_grant.epoch,v_access_exp);

 RETURN jsonb_build_object('ok',true,'expires_in',v_expires_in,'scope',v_conn.scope);
END $$;

CREATE FUNCTION app.oauth_revoke_token(
 p_token_hash text,
 p_client_id text,
 p_auth_method text,
 p_secret_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_grant app.access_grant;
 v_conn app.oauth_connection;
 v_client app.oauth_client;
 v_grant_id uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p_token_hash !~ '^[a-f0-9]{64}$'
    OR (p_client_id IS NOT NULL AND p_client_id !~ '^cfc_[a-f0-9]{32}$')
    OR p_auth_method NOT IN ('none','client_secret_post','client_secret_basic')
 THEN RETURN jsonb_build_object('error','invalid_request'); END IF;

 SELECT rt.grant_id INTO v_grant_id FROM app.oauth_refresh_token rt WHERE rt.token_hash=p_token_hash;
 IF v_grant_id IS NULL THEN
   SELECT at.grant_id INTO v_grant_id FROM app.oauth_access_token at WHERE at.token_hash=p_token_hash;
 END IF;
 IF v_grant_id IS NULL THEN
   IF p_client_id IS NOT NULL AND p_auth_method<>'none' THEN
     SELECT * INTO v_client FROM app.oauth_client WHERE client_id=p_client_id;
     IF NOT FOUND OR v_client.token_endpoint_auth_method<>p_auth_method
        OR p_secret_hash IS NULL OR p_secret_hash<>v_client.client_secret_hash
     THEN RETURN jsonb_build_object('error','invalid_client'); END IF;
   END IF;
   RETURN jsonb_build_object('ok',true);
 END IF;

 SELECT * INTO v_conn FROM app.oauth_connection WHERE grant_id=v_grant_id FOR UPDATE;
 SELECT * INTO v_grant FROM app.access_grant WHERE id=v_grant_id FOR UPDATE;
 SELECT * INTO v_client FROM app.oauth_client WHERE client_id=v_conn.client_id;

 IF (p_client_id IS NOT NULL AND p_client_id<>v_client.client_id)
    OR (v_client.token_endpoint_auth_method<>'none' AND (
      p_client_id IS DISTINCT FROM v_client.client_id
      OR v_client.token_endpoint_auth_method<>p_auth_method
      OR p_secret_hash IS NULL OR p_secret_hash<>v_client.client_secret_hash))
    OR (v_client.token_endpoint_auth_method='none' AND (p_auth_method<>'none' OR p_secret_hash IS NOT NULL))
 THEN RETURN jsonb_build_object('error','invalid_client'); END IF;

 IF NOT v_grant.revoked THEN
   UPDATE app.access_grant SET revoked=true WHERE id=v_grant.id AND NOT revoked;
   INSERT INTO app.system_event(at,event,actor,target)
   VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_revoked',v_grant.user_id,v_grant.id);
   UPDATE app.workspace SET revision=revision+1 WHERE id=v_grant.workspace_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN jsonb_build_object('ok',true);
END $$;

CREATE FUNCTION app.oauth_lookup_token(p_token_hash text, p_resource text)
RETURNS TABLE(grant_id uuid, client text, resource text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id, g.client, t.resource
 FROM app.oauth_access_token t
 JOIN app.oauth_connection oc ON oc.grant_id=t.grant_id
 JOIN app.access_grant g ON g.id=t.grant_id
 JOIN app.membership m ON m.user_id=g.user_id AND m.organization_id=g.organization_id
 WHERE session_user='cf_app' AND app.ready()
   AND p_token_hash ~ '^[a-f0-9]{64}$'
   AND t.token_hash=p_token_hash
   AND t.resource=p_resource AND g.resource=p_resource
   AND g.kind='mcp' AND g.scope='audit:read'
   AND NOT t.revoked AND NOT oc.revoked AND NOT g.revoked
   AND t.epoch::text=app.config('epoch') AND oc.epoch::text=app.config('epoch') AND g.epoch::text=app.config('epoch')
   AND t.expires_at>statement_timestamp() AND g.expires_at>statement_timestamp()
   AND m.active AND m.role='owner'
$$;

CREATE FUNCTION app.oauth_connections(w uuid)
RETURNS TABLE(grant_id uuid, client_id text, client_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT oc.grant_id, oc.client_id, oc.client_name
 FROM app.access_grant g
 JOIN app.oauth_connection oc ON oc.grant_id=g.id
 WHERE session_user='cf_app' AND (app.preferences(w)->>'owner')::boolean
   AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid
   AND g.user_id=app.config('actor') AND g.scope='audit:read'
   AND g.epoch=app.config('epoch')::uuid AND NOT g.revoked AND NOT oc.revoked
   AND g.expires_at>statement_timestamp()
 ORDER BY oc.created_at DESC, oc.grant_id LIMIT 100
$$;

GRANT EXECUTE ON FUNCTION
 app.oauth_register_client(text,text,text,text,jsonb,jsonb,jsonb,text,jsonb),
 app.oauth_begin_authorize(text,text,text,text,text,text,text,text,bigint),
 app.oauth_preview_request(text),
 app.oauth_owner_sites(),
 app.oauth_site_measurements(uuid),
 app.oauth_decide_request(text,text,uuid,uuid,text,boolean,jsonb,integer,text,text,bigint),
 app.oauth_exchange_code(text,text,text,text,text,text,text,text,text,integer,bigint),
 app.oauth_refresh(text,text,text,text,text,text,text,text,integer,bigint),
 app.oauth_revoke_token(text,text,text,text),
 app.oauth_lookup_token(text,text),
 app.oauth_connections(uuid)
TO cf_app;
