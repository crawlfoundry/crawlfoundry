-- Only a newly claimed installation starts the guide. Older ones have no saved progress.
CREATE FUNCTION app.claim_installation(ticket text,mail text,secret_hash text,team text,host text,label text,lang text,look text DEFAULT 'light')
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text;
BEGIN
 IF app.visitor() IS NOT TRUE OR lang IS NULL OR lang NOT IN ('de','en')
   OR look IS NULL OR look NOT IN ('light','dark')
   OR length(label) NOT BETWEEN 1 AND 120 OR label ~ '[[:cntrl:]]' THEN RAISE insufficient_privilege; END IF;
 IF team IS NULL AND host IS NULL THEN
   IF NOT app.complete_setup_account(ticket,mail,secret_hash) THEN RETURN false; END IF;
 ELSIF NOT app.complete_setup_site(ticket,mail,secret_hash,coalesce(team,label,left(host,120)),host) THEN
   RETURN false;
 END IF;
 UPDATE app.installation SET setup_progress='{"version":0,"mode":null,"done":[],"skipped":[],"last":null,"finished":false}'
   RETURNING operator_id INTO STRICT person;
 IF label IS NOT NULL THEN UPDATE auth."user" SET name=label WHERE id=person; END IF;
 INSERT INTO app.appearance(user_id,locale,theme) VALUES(person,lang,look);
 RETURN true;
END $$;

CREATE FUNCTION app.mail_language(address text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.locale FROM app.appearance a JOIN auth."user" u ON u.id=a.user_id
 WHERE lower(u.email)=lower(address) AND app.ready() AND (session_user='cf_app'
   OR (session_user='cf_worker' AND u.id=(SELECT operator_id FROM app.installation)))
$$;
REVOKE ALL ON FUNCTION app.mail_language(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_language(text) TO cf_app,cf_worker;

-- NULL keeps the previous automatic choice, including when mail is added later.
CREATE OR REPLACE FUNCTION app.registration() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN NOT (i.allow_registration AND i.allow_organizations AND i.operator_id IS NOT NULL)
   THEN 'closed' WHEN i.registration_mode IS DISTINCT FROM 'approval' AND EXISTS(SELECT FROM app.mail_setting)
   THEN 'code' ELSE 'approval' END FROM app.installation i WHERE i.enabled AND app.ready()),'closed')
$$;

CREATE FUNCTION app.choose_registration(choice text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_change();
BEGIN
 IF choice IS NULL OR choice NOT IN ('closed','approval','code') THEN RAISE insufficient_privilege; END IF;
 PERFORM app.set_registration(choice<>'closed');
 UPDATE app.installation SET registration_mode=choice
   WHERE operator_id=who AND choice<>'closed' AND registration_mode IS DISTINCT FROM choice;
 IF FOUND THEN
   INSERT INTO app.system_event(at,event,actor) VALUES(billing.now_ms(),
     CASE choice WHEN 'approval' THEN 'registration_approval' ELSE 'registration_code' END,who);
 END IF;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE OR REPLACE FUNCTION app.registration_links() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('terms',terms_url,'privacy',privacy_url) ||
   CASE WHEN imprint_url IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('imprint',imprint_url) END
   FROM app.installation WHERE session_user='cf_app' AND enabled),'{"terms":null,"privacy":null}'::jsonb)
$$;

CREATE FUNCTION app.set_registration_links(terms text,privacy text,imprint text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_change();
BEGIN
 UPDATE app.installation SET terms_url=terms,privacy_url=privacy,imprint_url=imprint WHERE operator_id=who;
END $$;

CREATE FUNCTION app.setup_progress() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(setup_progress,'{"version":0,"mode":null,"done":[],"skipped":[],"last":null,"finished":true}'::jsonb)
 FROM app.installation WHERE operator_id=app.mail_operator() AND app.config('credential')::jsonb->>'kind'='session'
$$;

CREATE FUNCTION app.save_setup_progress(expected integer,mode text,done text[],skipped text[],last_step text,finished boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_change(); result jsonb;
 steps constant text[]:=ARRAY['language','code','account','mode','services','modules','registration','legal','sources',
   'providers','mail','payments','website','finish'];
BEGIN
 IF mode NOT IN ('team','agency','platform') OR NOT last_step=ANY(steps) OR finished IS NULL
   OR done IS NULL OR skipped IS NULL OR NOT (done||skipped)<@steps
   OR cardinality(done||skipped)<>(SELECT count(DISTINCT s) FROM unnest(done||skipped) s)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET setup_progress=jsonb_build_object('version',expected+1,'mode',mode,
   'done',done,'skipped',skipped,'last',last_step,'finished',finished)
 WHERE operator_id=who AND coalesce((setup_progress->>'version')::integer,0)=expected
 RETURNING setup_progress INTO result;
 RETURN result;
END $$;

CREATE FUNCTION app.setup_agents_released() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_agents_released() WHERE app.mail_operator() IS NOT NULL
 AND app.config('credential')::jsonb->>'kind'='session'
$$;

-- A site inherits extra restrictions once. Organization restrictions remain independent.
CREATE FUNCTION app.inherit_modules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 NEW.setup_hidden:=coalesce((SELECT module_defaults FROM app.installation),'{}'::text[]);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.inherit_modules() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER inherit_modules BEFORE INSERT ON app.workspace FOR EACH ROW EXECUTE FUNCTION app.inherit_modules();

CREATE FUNCTION app.module_defaults() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version',modules_version+defaults_revision,'available',app.features(),
   'enabled',ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(disabled_modules||coalesce(module_defaults,'{}'::text[]))))
 FROM app.installation WHERE operator_id=app.mail_operator() AND app.config('credential')::jsonb->>'kind'='session'
$$;

CREATE FUNCTION app.set_module_defaults(expected integer,selection text[],existing boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; off_list text[]; prior text[];
BEGIN
 IF app.mail_operator() IS NULL OR existing IS NULL OR selection IS NULL OR NOT selection<@app.features()
   OR cardinality(selection)<>(SELECT count(DISTINCT f) FROM unnest(selection) f)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.modules'));
 who:=app.operator_change();
 SELECT disabled_modules INTO prior FROM app.installation
   WHERE modules_version+defaults_revision=expected AND operator_id=who;
 IF NOT FOUND THEN RETURN NULL; END IF;
 off_list:=ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(selection));
 IF existing THEN
   UPDATE app.workspace SET setup_hidden='{}',revision=revision+1;
   UPDATE app.installation SET disabled_modules=off_list,module_defaults=NULL,modules_version=modules_version+1
     WHERE operator_id=who AND modules_version+defaults_revision=expected;
   INSERT INTO app.system_event(at,event,actor)
   SELECT billing.now_ms(),CASE WHEN f=ANY(selection) THEN 'module_enabled' ELSE 'module_disabled' END,who
   FROM unnest(app.features()) f WHERE (f=ANY(prior))=(f=ANY(selection));
 ELSE
   -- A new default never reopens a module blocked globally by the operator.
   UPDATE app.installation SET module_defaults=ARRAY(SELECT f FROM unnest(off_list) f WHERE NOT f=ANY(prior)),
     defaults_revision=defaults_revision+1
     WHERE operator_id=who AND modules_version+defaults_revision=expected AND disabled_modules<@off_list;
   IF NOT FOUND THEN RETURN NULL; END IF;
   INSERT INTO app.system_event(at,event,actor) VALUES(billing.now_ms(),'module_defaults_changed',who);
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN app.module_defaults();
END $$;

CREATE FUNCTION app.setup_hidden(w uuid) RETURNS text[]
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.setup_hidden FROM app.workspace s WHERE s.id=w
$$;

-- Keep the organization-only entry point. Every site-bound caller supplies its workspace.
CREATE FUNCTION jobs.schedule_module_enabled(team uuid,kind text,w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
   LEFT JOIN app.workspace s ON s.id=w
   WHERE o.id=team AND (w IS NULL OR s.organization_id=team)
     AND NOT (CASE kind WHEN 'tracking' THEN 'keywords' WHEN 'metrics' THEN 'keywords'
       WHEN 'links' THEN 'backlinks' WHEN 'local' THEN 'keywords' WHEN 'index' THEN 'googleSearch'
       WHEN 'competitors' THEN 'competition' ELSE kind END)=ANY(i.disabled_modules||o.disabled_modules||s.setup_hidden))
$$;
CREATE OR REPLACE FUNCTION jobs.schedule_module_enabled(team uuid,kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.schedule_module_enabled(team,kind,NULL)
$$;

CREATE FUNCTION app.agents_enabled(team uuid,w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.agents_enabled(team) AND (w IS NULL OR EXISTS(
   SELECT FROM app.workspace s WHERE s.id=w AND s.organization_id=team AND NOT 'agents'=ANY(s.setup_hidden)))
$$;
CREATE FUNCTION app.report_modules(team uuid,w uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT f FROM unnest(app.report_modules(team)) f WHERE NOT f=ANY(s.setup_hidden))
 FROM app.workspace s WHERE s.id=w AND s.organization_id=team
$$;
REVOKE ALL ON FUNCTION jobs.schedule_module_enabled(uuid,text,uuid),app.agents_enabled(uuid,uuid),
 app.report_modules(uuid,uuid),app.setup_hidden(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- The planner and an immediate start must agree, even if a slot was selected earlier.
   ('jobs.guard_automation_schedule()', $a$IF TG_OP='UPDATE' AND NEW.access_stamp$a$,
    $b$IF (TG_OP='INSERT' OR NEW.state='active') AND NOT jobs.schedule_module_enabled(NEW.organization_id,NEW.tool_kind,NEW.workspace_id)
     THEN RAISE insufficient_privilege; END IF;
     IF TG_OP='UPDATE' AND NEW.access_stamp$b$),
   ('jobs.due_automation_schedules(bigint,integer)',
    $a$(NOT (jobs.automation_paid(tool_kind) OR tool_kind='reports') OR jobs.schedule_module_enabled(organization_id,tool_kind))$a$,
    'jobs.schedule_module_enabled(organization_id,tool_kind,workspace_id)'),
   ('jobs.claim_automation_slot(uuid,bigint,jsonb)',
    $a$IF (jobs.automation_paid(s.tool_kind) OR s.tool_kind='reports') AND NOT jobs.schedule_module_enabled(s.organization_id,s.tool_kind)$a$,
    'IF NOT jobs.schedule_module_enabled(s.organization_id,s.tool_kind,s.workspace_id)'),
   ('jobs.stale_measurements(uuid,bigint)','jobs.schedule_module_enabled(s.organization_id,s.tool_kind)',
    'jobs.schedule_module_enabled(s.organization_id,s.tool_kind,s.workspace_id)'),
   ('jobs.next_market_series(uuid,uuid,uuid,text)',$a$jobs.schedule_module_enabled(team,data.document_module('domainSnapshot'))$a$,
    $b$jobs.schedule_module_enabled(team,data.document_module('domainSnapshot'),w)$b$),
   ('jobs.area_due(uuid,uuid)', $a$jobs.schedule_module_enabled(c.organization_id,'keywords')$a$,
    $b$jobs.schedule_module_enabled(c.organization_id,'keywords',c.workspace_id)$b$),
   ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)', $a$jobs.schedule_module_enabled(team,'keywords')$a$,
    $b$jobs.schedule_module_enabled(team,'keywords',w)$b$),
   ('app.due_report_editions()', $a$jobs.schedule_module_enabled(s.organization_id,'reports')$a$,
    $b$jobs.schedule_module_enabled(s.organization_id,'reports',s.workspace_id)$b$),
   ('app.report_edition_read(uuid)','app.report_modules(r.organization_id)','app.report_modules(r.organization_id,r.workspace_id)'),
   ('app.report_site(text)','app.report_modules(r.organization_id)','app.report_modules(r.organization_id,r.workspace_id)'),
   ('app.report_readings(uuid,date,date,uuid)', $a$app.report_modules(app.config('org')::uuid)$a$,
    $b$app.report_modules(app.config('org')::uuid,w)$b$),
   ('jobs.keyword_access_valid(jobs.keyword_order)', $a$IF j.sent_at IS NULL AND jobs.agent_may_send$a$,
    $b$IF j.sent_at IS NULL AND NOT jobs.schedule_module_enabled(j.organization_id,'keywords',j.workspace_id)
     THEN RETURN false; END IF;
     IF j.sent_at IS NULL AND jobs.agent_may_send$b$),
   ('jobs.send_check(uuid,text,integer,numeric,uuid)','ANY(i.disabled_modules||g.disabled_modules)',
    'ANY(i.disabled_modules||g.disabled_modules||app.setup_hidden(o.workspace_id))'),
   ('jobs.agent_key_blocks(uuid,text)','WHERE x.org=team AND x.writable LIMIT 1',
    'WHERE x.org=team AND x.writable AND app.agents_enabled(team,x.site) LIMIT 1'),
   ('jobs.open_wakes(integer)','jobs.platform_environment(k.organization_id)',
    'jobs.platform_environment(k.organization_id) AND app.agents_enabled(k.organization_id,k.workspace_id)'),
   ('jobs.computer_admit(boolean,text,text,bigint)','WHERE s.organization_id=c.organization_id AND p.decision IS NULL',
    'WHERE s.organization_id=c.organization_id AND app.agents_enabled(c.organization_id,s.id) AND p.decision IS NULL'),
   ('jobs.live_agent(jobs.agent_run)','jobs.agent_permitted(r)',
    'app.agents_enabled(r.organization_id,r.workspace_id) AND jobs.agent_permitted(r)'),
   ('app.count_attempt(text,text)',$a$('code_ip',30,3600000)$a$,
    $b$('setup_ip',30,3600000),('code_ip',30,3600000)$b$),
   ('app.signup_requests()',$a$'way',app.registration()$a$,
    $b$'chosen',CASE WHEN NOT i.allow_registration THEN 'closed' ELSE coalesce(i.registration_mode,'code') END,'way',app.registration()$b$),
   ('app.module_settings(uuid)','ANY(i.disabled_modules)',
    'ANY(i.disabled_modules||app.setup_hidden(w))'),
   ('app.module_site(text,boolean)','ANY(i.disabled_modules||o.disabled_modules)',
    $b$ANY(i.disabled_modules||o.disabled_modules||app.setup_hidden(app.config('site')::uuid))$b$),
   ('app.site_card(uuid)','ANY(i.disabled_modules||o.disabled_modules)','ANY(i.disabled_modules||o.disabled_modules||s.setup_hidden)'),
   ('app.toggle_module(uuid,text,boolean,boolean,integer)','UPDATE app.workspace SET revision=revision+1',
    $b$IF system_wide THEN
       UPDATE app.installation SET module_defaults=array_remove(module_defaults,feature)
         WHERE operator_id=app.config('actor');
     END IF;
     UPDATE app.workspace SET setup_hidden=CASE WHEN system_wide THEN array_remove(setup_hidden,feature)
       ELSE setup_hidden END,revision=revision+1$b$),
   ('app.own_agent()','app.own_agent_feature(side.area)=ANY(i.disabled_modules||o.disabled_modules)',
    'app.own_agent_feature(side.area)=ANY(i.disabled_modules||o.disabled_modules||w.setup_hidden)'),
   ('app.own_agent()','app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules)',
    'app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules||w.setup_hidden)'),
   ('app.own_agent_catalog()','app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules)',
    'app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules||w.setup_hidden)'),
   ('app.own_agent_catalog()','NOT m=ANY(i.disabled_modules||o.disabled_modules)',
    'NOT m=ANY(i.disabled_modules||o.disabled_modules||w.setup_hidden)'),
   ('app.agent_read_scope()','app.own_agent_feature(o.area)=ANY(i.disabled_modules||org.disabled_modules)',
    'app.own_agent_feature(o.area)=ANY(i.disabled_modules||org.disabled_modules||w.setup_hidden)'),
   ('app.agent_read_scope()','o.feature=ANY(i.disabled_modules||org.disabled_modules)',
    'o.feature=ANY(i.disabled_modules||org.disabled_modules||w.setup_hidden)')
 ) v(name,marker,replacement)
 UNION ALL
 -- These guards already check installation and organization. Keep their receipt exceptions intact.
 SELECT name,'i.disabled_modules||o.disabled_modules',
   'i.disabled_modules||o.disabled_modules||'||hidden
 FROM (VALUES
   ('app.public_report_lookup(text)','s.setup_hidden'),
   ('app.customer_reports(uuid,integer,text)','s.setup_hidden'),
   ('app.readable_measurements(uuid)','site.setup_hidden'),
   ('app.market_kinds(uuid)','app.setup_hidden(w)'),
   ('app.report_schedule_authority(text,uuid)','app.setup_hidden(w)'),
   ('data.daily_authority(text,data.measurement_source,uuid)','w.setup_hidden'),
   ('data.runs_alone(uuid,text)','s.setup_hidden'),
   ('data.index_authority(uuid)','w.setup_hidden'),
   ('data.impact_authority(data.measurement_source)','w.setup_hidden'),
   ('data.lends_search(uuid)','app.setup_hidden(w)'),
   ('data.visibility_authority(uuid,uuid,text)','app.setup_hidden(w)'),
   ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',
    'app.setup_hidden(s.workspace_id)'),
   ('jobs.visibility_batch_stop(jobs.visibility_batch)','app.setup_hidden(b.workspace_id)'),
   ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',
    'app.setup_hidden(s.workspace_id)'),
   ('jobs.link_schedule_allows(jobs.market_order)','app.setup_hidden(j.workspace_id)'),
   ('jobs.market_allowed(jobs.market_order)','app.setup_hidden(j.workspace_id)'),
   ('jobs.series_authorized(jobs.market_series)','app.setup_hidden(c.workspace_id)'),
   ('jobs.campaign_valid_for_order(jobs.rank_campaign,boolean)','app.setup_hidden(c.workspace_id)'),
   ('jobs.area_schedule_authorized(text,uuid,text,text,uuid,uuid,uuid)','app.setup_hidden(w)'),
   ('jobs.watch_facts(uuid)','app.setup_hidden(r.workspace_id)'),
   ('jobs.local_volume_allowed(jobs.local_volume_order)','app.setup_hidden(j.workspace_id)'),
   ('data.check_site(uuid,uuid,boolean,text)','app.setup_hidden(w)'),
   ('data.link_check_allowed(data.link_check)','app.setup_hidden(c.workspace_id)'),
   ('data.serp_benchmark_allowed(data.serp_benchmark)','app.setup_hidden(b.workspace_id)'),
   ('data.company_available(uuid)','s.setup_hidden'),
   ('data.claim_discovery_task(uuid,uuid)','app.setup_hidden(t.workspace_id)'),
   ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)','app.setup_hidden(t.workspace_id)'),
   ('data.discovery_sells(data.discovery_task)','app.setup_hidden(t.workspace_id)'),
   ('data.review_discovery(uuid,uuid,uuid,uuid,text,numeric,jsonb)','app.setup_hidden(t.workspace_id)')
 ) gates(name,hidden)
 UNION ALL
 -- A team agent can be due on one website and hidden on another.
 SELECT name,'app.agents_enabled('||org||')','app.agents_enabled('||org||','||site||')'
 FROM (VALUES
   ('app.agent_manager(uuid,uuid)','team','w'),
   ('jobs.agent_access_reason(uuid,uuid)','team','w'),
   ('jobs.agent_schedule()','a.organization_id','s.id'),
   ('jobs.agent_starts(boolean)','o.id','w.id'),
   ('jobs.schedule_block(app.agent,uuid)','a.organization_id','w'),
   ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',
    'a.organization_id','w'),
   ('jobs.claim_agent_run(uuid,bigint)','r.organization_id','r.workspace_id'),
   ('jobs.computer_poll(uuid,integer,bigint)','r.organization_id','r.workspace_id'),
   ('app.proposer_site(uuid)','g.organization_id','w'),
   ('app.issue_work_proposer(text,uuid,text,text,text,text,uuid,text)','app.config(''org'')::uuid','w'),
   ('jobs.agent_profile(uuid)','s.organization_id','s.id'),
   ('jobs.agent_price(uuid)','s.organization_id','s.id'),
   ('jobs.agent_connect_grant(uuid)','s.organization_id','s.id'),
   ('jobs.instruction_scope(uuid,uuid,text)','s.organization_id','s.id'),
   ('jobs.agent_models(uuid,uuid)','s.organization_id','s.id'),
   ('jobs.knowledge_models(uuid)','s.organization_id','s.id'),
   ('jobs.queue_knowledge(uuid,uuid,jsonb)','team','w'),
   ('jobs.knowledge_allowed(jobs.knowledge_analysis)','s.organization_id','s.id'),
   ('data.impact_authority(data.measurement_source)','s.organization_id','s.workspace_id')
 ) agents(name,org,site) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION app.claim_installation(text,text,text,text,text,text,text,text),app.choose_registration(text),
 app.set_registration_links(text,text,text),app.setup_progress(),app.save_setup_progress(integer,text,text[],text[],text,boolean),
 app.setup_agents_released(),app.module_defaults(),app.set_module_defaults(integer,text[],boolean) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.claim_installation(text,text,text,text,text,text,text,text),app.choose_registration(text),
 app.set_registration_links(text,text,text),app.setup_progress(),app.save_setup_progress(integer,text,text[],text[],text,boolean),
 app.setup_agents_released(),app.module_defaults(),app.set_module_defaults(integer,text[],boolean) TO cf_app;
