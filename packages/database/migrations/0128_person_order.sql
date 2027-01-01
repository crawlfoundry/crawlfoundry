CREATE TABLE app.person_device (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner text NOT NULL CONSTRAINT person_device_owner_unique UNIQUE
   CONSTRAINT person_device_owner_user_id_fk REFERENCES auth."user"(id) ON DELETE CASCADE,
 epoch text NOT NULL,
 code_hash text CONSTRAINT person_device_code_hash_unique UNIQUE,
 code_until bigint, code_group text, code_session text, attempts integer NOT NULL DEFAULT 0,
 key_hash text CONSTRAINT person_device_key_hash_unique UNIQUE,
 key_until bigint, platform text, seen_at bigint, problem text
);
CREATE TABLE jobs.person_order (
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL CONSTRAINT person_order_organization_id_organization_id_fk REFERENCES app.organization(id),
 workspace_id uuid NOT NULL CONSTRAINT person_order_workspace_id_workspace_id_fk REFERENCES app.workspace(id) ON DELETE CASCADE,
 creator text NOT NULL,
 device_id uuid NOT NULL CONSTRAINT person_order_device_id_person_device_id_fk REFERENCES app.person_device(id) ON DELETE CASCADE,
 kind text NOT NULL, generation integer NOT NULL, state text NOT NULL,
 created_at bigint NOT NULL, expires_at bigint NOT NULL,
 request jsonb, seq integer NOT NULL DEFAULT 0, event jsonb, answer jsonb
);
CREATE INDEX person_device_queue ON jobs.person_order(device_id,state,created_at);
CREATE INDEX person_expiry ON jobs.person_order(expires_at);
ALTER TABLE app.person_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.person_device FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs.person_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.person_order FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.person_device TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON jobs.person_order TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.person_device,jobs.person_order FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'jobs.person_order','erase','workspace_id=$1','organization_id=$1','creator=$1','{}',''
 FROM app.erasure_rule;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.person_device','erase',NULL,NULL,'owner=$1','{}','' FROM app.erasure_rule;

CREATE FUNCTION app.starter_state(d app.person_device) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN d.key_hash IS NULL THEN NULL
   WHEN d.epoch IS DISTINCT FROM app.config('epoch') OR d.key_until<=billing.now_ms() THEN 'expired'
   WHEN d.seen_at<billing.now_ms()-45000 THEN 'offline'
   WHEN d.problem IS NOT NULL THEN d.problem
   WHEN EXISTS(SELECT FROM jobs.person_order WHERE device_id=d.id AND creator=d.owner
     AND state='running' AND expires_at>billing.now_ms()) THEN 'working'
   ELSE 'ready' END
$$;

CREATE FUNCTION app.starter_view() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.ai_actor(); d app.person_device;
BEGIN
 IF who IS NULL OR NOT app.account_open(who) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM app.person_device WHERE owner=who AND key_hash IS NOT NULL;
 RETURN jsonb_build_object('device',CASE WHEN d.id IS NOT NULL THEN jsonb_build_object(
   'id',d.id,'platform',d.platform,'seenAt',d.seen_at,'expiresAt',d.key_until,'state',app.starter_state(d)) END,
   'failures',coalesce((SELECT jsonb_agg(f.entry) FROM (
     SELECT jsonb_build_object('id',t.id,'reason',t.reason,'workspaceId',t.workspace_id) AS entry
     FROM jobs.plan_text t WHERE t.actor=who AND t.way='claude_computer' AND t.result='failed'
       AND t.reason IS NOT NULL AND t.created_at>billing.now_ms()-172800000
       AND EXISTS(SELECT FROM app.sites(t.workspace_id) s WHERE s.actor=who AND s.org=t.organization_id
         AND s.site=t.workspace_id AND s.writable)
     ORDER BY t.created_at DESC LIMIT 10) f),'[]'::jsonb),
   'orders',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'organizationId',p.organization_id,
     'workspaceId',p.workspace_id,'kind',p.kind,'generation',p.generation,'state',p.state,'expiresAt',p.expires_at)
     ORDER BY p.created_at) FROM jobs.person_order p WHERE p.device_id=d.id AND p.creator=who
     AND p.state IN ('waiting','running') AND p.expires_at>billing.now_ms()
     AND EXISTS(SELECT FROM app.sites(p.workspace_id) s WHERE s.actor=who AND s.org=p.organization_id
       AND s.site=p.workspace_id AND s.writable)),'[]'::jsonb));
END $$;

CREATE FUNCTION app.starter_control(action text,v jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.ai_actor(); expiry bigint:=billing.now_ms()+300000; device uuid;
BEGIN
 IF who IS NULL OR app.account_open(who) IS NOT TRUE OR app.person_closure(who) IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 IF action='code' AND v->>'hash' ~ '^[0-9a-f]{64}$' THEN
   INSERT INTO app.person_device(owner,epoch,code_hash,code_until,code_group,code_session)
   VALUES(who,app.config('epoch'),v->>'hash',expiry,v->>'group',app.session_digest())
   ON CONFLICT(owner) DO UPDATE SET code_hash=excluded.code_hash,code_until=expiry,
     code_group=excluded.code_group,code_session=excluded.code_session,attempts=0,
     epoch=excluded.epoch,key_until=CASE WHEN person_device.epoch=excluded.epoch THEN person_device.key_until ELSE 0 END;
   RETURN expiry;
 ELSIF action='remove' THEN
   DELETE FROM app.person_device WHERE owner=who AND id=(v->>'id')::uuid RETURNING id INTO device;
   IF device IS NOT NULL THEN
     UPDATE app.personal_ai SET preferred=NULL WHERE owner=who AND preferred='claude_computer';
   END IF;
 ELSIF action='cancel' THEN
   UPDATE jobs.person_order p SET state='cancelled',generation=generation+1,request=NULL,event=NULL,answer=NULL
   WHERE p.id=(v->>'id')::uuid AND p.generation=(v->>'generation')::integer AND p.creator=who AND p.kind='text'
     AND p.state IN ('waiting','running') AND p.expires_at>billing.now_ms()
     AND EXISTS(SELECT FROM app.person_device d WHERE d.id=p.device_id AND d.owner=who)
     AND EXISTS(SELECT FROM app.sites(p.workspace_id) s WHERE s.actor=who AND s.org=p.organization_id
       AND s.site=p.workspace_id AND s.writable) RETURNING device_id INTO device;
 ELSE RAISE insufficient_privilege;
 END IF;
 IF device IS NULL THEN RETURN 0; END IF;
 PERFORM pg_notify('cf_starter',device::text);
 RETURN 1;
END $$;

CREATE FUNCTION app.starter_pair(code text,code_group_hash text,device_key text,platform_name text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d app.person_device; expiry bigint:=billing.now_ms()+90::bigint*86400000;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR device_key IS NULL OR platform_name IS NULL OR device_key !~ '^[0-9a-f]{64}$'
   OR platform_name NOT IN ('windows','macos','linux') THEN RAISE insufficient_privilege; END IF;
 UPDATE app.person_device SET attempts=attempts+1 WHERE code_group=code_group_hash
   AND code_until>billing.now_ms() AND attempts<=5 AND epoch=app.config('epoch');
 DELETE FROM app.person_device x WHERE x.code_hash=code AND x.code_group=code_group_hash
   AND x.code_until>billing.now_ms() AND x.attempts<=5
   AND EXISTS(SELECT FROM auth.session s WHERE s."userId"=x.owner AND s."expiresAt">clock_timestamp()
     AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=x.code_session)
   AND x.epoch=app.config('epoch') AND app.account_open(x.owner) AND app.person_closure(x.owner) IS NULL
   AND EXISTS(SELECT FROM app.membership WHERE user_id=x.owner AND active) RETURNING * INTO d;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO app.person_device(owner,epoch,key_hash,key_until,platform,seen_at,problem)
 VALUES(d.owner,d.epoch,device_key,expiry,platform_name,billing.now_ms(),'signed_out');
 PERFORM pg_notify('cf_starter',d.id::text);
 RETURN expiry;
END $$;
REVOKE ALL ON FUNCTION app.starter_state(app.person_device),app.starter_view(),app.starter_control(text,jsonb),
 app.starter_pair(text,text,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.starter_view(),app.starter_control(text,jsonb),app.starter_pair(text,text,text,text) TO cf_app;

CREATE TABLE app.personal_ai (
 owner text PRIMARY KEY CONSTRAINT personal_ai_owner_user_id_fk REFERENCES auth."user"(id) ON DELETE CASCADE,
 preferred text, recent text[] NOT NULL,
 gemini_id uuid, sealed text, model text, reason text,
 day integer NOT NULL DEFAULT 0, requests integer NOT NULL DEFAULT 0
);
ALTER TABLE app.personal_ai ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.personal_ai FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.personal_ai TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.personal_ai FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,person)
 SELECT max(position)+1,'app.personal_ai','erase','owner=$1' FROM app.erasure_rule;

-- Serialize changes of the effective payer with admission, including the first connection.
CREATE FUNCTION app.ai_lock(person text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.personal_ai(owner,recent) VALUES(person,'{}') ON CONFLICT DO NOTHING;
 PERFORM FROM app.personal_ai WHERE owner=person FOR UPDATE;
END $$;

CREATE FUNCTION app.ai_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text; route text:=TG_ARGV[0]; linked boolean;
BEGIN
 IF TG_TABLE_NAME='person_device' THEN
   IF TG_OP='DELETE' THEN person:=OLD.owner; linked:=false;
   ELSE person:=NEW.owner; linked:=NEW.key_hash IS NOT NULL; END IF;
 ELSE
   person:=NEW.user_id; linked:=NEW.plan_id IS NOT NULL;
 END IF;
 IF linked THEN
   PERFORM app.ai_lock(person);
   UPDATE app.personal_ai SET recent=array_prepend(route,array_remove(recent,route)) WHERE owner=person;
 ELSE
   UPDATE app.personal_ai SET recent=array_remove(recent,route),
     preferred=CASE WHEN route='claude_computer' THEN preferred ELSE nullif(preferred,route) END WHERE owner=person;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER ai_chatgpt AFTER UPDATE OF plan_id ON app.chatgpt_link
 FOR EACH ROW EXECUTE FUNCTION app.ai_changed('chatgpt_plan');
CREATE TRIGGER ai_starter AFTER INSERT OR DELETE ON app.person_device
 FOR EACH ROW EXECUTE FUNCTION app.ai_changed('claude_computer');

CREATE FUNCTION app.ai_choice(person text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(preferred,recent[1]) FROM app.personal_ai WHERE owner=person
$$;

CREATE FUNCTION app.ai_manage(op text,v jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.ai_actor(); route text:=v->>'way';
BEGIN
 IF (who IS NOT NULL AND app.channel()='app' AND app.ready() AND app.account_open(who)
   AND app.person_closure(who) IS NULL AND app.service_mode() IN ('selfhost','cloud')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.ai_lock(who);
 IF op='choose' THEN
   UPDATE app.personal_ai SET preferred=route WHERE owner=who AND (route IS NULL OR route=ANY(recent));
 ELSIF op='link' AND (v->>'id')::uuid IS NOT NULL AND v->>'model' ~ '^gemini-[A-Za-z0-9._-]{1,90}$' AND length(v->>'sealed')>32 THEN
   UPDATE app.personal_ai SET gemini_id=(v->>'id')::uuid,model=v->>'model',sealed=v->>'sealed',
     reason=NULL,recent=array_prepend('gemini_key',array_remove(recent,'gemini_key'))
    WHERE owner=who AND gemini_id IS NULL;
 ELSIF op='unlink' THEN
   UPDATE app.personal_ai SET gemini_id=NULL,sealed=NULL,model=NULL,reason=NULL,
     recent=array_remove(recent,'gemini_key'),preferred=nullif(preferred,'gemini_key') WHERE owner=who;
 ELSE RAISE insufficient_privilege;
 END IF;
 IF NOT FOUND THEN RAISE SQLSTATE 'CF410'; END IF;
END $$;

-- Selection is independent of readiness. A suspended connection never reveals a different payer.
CREATE FUNCTION app.ai_links(person text) RETURNS TABLE(way text,link_id uuid,model_name text,problem text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'chatgpt_plan',l.plan_id,l.model,CASE
   WHEN i.service_mode<>'selfhost' OR i.operator_id IS DISTINCT FROM person THEN 'operator'
   WHEN l.reason IS NOT NULL THEN l.reason
   WHEN l.day=billing.now_ms()/86400000 AND l.requests>=100 THEN 'daily_limit' END
 FROM app.chatgpt_link l CROSS JOIN app.installation i WHERE l.user_id=person AND l.plan_id IS NOT NULL
 UNION ALL
 SELECT 'claude_computer',d.id,'claude_computer',nullif(app.starter_state(d),'ready')
 FROM app.person_device d WHERE d.owner=person AND d.key_hash IS NOT NULL
 UNION ALL
 SELECT 'gemini_key',g.gemini_id,g.model,coalesce(g.reason,
   CASE WHEN g.day=billing.now_ms()/86400000 AND g.requests>=100 THEN 'daily_limit' END)
 FROM app.personal_ai g WHERE g.owner=person AND g.gemini_id IS NOT NULL
$$;

CREATE FUNCTION app.ai_allowed(person text,team uuid,w uuid,model_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.ready() AND app.service_mode() IN ('selfhost','cloud') AND app.account_open(person)
   AND NOT EXISTS(SELECT FROM app.ai_opt_out WHERE user_id=person)
   AND app.person_closure(person) IS NULL AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
   AND app.agents_enabled(team,w)
   AND EXISTS(SELECT FROM app.authority(person,w) a WHERE a.org=team AND a.site=w AND a.writable)
   AND NOT EXISTS(SELECT FROM app.agent_model_rules WHERE model_name=ANY(blocked) OR NOT allow_storage)
   AND NOT EXISTS(SELECT FROM app.agent_model_selection WHERE organization_id=team AND model_name<>ALL(models))
$$;

CREATE FUNCTION app.ai_setting() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('way',way,'reason',problem)
 FROM app.ai_links(app.ai_actor()) WHERE way=app.ai_choice(app.ai_actor())
$$;
REVOKE ALL ON FUNCTION app.ai_setting() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.ai_setting() TO cf_app;

CREATE FUNCTION app.ai_view(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('preferred',a.preferred,'choice',app.ai_choice(s.actor),
   'operator',app.chatgpt_person() IS NOT NULL,
   'canBuy',coalesce(app.preferences(w)->>'canBuy'='true',false),
   'chat',coalesce(o.chat_settings->'enabled'='true',false),
   'text',coalesce(app.module_site('knowledge',false)=w OR app.module_site('keywords',false)=w,false),
   'wallet',coalesce(app.service_mode()='cloud' AND billing.chat_open(s.org)
     AND app.preferences(w)->>'canBuy'='true' AND EXISTS(SELECT FROM unnest(ARRAY['fast','deep']) tier
       WHERE app.chat_model(s.org,tier) NOT IN ('local','personal')),false),
   'links',coalesce((SELECT jsonb_agg(jsonb_build_object('way',way,'planId',link_id,'model',model_name,
     'reason',CASE WHEN app.ai_allowed(s.actor,s.org,w,model_name) IS TRUE THEN problem ELSE 'blocked' END))
     FROM app.ai_links(s.actor)),'[]'::jsonb))
 FROM app.sites(w) s JOIN app.organization o ON o.id=s.org LEFT JOIN app.personal_ai a ON a.owner=s.actor
 WHERE s.actor=app.ai_actor() AND s.site=w AND app.site_open(w,false) AND s.org=app.config('org')::uuid AND s.actor=app.config('actor')
$$;
REVOKE ALL ON FUNCTION app.ai_lock(text),app.ai_changed(),app.ai_choice(text),app.ai_links(text),
 app.ai_allowed(text,uuid,uuid,text),app.ai_manage(text,jsonb),app.ai_view(uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.ai_manage(text,jsonb),app.ai_view(uuid) TO cf_app;
