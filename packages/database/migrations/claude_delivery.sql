-- starter_pair issues a fixed 90-day key. Heartbeats only change seen_at.
CREATE FUNCTION app.starter_current(d app.person_device) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.key_until IS NOT NULL AND NOT EXISTS(SELECT FROM app.account_state a
   WHERE a.user_id=d.owner AND a.access_ended_at>=d.key_until-90::bigint*86400000)
$$;

-- Only a successful one-time pairing may reveal the display name.
CREATE FUNCTION app.starter_connect(code text,code_group_hash text,device_key text,platform_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry bigint;
BEGIN
 expiry:=app.starter_pair(code,code_group_hash,device_key,platform_name);
 IF expiry IS NULL THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('expiresAt',expiry,'displayName',
   CASE WHEN strpos(u.name,'@')=0 THEN left(u.name,200) END)
   FROM app.person_device d JOIN auth."user" u ON u.id=d.owner
   WHERE d.key_hash=device_key AND d.key_until=expiry AND app.starter_current(d));
END $$;
REVOKE ALL ON FUNCTION app.starter_current(app.person_device),app.starter_connect(text,text,text,text),
 app.starter_pair(text,text,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.starter_connect(text,text,text,text) TO cf_app;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.starter_view()','owner=who AND key_hash IS NOT NULL',' AND app.starter_current(person_device)'),
   ('app.ai_links(text)','d.owner=person AND d.key_hash IS NOT NULL',' AND app.starter_current(d)')
 ) AS edits(fn,marker,extra) LOOP
   source:=pg_get_functiondef(edit.fn::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.fn;
   END IF;
   EXECUTE replace(source,edit.marker,edit.marker||edit.extra);
 END LOOP;
END $change$;

-- Recheck the original admission, not just possession of a device key.
CREATE FUNCTION jobs.starter_live(p jobs.person_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.expires_at>billing.now_ms() AND p.state IN ('waiting','running')
   AND EXISTS(SELECT FROM app.person_device d WHERE d.id=p.device_id AND d.owner=p.creator
      AND d.epoch=app.config('epoch') AND d.key_until>billing.now_ms() AND app.starter_current(d))
   AND CASE WHEN p.kind='chat' THEN EXISTS(
     SELECT FROM app.chat_turn t JOIN app.chat c ON c.id=t.chat_id
      WHERE t.id=p.id AND t.generation=p.generation AND t.state='running' AND t.ai_way='claude_computer'
        AND t.plan_id=p.device_id AND c.workspace_id=p.workspace_id AND c.organization_id=p.organization_id
        AND c.user_id=p.creator AND app.chat_live(c,t))
    WHEN p.kind='text' THEN EXISTS(SELECT FROM jobs.plan_text t WHERE t.id=p.id AND t.actor=p.creator
      AND t.plan_id=p.device_id AND t.workspace_id=p.workspace_id AND t.organization_id=p.organization_id
      AND p.generation=1 AND jobs.personal_text_valid(t)) ELSE false END
$$;

CREATE FUNCTION jobs.starter_take(d app.person_device) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.person_order;
BEGIN
 IF app.starter_state(d)<>'ready' THEN RETURN NULL; END IF;
 SELECT * INTO p FROM jobs.person_order x WHERE x.device_id=d.id AND x.creator=d.owner AND x.state='waiting'
   AND x.request IS NOT NULL AND (x.request->>'listenerUntil')::bigint>billing.now_ms()
   AND jobs.starter_live(x)
   ORDER BY (x.kind='chat') DESC,x.created_at LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR jobs.starter_live(p) IS NOT TRUE THEN RETURN NULL; END IF;
 UPDATE jobs.person_order SET state='running',request=NULL,expires_at=least(p.expires_at,billing.now_ms()+180000)
 WHERE id=p.id AND device_id=d.id AND creator=d.owner AND generation=p.generation AND state='waiting'
   AND workspace_id=p.workspace_id AND organization_id=p.organization_id RETURNING expires_at INTO p.expires_at;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('op','task','task',(p.request-'listenerUntil')||jsonb_build_object(
   'id',p.id,'generation',p.generation,'expiresAt',p.expires_at));
END $$;

CREATE FUNCTION app.starter_message(device_key text,v jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d app.person_device; p jobs.person_order; task jsonb; pending jsonb; number integer; item jsonb:=v->'event';
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM app.person_device WHERE key_hash=device_key AND key_until>billing.now_ms()
   AND epoch=app.config('epoch') FOR UPDATE;
 IF NOT FOUND OR app.starter_current(d) IS NOT TRUE
    OR app.account_open(d.owner) IS NOT TRUE OR app.person_closure(d.owner) IS NOT NULL
 THEN RETURN NULL; END IF;
 pending:=jsonb_build_object('op','wait','device',d.id);
 IF v->>'op'='wait' THEN
   DELETE FROM jobs.person_order WHERE device_id=d.id AND creator=d.owner AND expires_at<=billing.now_ms();
   UPDATE app.person_device SET seen_at=billing.now_ms(),problem=v->>'problem'
     WHERE id=d.id AND owner=d.owner AND key_hash=device_key RETURNING * INTO d;
   task:=jobs.starter_take(d);
   RETURN coalesce(task,pending);
 END IF;
 SELECT * INTO p FROM jobs.person_order WHERE id=(v->>'id')::uuid AND generation=(v->>'generation')::integer
   AND device_id=d.id AND creator=d.owner FOR UPDATE;
 IF NOT FOUND OR p.state<>'running' OR jobs.starter_live(p) IS NOT TRUE THEN RETURN '{"op":"stop"}'; END IF;
 UPDATE app.person_device SET seen_at=billing.now_ms() WHERE id=d.id AND owner=d.owner AND key_hash=device_key;
 IF v->>'op'='check' THEN RETURN '{"op":"ack","reply":null}'; END IF;
 number:=(v->>'seq')::integer;
 IF v->>'op' IS DISTINCT FROM 'event' OR number IS NULL OR number NOT BETWEEN 1 AND 512
   OR item IS NULL OR octet_length(item::text)>131072 OR (p.kind='text' AND item->>'kind' NOT IN ('done','failed'))
   OR (item->>'kind'='done' AND (item->'result'='null'::jsonb) IS DISTINCT FROM (p.kind='chat'))
   OR (item->>'kind'='tool' AND item->>'name' NOT IN
      ('query_data','describe_query','show','open_view','propose_task','propose_purchase','ask_back'))
 THEN RETURN '{"op":"stop"}'; END IF;
 IF p.seq=number AND p.event=item THEN RETURN coalesce(p.answer,pending); END IF;
 IF p.seq+1<>number OR (p.seq>0 AND p.answer IS NULL) THEN RETURN '{"op":"stop"}'; END IF;
 UPDATE jobs.person_order SET seq=number,event=item,answer=NULL
 WHERE id=p.id AND creator=d.owner AND device_id=d.id AND generation=p.generation AND state='running'
   AND organization_id=p.organization_id AND workspace_id=p.workspace_id AND seq=p.seq;
 IF NOT FOUND THEN RETURN '{"op":"stop"}'; END IF;
 PERFORM pg_notify('cf_starter',d.id::text);
 IF item->>'kind' IN ('done','failed') THEN
   UPDATE app.person_device SET problem=item->>'reason' WHERE id=d.id AND owner=d.owner AND key_hash=device_key;
   RETURN '{"op":"ack","reply":null}';
 END IF;
 RETURN pending;
END $$;

-- Only the original worker lease or the signed-in text buyer can publish a request.
CREATE FUNCTION jobs.starter_exchange(identity_doc jsonb,action text,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.person_order; target uuid:=(identity_doc->>'turnId')::uuid; terms jsonb;
BEGIN
 SELECT * INTO p FROM jobs.person_order WHERE id=target AND creator=identity_doc->>'subject'
   AND organization_id=(identity_doc->>'organizationId')::uuid AND workspace_id=(identity_doc->>'workspaceId')::uuid
   AND generation=(identity_doc->>'generation')::integer FOR UPDATE;
 IF NOT FOUND OR jobs.starter_live(p) IS NOT TRUE THEN RETURN NULL; END IF;
 IF p.kind='chat' THEN
   IF session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
   terms:=jobs.chat_check(identity_doc||'{"check":"only"}'::jsonb,false);
   IF terms->>'way' IS DISTINCT FROM 'claude_computer' OR terms->>'planId' IS DISTINCT FROM p.device_id::text
   THEN RETURN NULL; END IF;
 ELSIF session_user<>'cf_app' OR p.creator IS DISTINCT FROM app.ai_actor()
   OR jobs.plan_current(p.workspace_id,p.id) IS NOT TRUE THEN RETURN NULL;
 END IF;
 IF action='offer' THEN
   IF p.state<>'waiting' OR p.request IS NOT NULL OR octet_length(body::text)>1048576
     OR body#>>'{request,kind}' IS DISTINCT FROM p.kind THEN RETURN NULL; END IF;
   UPDATE jobs.person_order SET request=body||jsonb_build_object('listenerUntil',billing.now_ms()+45000)
     WHERE id=p.id AND creator=p.creator AND device_id=p.device_id
     AND generation=p.generation AND organization_id=p.organization_id AND workspace_id=p.workspace_id
     AND state='waiting' AND request IS NULL;
 ELSIF action='answer' THEN
   UPDATE jobs.person_order SET answer=jsonb_build_object('op','ack','reply',body->'reply')
    WHERE id=p.id AND creator=p.creator AND device_id=p.device_id AND generation=p.generation
      AND workspace_id=p.workspace_id AND organization_id=p.organization_id AND state='running'
      AND seq=(body->>'seq')::integer AND event IS NOT NULL AND answer IS NULL;
 ELSIF action='close' THEN
   UPDATE jobs.person_order SET state=CASE WHEN event->>'kind'='done' THEN 'done' ELSE 'closed' END,
     request=NULL,event=NULL,answer=NULL
    WHERE id=p.id AND creator=p.creator AND device_id=p.device_id AND generation=p.generation
      AND workspace_id=p.workspace_id AND organization_id=p.organization_id AND state IN ('waiting','running');
 ELSIF action='read' THEN
   -- Do not start a subscription request after the server receiving the result has gone away.
   IF p.state='waiting' AND p.request IS NOT NULL AND (p.request->>'listenerUntil')::bigint<=billing.now_ms()
     THEN RETURN NULL; END IF;
   IF p.state='waiting' AND p.request IS NOT NULL AND (p.request->>'listenerUntil')::bigint<billing.now_ms()+30000 THEN
     UPDATE jobs.person_order SET request=request||jsonb_build_object('listenerUntil',billing.now_ms()+45000)
       WHERE id=p.id AND creator=p.creator AND device_id=p.device_id AND generation=p.generation
         AND organization_id=p.organization_id AND workspace_id=p.workspace_id AND state='waiting';
   END IF;
   RETURN jsonb_build_object('device',p.device_id,'expiresAt',p.expires_at,'seq',p.seq,
     'event',CASE WHEN p.answer IS NULL THEN p.event END);
 ELSE RAISE insufficient_privilege;
 END IF;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_notify('cf_starter',p.device_id::text);
 RETURN jsonb_build_object('device',p.device_id,'expiresAt',p.expires_at,'seq',p.seq,'event',NULL);
END $$;

CREATE FUNCTION jobs.starter_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE device uuid;
BEGIN
 DELETE FROM jobs.person_order WHERE id=OLD.id AND kind='chat' AND device_id=OLD.plan_id
   AND generation=OLD.generation RETURNING device_id INTO device;
 IF FOUND THEN PERFORM pg_notify('cf_starter',device::text); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER starter_turn_closed AFTER UPDATE OF state ON app.chat_turn
 FOR EACH ROW WHEN (OLD.ai_way='claude_computer' AND NEW.state NOT IN ('queued','running'))
 EXECUTE FUNCTION jobs.starter_cleanup();
CREATE TRIGGER starter_turn_removed AFTER DELETE ON app.chat_turn
 FOR EACH ROW WHEN (OLD.ai_way='claude_computer') EXECUTE FUNCTION jobs.starter_cleanup();

REVOKE ALL ON FUNCTION jobs.starter_live(jobs.person_order),jobs.starter_take(app.person_device),
 app.starter_message(text,jsonb),jobs.starter_exchange(jsonb,text,jsonb),jobs.starter_cleanup()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.starter_message(text,jsonb),jobs.starter_exchange(jsonb,text,jsonb) TO cf_app;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.starter_exchange(jsonb,text,jsonb) TO cf_agent;
 END IF;
END $$;

-- A lost receiver never causes a new delivery. Keep just the terminal reason.
CREATE FUNCTION jobs.starter_lost() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.kind='text' THEN
   UPDATE jobs.plan_text SET result='failed',reason=CASE
     WHEN TG_OP='UPDATE' AND NEW.state='cancelled' THEN 'cancelled'
     WHEN OLD.expires_at<=billing.now_ms() THEN 'expired'
     WHEN OLD.state='closed' THEN 'unavailable'
     ELSE 'interrupted' END
   WHERE id=OLD.id AND actor=OLD.creator AND plan_id=OLD.device_id AND way='claude_computer'
     AND workspace_id=OLD.workspace_id AND organization_id=OLD.organization_id AND result IS NULL;
   PERFORM pg_notify('cf_starter',OLD.device_id::text);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER starter_cancelled AFTER UPDATE OF state ON jobs.person_order
 FOR EACH ROW WHEN (NEW.state='cancelled') EXECUTE FUNCTION jobs.starter_lost();
CREATE TRIGGER starter_removed AFTER DELETE ON jobs.person_order
 FOR EACH ROW EXECUTE FUNCTION jobs.starter_lost();
REVOKE ALL ON FUNCTION jobs.starter_lost() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Erase abandoned prompts even when a computer never comes back.
DO $change$
DECLARE source text:=pg_get_functiondef('jobs.interrupt_chats()'::regprocedure);
 marker text:='PERFORM jobs.recover_chat_sales();';
BEGIN
 IF cardinality(string_to_array(source,marker)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected chat recovery definition';
 END IF;
 EXECUTE replace(source,marker,marker||$body$
 DELETE FROM jobs.person_order WHERE id IN (SELECT id FROM jobs.person_order
   WHERE expires_at<=billing.now_ms() OR (kind='text' AND (
     state IN ('closed','cancelled') OR (state='waiting' AND
       coalesce((request->>'listenerUntil')::bigint,created_at+45000)<=billing.now_ms())
     OR (state IN ('waiting','running') AND jobs.starter_live(person_order) IS NOT TRUE)
   )) ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED);
 UPDATE jobs.plan_text SET result='failed',reason='interrupted' WHERE result IS NULL
   AND way<>'claude_computer' AND created_at<=billing.now_ms()-120000;
 DELETE FROM app.person_device WHERE key_hash IS NULL AND code_until<=billing.now_ms();
 $body$);
END $change$;
