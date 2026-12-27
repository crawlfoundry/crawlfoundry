ALTER TABLE jobs.agent_stop
 ADD COLUMN mode text NOT NULL DEFAULT 'hard',
 ADD COLUMN deadline bigint,
 ADD COLUMN closing_ref uuid,
 ADD COLUMN closing_revision integer,
 ADD COLUMN closing_step boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT agent_stop_mode CHECK (
   mode IN ('hard','pause') AND (mode='hard' OR deadline IS NOT NULL) AND (deadline IS NULL OR deadline=requested_at+30000));

-- Lock the same rows as purchases and writes. Resuming never clears a run's stop.
CREATE FUNCTION jobs.pause_agent() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  unchanged boolean:=to_jsonb(OLD)-ARRAY['state','paused_by','revision']
                    =to_jsonb(NEW)-ARRAY['state','paused_by','revision'];
BEGIN
 FOR r IN SELECT * FROM jobs.agent_run WHERE agent_id=NEW.id AND organization_id=NEW.organization_id
   AND settled_at IS NULL AND state IN ('queued','running','claimed')
   -- A held run already stopped. Only its receipt is missing.
   AND failure IS DISTINCT FROM 'acceptance_unknown' ORDER BY created_at,id FOR UPDATE LOOP
   INSERT INTO jobs.agent_stop(run_id,requested_by,requested_at,mode,deadline,closing_revision)
   VALUES(r.id,coalesce((SELECT h.ref FROM jobs.task_holder() h),'user:'||app.config('actor')),at_ms,'pause',at_ms+30000,CASE WHEN unchanged THEN NEW.revision END)
   ON CONFLICT DO NOTHING;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER pause_agent AFTER UPDATE OF state ON app.agent FOR EACH ROW
 WHEN (OLD.state='active' AND NEW.state='paused' AND NEW.paused_by='user')
 EXECUTE FUNCTION jobs.pause_agent();

-- Existing hard stops use INSERT ... ON CONFLICT DO NOTHING. They always win.
CREATE FUNCTION jobs.hard_agent_stop() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.agent_stop SET mode='hard'
 WHERE run_id=NEW.run_id AND mode='pause';
 RETURN NEW;
END $$;
CREATE TRIGGER hard_agent_stop BEFORE INSERT ON jobs.agent_stop FOR EACH ROW
 WHEN (NEW.mode='hard') EXECUTE FUNCTION jobs.hard_agent_stop();

CREATE OR REPLACE FUNCTION app.configure_agent(team uuid, agent_key uuid, w uuid, settings jsonb, expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE who text; old app.agent; row_now app.agent; kind text:=settings->>'type'; role_name text;
 types text[]; wanted text:=settings->>'state'; policy text; provider text; model_name text; conn uuid;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 -- A worker holds its run before it asks for the organization and the agent.
 -- A pause follows the same order, else both wait for each other.
 IF settings->>'state'='paused' AND EXISTS(SELECT FROM app.agent_reader(team)) THEN
   PERFORM FROM jobs.agent_run WHERE organization_id=team AND agent_id=agent_key AND settled_at IS NULL
     AND state IN ('queued','running','claimed') ORDER BY created_at,id FOR UPDATE;
 END IF;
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
       1,(SELECT h.ref FROM jobs.task_holder() h),at_ms)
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
END $function$;

CREATE OR REPLACE FUNCTION jobs.computer_takes(c app.agent_computer, a app.agent, w uuid, task uuid, who text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT app.computer_fits(c,a) AND EXISTS(SELECT FROM app.authority(c.owner_id,w) x WHERE x.writable)
  AND EXISTS(SELECT FROM data.work_package p JOIN LATERAL (SELECT x.version,x.body,x.requester FROM data.work_brief x
     WHERE x.workspace_id=w AND x.package_id=task ORDER BY x.version DESC LIMIT 1) b ON true
   WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL AND data.task_target(w,task)=a.id
    -- A subscription serves only its own person.
    AND (coalesce(c.method,'key')='key' OR (who=c.owner_id
      AND coalesce(b.body->'userInstructions'->-1->>'by',b.requester)='user:'||c.owner_id))
    -- Three tries per brief. Finished or stopped by a person means a new brief first.
    -- A paused agent takes the task up again.
    AND (SELECT count(*)<3 AND count(*) FILTER (WHERE r.state='completed'
        OR EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id AND z.mode='hard'))=0
      FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=task AND r.environment='own_computer' AND r.brief_version=b.version))
$function$;

CREATE OR REPLACE FUNCTION jobs.open_wakes(lim integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jobs.wake_card(k)||jsonb_build_object('workspaceId',k.workspace_id,
     'model',(SELECT app.agent_card(a)->'model' FROM app.agent a WHERE a.id=k.target_agent),
     'assignment',CASE WHEN jsonb_typeof(b.body->'assignment')='object' THEN b.body->'assignment' END,
     'briefVersion',b.version) ORDER BY k.requested_at,k.id)
   FROM (SELECT * FROM jobs.task_wake k WHERE k.state='open' AND jobs.platform_environment(k.organization_id)
     -- A paused run ends before the next one starts on the same task.
     AND NOT EXISTS(SELECT FROM jobs.agent_run r JOIN jobs.agent_stop z ON z.run_id=r.id
       WHERE r.workspace_id=k.workspace_id AND r.package_id=k.package_id AND r.settled_at IS NULL
         AND r.failure IS DISTINCT FROM 'acceptance_unknown' AND z.deadline IS NOT NULL)
     ORDER BY k.requested_at,k.id
     LIMIT least(greatest(coalesce(lim,20),1),200)) k
   LEFT JOIN LATERAL (SELECT x.version,x.body FROM data.work_brief x WHERE x.workspace_id=k.workspace_id AND x.package_id=k.package_id
     ORDER BY x.version DESC LIMIT 1) b ON true),'[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION app.computer_beat(device_key text,fresh_key text,beat jsonb,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer:=app.computer_auth(device_key,at_ms); o jobs.computer_order; mine uuid; renewed boolean;
BEGIN
 IF c.id IS NULL THEN RETURN NULL; END IF;
 renewed:=c.key_until<at_ms+30::bigint*86400000;
 UPDATE app.agent_computer SET release=beat->>'release',version=beat->>'version',sign_in=beat->'signIn'->>'state',
  method=beat->'signIn'->>'method',models=beat->'models',problem=beat->'problem'->>'code',
  problem_until=(beat->'problem'->>'until')::bigint,seen_at=greatest(seen_at,at_ms),
  next_hash=CASE WHEN renewed THEN fresh_key ELSE next_hash END,
  next_until=CASE WHEN renewed THEN at_ms+90::bigint*86400000 ELSE next_until END WHERE id=c.id;
 mine:=(beat->'run'->>'runId')::uuid;
 SELECT * INTO o FROM jobs.computer_order x WHERE x.computer_id=c.id AND x.closed_at IS NULL FOR UPDATE;
 IF EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=o.run_id AND deadline IS NOT NULL) THEN
   RETURN jsonb_build_object('renewed',renewed,'stop',mine IS NOT NULL,'run',NULL);
 END IF;
 IF o.run_id=mine THEN UPDATE jobs.computer_order SET taken=true WHERE run_id=mine;
 ELSIF mine IS NULL AND o.taken AND o.ended IS NULL THEN
  -- The computer had this run and no longer knows it. Never hand it out twice.
  UPDATE jobs.computer_order SET ended=jsonb_build_object('outcome','failed','failure','device_lost') WHERE run_id=o.run_id;
 END IF;
 RETURN jsonb_build_object('renewed',renewed,'stop',mine IS NOT NULL AND o.run_id IS DISTINCT FROM mine,
  'run',CASE WHEN mine IS NULL AND NOT o.taken AND o.ended IS NULL AND o.body IS NOT NULL THEN o.body
    ||jsonb_build_object('runId',o.run_id,'generation',o.generation,
      'leaseUntil',(SELECT r.lease_until FROM jobs.agent_run r WHERE r.id=o.run_id)) END);
END $$;

CREATE FUNCTION jobs.agent_pause_deadline(run uuid,gen integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 RETURN (SELECT CASE WHEN mode='pause' THEN deadline ELSE 0 END FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL);
END $$;

CREATE OR REPLACE FUNCTION jobs.mutable_agent_lease(run uuid,gen integer) RETURNS jobs.agent_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF jobs.repository_check_required(r.wake_id) OR EXISTS(
   SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL
 ) THEN RAISE insufficient_privilege; END IF;
 RETURN r;
END $$;

-- The last step of a paused run names what was already saved, with the cost of
-- the run. It is written once and only on the run's own task.
CREATE FUNCTION data.agent_closing_step(run uuid,gen integer,step_kind text,summary_text text,result_text text,to_ref text,
 cost integer,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); n integer;
BEGIN
 IF step_kind IS NULL OR step_kind IN ('instructed','removed') OR jobs.repository_check_required(r.wake_id)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.agent_stop SET closing_step=true WHERE run_id=r.id AND deadline IS NOT NULL AND NOT closing_step;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=r.package_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 n:=data.write_step(r.workspace_id,r.package_id,'agent:'||r.agent_id,step_kind,summary_text,result_text,to_ref,r.id,r.provider,
   r.model,cost,at_ms);
 IF n IS NOT NULL THEN PERFORM data.agent_touch(r.workspace_id); END IF;
 RETURN n;
END $$;

CREATE OR REPLACE FUNCTION data.propose_company(run uuid,gen integer,proposal uuid,body jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.mutable_agent_lease(run,gen); a app.agent; task uuid;
BEGIN
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;
 IF a.role<>'strategist' THEN RAISE insufficient_privilege; END IF;
 IF proposal IS NULL OR at_ms IS NULL OR body IS NULL OR jsonb_typeof(body)<>'object' OR octet_length(body::text)>32768
   OR jsonb_typeof(body->'statements') IS DISTINCT FROM 'array' OR jsonb_typeof(body->'questions') IS DISTINCT FROM 'array'
   OR jsonb_array_length(body->'statements')+jsonb_array_length(body->'questions')=0
   OR EXISTS(SELECT FROM jsonb_array_elements(body->'statements') s
     WHERE jsonb_typeof(s->'sources') IS DISTINCT FROM 'array' OR s->'sources'='[]'::jsonb)
 THEN RETURN 'invalid'; END IF;
 IF NOT data.company_available(r.workspace_id) THEN RETURN 'unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_proposal'),hashtext(r.workspace_id::text));
 IF EXISTS(SELECT FROM data.company_proposal WHERE id=proposal) THEN
   RETURN CASE WHEN EXISTS(SELECT FROM data.company_proposal WHERE id=proposal AND run_id=r.id) THEN 'same' ELSE 'invalid' END;
 END IF;
 -- A direct run may only write to the task the person approved.
 SELECT p.id INTO task FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id
   AND p.decision IS NULL AND p.fingerprint LIKE 'company:profile%' FOR UPDATE;
 IF r.package_id IS NOT NULL AND task IS NULL THEN RETURN 'other_task'; END IF;
 UPDATE data.company_proposal SET state='superseded',decided_at=at_ms WHERE workspace_id=r.workspace_id AND state='open';
 INSERT INTO data.company_proposal(id,workspace_id,run_id,package_id,base_stamp,body,state,created_at)
 VALUES(proposal,r.workspace_id,r.id,task,data.company_stamp(r.workspace_id),body,'open',at_ms);
 IF task IS NOT NULL THEN
   PERFORM data.write_step(r.workspace_id,task,'agent:'||a.id,'waitingForUser','Proposed the company profile','Waiting for you',
     NULL,r.id,r.provider,r.model,NULL,at_ms);
 END IF;
 PERFORM data.agent_touch(r.workspace_id);
 RETURN 'open';
END $$;

CREATE OR REPLACE FUNCTION jobs.settle_repository_check(run uuid,gen integer,charged integer,tokens_in integer,tokens_out integer,
 explanation text,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; verdict text;
BEGIN
 IF session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 r:=jobs.agent_lease(run,gen);
 IF NOT jobs.repository_check_required(r.wake_id) OR r.failure IS NOT NULL OR charged IS NULL
    OR charged NOT BETWEEN 0 AND r.maximum_cents OR nullif(btrim(explanation),'') IS NULL OR length(explanation)>300
    OR NOT EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
        WHERE d.run_id=r.id AND d.generation=r.generation AND d.round=1 AND u.cost_cents=charged)
 THEN RETURN 'conflict'; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=r.package_id FOR UPDATE;
 verdict:=jobs.checked_repository(r);
 IF verdict IS NOT NULL AND NOT EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL)
    AND data.write_step(r.workspace_id,r.package_id,'agent:'||r.agent_id,'checked',
      'HTML canonical: '||verdict,explanation,NULL,r.id,r.provider,r.model,charged,at_ms) IS NOT NULL THEN
   PERFORM jobs.finish_agent_run(r,'completed',charged,tokens_in,tokens_out,NULL,at_ms);
   RETURN 'settled';
 END IF;
 -- A late revocation cannot erase a confirmed supplier receipt.
 PERFORM jobs.finish_agent_run(r,'cancelled',charged,tokens_in,tokens_out,'stopped',at_ms);
 RETURN 'cancelled';
END $$;

CREATE OR REPLACE FUNCTION jobs.open_connect_run(run uuid,gen integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF NOT jobs.connect_run(r) OR r.failure IS NOT NULL OR NOT jobs.live_connect(r)
    OR EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL) THEN RETURN false; END IF;
 INSERT INTO billing.agent_connect_run(run_id,grant_id,opened_at)
   SELECT r.id,(terms->>'grantId')::uuid,floor(extract(epoch FROM clock_timestamp())*1000) FROM billing.agent_connect WHERE wake_id=r.wake_id;
 RETURN true;
END $$;

-- The only permitted revision change is the pause itself. Recheck the frozen
-- direct order, profile, task and remaining cap before reserving and sending.
CREATE FUNCTION jobs.agent_closing_allowed(r jobs.agent_run,ref uuid) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM jobs.agent_stop z JOIN app.agent a ON a.id=r.agent_id
   JOIN jobs.task_wake k ON k.id=r.wake_id AND k.run_id=r.id AND k.state='taken'
   JOIN billing.agent_direct d ON d.wake_id=k.id
   JOIN data.work_package p ON p.workspace_id=r.workspace_id AND p.id=r.package_id
   CROSS JOIN LATERAL (SELECT jobs.agent_profile(r.workspace_id) AS profile) x
   WHERE z.run_id=r.id AND z.mode='pause' AND z.closing_ref=ref
     AND z.deadline>extract(epoch FROM clock_timestamp())*1000
     AND r.failure IS NULL AND r.maximum_cents>0 AND r.runner='platform'
     AND r.provider='crawlfoundry' AND r.connection_id IS NULL AND NOT jobs.connect_run(r)
     AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id
     AND k.target_agent=a.id AND jobs.start_allowed(k,false) AND k.by_actor LIKE 'user:%'
     AND EXISTS(SELECT FROM app.authority(substr(k.by_actor,6),r.workspace_id) s
       WHERE s.org=r.organization_id AND s.writable)
     AND k.maximum_cents=r.maximum_cents AND r.maximum_cents=(terms->>'cap')::int
     AND r.price_version=(terms->>'version')::int AND r.model=terms->>'model'
     AND r.brief_version=(terms->>'brief')::int AND NOT (terms ? 'repositoryCheck')
     AND a.state='paused' AND a.paused_by='user' AND a.revision=z.closing_revision
     AND a.id=(terms->>'agentId')::uuid AND a.revision=(terms->>'revision')::int+1
     AND a.organization_id=r.organization_id AND a.organization_id=(profile->>'org')::uuid
     AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id)
     AND data.task_target(r.workspace_id,r.package_id)=a.id AND p.decision IS NULL
     AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=r.workspace_id AND fingerprint=p.fingerprint AND revoked_at IS NULL)
     AND r.brief_version=coalesce((SELECT max(version) FROM data.work_brief WHERE workspace_id=r.workspace_id AND package_id=r.package_id),1)
     AND CASE WHEN terms ? 'price' THEN terms#>>'{price,price,model}'=terms->>'model'
        ELSE profile->'models' ? (terms->>'model') END
     AND terms->>'profile'=encode(sha256(convert_to(profile::text,'UTF8')),'hex'))
$$;

CREATE OR REPLACE FUNCTION jobs.reserve_agent_call(run uuid, gen integer, reference_id uuid, n integer, model_name text, route text, fx text, prior integer, cap integer, exposure integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); result text; account uuid;
BEGIN
 IF r.runner<>'platform' OR r.failure IS NOT NULL OR exposure<=0 OR (n=1 AND prior<>0)
    OR (r.maximum_cents>0 AND prior::bigint+cap>r.maximum_cents)
    OR (r.maximum_cents=0 AND (route<>'selfhost' OR prior<>0))
    OR EXISTS (SELECT FROM app.provider_usage WHERE id=reference_id)
    OR (SELECT count(*) FROM billing.agent_dispatch WHERE run_id=run)<>n-1
    OR EXISTS (SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
      WHERE d.run_id=run AND u.cost_cents IS NULL)
 THEN RETURN 'conflict'; END IF;
 IF jobs.connect_run(r) THEN RETURN 'conflict'; END IF;
 IF NOT jobs.lock_platform(r.organization_id,r.environment) THEN RETURN 'stopped'; END IF;
 IF app.service_mode()='cloud' THEN
    PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
    IF n IS DISTINCT FROM 1 OR route IS DISTINCT FROM 'cloud' OR model_name IS DISTINCT FROM r.model
      OR prior IS DISTINCT FROM 0 OR exposure>cap OR cap>r.maximum_cents
      OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_instruction WHERE wake_id=r.wake_id)
    THEN RETURN 'conflict'; END IF;
   ELSIF NOT billing.test_profile() THEN
     PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
     IF route IS DISTINCT FROM 'selfhost' OR model_name IS DISTINCT FROM r.model OR cap IS DISTINCT FROM exposure
       OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_direct WHERE wake_id=r.wake_id)
       OR prior IS DISTINCT FROM (SELECT coalesce(sum(u.cost_cents),0) FROM billing.agent_dispatch d
         JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id) THEN RETURN 'conflict'; END IF;
   END IF;
   IF NOT jobs.live_agent(r) AND NOT jobs.agent_closing_allowed(r,reference_id) THEN RETURN 'stopped'; END IF;
   IF jobs.repository_check_required(r.wake_id) AND (n IS DISTINCT FROM 1 OR jobs.checked_repository(r) IS NULL)
        THEN RETURN 'stopped'; END IF;
   result:=app.reserve_provider_usage('openrouter',reference_id,exposure);
 IF result='ok' THEN
   SELECT grant_id INTO STRICT account FROM app.provider_setting WHERE kind='openrouter';
   INSERT INTO billing.agent_dispatch VALUES(reference_id,run,gen,n,model_name,account,route,fx,prior,cap);
 END IF;
 RETURN result;
END $function$;

CREATE FUNCTION jobs.reserve_agent_close(run uuid,gen integer,reference_id uuid,n integer,model_name text,
 route text,fx text,prior integer,cap integer,exposure integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); result text;
BEGIN
 IF n IS NULL OR n NOT BETWEEN 2 AND 30 OR cap IS NULL OR cap<=0 OR prior IS NULL OR prior<0
   OR exposure IS DISTINCT FROM cap OR prior::bigint+cap>r.maximum_cents
   OR route IS DISTINCT FROM 'selfhost' OR reference_id IS NULL THEN RETURN 'stopped'; END IF;
 UPDATE jobs.agent_stop SET closing_ref=reference_id WHERE run_id=r.id AND mode='pause'
   AND closing_ref IS NULL AND closing_revision IS NOT NULL AND deadline>extract(epoch FROM clock_timestamp())*1000;
 IF NOT FOUND THEN RETURN 'stopped'; END IF;
 result:=jobs.reserve_agent_call(run,gen,reference_id,n,model_name,route,fx,prior,cap,exposure);
 IF result IS DISTINCT FROM 'ok' THEN
   UPDATE jobs.agent_stop SET closing_ref=NULL,closing_revision=NULL WHERE run_id=r.id;
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION jobs.authorize_agent_close(run uuid,gen integer,ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF NOT jobs.lock_platform(r.organization_id,r.environment) OR NOT jobs.agent_closing_allowed(r,ref)
   OR NOT EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
     WHERE d.run_id=r.id AND d.generation=gen AND d.ref=authorize_agent_close.ref AND u.cost_cents IS NULL)
 THEN RETURN false; END IF;
 UPDATE jobs.agent_stop SET closing_revision=NULL WHERE run_id=r.id AND closing_ref=ref;
 RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION jobs.settle_agent_run(run uuid, gen integer, final text, charged integer, tokens_in integer, tokens_out integer, failure_code text, at_ms bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r jobs.agent_run;
BEGIN
 PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 IF final IS NULL OR final NOT IN ('completed','failed','timed_out','budget_exhausted','cancelled') THEN RETURN 'invalid'; END IF;
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF r.settled_at IS NOT NULL THEN
   RETURN CASE WHEN r.state=final AND r.charged_cents=charged THEN 'same' ELSE 'conflict' END;
 END IF;
 IF r.state<>'running' OR r.generation IS DISTINCT FROM gen THEN RETURN 'conflict'; END IF;
 IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents THEN RETURN 'invalid'; END IF;
 IF EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL) THEN
   PERFORM jobs.finish_agent_run(r,'cancelled',charged,tokens_in,tokens_out,'stopped',at_ms);
   RETURN 'cancelled';
 END IF;
 IF final='completed' AND jobs.repository_check_required(r.wake_id) THEN RETURN 'conflict'; END IF;
   PERFORM jobs.finish_agent_run(r,final,charged,tokens_in,tokens_out,left(failure_code,80),at_ms);
 RETURN 'settled';
END $function$;

CREATE OR REPLACE FUNCTION jobs.recover_agent_runs(at_ms bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r jobs.agent_run; charged integer; n integer:=0; live boolean;
BEGIN
 PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RETURN 0; END IF;
 FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.failure IS DISTINCT FROM 'acceptance_unknown'
   AND ((x.runner='platform'
         AND ((x.state='running' AND x.lease_until<=at_ms) OR (x.state='queued' AND x.created_at<=at_ms-600000))
         AND NOT EXISTS (SELECT FROM pgboss.job q WHERE q.name='agent-v1' AND q.id=x.id AND q.state IN ('created','retry','active')))
     OR (((x.runner='platform' AND x.state IN ('queued','running')) OR (x.runner='external_mcp' AND x.state='claimed'))
         AND EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=x.id AND z.deadline<=at_ms)))
   ORDER BY x.created_at,x.id LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
   IF r.state='claimed' THEN
     PERFORM jobs.close_proposer_run(r,'cancelled','Stopped',at_ms);
     n:=n+1;
     CONTINUE;
   END IF;
   -- Past the deadline of a pause the worker may still wait for a model. Only its
   -- receipt names the cost, so an open call keeps the run until its lease ends.
   live:=r.state='running' AND (r.lease_until>at_ms OR EXISTS(SELECT FROM pgboss.job q
     WHERE q.name='agent-v1' AND q.id=r.id AND q.state IN ('created','retry','active')));
   charged:=0;
   IF r.state='running' THEN
     IF jobs.connect_run(r) THEN
       SELECT CASE WHEN count(*)=0 THEN 0 ELSE max(x.charged) END INTO charged FROM billing.agent_connect_run x WHERE x.run_id=r.id;
     ELSIF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN
       charged:=billing.instruction_cost(r);
     ELSIF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN
       SELECT coalesce(sum(u.cost_cents),0) INTO charged FROM billing.agent_dispatch d
         JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id;
     ELSIF r.maximum_cents>0 THEN
       SELECT max(t.cost_cents) INTO charged FROM data.task_step t
         WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id;
     END IF;
     IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents OR EXISTS (
       SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
       WHERE d.run_id=r.id AND u.cost_cents IS NULL
     ) THEN
       CONTINUE WHEN live;
       PERFORM jobs.hold_agent_run(r.id,r.generation);
       CONTINUE;
     END IF;
     -- Right after the receipt the worker writes the end of the run itself.
     CONTINUE WHEN live AND EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
       WHERE d.run_id=r.id AND u.settled_at>at_ms-5000);
   END IF;
   IF EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL) THEN
     PERFORM jobs.finish_agent_run(r,'cancelled',charged,NULL,NULL,'stopped',at_ms);
   ELSE
     PERFORM jobs.finish_agent_run(r,'timed_out',charged,NULL,NULL,'time_limit',at_ms);
   END IF;
   n:=n+1;
 END LOOP;
 RETURN n;
END $function$;

CREATE FUNCTION jobs.recover_agent_pauses() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.worker_only();
 IF EXISTS(SELECT FROM jobs.agent_run r JOIN jobs.agent_stop z ON z.run_id=r.id
   WHERE r.state IN ('running','queued','claimed') AND r.failure IS DISTINCT FROM 'acceptance_unknown'
     AND z.deadline<=at_ms) THEN RETURN jobs.recover_agent_runs(at_ms); END IF;
 RETURN 0;
END $$;

CREATE OR REPLACE FUNCTION app.agent_overview(team uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE me record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO me FROM app.agent_reader(team);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('organizationId',team,
   'canManage',me.manages,
   'costs',me.costs,
   'timeZone',(SELECT o.time_zone FROM app.organization o WHERE o.id=team),
   'environment',app.environment_card(team),
   'automaticStarts',coalesce(app.agent_source()='own_key',false) AND billing.test_profile() AND jobs.platform_environment(team),
   'agents',coalesce((SELECT jsonb_agg(app.agent_card(a)||jsonb_build_object(
       'monthUsedCents',CASE WHEN me.costs AND (me.person OR a.workspace_id IS NOT NULL) THEN jobs.agent_used(a.id,at_ms) END,
       'stopping',EXISTS(SELECT FROM jobs.agent_run r JOIN jobs.agent_stop z ON z.run_id=r.id
         WHERE r.organization_id=team AND r.agent_id=a.id AND r.settled_at IS NULL AND z.deadline IS NOT NULL
           AND r.failure IS DISTINCT FROM 'acceptance_unknown'
           AND EXISTS(SELECT FROM app.sites(r.workspace_id) s WHERE s.org=team)),
       'lastRunAt',(SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id)) ORDER BY a.created_at,a.id)
     FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed'
       AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.sites(a.workspace_id) s WHERE s.org=team))),'[]'::jsonb),
   'siteCaps',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',c.workspace_id,'monthlyCents',c.monthly_cents)
       ORDER BY c.workspace_id)
     FROM app.agent_site_cap c WHERE me.costs AND c.organization_id=team
       AND EXISTS(SELECT FROM app.sites(c.workspace_id) s WHERE s.org=team)),'[]'::jsonb));
END $function$;

REVOKE ALL ON FUNCTION jobs.pause_agent(),jobs.hard_agent_stop(),jobs.agent_closing_allowed(jobs.agent_run,uuid),
 jobs.agent_pause_deadline(uuid,integer),jobs.authorize_agent_close(uuid,integer,uuid),jobs.recover_agent_pauses(),
 data.agent_closing_step(uuid,integer,text,text,text,text,integer,bigint),
 jobs.reserve_agent_close(uuid,integer,uuid,integer,text,text,text,integer,integer,integer) FROM PUBLIC,cf_app,cf_worker;
DO $$
DECLARE runner text;
BEGIN
 FOREACH runner IN ARRAY ARRAY['cf_worker','cf_agent'] LOOP
   IF to_regrole(runner) IS NOT NULL THEN
     EXECUTE format('GRANT EXECUTE ON FUNCTION jobs.agent_pause_deadline(uuid,integer),
       data.agent_closing_step(uuid,integer,text,text,text,text,integer,bigint),
       jobs.authorize_agent_close(uuid,integer,uuid),jobs.recover_agent_pauses(),
       jobs.reserve_agent_close(uuid,integer,uuid,integer,text,text,text,integer,integer,integer) TO %I',runner);
   END IF;
 END LOOP;
END $$;
