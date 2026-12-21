-- A proposer may amend its own draft in a live manual claim. Its review
-- marker is not a strategist's question. Keep both consumers on the same
-- timeline, including steps older than the worker's context window.
CREATE FUNCTION data.task_progress(w uuid,task uuid,include_reviews boolean)
RETURNS TABLE(package_id uuid,total bigint,handed bigint,waiting boolean,last_kind text)
LANGUAGE sql STABLE AS $$
 SELECT t.package_id,count(*),
   count(*) FILTER (WHERE t.kind='handedBack' AND t.seq>t.last_user),
   bool_or(t.kind='waitingForUser' AND t.seq>t.last_user AND (include_reviews OR t.actor NOT LIKE 'proposer:%')),
   (array_agg(t.kind ORDER BY t.seq DESC))[1]
 FROM (
   SELECT s.package_id,s.seq,s.kind,s.actor,
     coalesce(max(s.seq) FILTER (WHERE s.actor LIKE 'user:%') OVER (PARTITION BY s.package_id),0) AS last_user
   FROM data.task_step s WHERE s.workspace_id=w AND (task IS NULL OR s.package_id=task)
 ) t GROUP BY t.package_id
$$;
REVOKE ALL ON FUNCTION data.task_progress(uuid,uuid,boolean) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION data.task_progress(w uuid,task uuid)
RETURNS TABLE(package_id uuid,total bigint,handed bigint,waiting boolean,last_kind text)
LANGUAGE sql STABLE AS $$
 SELECT * FROM data.task_progress(w,task,true)
$$;

-- Both manual claims and automatic pickup use the same binding, checked
-- again for progress and submission. A missing key retains legacy behaviour.
CREATE OR REPLACE FUNCTION jobs.proposer_binding(w uuid,task uuid,provider_name text,model_name text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('proposer/v2',w,task,coalesce(b.version,1),a.id,a.revision,
   b.assignment,provider_name,model_name,env.kind,env.revision)::text,'UTF8')),'hex')
 FROM app.workspace s JOIN app.agent a ON a.id=data.task_target(w,task) AND a.organization_id=s.organization_id
 LEFT JOIN app.agent_environment env ON env.organization_id=s.organization_id AND env.workspace_id IS NULL
 LEFT JOIN LATERAL (
   SELECT x.version,x.agent_id,x.body->'assignment' AS assignment,x.body->'external' AS binding FROM data.work_brief x
    WHERE x.workspace_id=w AND x.package_id=task ORDER BY version DESC LIMIT 1
 ) b ON true
 WHERE s.id=w AND a.state='active' AND (a.workspace_id IS NULL OR a.workspace_id=w)
   AND (b.agent_id IS NULL OR b.agent_id=a.id)
   AND NOT EXISTS(SELECT FROM data.task_progress(w,task,false) p WHERE p.waiting)
   AND NOT EXISTS(SELECT FROM data.change_proposal c JOIN jobs.agent_run r ON r.id=c.run_id
     WHERE env.kind IN ('own_computer','own_server') AND c.workspace_id=w AND c.package_id=task
       AND c.state='ready' AND c.brief_version<b.version AND r.runner='external_mcp')
   AND (b.binding IS NULL OR (b.assignment->>'briefVersion'=b.version::text AND b.binding=jsonb_build_object(
     'grantId',app.proposer_site(w),'agentRevision',a.revision,'environment',env.kind,'environmentRevision',env.revision)))
   AND a.fixed_connection IS NULL
   AND (a.model_policy='auto' OR (a.fixed_provider=provider_name AND a.fixed_model=model_name))
   AND (coalesce(b.assignment,'null'::jsonb)='null'::jsonb OR
       (b.assignment->>'agent'=a.id::text AND b.assignment->>'provider'=provider_name AND b.assignment->>'model'=model_name))
   AND (coalesce(env.kind,'crawlfoundry')='crawlfoundry' OR
       (provider_name='crawlfoundry' AND (a.model_policy='fixed' OR jsonb_typeof(b.assignment)='object')))
$$;

-- A manager can route a task to one external proposer without scheduling
-- a model call, granting more rights or touching a billing reservation.
CREATE OR REPLACE FUNCTION data.external_assignment(
 w uuid,task uuid,rev integer,brief integer,env_rev integer,idem uuid,
 target uuid,agent_rev integer,model_name text,access_id uuid,words text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:='user:'||app.config('actor');
 p data.work_package; b data.work_brief; a app.agent; e app.agent_environment; r jobs.agent_run; c data.change_proposal;
 refusing jsonb:='{"status":"conflict"}'; withdrawing boolean:=target IS NULL;
 prior jsonb; payload jsonb; body jsonb; assignment jsonb; binding jsonb; at_ms bigint; next_version integer;
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 IF NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager)
   THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization WHERE id=team FOR KEY SHARE;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF idem IS NULL OR brief IS NULL OR brief<0 OR
   (withdrawing AND (agent_rev IS NOT NULL OR model_name IS NOT NULL OR access_id IS NOT NULL OR words IS NOT NULL))
   OR (NOT withdrawing AND (model_name IS NULL OR model_name !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'
     OR (words IS NOT NULL AND length(btrim(words)) NOT BETWEEN 1 AND 2000))) THEN RETURN refusing; END IF;
 payload:=jsonb_build_array(w,task,app.session_digest(),rev,brief,env_rev,target,agent_rev,model_name,access_id,words);
 prior:=jobs.replay(team,who,'task.external',idem,payload);
 IF prior->>'state'='same' THEN RETURN jsonb_build_object('status','same','briefVersion',brief+1); END IF;
 SELECT * INTO e FROM app.agent_environment WHERE organization_id=team AND workspace_id IS NULL;
 SELECT * INTO b FROM data.work_brief WHERE workspace_id=w AND package_id=task ORDER BY version DESC LIMIT 1;
 IF prior->>'state'<>'new' OR coalesce(b.version,0)<>brief OR e.kind IS NULL
   OR e.kind NOT IN ('own_computer','own_server') OR e.revision IS DISTINCT FROM env_rev
   OR NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=team AND revision=rev)
   OR p.decision IS NOT NULL OR p.approved_at IS NOT NULL
   OR EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
   OR EXISTS(SELECT FROM jobs.task_wake WHERE workspace_id=w AND package_id=task AND state IN ('open','taken'))
   OR EXISTS(SELECT FROM jobs.agent_run WHERE workspace_id=w AND package_id=task AND settled_at IS NULL
       AND (NOT withdrawing OR runner<>'external_mcp' OR state<>'claimed'))
   OR (NOT withdrawing AND words IS NULL AND EXISTS(SELECT FROM data.task_progress(w,task,false) s WHERE s.waiting))
 THEN RETURN refusing; END IF;

 -- Only a manager's fresh assignment can replace an unbound external draft
 -- after a newer human instruction. A bound assignment still requires an
 -- explicit withdrawal. Preserve any approval or publication in progress.
 SELECT * INTO c FROM data.change_proposal WHERE workspace_id=w AND package_id=task
   AND state IN ('ready','approved') FOR UPDATE;
 IF FOUND THEN
   IF c.state<>'ready' OR NOT EXISTS(
     SELECT FROM jobs.agent_run j WHERE j.id=c.run_id AND j.runner='external_mcp'
       AND j.workspace_id=w AND j.package_id=task
       AND (NOT withdrawing OR j.grant_id::text=b.body#>>'{external,grantId}'))
   THEN RETURN refusing; END IF;
   IF NOT withdrawing AND (b.reason IS DISTINCT FROM 'instruction' OR b.actor NOT LIKE 'user:%'
       OR b.body ? 'external' OR c.brief_version>=b.version OR c.approved_at IS NOT NULL
       OR EXISTS(SELECT FROM data.repository_publication WHERE workspace_id=w AND proposal_id=c.id))
   THEN RETURN refusing; END IF;
 END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 body:=coalesce(b.body,data.brief_default(data.task_origin(w,task)->>'kind',p.created_at));
 IF withdrawing THEN
   IF jsonb_typeof(body->'external') IS DISTINCT FROM 'object' THEN RETURN refusing; END IF;
 ELSE
   SELECT * INTO a FROM app.agent WHERE id=target AND organization_id=team AND state='active'
     AND (workspace_id IS NULL OR workspace_id=w) AND revision=agent_rev AND fixed_connection IS NULL
     AND (model_policy='auto' OR (fixed_provider='crawlfoundry' AND fixed_model=model_name));
   IF NOT FOUND OR NOT EXISTS(
     SELECT FROM app.access_grant g JOIN app.work_proposer wp ON wp.grant_id=g.id
     WHERE g.id=access_id AND g.workspace_id=w AND g.organization_id=team AND g.kind='mcp' AND NOT g.revoked
       AND wp.approved_at>=e.changed_at AND app.proposer_expiry(wp.approved_at,g.expires_at)>clock_timestamp()
       AND EXISTS(SELECT FROM app.authority(g.user_id,w) auth WHERE auth.org=team AND auth.writable))
     THEN RETURN refusing; END IF;
   IF words IS NOT NULL THEN
     IF jsonb_array_length(body->'userInstructions')>=50 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
     body:=jsonb_set(body,'{userInstructions}',(body->'userInstructions')||
       jsonb_build_array(jsonb_build_object('text',btrim(words),'by',who,'at',at_ms)));
   END IF;
   IF body->>'goal' IS NULL AND jsonb_array_length(body->'userInstructions')=0 THEN RETURN refusing; END IF;
   assignment:=jsonb_build_object('agent',target,'provider','crawlfoundry','model',model_name,
     'chosenBy',CASE WHEN a.model_policy='fixed' THEN 'fixed' ELSE 'user' END,
     'reason','Assigned by manager','decidedAt',at_ms,'briefVersion',brief+1);
   binding:=jsonb_build_object('grantId',access_id,'agentRevision',a.revision,
     'environment',e.kind,'environmentRevision',e.revision);
   IF words IS NULL AND body->'external'=binding AND b.agent_id=target
     AND body#>>'{assignment,model}'=model_name AND body#>>'{assignment,briefVersion}'=brief::text
     THEN RETURN refusing; END IF;
 END IF;
 -- Explicit null is a withdrawal. It must not fall through to the default
 -- strategist, even when someone appends an instruction afterwards.
 body:=body||jsonb_build_object('assignee',target,'assignment',assignment,'external',binding);
 IF octet_length(body::text)>65536 OR (NOT withdrawing AND
   (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200)
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 IF withdrawing THEN
   FOR r IN SELECT * FROM jobs.agent_run WHERE workspace_id=w AND package_id=task
     AND runner='external_mcp' AND state='claimed' ORDER BY id FOR UPDATE LOOP
     PERFORM jobs.close_proposer_run(r,'revoked','Assignment withdrawn',at_ms);
   END LOOP;
 END IF;
 IF c.id IS NOT NULL THEN
   UPDATE data.change_proposal SET state='withdrawn' WHERE workspace_id=w AND package_id=task AND id=c.id;
 END IF;
 next_version:=data.write_brief(w,task,CASE WHEN b.agent_id IS NULL THEN 'assigned' ELSE 'replanned' END,body,brief,who,at_ms);
 IF next_version IS DISTINCT FROM brief+1 THEN RAISE serialization_failure; END IF;
 PERFORM data.write_step(w,task,who,'planned',CASE WHEN withdrawing THEN 'Assignment withdrawn' ELSE 'Assigned for external review' END,
   NULL,'agent:'||target, NULL,CASE WHEN NOT withdrawing THEN 'crawlfoundry' END,model_name,NULL,at_ms);
 PERFORM jobs.remember(team,who,'task.external',idem,payload,task);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status',CASE WHEN withdrawing THEN 'withdrawn' ELSE 'assigned' END,'briefVersion',next_version);
END $$;

-- Installed direct and Cloud runs require a specific user order. Only
-- the simulated wallet on the platform has a recurring execution path.
CREATE OR REPLACE FUNCTION app.agent_overview(team uuid) RETURNS jsonb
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
   'timeZone',(SELECT o.time_zone FROM app.organization o WHERE o.id=team),
   'environment',app.environment_card(team),
   'automaticStarts',app.service_mode()='selfhost' AND billing.test_profile() AND jobs.platform_environment(team),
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
