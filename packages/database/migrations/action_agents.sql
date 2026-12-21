-- Action Center agents, phase A (ADR 0012, decisions 11 to 14). The tables
-- come from 0057_action_agents.sql. Only the definer functions below read or
-- write them. Times in UTC ms, money in EUR cents. Briefs and steps are
-- append only. A dismissal locks the package fingerprint.
CREATE OR REPLACE FUNCTION app.features() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ARRAY['keywords','monitoring','googleSearch','competition','backlinks','visibility','knowledge','reports','content','agents'] $$;

DO $$
DECLARE relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'app.agent_environment','app.agent','app.agent_site_cap','app.work_proposer',
    'data.work_brief','data.task_step','data.work_dismissal','data.change_proposal','data.impact_measurement',
    'jobs.agent_run','jobs.agent_run_event','jobs.task_wake','billing.agent_hold'
  ]::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
  END LOOP;
END $$;

-- Agent runs reserve and settle in the EUR ledger like every other paid origin.
ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source CHECK (
  ((source IS NULL) = (source_id IS NULL))
  AND source IN ('audit','keyword','connect','market','visibility','agent')
  AND ((kind IN ('reserve','capture','return')) = (source IS NOT NULL))
);

CREATE OR REPLACE FUNCTION billing.wallet_reserve(
  team uuid,origin text,reference_id uuid,actor_id text,
  cents integer,paid_ceiling integer,price_version integer,at_ms bigint
) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect','market','visibility','agent') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 PERFORM billing.lock_book(team);
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 state:=billing.reconciliation(team,at_ms);
 payable:=(state->>'availableCents')::bigint;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms)
     AND (f.expires_at IS NULL OR f.expires_at>at_ms)
   ORDER BY (f.kind='gift') DESC,f.expires_at NULLS LAST,f.granted_at,f.grant_id LOOP
   share:=least(g.available,remaining);
   IF g.kind='gift' THEN share:=least(share,billing.gift_remaining(g.beneficiary,at_ms));
   ELSE cash:=cash+share; END IF;
   PERFORM billing.post(team,op,g.grant_id,'available','reserved',share);
   remaining:=remaining-share;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 OR cash>paid_ceiling THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(team,0,cents);
 RETURN true;
END $$;

-- Helpers --------------------------------------------------------------------

CREATE FUNCTION app.utc_month_start(at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM date_trunc('month',to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC'))*1000)::bigint
$$;

CREATE FUNCTION app.agents_enabled(team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(bool_and('agents'=ANY(app.features()) AND NOT 'agents'=ANY(i.disabled_modules||o.disabled_modules)),false)
 FROM app.organization o CROSS JOIN app.installation i WHERE o.id=team
$$;

-- The catalog role of a type (packages/contracts/src/agents.ts). Unknown types have none.
CREATE FUNCTION app.agent_role(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN kind='strategist' THEN 'strategist'
  WHEN kind IN ('watcher','competitor_watcher','relaunch_guard') THEN 'watcher'
  WHEN kind='reviewer' THEN 'reviewer'
  WHEN kind IN ('content_maker','technical_maker','link_builder','internal_linker','snippet_specialist',
    'content_refresher','topics_writer','local_seo','ai_visibility','keyword_researcher','international',
    'measurement_engineer','reporter','custom') THEN 'maker' END
$$;

-- Only an owner, an admin or a manager may change agents. Organization-wide
-- agents need a manager of all websites, website agents the site itself.
CREATE FUNCTION app.agent_manager(team uuid,w uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text;
BEGIN
 IF session_user<>'cf_app' OR team IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team)
    OR NOT (card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND (w IS NOT NULL OR card->>'scope'='all')))
    OR (w IS NOT NULL AND NOT EXISTS(SELECT FROM app.authority(who,w) a WHERE a.org=team))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 RETURN who;
END $$;

-- Customer-level members never see costs.
CREATE FUNCTION app.agent_costs(team uuid,who text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=who AND m.organization_id=team
   AND m.role='member' AND m.level='customer')
$$;

CREATE FUNCTION app.agent_card(a app.agent) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('agentId',a.id,'organizationId',a.organization_id,'workspaceId',a.workspace_id,
   'type',a.type,'role',a.role,'name',a.name,'instructions',a.instructions,'workTypes',to_jsonb(a.work_types),
   'pace',a.pace,'state',a.state,'pausedBy',a.paused_by,'budgetCents',a.budget_cents,
   'model',CASE WHEN a.model_policy='auto' THEN jsonb_build_object('policy','auto')
     ELSE jsonb_build_object('policy','fixed','fixedModel',jsonb_strip_nulls(jsonb_build_object(
       'provider',a.fixed_provider,'model',a.fixed_model,'connectionId',a.fixed_connection))) END,
   'revision',a.revision,'createdAt',a.created_at,'removedAt',a.removed_at)
$$;

CREATE FUNCTION app.environment_card(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',team,'kind',coalesce(e.kind,'crawlfoundry'),
   'revision',coalesce(e.revision,0),'changedAt',e.changed_at)
 FROM (SELECT team AS id) t LEFT JOIN app.agent_environment e ON e.organization_id=t.id AND e.workspace_id IS NULL
$$;

-- Money of the current UTC month. Unsettled runs count with their maximum.
CREATE FUNCTION jobs.agent_used(agent uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(r.charged_cents,r.maximum_cents)),0)::bigint FROM jobs.agent_run r
 WHERE r.agent_id=agent AND r.created_at>=app.utc_month_start(at_ms)
$$;
CREATE FUNCTION jobs.site_used(w uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(r.charged_cents,r.maximum_cents)),0)::bigint FROM jobs.agent_run r
 WHERE r.workspace_id=w AND r.created_at>=app.utc_month_start(at_ms)
$$;

-- Organization: agents and environment ------------------------------------------

-- Creates the agent with the given id or changes it at the expected revision.
CREATE FUNCTION app.configure_agent(team uuid,agent_key uuid,w uuid,settings jsonb,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; old app.agent; row_now app.agent; kind text:=settings->>'type'; role_name text;
 types text[]; wanted text:=settings->>'state'; policy text; provider text; model_name text; conn uuid;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 who:=app.agent_manager(team,w);
 IF agent_key IS NULL OR settings IS NULL OR jsonb_typeof(settings)<>'object' THEN RETURN jsonb_build_object('status','invalid'); END IF;
 role_name:=app.agent_role(kind);
 policy:=coalesce(settings#>>'{model,policy}','auto');
 IF policy='fixed' THEN
   provider:=settings#>>'{model,fixedModel,provider}';
   model_name:=settings#>>'{model,fixedModel,model}';
 END IF;
 BEGIN
   conn:=CASE WHEN policy='fixed' THEN (settings#>>'{model,fixedModel,connectionId}')::uuid END;
   types:=ARRAY(SELECT jsonb_array_elements_text(coalesce(settings->'workTypes','[]'::jsonb)));
 EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR data_exception THEN
   RETURN jsonb_build_object('status','invalid');
 END;
 IF role_name IS NULL OR wanted IS NULL OR wanted NOT IN ('active','paused') OR policy NOT IN ('auto','fixed')
    OR NOT types <@ ARRAY['content','content.meta','content.title','content.snippet','content.optimize',
      'content.refresh','content.decay','content.new','content.trend','content.translation','technical',
      'technical.hreflang','site_audit','links.internal','links.external','authority','local','ai_visibility',
      'keywords','research','measurement','tracking','reporting']
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 SELECT * INTO old FROM app.agent WHERE id=agent_key FOR UPDATE;
 BEGIN
   IF NOT FOUND THEN
     IF expected IS NOT NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
     INSERT INTO app.agent(id,organization_id,workspace_id,type,role,name,instructions,work_types,pace,state,paused_by,
       budget_cents,model_policy,fixed_provider,fixed_model,fixed_connection,revision,created_by,created_at)
     VALUES(agent_key,team,w,kind,role_name,settings->>'name',coalesce(settings->>'instructions',''),types,settings->>'pace',
       wanted,CASE WHEN wanted='paused' THEN 'user' END,(settings->>'budgetCents')::integer,policy,provider,model_name,conn,
       1,'user:'||who,at_ms)
     RETURNING * INTO row_now;
     RETURN jsonb_build_object('status','created','agent',app.agent_card(row_now));
   END IF;
   IF old.organization_id<>team THEN RETURN jsonb_build_object('status','not_found'); END IF;
   IF old.workspace_id IS DISTINCT FROM w OR old.type<>kind OR old.state='removed' OR old.revision IS DISTINCT FROM expected
   THEN RETURN jsonb_build_object('status','conflict','agent',app.agent_card(old)); END IF;
   UPDATE app.agent SET name=settings->>'name',instructions=coalesce(settings->>'instructions',''),work_types=types,
     pace=settings->>'pace',state=wanted,
     paused_by=CASE WHEN wanted='active' THEN NULL WHEN old.state='paused' THEN old.paused_by ELSE 'user' END,
     budget_cents=(settings->>'budgetCents')::integer,model_policy=policy,fixed_provider=provider,fixed_model=model_name,
     fixed_connection=conn,revision=revision+1
   WHERE id=agent_key RETURNING * INTO row_now;
   IF (row_now.name,row_now.instructions,row_now.work_types,row_now.pace,row_now.state,row_now.paused_by,
       row_now.budget_cents,row_now.model_policy,row_now.fixed_provider,row_now.fixed_model,row_now.fixed_connection)
      IS NOT DISTINCT FROM (old.name,old.instructions,old.work_types,old.pace,old.state,old.paused_by,
       old.budget_cents,old.model_policy,old.fixed_provider,old.fixed_model,old.fixed_connection)
   THEN RAISE SQLSTATE 'CF010'; END IF;
   RETURN jsonb_build_object('status','changed','agent',app.agent_card(row_now));
 EXCEPTION
   WHEN SQLSTATE 'CF010' THEN RETURN jsonb_build_object('status','same','agent',app.agent_card(old));
   WHEN unique_violation THEN RETURN jsonb_build_object('status','strategist_exists');
   WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range
     THEN RETURN jsonb_build_object('status','invalid');
 END;
END $$;

-- Removed agents stay as rows because runs and steps refer to them.
CREATE FUNCTION app.remove_agent(team uuid,agent_key uuid,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old app.agent; row_now app.agent; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO old FROM app.agent WHERE id=agent_key AND organization_id=team;
 PERFORM app.agent_manager(team,old.workspace_id);
 SELECT * INTO old FROM app.agent WHERE id=agent_key AND organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF old.state='removed' THEN RETURN jsonb_build_object('status','same','agent',app.agent_card(old)); END IF;
 IF old.revision IS DISTINCT FROM expected THEN RETURN jsonb_build_object('status','conflict','agent',app.agent_card(old)); END IF;
 UPDATE app.agent SET state='removed',paused_by=NULL,removed_at=at_ms,revision=revision+1 WHERE id=agent_key RETURNING * INTO row_now;
 UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE target_agent=agent_key AND state='open';
 RETURN jsonb_build_object('status','removed','agent',app.agent_card(row_now));
END $$;

CREATE FUNCTION app.set_agent_environment(team uuid,kind text,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; old app.agent_environment; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 who:=app.agent_manager(team,NULL);
 IF kind IS NULL OR kind NOT IN ('crawlfoundry','own_computer','own_server') THEN RETURN jsonb_build_object('status','invalid'); END IF;
 SELECT * INTO old FROM app.agent_environment WHERE organization_id=team AND workspace_id IS NULL FOR UPDATE;
 IF coalesce(old.revision,0) IS DISTINCT FROM expected THEN
   RETURN jsonb_build_object('status','conflict','environment',app.environment_card(team));
 END IF;
 IF old.kind=kind THEN RETURN jsonb_build_object('status','same','environment',app.environment_card(team)); END IF;
 IF old.id IS NULL THEN
   INSERT INTO app.agent_environment(organization_id,kind,revision,changed_by,changed_at) VALUES(team,kind,1,'user:'||who,at_ms);
 ELSE
   UPDATE app.agent_environment SET kind=set_agent_environment.kind,revision=revision+1,changed_by='user:'||who,changed_at=at_ms
   WHERE id=old.id;
 END IF;
 RETURN jsonb_build_object('status','changed','environment',app.environment_card(team));
END $$;

-- Agents the member may see: organization-wide ones and those of readable sites.
CREATE FUNCTION app.agent_overview(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); costs boolean;
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 costs:=app.agent_costs(team,who);
 RETURN jsonb_build_object('organizationId',team,
   'canManage',card->>'role' IN ('owner','admin') OR card->>'level'='manage',
   'costs',costs,
   'environment',app.environment_card(team),
   'agents',coalesce((SELECT jsonb_agg(app.agent_card(a)||jsonb_build_object(
       'monthUsedCents',CASE WHEN costs THEN jobs.agent_used(a.id,at_ms) END,
       'lastRunAt',(SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id)) ORDER BY a.created_at,a.id)
     FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed'
       AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.authority(who,a.workspace_id) s WHERE s.org=team))),'[]'::jsonb),
   'siteCaps',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',c.workspace_id,'monthlyCents',c.monthly_cents)
       ORDER BY c.workspace_id)
     FROM app.agent_site_cap c WHERE costs AND c.organization_id=team
       AND EXISTS(SELECT FROM app.authority(who,c.workspace_id) s WHERE s.org=team)),'[]'::jsonb));
END $$;

-- Websites: shared guards and the task history -----------------------------------

CREATE FUNCTION data.agent_team(w uuid,writing boolean) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('agents',writing) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 RETURN app.config('org')::uuid;
END $$;

CREATE FUNCTION data.worker_only() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE FUNCTION data.agent_touch(w uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 SELECT pg_notify('cf_changes','');
$$;

-- Where a package came from: an audit finding, Search Console, stored data or a person.
CREATE FUNCTION data.task_origin(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH k AS (
   SELECT p.creator,CASE
     WHEN EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task) THEN 'site_audit'
     WHEN EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task) THEN 'search_console'
     ELSE (SELECT CASE d.source WHEN 'ranking' THEN 'rankings' WHEN 'gap' THEN 'competitors' WHEN 'market' THEN 'market'
        ELSE 'backlinks' END FROM data.data_evidence d WHERE d.workspace_id=w AND d.package_id=task ORDER BY d.baseline DESC LIMIT 1)
   END AS kind
   FROM data.work_package p WHERE p.workspace_id=w AND p.id=task
 )
 SELECT jsonb_build_object('kind',coalesce(kind,'user'),
   'requester',CASE WHEN kind IS NULL THEN 'user:'||creator ELSE 'source:'||kind END) FROM k
$$;

CREATE FUNCTION data.brief_default(kind text,at_ms bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('goal',NULL,'origin',jsonb_build_object('kind',kind,'at',at_ms),'assignee',NULL,
   'assignment',NULL,'evidence','[]'::jsonb,'rationale',NULL,'affected','[]'::jsonb,'knowledge','[]'::jsonb,
   'constraints','[]'::jsonb,'acceptance','[]'::jsonb,'approval',jsonb_build_object('start',false,'publish',true),
   'budgetCapCents',NULL,'verify',jsonb_build_object('method','none'),'userInstructions','[]'::jsonb,
   'dismissals','[]'::jsonb,'wakes','[]'::jsonb)
$$;

-- Version 1 for a package without a brief. The caller holds the package lock.
CREATE FUNCTION data.ensure_brief(w uuid,task uuid,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v integer; p data.work_package; o jsonb;
BEGIN
 SELECT max(version) INTO v FROM data.work_brief WHERE workspace_id=w AND package_id=task;
 IF v IS NOT NULL THEN RETURN v; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN NULL; END IF;
 o:=data.task_origin(w,task);
 INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,agent_id,requester,created_at)
 VALUES(w,task,1,data.brief_default(o->>'kind',p.created_at),'created','system',NULL,o->>'requester',greatest(at_ms,p.created_at));
 RETURN 1;
END $$;

-- Appends a complete brief body as the next version. NULL on a stale version
-- or an assignee outside the website's organization.
CREATE FUNCTION data.write_brief(w uuid,task uuid,why text,body jsonb,expected integer,actor_ref text,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cur data.work_brief; worker uuid;
BEGIN
 SELECT * INTO cur FROM data.work_brief WHERE workspace_id=w AND package_id=task ORDER BY version DESC LIMIT 1;
 IF coalesce(cur.version,0) IS DISTINCT FROM expected OR body IS NULL OR jsonb_typeof(body)<>'object' THEN RETURN NULL; END IF;
 IF jsonb_typeof(body->'assignee')='string' THEN worker:=(body->>'assignee')::uuid; END IF;
 IF worker IS NOT NULL AND NOT EXISTS(SELECT FROM app.agent a JOIN app.workspace s ON s.organization_id=a.organization_id
    WHERE a.id=worker AND s.id=w AND a.state<>'removed' AND (a.workspace_id IS NULL OR a.workspace_id=w)) THEN RETURN NULL; END IF;
 INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,agent_id,requester,created_at)
 VALUES(w,task,expected+1,body,why,actor_ref,worker,coalesce(cur.requester,data.task_origin(w,task)->>'requester'),at_ms);
 RETURN expected+1;
EXCEPTION WHEN invalid_text_representation THEN RETURN NULL;
END $$;

-- Appends one step. NULL once a task holds 200 steps.
CREATE FUNCTION data.write_step(w uuid,task uuid,actor_ref text,step_kind text,summary_text text,result_text text,
  to_ref text,run uuid,provider_name text,model_name text,cost integer,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 SELECT coalesce(max(seq),0)+1 INTO n FROM data.task_step WHERE workspace_id=w AND package_id=task;
 IF n>200 THEN RETURN NULL; END IF;
 INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,provider,model,run_id,kind,summary,result,to_actor,brief_version,cost_cents)
 VALUES(w,task,n,at_ms,actor_ref,provider_name,model_name,run,step_kind,left(btrim(summary_text),500),left(result_text,300),to_ref,
   coalesce((SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task),0),cost);
 RETURN n;
END $$;

-- Brief versions and steps are history. Only the package cascade removes them.
CREATE FUNCTION data.append_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' AND NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=OLD.workspace_id AND p.id=OLD.package_id)
 THEN RETURN OLD; END IF;
 RAISE EXCEPTION 'Task history is append only' USING ERRCODE='insufficient_privilege';
END $$;
CREATE TRIGGER work_brief_append_only BEFORE UPDATE OR DELETE ON data.work_brief
 FOR EACH ROW EXECUTE FUNCTION data.append_only();
CREATE TRIGGER task_step_append_only BEFORE UPDATE OR DELETE ON data.task_step
 FOR EACH ROW EXECUTE FUNCTION data.append_only();

-- A lasting dismissal outlives an erased package. A source that finds the same
-- fingerprint again creates the package already declined.
CREATE FUNCTION data.dismissed_fingerprint() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d data.work_dismissal;
BEGIN
 SELECT * INTO d FROM data.work_dismissal WHERE workspace_id=NEW.workspace_id AND fingerprint=NEW.fingerprint
   AND revoked_at IS NULL;
 IF NOT FOUND THEN RETURN NEW; END IF;
 UPDATE data.work_dismissal SET package_id=NEW.id WHERE workspace_id=NEW.workspace_id AND fingerprint=NEW.fingerprint;
 IF d.code<>'not_now' AND NEW.decision IS NULL THEN
   NEW.decision:='declined'; NEW.decided_at:=NEW.created_at; NEW.decided_by:=regexp_replace(d.actor,'^user:','');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER dismissed_fingerprint BEFORE INSERT ON data.work_package
 FOR EACH ROW EXECUTE FUNCTION data.dismissed_fingerprint();

-- The agent that works on a task: the current assignee, else the strategist
-- of the website, else the organization's strategist.
CREATE FUNCTION data.task_target(w uuid,task uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(
   (SELECT a.id FROM data.work_brief b JOIN app.agent a ON a.id=b.agent_id AND a.state<>'removed'
     WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version DESC LIMIT 1),
   (SELECT a.id FROM app.agent a JOIN app.workspace s ON s.id=w AND s.organization_id=a.organization_id
     WHERE a.role='strategist' AND a.state<>'removed' AND (a.workspace_id IS NULL OR a.workspace_id=w)
     ORDER BY a.workspace_id NULLS LAST LIMIT 1))
$$;

-- One open wake per task and target (or per target without a task).
CREATE FUNCTION jobs.request_wake(team uuid,w uuid,task uuid,target uuid,by_ref text,why text,note_text text,cap integer,at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE found_id uuid; made uuid:=gen_random_uuid();
BEGIN
 FOR i IN 1..2 LOOP
   SELECT id INTO found_id FROM jobs.task_wake WHERE workspace_id=w AND target_agent=target AND state='open'
     AND package_id IS NOT DISTINCT FROM task FOR UPDATE;
   IF FOUND THEN RETURN jsonb_build_object('wakeId',found_id,'created',false); END IF;
   INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,by_actor,reason,note,maximum_cents,requested_at,state)
   VALUES(made,team,w,task,target,by_ref,why,left(note_text,200),cap,at_ms,'open') ON CONFLICT DO NOTHING;
   IF FOUND THEN RETURN jsonb_build_object('wakeId',made,'created',true); END IF;
 END LOOP;
 RAISE serialization_failure;
END $$;

-- Idempotency keys of person commands (jobs.request). 'new', 'same' or 'conflict'.
CREATE FUNCTION jobs.replay(team uuid,actor_ref text,cmd text,idem uuid,payload jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('state',CASE WHEN r.hash=encode(sha256(convert_to(payload::text,'UTF8')),'hex')
     THEN 'same' ELSE 'conflict' END,'operation',r.operation_id)
   FROM jobs.request r WHERE r.organization_id=team AND r.actor=actor_ref AND r.command=cmd AND r.key=idem),
   jsonb_build_object('state','new'))
$$;
CREATE FUNCTION jobs.remember(team uuid,actor_ref text,cmd text,idem uuid,payload jsonb,result uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
 VALUES(team,actor_ref,cmd,idem,encode(sha256(convert_to(payload::text,'UTF8')),'hex'),result) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

-- Websites: person actions ---------------------------------------------------------

CREATE FUNCTION app.set_site_cap(w uuid,cap integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 team:=app.config('org')::uuid;
 IF cap IS NULL THEN DELETE FROM app.agent_site_cap WHERE workspace_id=w;
 ELSIF cap NOT BETWEEN 0 AND 10000000 THEN RETURN jsonb_build_object('status','invalid');
 ELSE
   INSERT INTO app.agent_site_cap(organization_id,workspace_id,monthly_cents,changed_by,changed_at)
   VALUES(team,w,cap,'user:'||app.config('actor'),at_ms)
   ON CONFLICT(workspace_id) DO UPDATE SET organization_id=team,monthly_cents=cap,changed_by=EXCLUDED.changed_by,changed_at=at_ms;
 END IF;
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','changed','cap',jsonb_build_object('workspaceId',w,'monthlyCents',cap));
END $$;

-- Start now: one open wake for the agent that works on the task.
CREATE FUNCTION data.task_start(w uuid,task uuid,cap integer,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; actor_ref text; p data.work_package; target uuid; agent_state text; wake jsonb; prior jsonb; payload jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid; actor_ref:='user:'||app.config('actor');
 IF task IS NULL OR idem IS NULL OR cap IS NULL OR cap NOT BETWEEN 0 AND 1000000 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,task,cap);
 prior:=jobs.replay(team,actor_ref,'task.start',idem,payload);
 IF prior->>'state'<>'new' THEN
   RETURN jsonb_build_object('status',prior->>'state','wakeId',prior->'operation');
 END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 THEN RETURN jsonb_build_object('status','deferred'); END IF;
 target:=data.task_target(w,task);
 SELECT state INTO agent_state FROM app.agent WHERE id=target;
 IF target IS NULL THEN RETURN jsonb_build_object('status','no_agent'); END IF;
 IF agent_state<>'active' THEN RETURN jsonb_build_object('status','paused','agentId',target); END IF;
 PERFORM data.ensure_brief(w,task,at_ms);
 wake:=jobs.request_wake(team,w,task,target,actor_ref,'user_start_now',NULL,cap,at_ms);
 IF (wake->>'created')::boolean THEN
   PERFORM data.write_step(w,task,actor_ref,'woken','Start requested',NULL,'agent:'||target,NULL,NULL,NULL,NULL,at_ms);
   PERFORM app.changed(w);
 END IF;
 PERFORM jobs.remember(team,actor_ref,'task.start',idem,payload,(wake->>'wakeId')::uuid);
 RETURN jsonb_build_object('status',CASE WHEN (wake->>'created')::boolean THEN 'requested' ELSE 'same' END,
   'wakeId',wake->'wakeId','agentId',target);
END $$;

-- Add instruction: a new brief version with the person's words.
CREATE FUNCTION data.task_instruct(w uuid,task uuid,words text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; actor_ref text; p data.work_package; v integer; b data.work_brief; body jsonb; prior jsonb; payload jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid; actor_ref:='user:'||app.config('actor');
 words:=btrim(words);
 IF task IS NULL OR idem IS NULL OR words IS NULL OR length(words) NOT BETWEEN 1 AND 2000 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 payload:=jsonb_build_array(w,task,words);
 prior:=jobs.replay(team,actor_ref,'task.instruct',idem,payload);
 IF prior->>'state'<>'new' THEN RETURN jsonb_build_object('status',prior->>'state'); END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task AND version=v;
 IF jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>=50
    OR (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 body:=jsonb_set(b.body,'{userInstructions}',coalesce(b.body->'userInstructions','[]'::jsonb)
   ||jsonb_build_array(jsonb_build_object('text',words,'by',actor_ref,'at',at_ms)));
 v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);
 PERFORM data.write_step(w,task,actor_ref,'instructed',words,NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM jobs.remember(team,actor_ref,'task.instruct',idem,payload,NULL);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','added','briefVersion',v);
END $$;

-- Approve the start (package approval) or the result (instruction proposal).
CREATE FUNCTION data.task_approve(w uuid,task uuid,target text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; manager uuid; actor_ref text; proposal data.change_proposal;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 actor_ref:='user:'||app.config('actor');
 SELECT m.id INTO manager FROM data.work_members(w) m WHERE m.mine AND m.manager;
 IF manager IS NULL OR target IS NULL OR target NOT IN ('start','result') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 PERFORM data.ensure_brief(w,task,at_ms);
 IF target='start' THEN
   IF p.approved_by IS NOT NULL THEN RETURN jsonb_build_object('status','same'); END IF;
   UPDATE data.work_package SET assignee=coalesce(assignee,manager),approved_by=manager,approved_at=at_ms
   WHERE workspace_id=w AND id=task;
   PERFORM data.write_step(w,task,actor_ref,'decided','Start approved',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 ELSE
   SELECT * INTO proposal FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND state IN ('ready','approved') FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
   IF proposal.state='approved' THEN RETURN jsonb_build_object('status','same'); END IF;
   UPDATE data.change_proposal SET state='approved',approved_by=actor_ref,approved_at=at_ms WHERE id=proposal.id;
   PERFORM data.write_step(w,task,actor_ref,'decided','Result approved',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 END IF;
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','approved');
END $$;

-- Remove with a reason. Lasting reasons decline the package and lock its
-- fingerprint. "Not now" hides it for 30 days. No replacement is created.
CREATE FUNCTION data.dismiss_work(w uuid,task uuid,code_name text,note_text text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; who text; actor_ref text; p data.work_package; v integer; b data.work_brief; body jsonb; prior jsonb;
 payload jsonb; entry jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 team:=app.config('org')::uuid; who:=app.config('actor'); actor_ref:='user:'||who;
 note_text:=nullif(btrim(note_text),'');
 IF task IS NULL OR idem IS NULL OR code_name IS NULL OR code_name NOT IN ('not_relevant','already_done','wrong_finding','not_now')
    OR length(note_text)>500 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,task,code_name,note_text);
 prior:=jobs.replay(team,actor_ref,'task.remove',idem,payload);
 IF prior->>'state'<>'new' THEN RETURN jsonb_build_object('status',prior->>'state'); END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 THEN RETURN jsonb_build_object('status','same'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task AND version=v;
 INSERT INTO data.work_dismissal AS d(workspace_id,fingerprint,package_id,code,note,actor,at,until,source)
 VALUES(w,p.fingerprint,task,code_name,note_text,actor_ref,at_ms,CASE WHEN code_name='not_now' THEN at_ms+2592000000 END,b.requester)
 ON CONFLICT(workspace_id,fingerprint) DO UPDATE SET package_id=EXCLUDED.package_id,code=EXCLUDED.code,note=EXCLUDED.note,
   actor=EXCLUDED.actor,at=EXCLUDED.at,until=EXCLUDED.until,source=EXCLUDED.source,source_notified_at=NULL,revoked_at=NULL;
 IF code_name<>'not_now' THEN
   UPDATE data.work_package SET decision='declined',decided_at=at_ms,decided_by=who WHERE workspace_id=w AND id=task;
 END IF;
 entry:=jsonb_strip_nulls(jsonb_build_object('code',code_name,'note',note_text,'by',actor_ref,'at',at_ms));
 body:=jsonb_set(b.body,'{dismissals}',coalesce((SELECT jsonb_agg(x ORDER BY n) FROM jsonb_array_elements(b.body->'dismissals')
   WITH ORDINALITY AS e(x,n) WHERE n>jsonb_array_length(b.body->'dismissals')-19),'[]'::jsonb)||jsonb_build_array(entry));
 PERFORM data.write_brief(w,task,'dismissed',body,v,actor_ref,at_ms);
 UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE workspace_id=w AND package_id=task AND state='open';
 UPDATE data.change_proposal SET state='withdrawn' WHERE workspace_id=w AND package_id=task AND state='ready';
 PERFORM data.write_step(w,task,actor_ref,'removed',code_name||coalesce(': '||note_text,''),NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM jobs.remember(team,actor_ref,'task.remove',idem,payload,NULL);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','removed','until',CASE WHEN code_name='not_now' THEN at_ms+2592000000 END);
END $$;

-- A task went live: the measurement starts with the 28 days before, which
-- the caller computed from the stored Search Console rows.
CREATE FUNCTION data.record_live(w uuid,task uuid,urls text[],baseline jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS DISTINCT FROM 'applied' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF EXISTS(SELECT FROM data.impact_measurement WHERE workspace_id=w AND package_id=task) THEN
   RETURN jsonb_build_object('status','same');
 END IF;
 INSERT INTO data.impact_measurement(workspace_id,package_id,live_at,pages,before,due_at,state)
 VALUES(w,task,p.decided_at,urls,baseline,p.decided_at+2419200000,'measuring');
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','measuring','dueAt',p.decided_at+2419200000);
EXCEPTION WHEN check_violation OR not_null_violation THEN RETURN jsonb_build_object('status','invalid');
END $$;

-- Websites: reading ------------------------------------------------------------

CREATE FUNCTION jobs.run_card(r jobs.agent_run,costs boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('runId',r.id,'agentId',r.agent_id,'packageId',r.package_id,'state',r.state,'runner',r.runner,
   'provider',r.provider,'model',r.model,'chosenBy',r.chosen_by,
   'maximumCents',CASE WHEN costs THEN r.maximum_cents END,'chargedCents',CASE WHEN costs THEN r.charged_cents END,
   'tokensIn',r.tokens_in,'tokensOut',r.tokens_out,'failure',r.failure,'createdAt',r.created_at,
   'startedAt',r.started_at,'finishedAt',r.finished_at)
$$;
CREATE FUNCTION data.step_card(s data.task_step,costs boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('seq',s.seq,'at',s.at,'actor',s.actor,'provider',s.provider,'model',s.model,'runId',s.run_id,
   'kind',s.kind,'summary',s.summary,'result',s.result,'toActor',s.to_actor,'briefVersion',s.brief_version,
   'costCents',CASE WHEN costs THEN s.cost_cents END)
$$;
CREATE FUNCTION jobs.wake_card(k jobs.task_wake) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('wakeId',k.id,'packageId',k.package_id,'targetAgent',k.target_agent,'byActor',k.by_actor,
   'reason',k.reason,'note',k.note,'maximumCents',k.maximum_cents,'requestedAt',k.requested_at,'state',k.state,'runId',k.run_id)
$$;
CREATE FUNCTION data.brief_card(b data.work_brief) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('packageId',b.package_id,'version',b.version,'reason',b.reason,'actor',b.actor,'agentId',b.agent_id,
   'requester',b.requester,'createdAt',b.created_at,'body',b.body)
$$;

-- Everything the server needs to build the task page. The raw brief is
-- returned to the server only. The page shows its summary.
CREATE FUNCTION data.task_record(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); costs boolean; p data.work_package;
BEGIN
 costs:=app.agent_costs(team,app.config('actor'));
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('packageId',p.id,'createdAt',p.created_at,'decision',p.decision,'approvedAt',p.approved_at,
   'costs',costs,'origin',data.task_origin(w,task),
   'brief',(SELECT data.brief_card(b) FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version DESC LIMIT 1),
   'steps',coalesce((SELECT jsonb_agg(data.step_card(s,costs) ORDER BY s.seq) FROM data.task_step s
     WHERE s.workspace_id=w AND s.package_id=task),'[]'::jsonb),
   'proposal',(SELECT jsonb_build_object('proposalId',c.id,'runId',c.run_id,'source',c.source,'state',c.state,'summary',c.summary,
       'instruction',c.instruction,'briefVersion',c.brief_version,'createdAt',c.created_at,'approvedAt',c.approved_at)
     FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task ORDER BY c.created_at DESC LIMIT 1),
   'runs',coalesce((SELECT jsonb_agg(jobs.run_card(r,costs) ORDER BY r.created_at DESC) FROM (SELECT * FROM jobs.agent_run r
     WHERE r.workspace_id=w AND r.package_id=task ORDER BY r.created_at DESC LIMIT 20) r),'[]'::jsonb),
   'wake',(SELECT jobs.wake_card(k) FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=task
     AND k.state IN ('open','taken') ORDER BY k.requested_at DESC LIMIT 1),
   'dismissal',(SELECT jsonb_build_object('code',d.code,'note',d.note,'actor',d.actor,'at',d.at,'until',d.until)
     FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL),
   'agents',coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',a.id,'type',a.type,'name',a.name,'state',a.state))
     FROM app.agent a WHERE a.organization_id=team AND (a.id IN (SELECT b.agent_id FROM data.work_brief b
       WHERE b.workspace_id=w AND b.package_id=task) OR a.id IN (SELECT r.agent_id FROM jobs.agent_run r
       WHERE r.workspace_id=w AND r.package_id=task))),'[]'::jsonb));
END $$;

-- Card data for every package of the website. The server derives the lane.
CREATE FUNCTION data.task_overlay(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,
     'requester',coalesce(b.requester,data.task_origin(w,p.id)->>'requester'),
     'agentId',b.agent_id,
     'assignment',CASE WHEN jsonb_typeof(b.body->'assignment')='object' THEN jsonb_build_object(
       'agent',b.body#>'{assignment,agent}','provider',b.body#>'{assignment,provider}',
       'model',b.body#>'{assignment,model}','chosenBy',b.body#>'{assignment,chosenBy}') END,
     'briefVersion',coalesce(b.version,0),
     'steps',jsonb_build_object('count',coalesce(s.total,0),'handedBack',coalesce(s.handed,0)),
     'lastStep',s.last_kind,
     'wake',EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=p.id AND k.state IN ('open','taken')),
     'running',EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=p.id AND r.state IN ('queued','running','claimed')),
     'deferredUntil',(SELECT d.until FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
       AND d.code='not_now' AND d.revoked_at IS NULL AND d.until>at_ms),
     'proposal',(SELECT c.state FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state IN ('ready','approved')))
   ORDER BY p.created_at DESC,p.id)
   FROM data.work_package p
   LEFT JOIN LATERAL (SELECT * FROM data.work_brief x WHERE x.workspace_id=w AND x.package_id=p.id ORDER BY x.version DESC LIMIT 1) b ON true
   LEFT JOIN LATERAL (SELECT count(*) AS total,
       count(*) FILTER (WHERE t.kind='handedBack' AND t.seq>coalesce((SELECT max(u.seq) FROM data.task_step u
         WHERE u.workspace_id=w AND u.package_id=p.id AND u.actor LIKE 'user:%'),0)) AS handed,
       (SELECT t2.kind FROM data.task_step t2 WHERE t2.workspace_id=w AND t2.package_id=p.id ORDER BY t2.seq DESC LIMIT 1) AS last_kind
     FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id) s ON true
   WHERE p.workspace_id=w),'[]'::jsonb);
END $$;

-- Runs of the website, newest first, with the cost of the current UTC week per agent.
CREATE FUNCTION jobs.agent_runs(w uuid,lim integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); costs boolean; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 week_start bigint;
BEGIN
 costs:=app.agent_costs(team,app.config('actor'));
 week_start:=(extract(epoch FROM date_trunc('week',to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC'))*1000)::bigint;
 RETURN jsonb_build_object('workspaceId',w,'costs',costs,
   'runs',coalesce((SELECT jsonb_agg(jobs.run_card(r,costs) ORDER BY r.created_at DESC,r.id) FROM (SELECT * FROM jobs.agent_run r
     WHERE r.workspace_id=w ORDER BY r.created_at DESC,r.id LIMIT least(greatest(coalesce(lim,50),1),200)) r),'[]'::jsonb),
   'week',CASE WHEN costs THEN coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',x.agent_id,'cents',x.cents,'runs',x.runs)
       ORDER BY x.cents DESC,x.agent_id)
     FROM (SELECT r.agent_id,sum(coalesce(r.charged_cents,r.maximum_cents))::integer AS cents,count(*)::integer AS runs
       FROM jobs.agent_run r WHERE r.workspace_id=w AND r.created_at>=week_start GROUP BY r.agent_id) x),'[]'::jsonb)
     ELSE '[]'::jsonb END);
END $$;

CREATE FUNCTION data.impact_list(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false);
BEGIN
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',m.package_id,'liveAt',m.live_at,'dueAt',m.due_at,
     'pages',to_jsonb(m.pages),'state',m.state,'before',m.before,'after',m.after,'terms',m.terms,
     'agentId',(SELECT b.agent_id FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=m.package_id
       ORDER BY b.version DESC LIMIT 1),
     'chargedCents',CASE WHEN app.agent_costs(team,app.config('actor')) THEN (SELECT coalesce(sum(r.charged_cents),0)
       FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=m.package_id) END)
   ORDER BY m.live_at DESC,m.package_id)
   FROM data.impact_measurement m WHERE m.workspace_id=w),'[]'::jsonb);
END $$;

-- Worker: schedule, admission and runs -------------------------------------------

-- Active agents per website of organizations with the module on.
CREATE FUNCTION jobs.agent_schedule() RETURNS TABLE(agent_id uuid,organization_id uuid,workspace_id uuid,type text,role text,
  pace text,last_run_at bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN QUERY SELECT a.id,a.organization_id,s.id,a.type,a.role,a.pace,
   (SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id AND r.workspace_id=s.id)
 FROM app.agent a JOIN app.workspace s ON s.organization_id=a.organization_id AND (a.workspace_id IS NULL OR a.workspace_id=s.id)
 WHERE a.state='active' AND app.agents_enabled(a.organization_id)
 ORDER BY a.id,s.id;
END $$;

CREATE FUNCTION jobs.open_wakes(lim integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jobs.wake_card(k)||jsonb_build_object('workspaceId',k.workspace_id) ORDER BY k.requested_at,k.id)
   FROM (SELECT * FROM jobs.task_wake k WHERE k.state='open' ORDER BY k.requested_at,k.id
     LIMIT least(greatest(coalesce(lim,20),1),200)) k),'[]'::jsonb);
END $$;

-- Admits one run when the agent budget, the website cap and the balance all
-- cover its maximum. The caller enqueues agent-v1 in the same transaction.
CREATE FUNCTION jobs.admit_agent_run(run uuid,agent_key uuid,w uuid,task uuid,wake uuid,request_key uuid,provider_name text,
  model_name text,chosen text,connection uuid,playbook text,knowledge text,brief integer,digest text,cap integer,
  price_ver integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a app.agent; s app.workspace; k jobs.task_wake; prior jobs.agent_run; site_cap integer; used bigint; who text;
 env text; b billing.budget; bucket text; amount integer;
BEGIN
 PERFORM data.worker_only();
 IF run IS NULL OR agent_key IS NULL OR w IS NULL OR request_key IS NULL OR at_ms IS NULL OR cap IS NULL OR cap NOT BETWEEN 0 AND 1000000
    OR (cap>0 AND (price_ver IS NULL OR price_ver<=0)) THEN RETURN 'invalid'; END IF;
 SELECT * INTO a FROM app.agent WHERE id=agent_key FOR UPDATE;
 SELECT * INTO s FROM app.workspace WHERE id=w;
 IF a.id IS NULL OR s.id IS NULL OR s.organization_id<>a.organization_id OR (a.workspace_id IS NOT NULL AND a.workspace_id<>w)
 THEN RETURN 'not_found'; END IF;
 SELECT * INTO prior FROM jobs.agent_run x WHERE x.workspace_id=w AND x.request=request_key;
 IF FOUND THEN
   RETURN CASE WHEN prior.id=run AND prior.agent_id=agent_key AND prior.package_id IS NOT DISTINCT FROM task
     AND prior.maximum_cents=cap THEN 'same' ELSE 'conflict' END;
 END IF;
 IF NOT app.agents_enabled(a.organization_id) THEN RETURN 'disabled'; END IF;
 IF a.state<>'active' THEN RETURN 'paused'; END IF;
 IF task IS NOT NULL AND NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL)
 THEN RETURN 'not_found'; END IF;
 IF wake IS NOT NULL THEN
   SELECT * INTO k FROM jobs.task_wake WHERE id=wake FOR UPDATE;
   IF NOT FOUND OR k.state<>'open' OR k.target_agent<>agent_key OR k.workspace_id<>w OR k.package_id IS DISTINCT FROM task
      OR cap>coalesce(k.maximum_cents,cap) THEN RETURN 'conflict'; END IF;
 END IF;
 used:=jobs.agent_used(agent_key,at_ms);
 IF used+cap>a.budget_cents THEN
   IF used>=a.budget_cents AND used>0 THEN
     UPDATE app.agent SET state='paused',paused_by='budget',revision=revision+1 WHERE id=agent_key;
   END IF;
   RETURN 'agent_budget';
 END IF;
 SELECT monthly_cents INTO site_cap FROM app.agent_site_cap WHERE workspace_id=w;
 IF site_cap IS NOT NULL AND jobs.site_used(w,at_ms)+cap>site_cap THEN RETURN 'site_cap'; END IF;
 who:=CASE WHEN k.by_actor LIKE 'user:%' THEN substr(k.by_actor,6) ELSE substr(a.created_by,6) END;
 SELECT coalesce((SELECT e.kind FROM app.agent_environment e WHERE e.organization_id=a.organization_id AND e.workspace_id IS NULL),
   'crawlfoundry') INTO env;
 PERFORM billing.lock_parents(w,a.organization_id,s.customer_id,who);
 BEGIN
   INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,package_id,wake_id,environment,runner,provider,model,
     chosen_by,connection_id,state,actor,request,playbook_version,knowledge_version,brief_version,input_digest,maximum_cents,
     price_version,created_at)
   VALUES(run,a.organization_id,w,s.customer_id,agent_key,task,wake,env,'platform',provider_name,model_name,chosen,connection,'queued',
     'agent:'||agent_key,request_key,playbook,knowledge,brief,digest,cap,price_ver,at_ms);
   IF cap>0 THEN
     PERFORM FROM billing.wallet WHERE organization_id=a.organization_id AND price_version=price_ver FOR UPDATE;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF003'; END IF;
     IF NOT billing.wallet_reserve(a.organization_id,'agent',run,who,cap,cap,price_ver,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;
     FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,a.organization_id,s.customer_id,who) y ON y.id=x.id
       WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
       IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
       bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
       amount:=CASE b.unit WHEN 'cents' THEN cap ELSE 1 END;
       IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
       INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
         ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
         WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
       IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
       INSERT INTO billing.agent_hold(run_id,budget,"window",amount) VALUES(run,b.id,bucket,amount);
     END LOOP;
   END IF;
 EXCEPTION
   WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   WHEN SQLSTATE 'CF002' THEN RETURN 'balance';
   WHEN SQLSTATE 'CF003' THEN RETURN 'conflict';
   WHEN check_violation THEN RETURN 'invalid';
 END;
 IF wake IS NOT NULL THEN
   UPDATE jobs.task_wake SET state='taken',taken_at=at_ms,run_id=run WHERE id=wake;
 END IF;
 RETURN 'admitted';
END $$;

-- Claims a queued run or a running one whose lease ran out. The generation
-- fences every later write of an older delivery.
CREATE FUNCTION jobs.claim_agent_run(run uuid,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; a app.agent; gen integer;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF NOT FOUND OR NOT (r.state='queued' OR (r.state='running' AND r.lease_until<=at_ms)) THEN RETURN NULL; END IF;
 SELECT * INTO a FROM app.agent WHERE id=r.agent_id;
 IF a.state='removed' OR (a.state='paused' AND a.paused_by='user') OR NOT app.agents_enabled(r.organization_id) THEN
   PERFORM jobs.finish_agent_run(r,CASE WHEN a.state='removed' THEN 'revoked' ELSE 'cancelled' END,0,NULL,NULL,'stopped',at_ms);
   RETURN NULL;
 END IF;
 UPDATE jobs.agent_run SET state='running',generation=generation+1,lease_until=at_ms+600000,started_at=coalesce(started_at,at_ms)
 WHERE id=run RETURNING generation INTO gen;
 RETURN gen;
END $$;

-- The current holder of a run. Raises for a stale generation.
CREATE FUNCTION jobs.agent_lease(run uuid,gen integer) RETURNS jobs.agent_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF NOT FOUND OR r.state<>'running' OR r.generation IS DISTINCT FROM gen THEN RAISE insufficient_privilege; END IF;
 RETURN r;
END $$;

CREATE FUNCTION jobs.renew_agent_run(run uuid,gen integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 UPDATE jobs.agent_run SET lease_until=greatest(lease_until,at_ms+600000) WHERE id=r.id;
 RETURN true;
END $$;

CREATE FUNCTION jobs.agent_event(run uuid,gen integer,event_kind text,detail jsonb,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); n integer;
BEGIN
 SELECT coalesce(max(seq),0)+1 INTO n FROM jobs.agent_run_event WHERE run_id=r.id;
 IF n>500 THEN RETURN NULL; END IF;
 INSERT INTO jobs.agent_run_event(run_id,seq,at,kind,detail) VALUES(r.id,n,at_ms,event_kind,detail);
 RETURN n;
END $$;

-- Agent writes. Every role writes steps. Only the strategist plans briefs.
-- Any agent may hand a task back, which raises the brief version.
CREATE FUNCTION data.agent_brief(run uuid,gen integer,task uuid,why text,body jsonb,expected integer,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); a app.agent; v integer;
BEGIN
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;
 IF why IS NULL OR why NOT IN ('created','assigned','handed_back','replanned','woken')
    OR (a.role<>'strategist' AND why<>'handed_back') THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF expected=0 AND why<>'created' THEN PERFORM data.ensure_brief(r.workspace_id,task,at_ms); RETURN NULL; END IF;
 v:=data.write_brief(r.workspace_id,task,why,body,expected,'agent:'||a.id,at_ms);
 IF v IS NOT NULL THEN PERFORM data.agent_touch(r.workspace_id); END IF;
 RETURN v;
END $$;

CREATE FUNCTION data.agent_step(run uuid,gen integer,task uuid,step_kind text,summary_text text,result_text text,to_ref text,
  cost integer,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); n integer;
BEGIN
 IF step_kind IS NULL OR step_kind IN ('instructed','removed') THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 n:=data.write_step(r.workspace_id,task,'agent:'||r.agent_id,step_kind,summary_text,result_text,to_ref,r.id,r.provider,r.model,
   cost,at_ms);
 IF n IS NOT NULL THEN PERFORM data.agent_touch(r.workspace_id); END IF;
 RETURN n;
END $$;

CREATE FUNCTION jobs.agent_wake(run uuid,gen integer,task uuid,target uuid,why text,note_text text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF why IS NULL OR why NOT IN ('agent','handback') OR target IS NULL OR NOT EXISTS(SELECT FROM app.agent a
   WHERE a.id=target AND a.organization_id=r.organization_id AND a.state='active'
     AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id)) THEN RETURN jsonb_build_object('status','invalid'); END IF;
 IF task IS NOT NULL AND NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=task)
 THEN RETURN jsonb_build_object('status','not_found'); END IF;
 RETURN jsonb_build_object('status','ok')||jobs.request_wake(r.organization_id,r.workspace_id,task,target,'agent:'||r.agent_id,
   why,note_text,NULL,at_ms);
END $$;

-- Phase A results are instructions. A new one replaces the ready one.
CREATE FUNCTION data.agent_propose(run uuid,gen integer,task uuid,proposal uuid,summary_text text,steps jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); v integer; old data.change_proposal;
BEGIN
 IF (SELECT role FROM app.agent WHERE id=r.agent_id)<>'maker' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=task AND decision IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF EXISTS(SELECT FROM data.change_proposal WHERE id=proposal) THEN RETURN 'same'; END IF;
 IF EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state='approved')
 THEN RETURN 'conflict'; END IF;
 v:=data.ensure_brief(r.workspace_id,task,at_ms);
 SELECT * INTO old FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state='ready' FOR UPDATE;
 IF FOUND THEN UPDATE data.change_proposal SET state='superseded',superseded_by=proposal WHERE id=old.id; END IF;
 INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,brief_version,created_at)
 VALUES(proposal,r.workspace_id,task,r.id,'instruction',steps,left(summary_text,4000),'ready','agent:'||r.agent_id,v,at_ms);
 PERFORM data.agent_touch(r.workspace_id);
 RETURN 'ready';
EXCEPTION WHEN check_violation OR not_null_violation THEN RETURN 'invalid';
END $$;

-- Releases or captures the reservation exactly once and closes the run.
CREATE FUNCTION jobs.finish_agent_run(r jobs.agent_run,final text,charged integer,tokens_in integer,tokens_out integer,
  failure_code text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; a app.agent; used bigint;
BEGIN
 IF charged IS NULL OR charged<0 OR charged>r.maximum_cents THEN RAISE check_violation; END IF;
 IF r.maximum_cents>0 THEN
   PERFORM billing.lock_book(r.organization_id);
   IF NOT billing.wallet_settle(r.organization_id,'agent',r.id,charged,at_ms) THEN RAISE check_violation; END IF;
   FOR h IN SELECT l.*,b.period,b.unit FROM billing.agent_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.run_id=r.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
     UPDATE billing.counter SET reserved=reserved-h.amount,
       consumed=consumed+CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' THEN 1 WHEN h.unit='cents' THEN charged ELSE 0 END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;
     UPDATE billing.agent_hold SET settled=true WHERE run_id=r.id AND budget=h.budget;
   END LOOP;
 END IF;
 UPDATE jobs.agent_run SET state=final,charged_cents=charged,tokens_in=finish_agent_run.tokens_in,
   tokens_out=finish_agent_run.tokens_out,failure=failure_code,finished_at=at_ms,settled_at=at_ms,lease_until=NULL
 WHERE id=r.id;
 UPDATE jobs.task_wake SET state='done',finished_at=at_ms WHERE run_id=r.id AND state='taken';
 SELECT * INTO a FROM app.agent WHERE id=r.agent_id FOR UPDATE;
 used:=jobs.agent_used(a.id,at_ms);
 IF a.state='active' AND used>0 AND used>=a.budget_cents THEN
   UPDATE app.agent SET state='paused',paused_by='budget',revision=revision+1 WHERE id=a.id;
 END IF;
 PERFORM data.agent_touch(r.workspace_id);
END $$;

CREATE FUNCTION jobs.settle_agent_run(run uuid,gen integer,final text,charged integer,tokens_in integer,tokens_out integer,
  failure_code text,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 PERFORM data.worker_only();
 IF final IS NULL OR final NOT IN ('completed','failed','timed_out','budget_exhausted','cancelled') THEN RETURN 'invalid'; END IF;
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF r.settled_at IS NOT NULL THEN
   RETURN CASE WHEN r.state=final AND r.charged_cents=charged THEN 'same' ELSE 'conflict' END;
 END IF;
 IF r.state<>'running' OR r.generation IS DISTINCT FROM gen THEN RETURN 'conflict'; END IF;
 IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents THEN RETURN 'invalid'; END IF;
 PERFORM jobs.finish_agent_run(r,final,charged,tokens_in,tokens_out,left(failure_code,80),at_ms);
 RETURN 'settled';
END $$;

-- What a run reads: open tasks of its website with the current brief, the
-- latest steps, and dismissals since the agent's previous run.
CREATE FUNCTION data.run_agenda(run uuid,gen integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); since bigint;
BEGIN
 SELECT coalesce(max(x.created_at),0) INTO since FROM jobs.agent_run x
 WHERE x.agent_id=r.agent_id AND x.workspace_id=r.workspace_id AND x.id<>r.id AND x.created_at<=r.created_at;
 RETURN jsonb_build_object('workspaceId',r.workspace_id,'agent',(SELECT app.agent_card(a) FROM app.agent a WHERE a.id=r.agent_id),
   'domain',(SELECT domain FROM app.workspace WHERE id=r.workspace_id),
   'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,'createdAt',p.created_at,
       'origin',data.task_origin(r.workspace_id,p.id),
       'brief',(SELECT data.brief_card(b) FROM data.work_brief b WHERE b.workspace_id=r.workspace_id AND b.package_id=p.id
         ORDER BY b.version DESC LIMIT 1),
       'steps',coalesce((SELECT jsonb_agg(data.step_card(t,true) ORDER BY t.seq) FROM (SELECT * FROM data.task_step t
         WHERE t.workspace_id=r.workspace_id AND t.package_id=p.id ORDER BY t.seq DESC LIMIT 20) t),'[]'::jsonb))
     ORDER BY p.created_at,p.id)
     FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.decision IS NULL AND (r.package_id IS NULL OR p.id=r.package_id)
       AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=p.workspace_id AND d.fingerprint=p.fingerprint
         AND d.revoked_at IS NULL)),'[]'::jsonb),
   'dismissals',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',d.package_id,'code',d.code,'note',d.note,'at',d.at,
       'until',d.until,'source',d.source) ORDER BY d.at)
     FROM data.work_dismissal d WHERE d.workspace_id=r.workspace_id AND d.at>since),'[]'::jsonb));
END $$;

-- Worker: deferrals, measurements, retention -------------------------------------

-- "Not now" ends after 30 days. The task returns with a step.
CREATE FUNCTION data.restore_deferred(at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d data.work_dismissal; n integer:=0;
BEGIN
 PERFORM data.worker_only();
 FOR d IN SELECT * FROM data.work_dismissal WHERE code='not_now' AND revoked_at IS NULL AND until<=at_ms
   ORDER BY until LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
   UPDATE data.work_dismissal SET revoked_at=at_ms WHERE workspace_id=d.workspace_id AND fingerprint=d.fingerprint;
   PERFORM FROM data.work_package WHERE workspace_id=d.workspace_id AND id=d.package_id FOR UPDATE;
   IF FOUND THEN
     PERFORM data.write_step(d.workspace_id,d.package_id,'system','planned','Back after 30 days',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
   END IF;
   PERFORM data.agent_touch(d.workspace_id);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;

CREATE FUNCTION data.measure_due(at_ms bigint,lim integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',m.workspace_id,'packageId',m.package_id,'liveAt',m.live_at,
     'dueAt',m.due_at,'pages',to_jsonb(m.pages),'before',m.before) ORDER BY m.due_at)
   FROM (SELECT * FROM data.impact_measurement WHERE state='measuring' AND due_at<=at_ms ORDER BY due_at
     LIMIT least(greatest(coalesce(lim,50),1),500)) m),'[]'::jsonb);
END $$;

CREATE FUNCTION data.complete_measurement(w uuid,task uuid,outcome text,later jsonb,new_terms jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 IF outcome NOT IN ('done','not_measurable') THEN RETURN 'invalid'; END IF;
 UPDATE data.impact_measurement SET state=outcome,after=CASE WHEN outcome='done' THEN later END,terms=new_terms,measured_at=at_ms
 WHERE workspace_id=w AND package_id=task AND state='measuring' AND due_at<=at_ms;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 PERFORM data.agent_touch(w);
 RETURN outcome;
EXCEPTION WHEN check_violation THEN RETURN 'invalid';
END $$;

-- Run events 13 months, finished wakes 30 days, measurements 16 months.
CREATE FUNCTION data.agent_maintain(at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 DELETE FROM jobs.agent_run_event WHERE at<at_ms-395::bigint*86400000;
 DELETE FROM jobs.task_wake WHERE state IN ('done','cancelled') AND finished_at<at_ms-30::bigint*86400000;
 DELETE FROM data.impact_measurement WHERE live_at<at_ms-487::bigint*86400000;
END $$;

-- Version 1 for every open package without a brief. Idempotent.
CREATE FUNCTION data.backfill_briefs() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; n integer:=0;
BEGIN
 IF session_user<>'cf_worker' AND NOT pg_has_role(session_user,'cf_migrate','MEMBER') THEN RAISE insufficient_privilege; END IF;
 FOR p IN SELECT * FROM data.work_package x WHERE x.decision IS NULL
   AND NOT EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=x.workspace_id AND b.package_id=x.id)
   ORDER BY x.workspace_id,x.id FOR UPDATE SKIP LOCKED LOOP
   PERFORM data.ensure_brief(p.workspace_id,p.id,p.created_at);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
SELECT data.backfill_briefs();

-- Grants --------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app.utc_month_start(bigint),app.agents_enabled(uuid),app.agent_role(text),app.agent_manager(uuid,uuid),
 app.agent_costs(uuid,text),app.agent_card(app.agent),app.environment_card(uuid),jobs.agent_used(uuid,bigint),
 jobs.site_used(uuid,bigint),data.agent_team(uuid,boolean),data.worker_only(),data.agent_touch(uuid),
 data.task_origin(uuid,uuid),data.brief_default(text,bigint),data.ensure_brief(uuid,uuid,bigint),
 data.write_brief(uuid,uuid,text,jsonb,integer,text,bigint),
 data.write_step(uuid,uuid,text,text,text,text,text,uuid,text,text,integer,bigint),data.append_only(),
 data.dismissed_fingerprint(),data.task_target(uuid,uuid),
 jobs.request_wake(uuid,uuid,uuid,uuid,text,text,text,integer,bigint),jobs.replay(uuid,text,text,uuid,jsonb),
 jobs.remember(uuid,text,text,uuid,jsonb,uuid),jobs.run_card(jobs.agent_run,boolean),data.step_card(data.task_step,boolean),
 jobs.wake_card(jobs.task_wake),data.brief_card(data.work_brief),jobs.agent_lease(uuid,integer),
 jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint),data.backfill_briefs()
FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.configure_agent(uuid,uuid,uuid,jsonb,integer),app.remove_agent(uuid,uuid,integer),
 app.set_agent_environment(uuid,text,integer),app.agent_overview(uuid),app.set_site_cap(uuid,integer),
 data.task_start(uuid,uuid,integer,uuid),data.task_instruct(uuid,uuid,text,uuid),data.task_approve(uuid,uuid,text),
 data.dismiss_work(uuid,uuid,text,text,uuid),data.record_live(uuid,uuid,text[],jsonb),data.task_record(uuid,uuid),
 data.task_overlay(uuid),jobs.agent_runs(uuid,integer),data.impact_list(uuid) TO cf_app;
REVOKE ALL ON FUNCTION app.configure_agent(uuid,uuid,uuid,jsonb,integer),app.remove_agent(uuid,uuid,integer),
 app.set_agent_environment(uuid,text,integer),app.agent_overview(uuid),app.set_site_cap(uuid,integer),
 data.task_start(uuid,uuid,integer,uuid),data.task_instruct(uuid,uuid,text,uuid),data.task_approve(uuid,uuid,text),
 data.dismiss_work(uuid,uuid,text,text,uuid),data.record_live(uuid,uuid,text[],jsonb),data.task_record(uuid,uuid),
 data.task_overlay(uuid),jobs.agent_runs(uuid,integer),data.impact_list(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.agent_schedule(),jobs.open_wakes(integer),
 jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint),
 jobs.claim_agent_run(uuid,bigint),jobs.renew_agent_run(uuid,integer,bigint),jobs.agent_event(uuid,integer,text,jsonb,bigint),
 data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint),
 data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint),
 jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint),data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint),
 jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint),data.run_agenda(uuid,integer),
 data.restore_deferred(bigint),data.measure_due(bigint,integer),data.complete_measurement(uuid,uuid,text,jsonb,jsonb,bigint),
 data.agent_maintain(bigint),data.backfill_briefs() TO cf_worker;
REVOKE ALL ON FUNCTION jobs.agent_schedule(),jobs.open_wakes(integer),
 jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint),
 jobs.claim_agent_run(uuid,bigint),jobs.renew_agent_run(uuid,integer,bigint),jobs.agent_event(uuid,integer,text,jsonb,bigint),
 data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint),
 data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint),
 jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint),data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint),
 jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint),data.run_agenda(uuid,integer),
 data.restore_deferred(bigint),data.measure_due(bigint,integer),data.complete_measurement(uuid,uuid,text,jsonb,jsonb,bigint),
 data.agent_maintain(bigint) FROM PUBLIC;
