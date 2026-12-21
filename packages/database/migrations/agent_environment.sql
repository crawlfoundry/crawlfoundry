-- Only Crawl Foundry runs use the platform queue and model gateway. A separate
-- MCP grant authorizes proposals independently. No own-server driver exists yet.
CREATE FUNCTION jobs.platform_environment(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.environment_card(team)->>'kind'='crawlfoundry'
$$;

-- app.set_agent_environment takes FOR UPDATE through app.agent_manager, even
-- before the first environment row exists. Read the setting after the lock.
CREATE FUNCTION jobs.lock_platform(team uuid,selected text DEFAULT 'crawlfoundry') RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM app.organization WHERE id=team FOR KEY SHARE;
 RETURN FOUND AND selected IS NOT DISTINCT FROM 'crawlfoundry' AND jobs.platform_environment(team);
END $$;
REVOKE ALL ON FUNCTION jobs.platform_environment(uuid),jobs.lock_platform(uuid,text) FROM PUBLIC;

-- Keep the existing grant lists (including an optional cf_agent), admission,
-- settlement and recovery. Refuse an unexpected predecessor or ambiguous edit.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 admission regprocedure:='jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)';
BEGIN
 FOR fn,marker,replacement IN VALUES
   ('jobs.agent_schedule()'::regprocedure,
    'AND app.agents_enabled(a.organization_id)',
    'AND app.agents_enabled(a.organization_id) AND jobs.platform_environment(a.organization_id)'),
   ('jobs.open_wakes(integer)'::regprocedure,
    $a$WHERE k.state='open' ORDER BY$a$,
    $b$WHERE k.state='open' AND jobs.platform_environment(k.organization_id) ORDER BY$b$),
   ('data.task_start(uuid,uuid,integer,uuid)'::regprocedure,
    'target:=data.task_target(w,task);',
    $b$IF NOT jobs.lock_platform(team) THEN RETURN jsonb_build_object('status','conflict'); END IF;
 target:=data.task_target(w,task);$b$),
   ('jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint)'::regprocedure,
    'IF why IS NULL OR',
    'IF NOT jobs.lock_platform(r.organization_id,r.environment) OR why IS NULL OR'),
   -- Reject before any budget state change, then lock after billing.lock_parents
   -- so a manager and an admission take membership and organization in that order.
   (admission,
    'IF NOT app.agents_enabled(a.organization_id) THEN',
    'IF NOT app.agents_enabled(a.organization_id) OR NOT jobs.platform_environment(a.organization_id) THEN'),
   (admission,
    'PERFORM billing.lock_parents(w,a.organization_id,s.customer_id,who);',
    $b$PERFORM billing.lock_parents(w,a.organization_id,s.customer_id,who);
 IF NOT jobs.lock_platform(a.organization_id,env) THEN RETURN 'disabled'; END IF;$b$),
   ('jobs.claim_agent_run(uuid,bigint)'::regprocedure,
    'OR NOT app.agents_enabled(r.organization_id) THEN',
    'OR NOT app.agents_enabled(r.organization_id) OR NOT jobs.lock_platform(r.organization_id,r.environment) THEN'),
   ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)'::regprocedure,
    'result:=app.reserve_provider_usage',
    $b$IF NOT jobs.lock_platform(r.organization_id,r.environment) THEN RETURN 'stopped'; END IF;
 result:=app.reserve_provider_usage$b$),
   ('jobs.renew_agent_run(uuid,integer,bigint)'::regprocedure,
    'UPDATE jobs.agent_run SET lease_until',
    $b$IF NOT jobs.lock_platform(r.organization_id,r.environment) THEN RETURN false; END IF;
 UPDATE jobs.agent_run SET lease_until$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected platform guard in %',fn;
   END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
