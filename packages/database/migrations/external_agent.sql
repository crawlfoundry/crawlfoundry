-- Outbound MCP client for a computer or server managed by the customer.
-- Bind a claim to the exact approved execution environment, active agent
-- and brief. Neither endpoint credentials nor inference inputs are stored.
CREATE FUNCTION jobs.external_input(task uuid,v integer,a app.agent,e app.agent_environment) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(task,v,a.id,a.revision,e.kind,e.revision)::text,'UTF8')),'hex')
$$;

CREATE FUNCTION data.proposer_pull(w uuid,domain_name text,location text,target uuid,model_name text,idem uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); env app.agent_environment; actor_ref text:='proposer:'||g.id;
 prior jsonb; payload jsonb; claim jsonb; b data.work_brief; a app.agent; brief jsonb; task uuid; taken uuid;
BEGIN
 -- app.proposer_grant locks this workspace against another pickup or key
 -- revocation. Configuration changes lock the organization FOR UPDATE.
 PERFORM FROM app.organization WHERE id=g.organization_id FOR KEY SHARE;
 SELECT * INTO env FROM app.agent_environment WHERE organization_id=g.organization_id AND workspace_id IS NULL;
 IF NOT FOUND OR g.kind<>'mcp' OR env.kind NOT IN ('own_computer','own_server') OR location IS DISTINCT FROM env.kind
    OR NOT EXISTS(SELECT FROM app.workspace s WHERE s.id=w AND s.organization_id=g.organization_id AND s.domain=domain_name)
    OR NOT EXISTS(SELECT FROM app.work_proposer p WHERE p.grant_id=g.id AND p.approved_at>=env.changed_at)
 THEN RAISE insufficient_privilege; END IF;
 IF idem IS NULL OR model_name IS NULL OR model_name !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 payload:=jsonb_build_array(w,location,target,model_name);
 prior:=jobs.replay(g.organization_id,actor_ref,'proposer.pull',idem,payload);
 IF prior->>'state'<>'new' THEN RETURN jsonb_build_object('status',prior->>'state'); END IF;
 IF EXISTS(SELECT FROM jobs.agent_run WHERE workspace_id=w AND request=idem)
 THEN RETURN jsonb_build_object('status','conflict'); END IF;

 -- Only tasks with an actual brief or a person's instruction. A submitted
 -- proposal waits for review. Once inference was dispatched there is no
 -- automatic second attempt for that brief, even following a crash.
 SELECT p.id INTO task FROM data.work_package p
 JOIN LATERAL (SELECT x.version,x.body FROM data.work_brief x WHERE x.workspace_id=p.workspace_id
   AND x.package_id=p.id ORDER BY x.version DESC LIMIT 1) latest ON true
 JOIN app.agent assigned ON assigned.id=data.task_target(w,p.id) AND assigned.state='active'
   AND assigned.organization_id=g.organization_id AND (assigned.workspace_id IS NULL OR assigned.workspace_id=w)
 WHERE p.workspace_id=w AND p.decision IS NULL AND (target IS NULL OR assigned.id=target)
   AND (latest.body->>'goal' IS NOT NULL OR jsonb_array_length(latest.body->'userInstructions')>0)
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
   AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state IN ('ready','approved'))
   AND NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=p.id AND
     (r.state IN ('queued','running') OR (r.state='claimed' AND r.lease_until>extract(epoch FROM statement_timestamp())*1000)
     OR (r.playbook_version='external-agent-v1' AND r.brief_version=latest.version
       AND EXISTS(SELECT FROM jobs.agent_run_event ev WHERE ev.run_id=r.id AND ev.kind='tool' AND ev.detail->>'tool'='local.inference'))))
 ORDER BY p.created_at,p.id LIMIT 1 FOR UPDATE OF p;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','empty'); END IF;
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task ORDER BY version DESC LIMIT 1;
 SELECT * INTO STRICT a FROM app.agent WHERE id=data.task_target(w,task) AND organization_id=g.organization_id
   AND (workspace_id IS NULL OR workspace_id=w) AND state='active';
 claim:=data.proposer_claim(w,task,'crawlfoundry',model_name,idem);
 IF claim->>'status' IN ('limit','no_agent') THEN RETURN claim; END IF;
 IF claim->>'status'<>'claimed' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 taken:=(claim->>'runId')::uuid;
 UPDATE jobs.agent_run SET environment=env.kind,agent_id=a.id,playbook_version='external-agent-v1',
   input_digest=jobs.external_input(task,b.version,a,env)
 WHERE id=taken AND organization_id=g.organization_id AND workspace_id=w AND grant_id=g.id
   AND runner='external_mcp' AND state='claimed' AND package_id=task;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.remember(g.organization_id,actor_ref,'proposer.pull',idem,payload,taken);
 brief:=data.brief_summary(b.body)||jsonb_build_object('userInstructions',
   coalesce((SELECT jsonb_agg(x->'text' ORDER BY n) FROM jsonb_array_elements(b.body->'userInstructions')
     WITH ORDINALITY AS words(x,n)),'[]'::jsonb));
 RETURN jsonb_build_object('status','claimed','task',(claim-'status'-'state')||jsonb_build_object('packageId',task,'brief',brief));
END $$;

-- A paused or reconfigured agent cannot report or submit a stale result.
-- Release remains available even when a person changed the brief.
CREATE FUNCTION jobs.external_current(r jobs.agent_run) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM app.organization WHERE id=r.organization_id FOR KEY SHARE;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=r.package_id FOR UPDATE;
 RETURN EXISTS(
   SELECT FROM app.agent a JOIN app.agent_environment e ON e.organization_id=a.organization_id AND e.workspace_id IS NULL
   JOIN data.work_package p ON p.workspace_id=r.workspace_id AND p.id=r.package_id AND p.decision IS NULL
   WHERE a.id=r.agent_id AND a.organization_id=r.organization_id AND a.state='active'
     AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id) AND e.kind=r.environment
     AND r.input_digest=jobs.external_input(p.id,(SELECT max(version) FROM data.work_brief
       WHERE workspace_id=p.workspace_id AND package_id=p.id),a,e)
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=p.workspace_id AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
     AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=p.workspace_id AND c.package_id=p.id AND c.state IN ('ready','approved'))
 );
END $$;

DO $$
DECLARE fn regprocedure; source text;
 marker text:='r:=jobs.proposer_lease(w,g,run,gen,at_ms);';
BEGIN
 FOREACH fn IN ARRAY ARRAY[
   'jobs.proposer_report(uuid,uuid,integer,text,jsonb)'::regprocedure,
   'data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid)'::regprocedure
 ] LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected proposal lease in %',fn; END IF;
   EXECUTE replace(source,marker,marker||$guard$
 IF r.playbook_version='external-agent-v1' AND NOT jobs.external_current(r) THEN
   RETURN jsonb_build_object('status','conflict');
 END IF;$guard$);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION jobs.external_input(uuid,integer,app.agent,app.agent_environment),jobs.external_current(jobs.agent_run),
 data.proposer_pull(uuid,text,text,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.proposer_pull(uuid,text,text,uuid,text,uuid) TO cf_app;
