-- The scope mcp opens a connection for one customer (ADR 0020). The token carries
-- no rights, they stand in app.grant_right and can change without a new sign-in.
-- It stays bound to its exact address, /mcp or /mcp/<customer>.
ALTER TABLE app.oauth_auth_request DROP CONSTRAINT oauth_auth_request_resource_check,ADD CONSTRAINT oauth_auth_request_resource_check
 CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$' AND length(resource)<=512);
ALTER TABLE app.oauth_code DROP CONSTRAINT oauth_code_resource_check,DROP CONSTRAINT oauth_code_scope_check,ADD CONSTRAINT oauth_code_resource_check
 CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$' AND length(resource)<=512),
 ADD CONSTRAINT oauth_code_scope_check CHECK (scope IN ('audit:read offline_access','mcp offline_access'));
ALTER TABLE app.oauth_access_token DROP CONSTRAINT oauth_access_token_resource_check,ADD CONSTRAINT oauth_access_token_resource_check
 CHECK (resource ~ '^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$' AND length(resource)<=512);
ALTER TABLE app.oauth_connection DROP CONSTRAINT oauth_connection_scope_check,ADD CONSTRAINT oauth_connection_scope_check
 CHECK (scope IN ('audit:read offline_access','mcp offline_access'));

-- Whether the person may still use at least one website of this access.
CREATE FUNCTION app.grant_alive(g app.access_grant) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.grant_owner(g) AND EXISTS(SELECT FROM (SELECT g.workspace_id AS id WHERE g.customer_id IS NULL
     UNION ALL SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=g.id) w
   CROSS JOIN LATERAL app.authority(g.user_id,w.id) a
   WHERE a.org=g.organization_id AND (g.customer_id IS NULL OR a.customer=g.customer_id)) $$;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('app.oauth_begin_authorize(text,text,text,text,text,text,text,text,bigint)',$a$'^https?://[^/@?#[:space:]]+/mcp$'$a$,
   $a$'^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$'$a$),
  -- The screen for one website cannot answer a request for a connection.
  ('app.oauth_decide_request(text,text,uuid,uuid,text,boolean,jsonb,integer,text,text,bigint)','WHERE r.request_hash=p_request_hash
 FOR UPDATE OF r;','WHERE r.request_hash=p_request_hash AND (p_decision=''deny'' OR r.scope<>''mcp offline_access'')
 FOR UPDATE OF r;'),
  ('app.oauth_lookup_token(text,text)','AND g.scope=''audit:read''','AND g.scope IN (''audit:read'',''mcp'')'),
  ('app.oauth_exchange_code(text,text,text,text,text,text,text,text,text,integer,bigint)','NOT EXISTS(
   SELECT FROM app.authority(v_grant.user_id, v_grant.workspace_id) a
   JOIN app.membership m ON m.user_id=v_grant.user_id AND m.organization_id=a.org AND m.role=''owner'' AND m.active
   WHERE a.site=v_grant.workspace_id AND a.org=v_grant.organization_id
 )','NOT app.grant_alive(v_grant)'),
  ('app.oauth_refresh(text,text,text,text,text,text,text,text,integer,bigint)','NOT EXISTS(
      SELECT FROM app.authority(v_grant.user_id, v_grant.workspace_id) a
      JOIN app.membership m ON m.user_id=v_grant.user_id AND m.organization_id=a.org AND m.role=''owner'' AND m.active
      WHERE a.site=v_grant.workspace_id AND a.org=v_grant.organization_id
    )','NOT app.grant_alive(v_grant)'),
  ('app.oauth_refresh(text,text,text,text,text,text,text,text,integer,bigint)','v_tok NOT IN (''audit:read'',''offline_access'')',
   'NOT v_tok=ANY(string_to_array(v_conn.scope,'' ''))'),
  -- A connection ends after 90 days without use instead of 30.
  ('app.oauth_exchange_code(text,text,text,text,text,text,text,text,text,integer,bigint)','clock_timestamp()+p_refresh_ttl_ms*interval ''1 millisecond''',
   'clock_timestamp()+CASE WHEN v_grant.customer_id IS NULL THEN p_refresh_ttl_ms*interval ''1 millisecond'' ELSE interval ''90 days'' END'),
  ('app.oauth_refresh(text,text,text,text,text,text,text,text,integer,bigint)','clock_timestamp()+p_refresh_ttl_ms*interval ''1 millisecond''',
   'clock_timestamp()+CASE WHEN v_grant.customer_id IS NULL THEN p_refresh_ttl_ms*interval ''1 millisecond'' ELSE interval ''90 days'' END')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- Approves a request of a program with a connection. ask is the input of app.create_connection.
CREATE FUNCTION app.oauth_connect_request(request text,team uuid,ask jsonb,salt text,code text,code_until bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); r app.oauth_auth_request; client app.oauth_client; result jsonb;
 key_id uuid:=gen_random_uuid();
BEGIN
 IF (request ~ '^[a-f0-9]{64}$' AND code ~ '^[a-f0-9]{64}$') IS NOT TRUE OR salt IS NULL OR code_until IS NULL THEN RAISE insufficient_privilege; END IF;
 -- Websites first, like every other change of a connection.
 IF app.connection_sites(who,team,(ask->>'customerId')::uuid,ask->'sites') IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO r FROM app.oauth_auth_request x WHERE x.request_hash=request AND x.scope='mcp offline_access' FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF r.consumed_at IS NOT NULL OR r.expires_at<=clock_timestamp() THEN RETURN '{"error":"expired"}'; END IF;
 SELECT * INTO STRICT client FROM app.oauth_client c WHERE c.client_id=r.client_id;
 result:=app.write_connection(who,team,ask-'requestId','mcp',key_id,r.resource,
   'oauth:'||encode(sha256(convert_to(key_id::text||':'||salt,'UTF8')),'hex'));
 IF result ? 'error' THEN RETURN result; END IF;
 UPDATE app.oauth_auth_request SET consumed_at=clock_timestamp() WHERE request_hash=request;
 INSERT INTO app.oauth_connection(grant_id,client_id,client_name,epoch,family_id,scope)
   VALUES(key_id,r.client_id,client.client_name,app.config('epoch')::uuid,gen_random_uuid(),'mcp offline_access');
 INSERT INTO app.oauth_code(code_hash,grant_id,client_id,redirect_uri,resource,scope,code_challenge,expires_at)
   VALUES(code,key_id,r.client_id,r.redirect_uri,r.resource,'mcp offline_access',r.code_challenge,to_timestamp(code_until/1000.0));
 RETURN jsonb_build_object('connection',result,'redirect_uri',r.redirect_uri,'state',r.state);
END $$;
-- Everybody may register a program and open the consent page. What led to no connection goes again.
CREATE FUNCTION app.sweep_oauth() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.oauth_auth_request WHERE request_hash IN (SELECT request_hash FROM app.oauth_auth_request
  WHERE expires_at<clock_timestamp()-interval '1 day' ORDER BY expires_at LIMIT 5000 FOR UPDATE SKIP LOCKED);
 DELETE FROM app.oauth_client WHERE client_id IN (SELECT c.client_id FROM app.oauth_client c
  WHERE c.created_at<clock_timestamp()-interval '30 days'
   AND NOT EXISTS(SELECT FROM app.oauth_connection x WHERE x.client_id=c.client_id)
   AND NOT EXISTS(SELECT FROM app.oauth_auth_request x WHERE x.client_id=c.client_id)
  ORDER BY c.created_at LIMIT 1000 FOR UPDATE SKIP LOCKED);
END $$;
CREATE INDEX oauth_client_age ON app.oauth_client(created_at);
CREATE INDEX oauth_auth_request_client ON app.oauth_auth_request(client_id);
REVOKE ALL ON FUNCTION app.sweep_oauth(),app.grant_alive(app.access_grant),app.oauth_connect_request(text,uuid,jsonb,text,text,bigint) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.sweep_oauth() TO cf_worker;
GRANT EXECUTE ON FUNCTION app.oauth_connect_request(text,uuid,jsonb,text,text,bigint) TO cf_app;
