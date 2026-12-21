-- Readiness is local evidence for the current operator setting. Saving a
-- setting clears its test. A key, successful test and unspent cap are needed.
CREATE FUNCTION app.agent_provider_ready(p app.provider_setting) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p.kind='openrouter' AND p.sealed IS NOT NULL AND p.test_outcome='ok'
   AND p.tested_at>=p.updated_at AND jsonb_typeof(p.settings->'monthlyLimitCents')='number'
 THEN app.provider_spent(p.kind,app.month_start(floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
        <(p.settings->>'monthlyLimitCents')::numeric ELSE false END
$$;

-- An organization-wide view only indicates eligibility for a visible,
-- writable workspace. Admission checks the actual workspace separately.
CREATE FUNCTION app.agent_models_ready(team uuid,access_id uuid,expected integer) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team) IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 RETURN jobs.platform_environment(team)
   AND EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='openrouter' AND p.grant_id=access_id
     AND p.version=expected AND app.agent_provider_ready(p))
   AND EXISTS(SELECT FROM app.identity() i CROSS JOIN LATERAL app.authority(i.actor) s
     WHERE i.granted_site IS NULL AND s.org=team AND s.writable AND jobs.agent_price_ready(s.site));
END $$;

-- Return the committed model binding, never credentials. A fixed choice and
-- a current assignment must agree. A personal connection cannot authorize
-- external inference. A local runner needs an explicitly chosen model.
CREATE FUNCTION jobs.proposer_binding(w uuid,task uuid,provider_name text,model_name text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('proposer/v2',w,task,coalesce(b.version,1),a.id,a.revision,
   b.assignment,provider_name,model_name,env.kind,env.revision)::text,'UTF8')),'hex')
 FROM app.workspace s JOIN app.agent a ON a.id=data.task_target(w,task) AND a.organization_id=s.organization_id
 LEFT JOIN app.agent_environment env ON env.organization_id=s.organization_id AND env.workspace_id IS NULL
 LEFT JOIN LATERAL (
   SELECT x.version,x.agent_id,x.body->'assignment' AS assignment FROM data.work_brief x
    WHERE x.workspace_id=w AND x.package_id=task ORDER BY version DESC LIMIT 1
 ) b ON true
 WHERE s.id=w AND a.state='active' AND (a.workspace_id IS NULL OR a.workspace_id=w)
   AND (b.agent_id IS NULL OR b.agent_id=a.id)
   AND a.fixed_connection IS NULL
   AND (a.model_policy='auto' OR (a.fixed_provider=provider_name AND a.fixed_model=model_name))
   AND (coalesce(b.assignment,'null'::jsonb)='null'::jsonb OR
       (b.assignment->>'agent'=a.id::text AND b.assignment->>'provider'=provider_name AND b.assignment->>'model'=model_name))
   AND (coalesce(env.kind,'crawlfoundry')='crawlfoundry' OR
       (provider_name='crawlfoundry' AND (a.model_policy='fixed' OR jsonb_typeof(b.assignment)='object')))
$$;

-- Recheck the same target, instruction and environment after acquiring the
-- existing locks. Old unbound leases can be released, but cannot submit.
CREATE OR REPLACE FUNCTION jobs.external_current(r jobs.agent_run) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM app.organization WHERE id=r.organization_id FOR KEY SHARE;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=r.package_id AND decision IS NULL FOR UPDATE;
 RETURN FOUND AND r.runner='external_mcp'
   AND r.agent_id IS NOT DISTINCT FROM data.task_target(r.workspace_id,r.package_id)
   AND coalesce(r.input_digest=jobs.proposer_binding(r.workspace_id,r.package_id,r.provider,r.model),false)
   AND NOT EXISTS(SELECT FROM data.work_dismissal d JOIN data.work_package p
     ON p.workspace_id=d.workspace_id AND p.fingerprint=d.fingerprint
     WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id AND d.revoked_at IS NULL)
   AND (r.playbook_version='external' OR NOT EXISTS(SELECT FROM data.change_proposal c
     WHERE c.workspace_id=r.workspace_id AND c.package_id=r.package_id AND c.state IN ('ready','approved')));
END $$;

-- Extend the current definitions in place, retaining the existing role
-- filters, key expiry, serialization and idempotency checks.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 claim regprocedure:='data.proposer_claim(uuid,uuid,text,text,uuid)';
 pickup regprocedure:='data.proposer_pull(uuid,text,text,uuid,text,uuid)';
BEGIN
 FOR fn,marker,replacement IN VALUES
   ('app.provider_runtime()'::regprocedure,
    $a$'grantId',p.grant_id,$a$, $b$'agentReady',app.agent_provider_ready(p),'grantId',p.grant_id,$b$),
   (claim,
    $a$actor_ref:='proposer:'||g.id;$a$,
    $b$PERFORM FROM app.organization WHERE id=g.organization_id FOR KEY SHARE;
 IF EXISTS(SELECT FROM app.agent_environment e WHERE e.organization_id=g.organization_id AND e.workspace_id IS NULL
     AND e.kind IN ('own_computer','own_server') AND (g.kind<>'mcp' OR NOT EXISTS(
       SELECT FROM app.work_proposer wp WHERE wp.grant_id=g.id AND wp.approved_at>=e.changed_at)))
 THEN RAISE insufficient_privilege; END IF;
 actor_ref:='proposer:'||g.id;$b$),
   (claim,
    $a$held.lease_until<=at_ms THEN$a$,
    $b$held.lease_until<=at_ms OR NOT jobs.external_current(held) THEN$b$),
   (claim,
    $a$IF held.state='claimed' AND held.grant_id=g.id THEN$a$,
    $b$IF held.state='claimed' AND held.grant_id=g.id THEN
     IF held.provider<>provider_name OR held.model<>model_name OR NOT jobs.external_current(held)
     THEN RETURN jsonb_build_object('status','conflict'); END IF;$b$),
   (claim,
    $a$v:=data.ensure_brief(w,task,at_ms);
 env:='own_computer';$a$,
    $b$lead:=data.task_target(w,task);
 IF jobs.proposer_binding(w,task,provider_name,model_name) IS NULL
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 env:=CASE WHEN app.environment_card(g.organization_id)->>'kind'='own_server' THEN 'own_server' ELSE 'own_computer' END;$b$),
   (claim,
    $a$encode(sha256(convert_to(jsonb_build_array(task,v)::text,'UTF8')),'hex')$a$,
    $b$jobs.proposer_binding(w,task,provider_name,model_name)$b$),
   (pickup,
    $a$(target IS NULL OR assigned.id=target)$a$,
    $b$(target IS NULL OR assigned.id=target)
   AND jobs.proposer_binding(w,p.id,'crawlfoundry',model_name) IS NOT NULL$b$),
   (pickup,
    $a$input_digest=jobs.external_input(task,b.version,a,env)$a$,
    $b$input_digest=jobs.proposer_binding(w,task,'crawlfoundry',model_name)$b$),
   ('jobs.proposer_report(uuid,uuid,integer,text,jsonb)'::regprocedure,
    $a$IF r.playbook_version='external-agent-v1' AND NOT jobs.external_current(r) THEN$a$,
    $b$IF r.id IS NOT NULL AND (NOT jobs.external_current(r) OR
     (event_kind='tool' AND detail->>'tool'='local.inference' AND (r.playbook_version<>'external-agent-v1' OR
       EXISTS(SELECT FROM jobs.agent_run_event ev WHERE ev.run_id=r.id AND ev.kind='tool' AND ev.detail->>'tool'='local.inference'))))
 THEN$b$),
   ('data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid)'::regprocedure,
    $a$IF r.playbook_version='external-agent-v1' AND NOT jobs.external_current(r) THEN$a$,
    $b$IF r.id IS NOT NULL AND (NOT jobs.external_current(r) OR
     (r.playbook_version='external-agent-v1' AND NOT EXISTS(SELECT FROM jobs.agent_run_event ev
       WHERE ev.run_id=r.id AND ev.kind='tool' AND ev.detail->>'tool'='local.inference')))
 THEN$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent binding in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
DROP FUNCTION jobs.external_input(uuid,integer,app.agent,app.agent_environment);
REVOKE ALL ON FUNCTION app.agent_provider_ready(app.provider_setting),app.agent_models_ready(uuid,uuid,integer),
 jobs.proposer_binding(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_models_ready(uuid,uuid,integer) TO cf_app;
