-- Only private sessions see the transcript. The tool identity never sees it.
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['chat','chat_turn','chat_part'] LOOP
   EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',rel);
   EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC,cf_app,cf_worker,cf_auth',rel);
 END LOOP;
END $$;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+n,relation,mode,site,organization,person,note
FROM (VALUES
 (1,'app.chat_part','cascade',NULL,NULL,NULL,'with app.chat_turn'),
 (2,'app.chat_turn','cascade',NULL,NULL,NULL,'with app.chat'),
 (3,'app.chat','erase','workspace_id=$1','organization_id=$1','user_id=$1','')
) r(n,relation,mode,site,organization,person,note);

CREATE FUNCTION app.chat_owner(w uuid,team uuid,person text,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.channel()='app' AND person=app.personal_actor()
   AND app.config('credential')::jsonb-ARRAY['kind','sessionId','subject','name','expectedAccess']='{}'::jsonb
   AND app.config('actor')=person AND app.config('org')=team::text AND app.site_open(w,writing)
   AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
$$;
REVOKE ALL ON FUNCTION app.chat_owner(uuid,uuid,text,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A turn belongs to the session that started it. Never store the session ID.
CREATE FUNCTION app.chat_stamp(site uuid,access_key text,sid text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.customer_id::text||':'||encode(sha256(convert_to(jsonb_build_array(
   access_key,sid,w.setup_hidden,o.disabled_modules,i.disabled_modules)::text,'UTF8')),'hex')
 FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 WHERE w.id=site AND i.enabled AND NOT i.paused
$$;
REVOKE ALL ON FUNCTION app.chat_stamp(uuid,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Even a member of both customers cannot take a conversation across a reassignment.
CREATE FUNCTION app.chat_access(target uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.chat c JOIN app.workspace w ON w.id=c.workspace_id
   LEFT JOIN app.chat_turn t ON t.chat_id=c.id AND t.number=1
   WHERE c.id=target AND c.expires_at>extract(epoch FROM statement_timestamp())*1000
     AND app.chat_owner(c.workspace_id,c.organization_id,c.user_id,writing)
     AND (t.id IS NULL OR split_part(t.access_stamp,':',1)=w.customer_id::text))
$$;
REVOKE ALL ON FUNCTION app.chat_access(uuid,boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chat_access(uuid,boolean) TO cf_app;
CREATE POLICY chat_private ON app.chat FOR SELECT TO cf_app USING (
 user_id=(SELECT app.config('actor')) AND workspace_id=(SELECT app.config('site')::uuid)
 AND expires_at>extract(epoch FROM statement_timestamp())*1000
 AND app.chat_access(id,false));
CREATE POLICY chat_turn_private ON app.chat_turn FOR SELECT TO cf_app USING (
 EXISTS(SELECT FROM app.chat c WHERE c.id=chat_id));
CREATE POLICY chat_part_private ON app.chat_part FOR SELECT TO cf_app USING (
 EXISTS(SELECT FROM app.chat_turn t WHERE t.id=turn_id));
GRANT SELECT ON app.chat,app.chat_part TO cf_app;
GRANT SELECT(id,chat_id,number,question,view_context,state,reason,generation,created_at,deadline,
 finished_at,model,price_receipt,instruction_version,feedback,feedback_reason) ON app.chat_turn TO cf_app;

CREATE FUNCTION app.create_chat(w uuid,details jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 days integer:=(details->>'retentionDays')::integer; result uuid;
BEGIN
 INSERT INTO app.chat(organization_id,workspace_id,user_id,title,area,tier,limit_cents,retention_days,last_at,expires_at)
 SELECT s.org,w,s.actor,details->>'title',details->>'area',details->>'tier',(details->>'limitCents')::integer,
   days,at_ms,at_ms+days*86400000::bigint
 FROM app.sites(w) s WHERE s.site=w AND app.chat_owner(w,s.org,s.actor,true)
 RETURNING id INTO result;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN result;
END $$;

CREATE FUNCTION app.accept_chat(target uuid,details jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.chat; at_ms bigint; result uuid;
BEGIN
 SELECT * INTO c FROM app.chat a WHERE a.id=target AND app.chat_access(a.id,true)
 FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE app.chat a SET last_at=at_ms,expires_at=at_ms+a.retention_days*86400000::bigint
 WHERE a.id=target AND a.expires_at>at_ms AND app.chat_access(a.id,true);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.chat_turn(chat_id,number,question,view_context,state,access_stamp,created_at,deadline,
   model,price_receipt,instruction_version)
 SELECT target,coalesce(max(t.number),0)+1,details->>'question',nullif(details->'view','null'::jsonb),
   'queued',app.chat_stamp(c.workspace_id,app.config('stamp'),app.config('credential')::jsonb->>'sessionId'),
   at_ms,at_ms+90000,details->>'model',(details->>'priceReceipt')::uuid,
   (details->>'instructionVersion')::integer FROM app.chat_turn t WHERE t.chat_id=target
 ON CONFLICT (chat_id) WHERE state IN ('queued','running') DO NOTHING RETURNING id INTO result;
 IF NOT FOUND THEN RAISE SQLSTATE 'CF410'; END IF;
 RETURN result;
END $$;

CREATE FUNCTION app.stop_chat(target uuid,turn uuid,gen integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.chat_turn t SET state='stopped',generation=generation+1,proof_hash=NULL,
   finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
 FROM app.chat c WHERE c.id=target AND t.chat_id=c.id AND t.id=turn AND t.generation=gen
   AND t.state IN ('queued','running') AND t.deadline>extract(epoch FROM clock_timestamp())*1000
   AND app.chat_access(c.id,false);
 RETURN FOUND;
END $$;

CREATE FUNCTION app.delete_chat(target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.chat c WHERE c.id=target AND app.chat_access(c.id,false);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.create_chat(uuid,jsonb),app.accept_chat(uuid,jsonb),
 app.stop_chat(uuid,uuid,integer),app.delete_chat(uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.create_chat(uuid,jsonb),app.accept_chat(uuid,jsonb),
 app.stop_chat(uuid,uuid,integer),app.delete_chat(uuid) TO cf_app;

-- A membership change ends the generation even if the new role can still read.
CREATE FUNCTION app.chat_live(c app.chat,t app.chat_turn) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.chat_id=c.id AND t.state IN ('queued','running') AND app.ready()
   AND app.person_closure(c.user_id) IS NULL AND app.account_open(c.user_id)
   AND app.closure_state(c.workspace_id) IS NULL AND NOT app.transfer_pending(c.workspace_id)
   AND EXISTS(SELECT FROM app.authority(c.user_id,c.workspace_id) s
     JOIN auth.session login ON login."userId"=c.user_id AND login."expiresAt">clock_timestamp()
     WHERE s.org=c.organization_id AND s.site=c.workspace_id AND s.writable
       AND app.chat_stamp(s.site,s.stamp,login.id)=t.access_stamp)
   AND c.expires_at>extract(epoch FROM clock_timestamp())*1000
   AND t.deadline>extract(epoch FROM clock_timestamp())*1000
$$;

-- The worker supplies the generation it was given at admission. Claims cannot be replayed.
CREATE FUNCTION jobs.claim_chat(team uuid,w uuid,turn uuid,gen integer,digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') OR digest IS NULL OR digest !~ '^[0-9a-f]{64}$'
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.chat_turn t SET state='running',proof_hash=encode(sha256(convert_to(digest,'UTF8')),'hex')
 FROM app.chat c WHERE c.organization_id=team AND c.workspace_id=w AND c.id=t.chat_id
   AND t.id=turn AND t.state='queued' AND t.generation=gen AND app.chat_live(c,t)
 RETURNING jsonb_build_object('subject',c.user_id,'chatId',c.id,'tier',c.tier,'limitCents',c.limit_cents,
   'number',t.number,'question',t.question,'view',t.view_context,'model',t.model,'priceReceipt',t.price_receipt,
   'instructionVersion',t.instruction_version,'deadline',t.deadline) INTO result;
 IF FOUND AND NOT EXISTS(SELECT FROM app.chat_turn t JOIN app.chat c ON c.id=t.chat_id
   WHERE t.id=turn AND t.generation=gen AND t.state='running' AND app.chat_live(c,t))
 THEN RAISE insufficient_privilege; END IF;
 RETURN result;
END $$;

-- Serialize on the turn before computing the next number or extending the last text.
CREATE FUNCTION jobs.write_chat(team uuid,w uuid,turn uuid,gen integer,person text,digest text,
 op text,part integer,body jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE last_part integer; t app.chat_turn; c app.chat;
 proof constant text:=encode(sha256(convert_to(digest,'UTF8')),'hex');
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO t FROM app.chat_turn a JOIN app.chat b ON b.id=a.chat_id
 WHERE a.id=turn AND a.generation=gen AND a.state='running' AND a.proof_hash=proof
   AND b.organization_id=team AND b.workspace_id=w AND b.user_id=person AND app.chat_live(b,a) FOR UPDATE OF a;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM app.chat WHERE id=t.chat_id AND organization_id=team AND workspace_id=w AND user_id=person;
 IF NOT FOUND OR app.chat_live(c,t) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF op IN ('done','failed') THEN
   UPDATE app.chat_turn a SET state=op,reason=body->>'reason',proof_hash=NULL,
     finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE a.id=turn AND a.generation=gen AND a.state='running' AND a.proof_hash=proof AND app.chat_live(c,a);
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   RETURN 0;
 END IF;
 SELECT coalesce(max(p.number),0) INTO last_part FROM app.chat_part p WHERE p.turn_id=turn;
 IF op='append' THEN
   INSERT INTO app.chat_part(turn_id,number,payload)
   SELECT turn,last_part+1,body WHERE octet_length(body::text)<=65536;
   last_part:=last_part+1;
 ELSIF op='extend' AND part=last_part AND jsonb_typeof(body)='string' AND length(body#>>'{}')>0 THEN
   UPDATE app.chat_part p SET payload=jsonb_build_object('kind','text','text',(p.payload->>'text')||(body#>>'{}'))
   WHERE p.turn_id=turn AND p.number=part AND p.payload->>'kind'='text'
     AND octet_length(jsonb_build_object('kind','text','text',(p.payload->>'text')||(body#>>'{}'))::text)<=65536;
 ELSE RAISE insufficient_privilege;
 END IF;
 IF NOT FOUND THEN RAISE SQLSTATE 'CF409'; END IF;
 IF app.chat_live(c,t) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN last_part;
END $$;

CREATE FUNCTION jobs.interrupt_chats() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE total integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker','cf_migrate') OR app.ready() IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 WITH due AS (SELECT id,generation FROM app.chat_turn
   WHERE state IN ('queued','running') AND deadline<=at_ms ORDER BY deadline LIMIT 500 FOR UPDATE SKIP LOCKED)
 UPDATE app.chat_turn t SET state='failed',reason='interrupted',generation=t.generation+1,
   finished_at=at_ms,proof_hash=NULL FROM due
 WHERE t.id=due.id AND t.generation=due.generation AND t.deadline<=at_ms AND t.state IN ('queued','running');
 GET DIAGNOSTICS total=ROW_COUNT;
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION app.chat_live(app.chat,app.chat_turn),jobs.claim_chat(uuid,uuid,uuid,integer,text),
 jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb),jobs.interrupt_chats()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.claim_chat(uuid,uuid,uuid,integer,text),
 jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb),jobs.interrupt_chats() TO cf_worker;
DO $$
BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.claim_chat(uuid,uuid,uuid,integer,text),
     jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb),jobs.interrupt_chats() TO cf_agent;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION app.channel() RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user<>'cf_app' THEN 'app' ELSE
   CASE app.config('credential')::jsonb->>'kind' WHEN 'session' THEN 'app' WHEN 'api' THEN 'api'
     WHEN 'mcp' THEN 'mcp' WHEN 'own_agent' THEN 'agent' WHEN 'chat' THEN 'chat' ELSE 'none' END END $$;

-- A synthetic actor cannot be mistaken for a member by organization or personal readers.
CREATE FUNCTION app.chat_reader()
RETURNS TABLE(actor text,site uuid,org uuid,binding text,area text,capability text,turn_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb:=app.config('credential')::jsonb;
BEGIN
 IF (session_user='cf_app' AND app.ready() AND current_setting('transaction_read_only')='on'
   AND current_setting('transaction_isolation')='read committed'
   AND v->>'kind'='chat' AND v->>'right'='read' AND v->>'proof' ~ '^[0-9a-f]{64}$'
   AND v-ARRAY['kind','subject','organizationId','workspaceId','turnId','generation','proof','capability','area','right']='{}'::jsonb
   AND pg_input_is_valid(v->>'turnId','uuid') AND jsonb_typeof(v->'generation')='number') IS NOT TRUE
 THEN RETURN; END IF;
 RETURN QUERY
 SELECT 'chat:'||t.id,c.workspace_id,c.organization_id,'turn:'||t.id||':'||t.generation,
   v->>'area',v->>'capability',t.id
 FROM app.chat_turn t JOIN app.chat c ON c.id=t.chat_id
 JOIN app.workspace w ON w.id=c.workspace_id AND w.organization_id=c.organization_id
 JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 WHERE t.id=(v->>'turnId')::uuid AND t.generation::text=v->>'generation'
   AND t.state='running' AND t.proof_hash=encode(sha256(convert_to(v->>'proof','UTF8')),'hex')
   AND c.user_id=v->>'subject'
   AND c.workspace_id::text=v->>'workspaceId' AND c.organization_id::text=v->>'organizationId'
   AND app.chat_live(c,t) AND i.enabled AND NOT i.paused
   AND EXISTS(SELECT FROM app.own_agent_rights() g JOIN app.grant_opening x ON x.area=g.area AND x.need='read'
     WHERE g.capability=v->>'capability' AND g.area=v->>'area'
       AND app.own_agent_feature(g.area)=ANY(app.features()||ARRAY[''])
       AND NOT app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules||w.setup_hidden));
END $$;
REVOKE ALL ON FUNCTION app.chat_reader() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A withdrawal during delivery invalidates the response, even without a site revision.
CREATE FUNCTION app.chat_guard() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(r.binding,r.area,r.capability,
   w.setup_hidden,o.disabled_modules,i.disabled_modules,
   (SELECT array_agg(a.id ORDER BY a.id) FROM billing.supplier_agreement a
    WHERE a.epoch=i.epoch AND a.uses && ARRAY['chat','mcp'] AND a.revoked_at IS NULL
      AND a.starts_at<=extract(epoch FROM clock_timestamp())*1000
      AND (a.ends_at IS NULL OR a.ends_at>extract(epoch FROM clock_timestamp())*1000)))::text,'UTF8')),'hex')
 FROM app.chat_reader() r JOIN app.workspace w ON w.id=r.site
 JOIN app.organization o ON o.id=r.org CROSS JOIN app.installation i
$$;
REVOKE ALL ON FUNCTION app.chat_guard() FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chat_guard() TO cf_app;

-- Keep the existing identity branches, role matrix and module checks.
DO $change$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('app.trash_allows(uuid,uuid,app.trash_kind,boolean)',$a$SELECT session_user='cf_app' AND CASE$a$,
     $b$SELECT session_user='cf_app' AND app.channel()<>'chat' AND CASE$b$),
   ('app.trash_opens(uuid,uuid)',$a$SELECT CASE WHEN w IS NULL THEN$a$,
     $b$SELECT app.channel()<>'chat' AND CASE WHEN w IS NULL THEN$b$),
   -- Both uses must cover the same account, product and optional reference.
   ('billing.agreement_covers(text,text,text,text,text,text)',$a$AND (p_use IS NULL OR p_use=ANY(a.uses))$a$,
     $b$AND (p_use IS NULL OR p_use=ANY(a.uses))
     AND CASE WHEN p_use='chat' THEN billing.agreement_covers(
       p_channel,p_supplier,p_account,p_product,'mcp',p_reference) ELSE true END$b$),
   ('app.forget_person(text,text)',$a$DELETE FROM app.saved_view WHERE user_id=person;$a$,
     $b$DELETE FROM app.saved_view WHERE user_id=person;
 DELETE FROM app.chat WHERE user_id=person;$b$),
   ('app.expire_exports()',$a$DELETE FROM app.export_file f WHERE f.at<=at_ms-31536000000;$a$,
     $b$DELETE FROM app.export_file f WHERE f.at<=at_ms-31536000000;
 PERFORM jobs.interrupt_chats();
 DELETE FROM app.chat WHERE expires_at<=at_ms;$b$),
   ('app.identity()',$a$FROM c CROSS JOIN app.own_agent() a WHERE c.value->>'kind'='own_agent'$a$,
     $b$FROM c CROSS JOIN app.own_agent() a WHERE c.value->>'kind'='own_agent'
 UNION ALL SELECT r.actor,r.site,r.org,r.binding FROM app.chat_reader() r$b$),
   ('app.sites(uuid)',$a$WHERE app.channel()<>'agent' AND$a$,
     $b$WHERE app.channel() NOT IN ('agent','chat') AND$b$),
   ('app.sites(uuid)',$a$app.channel()='agent' AND id.binding LIKE 'run:%'$a$,
     $b$((app.channel()='agent' AND id.binding LIKE 'run:%') OR
        (app.channel()='chat' AND id.binding LIKE 'turn:%'))$b$),
   ('app.agent_read_scope()',$a$AND NOT o.feature=ANY(i.disabled_modules||org.disabled_modules||w.setup_hidden)$a$,
     $b$AND NOT o.feature=ANY(i.disabled_modules||org.disabled_modules||w.setup_hidden)
 UNION ALL
 SELECT r.site,r.area,x.feature,NULL::uuid,true,
   r.site::text=app.config('site') AND r.org::text=app.config('org')
   AND app.config('action')='read' AND r.actor=app.config('actor')
   AND app.agent_site_stamp(r.binding,w,r.actor)=app.config('stamp')
 FROM app.chat_reader() r JOIN app.workspace w ON w.id=r.site JOIN app.organization org ON org.id=r.org
 JOIN app.grant_opening x ON x.area=r.area AND x.need='read' CROSS JOIN app.installation i
 WHERE (x.feature='' OR x.feature=app.own_agent_feature(r.area)
   OR (r.capability='keywords.compare' AND x.feature='competition')
   OR (r.capability IN ('domains.compare','domains.status','domains.summary','domains.timeline','domains.trends')
      AND x.feature='backlinks'))
   AND x.feature=ANY(app.features()||ARRAY[''])
   AND NOT x.feature=ANY(i.disabled_modules||org.disabled_modules||w.setup_hidden)$b$),
   ('app.person_or_grant(uuid)',$a$app.channel()<>'agent'$a$,$b$app.channel() NOT IN ('agent','chat')$b$),
   ('data.lists_released(uuid,uuid[])',$a$app.config('credential')::jsonb->>'kind'<>'own_agent'$a$,
     $b$app.config('credential')::jsonb->>'kind' NOT IN ('own_agent','chat')$b$),
   ('data.market_readable(data.document)',$a$WHEN 'own_agent' THEN 'mcp'$a$,
     $b$WHEN 'own_agent' THEN 'mcp' WHEN 'chat' THEN 'chat'$b$),
   ('app.market_recipient(uuid,text)',$a$AND app.grant_opens(w,'keywords')$a$,
     $b$AND app.grant_opens(w,'keywords')
 UNION ALL SELECT r.turn_id FROM app.chat_reader() r WHERE channel='chat' AND r.site=w AND app.grant_opens(w,'keywords')$b$),
   ('billing.keyword_channel_permitted(uuid,uuid,text,uuid)',$a$ELSIF channel IN ('api','mcp') THEN$a$,
     $b$ELSIF channel IN ('api','mcp','chat') THEN$b$),
   ('billing.market_permitted(uuid,uuid,text,uuid)',$a$ELSIF channel IN ('api','mcp') THEN$a$,
     $b$ELSIF channel IN ('api','mcp','chat') THEN$b$)
 ) v(routine,marker,replacement)
 UNION ALL
 SELECT name,$a$app.channel()='agent'$a$,$b$app.channel() IN ('agent','chat')$b$
 FROM unnest(ARRAY['app.grant_allows(uuid,text,text)','app.grant_reads(uuid,uuid,text)','app.grant_opens(uuid,text)',
   'app.permits(uuid,boolean)','app.module_site(text,boolean)','app.catalog_reader(uuid,text)','data.lends(uuid,text)',
   'data.agent_content_audits(uuid,boolean)','app.export_open(uuid,uuid,text,text,text)','app.site_approvals(uuid)',
   'jobs.agent_runs(uuid,integer)','jobs.find_agent_runs(uuid,jsonb)','app.service_overview(uuid,text)']) f(name)
 UNION ALL
 SELECT name,$a$(SELECT app.channel())='agent'$a$,$b$(SELECT app.channel()) IN ('agent','chat')$b$
 FROM unnest(ARRAY['data.agent_content_run(uuid)','data.content_basis(uuid)','data.content_pages(uuid,uuid)',
   'data.content_links(uuid,uuid,integer[])','data.content_scores(uuid,uuid,uuid)']) f(name)
 UNION ALL
 SELECT name,$a$app.channel()<>'agent'$a$,$b$app.channel() NOT IN ('agent','chat')$b$
 FROM unnest(ARRAY['jobs.task_holder()','data.work_team(uuid)','data.accessible_audit(uuid,uuid)',
   'app.program_consent_missing()']) f(name)
 UNION ALL
 SELECT name,$a$(SELECT app.channel())<>'agent'$a$,$b$(SELECT app.channel()) NOT IN ('agent','chat')$b$
 FROM unnest(ARRAY['jobs.work_entries(uuid)','data.find_work(uuid,text[])','data.previous_task(uuid,text)',
   'app.site_events(uuid,bigint,text,bigint,integer)','app.workspace_numbers(uuid)','data.task_record(uuid,uuid)',
   'data.task_overlay(uuid)','data.task_impact(uuid,uuid)','data.impact_list(uuid)',
   'data.action_events(uuid,bigint,integer)','data.free_work(uuid,uuid)','data.project_proofs(uuid,uuid)',
   'data.project_work_context(uuid,uuid)','data.publications(uuid,uuid)','data.read_data_work(uuid,uuid)']) f(name)
 UNION ALL
 SELECT 'data.company_overview(uuid)',part||$a$ AND ((SELECT app.channel())<>'agent'$a$,
   part||$b$ AND ((SELECT app.channel()) NOT IN ('agent','chat')$b$
 FROM unnest(ARRAY['WHERE team AND p.workspace_id=w AND p.decision IS NULL',
   'WHERE team AND p.workspace_id=w AND p.fingerprint LIKE ''company:profile%''',
   'FROM data.company_proposal p WHERE p.workspace_id=w AND p.state=''open''']) f(part)
 UNION ALL
 SELECT name,$a$app.sharing_channel() IN ('api','mcp')$a$,$b$app.sharing_channel() IN ('api','mcp','chat')$b$
 FROM unnest(ARRAY['jobs.shared_keyword_orders(uuid)','jobs.shared_volume_orders()','jobs.withheld_keyword_data(uuid)',
   'data.withheld_supplied_keywords(uuid)','data.market_withheld(uuid,text[])',
   'billing.supplier_released(text,text,text)','data.grids_withheld(uuid,uuid)']) f(name)
 LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',r.routine;
   END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $change$;

-- Existing consents still cover exactly api and mcp. Only an explicit contract can add chat.
ALTER TABLE billing.supplier_agreement DROP CONSTRAINT supplier_agreement_uses;
ALTER TABLE billing.supplier_agreement ADD CONSTRAINT supplier_agreement_uses CHECK (
 cardinality(uses)>0 AND array_position(uses,NULL) IS NULL
 AND uses <@ ARRAY['api','mcp','report','export','reuse','wallet','connect','app','chat']);

DO $$
DECLARE rel regclass;
BEGIN
 FOREACH rel IN ARRAY ARRAY['data.audit'::regclass,'jobs.operation'::regclass] LOOP
   EXECUTE format('ALTER POLICY agent_audit ON %s USING ((SELECT app.channel()) NOT IN (''agent'',''chat'')
     OR (SELECT app.grant_allows(app.config(''site'')::uuid,''audit'',''read'')))',rel);
 END LOOP;
 FOREACH rel IN ARRAY ARRAY['data.audit_page'::regclass,'data.audit_edge'::regclass,'data.audit_exception'::regclass] LOOP
   EXECUTE format('CREATE POLICY chat_audit ON %s AS RESTRICTIVE FOR SELECT TO cf_app
     USING ((SELECT app.channel())<>''chat'' OR
       (SELECT app.catalog_reader(app.config(''site'')::uuid,''audit'')))',rel);
 END LOOP;
 FOREACH rel IN ARRAY ARRAY['data.visibility_answer'::regclass,'data.visibility_citation'::regclass,
   'data.visibility_mention'::regclass,'data.visibility_recount'::regclass] LOOP
   EXECUTE format('CREATE POLICY chat_private ON %s AS RESTRICTIVE FOR SELECT TO cf_app
     USING ((SELECT app.channel())<>''chat'')',rel);
 END LOOP;
END $$;
CREATE POLICY chat_assignment ON data.evidence AS RESTRICTIVE FOR SELECT TO cf_app USING (
 (SELECT app.channel())<>'chat' OR ARRAY[package_id] @> (SELECT app.agent_task_scope(app.config('site')::uuid,false)));
CREATE POLICY chat_assignment ON data.work_package AS RESTRICTIVE FOR SELECT TO cf_app USING (
 (SELECT app.channel())<>'chat' OR id IN (SELECT data.agent_audit_packages(app.config('site')::uuid)));
