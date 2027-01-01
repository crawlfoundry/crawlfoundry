ALTER TABLE app.installation ADD COLUMN chatgpt_host uuid, ADD COLUMN chatgpt_client text;
ALTER TABLE app.chat_turn ADD COLUMN ai_way text, ADD COLUMN plan_id uuid;

GRANT SELECT(ai_way) ON app.chat_turn TO cf_app;

CREATE TABLE app.chatgpt_link (
 user_id text PRIMARY KEY CONSTRAINT chatgpt_link_user_id_user_id_fk REFERENCES auth."user"(id) ON DELETE CASCADE,
 pending jsonb, plan_id uuid, sealed text, expires_at bigint, model text, reason text,
 day integer NOT NULL DEFAULT 0, requests integer NOT NULL DEFAULT 0
);
CREATE TABLE jobs.plan_text (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL CONSTRAINT plan_text_workspace_id_workspace_id_fk REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL CONSTRAINT plan_text_organization_id_organization_id_fk REFERENCES app.organization(id),
 actor text NOT NULL, session_hash text NOT NULL, access_stamp text NOT NULL,
 way text NOT NULL, plan_id uuid NOT NULL, source text NOT NULL, review_id uuid,
 created_at bigint NOT NULL, result text, reason text
);
CREATE INDEX plan_text_site ON jobs.plan_text(workspace_id,created_at);
ALTER TABLE app.chatgpt_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chatgpt_link FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs.plan_text ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.plan_text FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.chatgpt_link TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON jobs.plan_text TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.chatgpt_link,jobs.plan_text FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,note)
 SELECT max(position)+1,'app.chatgpt_link','erase',NULL,NULL,'user_id=$1','' FROM app.erasure_rule;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,note)
 SELECT max(position)+1,'jobs.plan_text','erase','workspace_id=$1','organization_id=$1','actor=$1',''
 FROM app.erasure_rule;

CREATE FUNCTION app.ai_actor() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.personal_actor() WHERE session_user='cf_app' AND app.channel()='app'
   AND app.config('credential')::jsonb-ARRAY['kind','sessionId','subject','name','expectedAccess']='{}'::jsonb
$$;
REVOKE ALL ON FUNCTION app.ai_actor() FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION app.chatgpt_person() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.mail_operator() WHERE session_user='cf_app' AND app.channel()='app'
 AND app.ai_actor()=app.mail_operator() AND app.service_mode()='selfhost'
 AND app.account_open(app.mail_operator()) AND app.person_closure(app.mail_operator()) IS NULL
$$;

CREATE FUNCTION app.chatgpt_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('operator',owner IS NOT NULL,'planId',l.plan_id,'model',l.model,
   'reason',coalesce(l.reason,CASE WHEN l.day=billing.now_ms()/86400000 AND l.requests>=100 THEN 'daily_limit' END))
 FROM (SELECT app.chatgpt_person() AS owner) p LEFT JOIN app.chatgpt_link l ON l.user_id=p.owner
$$;

-- Only the owner can start a login. Replace the previous challenge, never the active account.
CREATE FUNCTION app.chatgpt_login(op text,v jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.chatgpt_person(); l app.chatgpt_link; host uuid; client text;
BEGIN
 IF who IS NULL OR app.operator_change() IS DISTINCT FROM who THEN RAISE insufficient_privilege; END IF;
 IF op='start' THEN
   UPDATE app.installation SET chatgpt_host=gen_random_uuid()
    WHERE operator_id=who AND service_mode='selfhost' AND chatgpt_host IS NULL;
 END IF;
 SELECT chatgpt_host,chatgpt_client INTO host,client FROM app.installation
 WHERE operator_id=who AND service_mode='selfhost';
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF op='start' THEN
   INSERT INTO app.chatgpt_link(user_id,pending) VALUES(who,
    jsonb_build_object('hash',v->>'hash','sealed',v->>'sealed','session',app.session_digest(),
      'until',billing.now_ms()+300000))
   ON CONFLICT(user_id) DO UPDATE SET pending=excluded.pending
     WHERE chatgpt_link.plan_id IS NULL OR chatgpt_link.reason='reconnect';
   IF NOT FOUND THEN RAISE SQLSTATE 'CF410'; END IF;
   RETURN jsonb_build_object('host',host,'client',client);
 END IF;
 SELECT * INTO l FROM app.chatgpt_link WHERE user_id=who FOR UPDATE;
 IF op='revoking' THEN
   RETURN jsonb_build_object('sealed',l.sealed,'client',client,'host',host);
 ELSIF op='disconnect' THEN
   UPDATE app.chatgpt_link SET pending=NULL,plan_id=NULL,sealed=NULL,expires_at=NULL,model=NULL,reason=NULL
    WHERE user_id=who;
   RETURN '{}'::jsonb;
 END IF;
 IF (l.pending->>'hash'=v->>'hash' AND l.pending->>'session'=app.session_digest()
     AND (l.pending->>'until')::bigint>billing.now_ms()) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF op='pending' THEN
   IF l.pending ? 'used' THEN RAISE insufficient_privilege; END IF;
   UPDATE app.chatgpt_link SET pending=(pending-'sealed')||'{"used":true}'::jsonb WHERE user_id=who;
   RETURN jsonb_build_object('host',host,'client',client,'sealed',l.pending->>'sealed');
 ELSIF l.pending->>'used' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege;
 ELSIF op='finish' THEN
   IF client IS NOT NULL AND client IS DISTINCT FROM v->>'client' THEN RAISE insufficient_privilege; END IF;
   UPDATE app.installation SET chatgpt_client=v->>'client' WHERE operator_id=who AND chatgpt_host=host;
   UPDATE app.chatgpt_link SET pending=NULL,plan_id=gen_random_uuid(),sealed=v->>'sealed',
    expires_at=(v->>'expiresAt')::bigint,model=v->>'model',reason=NULL WHERE user_id=who;
 ELSIF op='cancel' THEN
   UPDATE app.chatgpt_link SET pending=NULL WHERE user_id=who;
 ELSE RAISE insufficient_privilege;
 END IF;
 RETURN '{}'::jsonb;
END $$;

-- A live turn or the operator session must own the row even on refresh and failure.
CREATE FUNCTION app.chatgpt_access(op text,v jsonb,lease jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; l app.chatgpt_link; today integer:=billing.now_ms()/86400000; host uuid; client text;
BEGIN
 IF session_user='cf_agent' AND lease IS NOT NULL THEN
   who:=lease->>'subject';
   IF (jobs.chat_check(lease||'{"check":"only"}'::jsonb,false)
       @> jsonb_build_object('way','chatgpt_plan','planId',v->>'planId')) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
 ELSIF session_user='cf_app' AND lease IS NULL THEN who:=app.chatgpt_person();
 ELSE RAISE insufficient_privilege;
 END IF;
 SELECT chatgpt_host,chatgpt_client INTO host,client FROM app.installation
   WHERE service_mode='selfhost' AND operator_id=who AND app.ready();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO l FROM app.chatgpt_link WHERE user_id=who AND plan_id=(v->>'planId')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF op='failure' AND v->>'reason' IN ('quota','reconnect','ineligible','unavailable') THEN
   UPDATE app.chatgpt_link SET reason=v->>'reason' WHERE user_id=who AND plan_id=l.plan_id
     AND (reason IS NULL OR reason='unavailable' OR v->>'reason'='reconnect');
 ELSIF op='refresh' THEN
   UPDATE app.chatgpt_link SET sealed=v->>'sealed',expires_at=(v->>'expiresAt')::bigint
     WHERE user_id=who AND plan_id=l.plan_id;
 ELSIF op='resume' AND session_user='cf_app' THEN
   UPDATE app.chatgpt_link SET reason=NULL WHERE user_id=who AND plan_id=l.plan_id
     AND reason IN ('quota','unavailable');
 ELSIF op IN ('models','request') THEN
   IF op='request' THEN
     IF app.ai_choice(who) IS DISTINCT FROM 'chatgpt_plan' OR l.reason IS NOT NULL OR (l.day=today AND l.requests>=100) THEN RETURN NULL; END IF;
     UPDATE app.chatgpt_link SET day=today,requests=CASE WHEN day=today THEN requests+1 ELSE 1 END
       WHERE user_id=who AND plan_id=l.plan_id;
   ELSIF session_user<>'cf_app' OR l.reason IN ('ineligible','reconnect') THEN RETURN NULL;
   END IF;
   RETURN jsonb_build_object('host',host,'client',client,'sealed',l.sealed,
     'model',l.model,'expiresAt',l.expires_at);
 ELSE RAISE insufficient_privilege;
 END IF;
 RETURN '{}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION app.chatgpt_person(),app.chatgpt_status(),app.chatgpt_login(text,jsonb),
 app.chatgpt_access(text,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chatgpt_status(),app.chatgpt_login(text,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION app.chatgpt_access(text,jsonb,jsonb) TO cf_app;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION app.chatgpt_access(text,jsonb,jsonb) TO cf_agent;
 END IF;
END $$;
