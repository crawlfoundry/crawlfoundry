-- Pin before returning the lease. A new proof cannot change the run's project.
DO $bind$
DECLARE source text:=pg_get_functiondef('jobs.claim_agent_run(uuid,bigint)'::regprocedure);
 marker text:='RETURN gen;';
BEGIN
 IF cardinality(string_to_array(source,marker)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected definition of jobs.claim_agent_run';
 END IF;
 EXECUTE replace(source,marker,$body$IF r.package_id IS NOT NULL AND r.environment='crawlfoundry'
    AND a.role='maker' THEN
   PERFORM jobs.agent_event(run,gen,'note',jsonb_build_object('projectGeneration',gen,
     'projectBinding',encode(sha256(convert_to(app.repository_binding(r.workspace_id)::text,'UTF8')),'hex')),billing.now_ms());
 END IF;
 RETURN gen;$body$);
END $bind$;

-- Separate from the read-only catalog identity. A file request grants neither
-- general reads through Connect nor a writable session for the agent.
CREATE FUNCTION data.agent_project(p jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('agentId',a.id,'connection',app.repository_binding(w.id))
 FROM jobs.agent_run r JOIN app.agent a ON a.id=r.agent_id AND a.organization_id=r.organization_id
 JOIN app.workspace w ON w.id=r.workspace_id AND w.organization_id=r.organization_id AND w.customer_id=r.customer_id
 JOIN app.repository_connection b ON b.workspace_id=w.id AND b.organization_id=w.organization_id
 JOIN app.repository_installation i ON i.installation_id=b.installation_id AND i.organization_id=b.organization_id
 WHERE session_user='cf_app' AND app.ready() AND r.id=(p->>'runId')::uuid
   AND w.id=(p->>'workspaceId')::uuid AND w.organization_id=(p->>'organizationId')::uuid
   AND r.package_id=(p->>'packageId')::uuid AND r.generation=(p->>'generation')::integer
   AND r.proof_generation=r.generation AND r.proof_hash=p->>'proof' AND r.generation>0
   AND r.runner='platform' AND r.environment='crawlfoundry' AND r.actor='agent:'||a.id
   AND r.state='running' AND r.settled_at IS NULL AND r.charged_cents IS NULL
   AND r.failure IS NULL AND r.finished_at IS NULL AND r.lease_until>extract(epoch FROM clock_timestamp())*1000
   AND a.role='maker' AND a.role=app.agent_role(a.type) AND a.state='active'
   AND a.paused_by IS NULL AND a.removed_at IS NULL AND (a.workspace_id IS NULL OR a.workspace_id=w.id)
   AND EXISTS(SELECT FROM app.installation WHERE enabled)
   AND app.closure_state(w.id) IS NULL AND NOT app.transfer_pending(w.id)
   AND app.agents_enabled(w.organization_id,w.id) AND app.own_agent_environment(r,a)
   AND jobs.live_agent(r) AND app.own_agent_task(r) AND NOT data.awaits_person(w.id,r.package_id)
   AND NOT jobs.repository_check_required(r.wake_id)
   AND NOT EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id)
   AND NOT EXISTS(SELECT FROM data.change_proposal WHERE run_id=r.id)
   AND EXISTS(SELECT FROM jobs.task_wake k CROSS JOIN LATERAL app.authority(substr(k.by_actor,6),w.id) x
     WHERE k.id=r.wake_id AND k.run_id=r.id AND k.by_actor LIKE 'user:%' AND x.writable
       AND x.org=w.organization_id AND x.site=w.id AND x.customer=w.customer_id)
   AND b.enabled AND b.access IN ('pull_request','merge') AND i.state IN ('ready','all')
   AND (SELECT bool_and(coalesce(e.detail->>'projectBinding','')=
       encode(sha256(convert_to(app.repository_binding(w.id)::text,'UTF8')),'hex'))
     FROM jobs.agent_run_event e WHERE e.run_id=r.id AND e.kind='note'
       AND e.detail ? 'projectGeneration')
$$;

-- Keep the entire proposal policy, including the Cloud receipt and publication
-- guards. Only the caller that takes the run lock differs.
DO $split$
DECLARE source text:=pg_get_functiondef('data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.agent_propose(run uuid, gen integer,','data.make_agent_proposal(r jobs.agent_run,'),
   ('DECLARE r jobs.agent_run:=jobs.mutable_agent_lease(run,gen);','DECLARE'),
   ('WHERE d.run_id=r.id AND u.cost_cents IS NOT NULL',
    'WHERE d.run_id=r.id AND d.generation=r.generation AND u.cost_cents IS NOT NULL'),
   ($a$IF EXISTS(SELECT FROM data.task_progress(r.workspace_id,task)$a$,
    $b$IF EXISTS(SELECT FROM data.change_proposal WHERE run_id=r.id) THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM data.task_progress(r.workspace_id,task)$b$)
 ) edits(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of data.agent_propose';
   END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $split$;
CREATE OR REPLACE FUNCTION data.agent_propose(run uuid,gen integer,task uuid,proposal uuid,summary_text text,steps jsonb,at_ms bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN data.make_agent_proposal(jobs.mutable_agent_lease(run,gen),task,proposal,summary_text,steps,at_ms);
END $$;

-- The same digest, ready proposal and immutable files for both kinds of agent.
CREATE FUNCTION data.attach_files(w uuid,run uuid,task uuid,proposal uuid,repository bigint,base text,contents jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE hash text:=encode(sha256(convert_to(jsonb_build_array(repository,base,contents)::text,'UTF8')),'hex');
BEGIN
 IF NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.id=proposal AND c.workspace_id=w AND c.package_id=task
     AND c.run_id=run AND c.state='ready' AND c.approved_at IS NULL)
 THEN RETURN false; END IF;
 DELETE FROM data.change_files f USING data.change_proposal c
   WHERE c.id=f.proposal_id AND c.workspace_id=w AND c.package_id=task AND c.state='superseded';
 INSERT INTO data.change_files(proposal_id,workspace_id,repository_id,base_sha,files,digest,created_at)
 VALUES(proposal,w,repository,base,contents,hash,billing.now_ms());
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION data.attach_change(w uuid,run uuid,gen integer,task uuid,proposal uuid,fresh boolean,
 repository bigint,base text,contents jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source jsonb;
BEGIN
 IF NOT fresh THEN
   PERFORM app.proposer_grant(w);
   RETURN EXISTS(SELECT FROM data.change_files WHERE workspace_id=w AND proposal_id=proposal
     AND digest=encode(sha256(convert_to(jsonb_build_array(repository,base,contents)::text,'UTF8')),'hex'));
 END IF;
 source:=data.proposer_source(w,run,gen,task);
 IF source->>'status' IS DISTINCT FROM 'ready' OR (source->'connection'->>'repositoryId')::bigint IS DISTINCT FROM repository
 THEN RETURN false; END IF;
 RETURN data.attach_files(w,run,task,proposal,repository,base,contents);
END $$;

CREATE FUNCTION data.agent_change(p jsonb,binding jsonb,proposal uuid,summary_text text,steps jsonb,base text,contents jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; run uuid:=(p->>'runId')::uuid;
BEGIN
 IF binding IS NULL OR data.agent_project(p)->'connection' IS DISTINCT FROM binding THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_agent_sale(run);
 -- Pause and settlement take non-sale runs first. Sales already hold their parents.
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m JOIN jobs.task_wake k ON k.organization_id=m.organization_id AND k.by_actor='user:'||m.user_id
   WHERE k.run_id=run AND k.workspace_id=(p->>'workspaceId')::uuid FOR SHARE OF m;
 PERFORM FROM app.workspace WHERE id=(p->>'workspaceId')::uuid AND organization_id=(p->>'organizationId')::uuid FOR NO KEY UPDATE;
 PERFORM FROM app.agent WHERE id=r.agent_id AND organization_id=r.organization_id FOR SHARE;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=r.package_id FOR UPDATE;
 PERFORM FROM app.repository_connection WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id FOR SHARE;
 IF data.agent_project(p)->'connection' IS DISTINCT FROM binding THEN RAISE insufficient_privilege; END IF;
 IF data.make_agent_proposal(r,r.package_id,proposal,summary_text,steps,billing.now_ms()) IS DISTINCT FROM 'ready'
 THEN RETURN false; END IF;
 IF NOT data.attach_files(r.workspace_id,r.id,r.package_id,proposal,(binding->>'repositoryId')::bigint,base,contents)
 THEN RAISE insufficient_privilege; END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION data.agent_project(jsonb),data.agent_change(jsonb,jsonb,uuid,text,jsonb,text,jsonb),
 data.make_agent_proposal(jobs.agent_run,uuid,uuid,text,jsonb,bigint),
 data.attach_files(uuid,uuid,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.agent_project(jsonb),data.agent_change(jsonb,jsonb,uuid,text,jsonb,text,jsonb) TO cf_app;
