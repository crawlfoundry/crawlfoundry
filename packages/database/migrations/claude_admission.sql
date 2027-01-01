CREATE FUNCTION jobs.personal_text_valid(t jobs.plan_text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.result IS NULL AND t.created_at>billing.now_ms()-
   CASE WHEN t.way='claude_computer' THEN 86400000 ELSE 120000 END
 AND app.ai_choice(t.actor)=t.way
 AND EXISTS(SELECT FROM app.ai_links(t.actor) l WHERE l.way=t.way AND l.link_id=t.plan_id
   AND app.ai_allowed(t.actor,t.organization_id,t.workspace_id,l.model_name)
   AND (l.problem IS NULL OR l.problem='daily_limit' OR
     (l.way='claude_computer' AND l.problem IN ('offline','working'))))
 AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a JOIN app.organization o ON o.id=a.org
   JOIN app.membership m ON m.organization_id=a.org AND m.user_id=t.actor AND m.active
   JOIN auth.session s ON s."userId"=t.actor AND s."expiresAt">clock_timestamp()
   CROSS JOIN app.installation i WHERE a.site=t.workspace_id AND a.org=t.organization_id AND a.writable
   AND a.stamp=t.access_stamp AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=t.session_hash
   AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   AND NOT jobs.brief_module(t.source)=ANY(i.disabled_modules||o.disabled_modules)
   AND EXISTS(SELECT FROM app.workspace w WHERE w.id=t.workspace_id AND w.organization_id=t.organization_id
     AND NOT jobs.brief_module(t.source)=ANY(w.setup_hidden)))
 AND (t.review_id IS NULL OR EXISTS(SELECT FROM data.business_review r JOIN data.local_business b
   ON b.id=r.business_id AND b.removed_at IS NULL WHERE r.workspace_id=t.workspace_id AND r.id=t.review_id))
$$;

CREATE FUNCTION jobs.starter_admit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.chat; d app.person_device;
BEGIN
 IF TG_TABLE_NAME='chat_turn' THEN
   SELECT * INTO c FROM app.chat WHERE id=NEW.chat_id AND user_id=app.ai_actor();
   SELECT * INTO d FROM app.person_device WHERE id=NEW.plan_id AND owner=c.user_id FOR UPDATE;
   IF NOT FOUND OR app.starter_state(d) IS DISTINCT FROM 'ready' OR app.chat_live(c,NEW) IS NOT TRUE
     OR EXISTS(SELECT FROM jobs.person_order WHERE device_id=d.id AND kind='chat'
       AND state IN ('waiting','running') AND expires_at>billing.now_ms())
   THEN RAISE insufficient_privilege; END IF;
   INSERT INTO jobs.person_order(id,organization_id,workspace_id,creator,device_id,kind,generation,state,created_at,expires_at)
   VALUES(NEW.id,c.organization_id,c.workspace_id,c.user_id,d.id,'chat',NEW.generation,'waiting',NEW.created_at,NEW.deadline);
 ELSE
   IF NEW.actor IS DISTINCT FROM app.ai_actor() OR jobs.personal_text_valid(NEW) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   INSERT INTO jobs.person_order(id,organization_id,workspace_id,creator,device_id,kind,generation,state,created_at,expires_at)
   VALUES(NEW.id,NEW.organization_id,NEW.workspace_id,NEW.actor,NEW.plan_id,'text',1,'waiting',NEW.created_at,NEW.created_at+86400000);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER starter_chat_order AFTER INSERT ON app.chat_turn
 FOR EACH ROW WHEN (NEW.ai_way='claude_computer') EXECUTE FUNCTION jobs.starter_admit();
CREATE TRIGGER starter_text_order AFTER INSERT ON jobs.plan_text
 FOR EACH ROW WHEN (NEW.way='claude_computer') EXECUTE FUNCTION jobs.starter_admit();

CREATE FUNCTION jobs.plan_current(w uuid,ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.plan_text t WHERE t.id=ref AND t.workspace_id=w
   AND t.organization_id=app.config('org')::uuid AND t.actor=app.ai_actor()
   AND t.actor=app.config('actor') AND t.session_hash=app.session_digest()
   AND t.access_stamp=app.config('stamp') AND jobs.personal_text_valid(t)
   AND app.site_open(w,false) AND app.module_site(jobs.brief_module(t.source),false)=w
   AND app.preferences(w)->>'canBuy'='true'
   AND (t.way<>'chatgpt_plan' OR t.actor=app.chatgpt_person())
   AND (t.way<>'claude_computer' OR EXISTS(SELECT FROM jobs.person_order p WHERE p.id=t.id
     AND p.creator=t.actor AND p.device_id=t.plan_id AND p.kind='text' AND p.generation=1
     AND p.workspace_id=w AND p.organization_id=t.organization_id
     AND p.state IN ('waiting','running','done') AND p.expires_at>billing.now_ms())))
$$;

CREATE FUNCTION jobs.finish_plan_text(w uuid,ref uuid,outcome text,written text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item jobs.plan_text;
BEGIN
 SELECT * INTO item FROM jobs.plan_text WHERE id=ref AND workspace_id=w AND actor=app.ai_actor()
   AND organization_id=app.config('org')::uuid AND session_hash=app.session_digest() FOR UPDATE;
 IF FOUND AND item.result='failed' AND outcome='failed' AND written IS NULL THEN RETURN; END IF;
 IF NOT FOUND OR item.result IS NOT NULL OR outcome NOT IN ('ready','little','failed') OR outcome IS NULL
   OR (item.way='claude_computer' AND outcome='ready' AND NOT EXISTS(SELECT FROM jobs.person_order p
     WHERE p.id=ref AND p.kind='text' AND p.creator=item.actor AND p.device_id=item.plan_id AND p.state='done'))
   OR (outcome='ready' AND jobs.plan_current(w,ref) IS NOT TRUE)
   OR (outcome='ready' AND item.source='review')<>(written IS NOT NULL)
   THEN RAISE insufficient_privilege; END IF;
 IF written IS NOT NULL THEN
   UPDATE data.business_review SET suggestion=written WHERE id=item.review_id AND workspace_id=w;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 UPDATE jobs.plan_text SET result=outcome,reason=CASE WHEN outcome='failed' THEN 'unavailable' END
 WHERE id=ref AND actor=item.actor AND workspace_id=w AND result IS NULL;
END $$;

CREATE FUNCTION jobs.order_plan_text(w uuid,ref uuid,starts_itself boolean,origin text,cents integer,
 supplier_cents integer,binding jsonb,review uuid,now_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); route text:=binding->>'channel';
BEGIN
 IF (who=app.ai_actor() AND NOT starts_itself AND cents=0 AND supplier_cents=0
   AND origin IN ('stored','address','document','review') AND (origin='review')=(review IS NOT NULL)
   AND jobs.company_brief_room(w,0,origin)='ok' AND app.ai_choice(who)=route
   AND EXISTS(SELECT FROM app.ai_links(who) l WHERE l.way=route AND l.link_id::text=binding->>'planId'
     AND l.model_name=binding->>'model' AND app.ai_allowed(who,team,w,l.model_name)
     AND (l.problem IS NULL OR (route='claude_computer' AND l.problem IN ('offline','working'))))
   ) IS NOT TRUE THEN RETURN 'channel'; END IF;
 INSERT INTO jobs.plan_text(id,workspace_id,organization_id,actor,session_hash,access_stamp,way,
   plan_id,source,review_id,created_at)
 VALUES(ref,w,team,who,app.session_digest(),app.config('stamp'),route,
   (binding->>'planId')::uuid,origin,review,now_ms);
 IF jobs.plan_current(w,ref) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION jobs.review_answer_order(w uuid,review uuid,ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.module_site('keywords',false)=w AND app.preferences(w)->>'canBuy'='true' THEN (
  SELECT jsonb_build_object('open',bool_or(b.settled_at IS NULL) IS TRUE,
   'result',max(b.result) FILTER(WHERE b.id=ref AND b.settled_at IS NOT NULL),
   'free',bool_or(b.charged_cents=0) FILTER(WHERE b.id=ref AND b.settled_at IS NOT NULL) IS TRUE)
  FROM (
   SELECT id,result,settled_at,charged_cents FROM jobs.company_brief
    WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND review_id=review
   UNION ALL
   SELECT id,coalesce(result,'failed'),CASE WHEN result IS NOT NULL OR created_at<=billing.now_ms()-
      CASE WHEN way='claude_computer' THEN 86400000 ELSE 120000 END THEN created_at END,NULL::integer
    FROM jobs.plan_text WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND review_id=review
      AND actor=app.ai_actor()
  ) b) END
$$;

CREATE FUNCTION app.ai_chat(person text,team uuid,w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('payer',NULL,'way',l.way,'model',l.model_name,'planId',l.link_id)
 FROM app.ai_links(person) l JOIN app.organization o ON o.id=team
 WHERE l.way=app.ai_choice(person) AND app.ai_allowed(person,team,w,l.model_name)
   AND o.chat_settings->'enabled'='true' AND l.problem IS DISTINCT FROM 'operator'
   AND l.problem IS DISTINCT FROM 'expired'
$$;

CREATE FUNCTION app.ai_terms(c app.chat,n integer,until_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE link jsonb:=app.ai_chat(c.user_id,c.organization_id,c.workspace_id); shared uuid[];
BEGIN
 IF link IS NULL THEN RETURN '{"reason":"unavailable"}'; END IF;
 SELECT array_agg(a.id ORDER BY a.id) INTO shared FROM billing.supplier_agreement a
 WHERE a.epoch=app.config('epoch')::uuid AND a.uses && ARRAY['chat','mcp'] AND a.revoked_at IS NULL
 AND a.starts_at<=billing.now_ms() AND (a.ends_at IS NULL OR a.ends_at>billing.now_ms());
 RETURN link||jsonb_build_object('number',n,'until',until_ms,'stamp',encode(sha256(convert_to(jsonb_build_array(
   c.id,c.organization_id,c.workspace_id,c.customer_id,c.user_id,c.tier,n,until_ms,link,shared,
   (SELECT chat_settings->'version' FROM app.organization WHERE id=c.organization_id),
   app.agent_model_rules(),app.agent_model_choice(c.organization_id))::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION jobs.personal_text_valid(jobs.plan_text),jobs.starter_admit(),
 jobs.order_plan_text(uuid,uuid,boolean,text,integer,integer,jsonb,uuid,bigint),
 jobs.plan_current(uuid,uuid),jobs.finish_plan_text(uuid,uuid,text,text),
 app.ai_chat(text,uuid,uuid),app.ai_terms(app.chat,integer,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.plan_current(uuid,uuid),jobs.finish_plan_text(uuid,uuid,text,text) TO cf_app;

-- Keep the existing purchase, membership, review and generation checks.
DO $change$
DECLARE edit record; source text;
 order_text text:='jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)';
 accept_turn text:='app.accept_chat(uuid,jsonb)';
 live_turn text:='app.chat_live(app.chat,app.chat_turn)';
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('app.empty_domain_data(app.workspace)',$a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,
  $b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.plan_text WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.person_order WHERE workspace_id=s.id)$b$),
 ('app.forget_person(text,text)',$a$DELETE FROM app.chat WHERE user_id=person;$a$,
  $b$DELETE FROM jobs.plan_text WHERE actor=person;
 DELETE FROM app.person_device WHERE owner=person;
 DELETE FROM app.chatgpt_link WHERE user_id=person;
 DELETE FROM app.personal_ai WHERE owner=person;
 DELETE FROM app.chat WHERE user_id=person;$b$),
 ('jobs.company_brief_room(uuid,integer,text)',$a$IF cloud AND (billing.purchase_block$a$,
  $b$IF cloud AND cents<>0 AND (billing.purchase_block$b$),
 ('jobs.company_brief_room(uuid,integer,text)',$a$RETURN CASE WHEN cloud AND ((billing.purchase_funds$a$,
  $b$RETURN CASE WHEN cloud AND cents<>0 AND ((billing.purchase_funds$b$),
 (order_text,$a$IF EXISTS(SELECT FROM jobs.company_brief x WHERE x.id=ref) THEN RETURN 'known'; END IF;$a$,
  $b$IF EXISTS(SELECT FROM jobs.company_brief x WHERE x.id=ref)
     OR EXISTS(SELECT FROM jobs.plan_text x WHERE x.id=ref) THEN RETURN 'known'; END IF;
 IF origin IN ('stored','address','document','review') AND app.channel()='app' THEN
   IF who IS DISTINCT FROM app.ai_actor() THEN RETURN 'channel'; END IF;
   PERFORM app.ai_lock(who);
   IF app.ai_choice(who) IS NOT NULL AND binding->>'channel' IS DISTINCT FROM app.ai_choice(who)
     AND (app.service_mode()='cloud' AND current_setting('cf.wallet_text',true)=ref::text
       AND NOT starts_itself AND cents>0 AND supplier_cents>0) IS NOT TRUE THEN RETURN 'channel'; END IF;
   IF binding->>'channel'='connect' AND EXISTS(SELECT FROM app.provider_setting
     WHERE kind='openrouter' AND sealed IS NOT NULL) THEN RETURN 'channel'; END IF;
   IF EXISTS(SELECT FROM jobs.plan_text t WHERE t.workspace_id=w AND t.organization_id=team
     AND t.review_id IS NOT DISTINCT FROM review AND (review IS NOT NULL OR t.actor=who)
     AND t.result IS NULL AND t.created_at>billing.now_ms()-
       CASE WHEN t.way='claude_computer' THEN 86400000 ELSE 120000 END) THEN RETURN 'open'; END IF;
 END IF;$b$),
 (order_text,$a$maximum_cents,price_version,holds,review_id) VALUES($a$,
  $b$maximum_cents,price_version,holds,review_id,ai_way) VALUES($b$),
 (order_text,$a$END,held,review);$a$,
  $b$END,held,review,CASE WHEN binding->>'channel'='connect' THEN 'connect'
      WHEN version IS NULL THEN 'own_key' ELSE 'wallet' END);$b$),
 (order_text,$a$now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);$a$,
  $b$now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF binding->>'channel' IN ('chatgpt_plan','claude_computer','gemini_key') THEN
   RETURN jobs.order_plan_text(w,ref,starts_itself,origin,cents,supplier_cents,binding,review,now_ms);
 END IF;$b$),
 ('app.chat_model_allowed(uuid,text)',$a$SELECT CASE WHEN name='local'$a$,
  $b$SELECT CASE WHEN name='personal' THEN app.ai_choice(app.ai_actor()) IS NOT NULL
   WHEN name='local'$b$),
 ('app.chat_availability(uuid)',$a$CASE WHEN model='local'$a$,
  $b$CASE WHEN app.ai_choice(s.actor) IS NOT NULL THEN app.ai_chat(s.actor,s.org,w)->>'way'
    WHEN model='personal' THEN NULL WHEN model='local'$b$),
 ('app.create_chat(uuid,jsonb)',$a$OR app.chat_model(team,details->>'tier') IS NULL$a$,
  $b$OR (app.chat_model(team,details->>'tier') IS NULL
    AND app.ai_chat(app.ai_actor(),team,w) IS NULL)$b$),
 ('app.chat_terms(app.chat,integer,bigint)',$a$IF model IS NULL THEN$a$,
  $b$IF app.ai_choice(c.user_id) IS NOT NULL AND NOT (app.service_mode()='cloud' AND (
   (session_user='cf_app' AND current_setting('cf.wallet_turn',true) IS NOT DISTINCT FROM c.id::text)
   OR EXISTS(SELECT FROM app.chat_turn x WHERE x.chat_id=c.id AND x.number=n AND x.ai_way='wallet')
 )) THEN RETURN app.ai_terms(c,n,until_ms); END IF;
 IF model IS NULL OR model='personal' THEN$b$),
 ('billing.lock_chat_buyer(uuid)',$a$IF billing.chat_open(c.organization_id) IS NOT TRUE THEN$a$,
  $b$IF current_setting('cf.wallet_turn',true) IS DISTINCT FROM c.id::text
    AND app.ai_chat(c.user_id,c.organization_id,c.workspace_id) IS NOT NULL
    AND app.ai_actor()=c.user_id AND app.channel()='app' AND app.preferences(c.workspace_id)->>'canBuy'='true'
    AND current_setting('transaction_isolation')='read committed' THEN RETURN true; END IF;
 IF billing.chat_open(c.organization_id) IS NOT TRUE THEN$b$),
 (accept_turn,$a$IF app.chat_model(c.organization_id,c.tier) IS DISTINCT FROM details->>'model'$a$,
  $b$PERFORM app.ai_lock(c.user_id);
 IF details ? 'way' THEN
   IF (c.user_id=app.ai_actor() AND details->>'priceReceipt' IS NULL AND NOT (details ? 'wallet')
     AND app.ai_chat(c.user_id,c.organization_id,c.workspace_id)=jsonb_build_object('payer',NULL,
       'way',details->>'way','model',details->>'model','planId',details->>'planId')
     AND EXISTS(SELECT FROM app.ai_links(c.user_id) l WHERE l.way=details->>'way' AND l.problem IS NULL)
     AND (details->>'way'<>'chatgpt_plan' OR c.user_id=app.chatgpt_person()))
   IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 ELSIF (app.ai_choice(c.user_id) IS NOT NULL AND
   (app.service_mode()='cloud' AND current_setting('cf.wallet_turn',true)=c.id::text
     AND details ? 'wallet' AND details->>'priceReceipt' IS NOT NULL) IS NOT TRUE)
    OR details->>'model'='personal'
    OR app.chat_model(c.organization_id,c.tier) IS DISTINCT FROM details->>'model'$b$),
 (accept_turn,$a$IF app.service_mode()='cloud' THEN PERFORM billing.admit_chat(c,details,at_ms);$a$,
  $b$IF app.service_mode()='cloud' AND NOT (details ? 'way') THEN PERFORM billing.admit_chat(c,details,at_ms);$b$),
 (accept_turn,$a$model,price_receipt,instruction_version)$a$,
  $b$model,price_receipt,instruction_version,ai_way,plan_id)$b$),
 (accept_turn,$a$(details->>'instructionVersion')::integer FROM app.chat_turn$a$,
  $b$(details->>'instructionVersion')::integer,CASE WHEN details ? 'way' THEN details->>'way'
     WHEN app.service_mode()='cloud' THEN 'wallet' WHEN details->>'model'='local' THEN 'local' ELSE 'own_key' END,
     CASE WHEN details ? 'way' THEN (details->>'planId')::uuid END FROM app.chat_turn$b$),
 (live_turn,$a$AND t.model=app.chat_model(c.organization_id,c.tier) AND (t.model='local')=(t.price_receipt IS NULL)$a$,
  $b$AND CASE WHEN t.plan_id IS NOT NULL THEN t.price_receipt IS NULL AND
      app.ai_chat(c.user_id,c.organization_id,c.workspace_id)=jsonb_build_object(
       'payer',NULL,'way',t.ai_way,'model',t.model,'planId',t.plan_id)
    ELSE t.model=app.chat_model(c.organization_id,c.tier) AND (t.model='local')=(t.price_receipt IS NULL)
     AND (t.ai_way='wallet' OR app.ai_choice(c.user_id) IS NULL) END$b$),
 (live_turn,$a$AND CASE WHEN app.service_mode()='cloud' THEN billing.chat_live(c,t.model)$a$,
  $b$AND CASE WHEN t.plan_id IS NOT NULL THEN t.price_receipt IS NULL
     WHEN app.service_mode()='cloud' THEN billing.chat_live(c,t.model)$b$),
 ('jobs.claim_chat(uuid,uuid,uuid,integer,text)',$a$AND t.id=turn AND t.state='queued'$a$,
  $b$AND (t.plan_id IS NULL OR session_user='cf_agent') AND t.id=turn AND t.state='queued'$b$)
 ) changes(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- The agent must prove the live turn. The server must prove the original text session.
CREATE FUNCTION app.gemini_access(link uuid,identity_doc jsonb,failure text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; row_data app.personal_ai; today integer:=billing.now_ms()/86400000;
BEGIN
 IF session_user='cf_agent' THEN
   who:=identity_doc->>'subject';
   IF (jobs.chat_check(identity_doc||'{"check":"only"}'::jsonb,false)
     @> jsonb_build_object('way','gemini_key','planId',link)) IS NOT TRUE THEN RETURN NULL; END IF;
 ELSIF session_user='cf_app' THEN
   who:=app.ai_actor();
   IF NOT EXISTS(SELECT FROM jobs.plan_text t WHERE t.id=(identity_doc->>'ref')::uuid AND t.actor=who
     AND t.plan_id=link AND t.way='gemini_key' AND t.workspace_id=app.config('site')::uuid
     AND jobs.plan_current(t.workspace_id,t.id)) THEN RETURN NULL; END IF;
 ELSE RAISE insufficient_privilege;
 END IF;
 SELECT * INTO row_data FROM app.personal_ai WHERE owner=who AND gemini_id=link FOR UPDATE;
 IF NOT FOUND OR app.ai_choice(who) IS DISTINCT FROM 'gemini_key' THEN RETURN NULL; END IF;
 IF failure IN ('quota','reconnect','unavailable') THEN
   UPDATE app.personal_ai SET reason=failure WHERE owner=who AND gemini_id=link AND reason IS NULL;
   RETURN NULL;
 END IF;
 IF failure IS NOT NULL OR row_data.reason IS NOT NULL
   OR (row_data.day=today AND row_data.requests>=100) THEN RETURN NULL; END IF;
 UPDATE app.personal_ai SET day=today,requests=CASE WHEN day=today THEN requests+1 ELSE 1 END
   WHERE owner=who AND gemini_id=link;
 RETURN row_data.sealed;
END $$;
REVOKE ALL ON FUNCTION app.gemini_access(uuid,jsonb,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.gemini_access(uuid,jsonb,text) TO cf_app;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION app.gemini_access(uuid,jsonb,text) TO cf_agent;
 END IF;
END $$;

CREATE FUNCTION app.ai_extract() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('preferred',a.preferred,'connected',a.recent,
   'models',coalesce((SELECT jsonb_agg(jsonb_build_object('way',way,'model',model_name))
      FROM app.ai_links(a.owner)),'[]'::jsonb),
   'texts',coalesce((SELECT jsonb_agg(jsonb_build_object('way',t.way,'workspaceId',t.workspace_id,
     'createdAt',t.created_at,'result',t.result,'reason',t.reason) ORDER BY t.created_at)
     FROM jobs.plan_text t WHERE t.actor=a.owner AND EXISTS(SELECT FROM app.sites(t.workspace_id) s
       WHERE s.actor=t.actor AND s.org=t.organization_id AND s.site=t.workspace_id AND s.writable)),
     '[]'::jsonb))
 FROM app.personal_ai a WHERE a.owner=app.ai_actor()
   AND (cardinality(a.recent)>0 OR EXISTS(SELECT FROM jobs.plan_text t WHERE t.actor=a.owner))
$$;
REVOKE ALL ON FUNCTION app.ai_extract() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.ai_extract() TO cf_app;
