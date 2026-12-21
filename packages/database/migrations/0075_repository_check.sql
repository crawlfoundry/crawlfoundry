ALTER TABLE "jobs"."repository_read" ADD COLUMN "fetched_at" bigint;--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ADD COLUMN "checked_at" bigint;--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ADD COLUMN "check_result" text;--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ADD CONSTRAINT "repository_read_check" CHECK (("jobs"."repository_read"."fetched_at" is null or "jobs"."repository_read"."claimed_at" is not null)
        and ("jobs"."repository_read"."check_result" is null)=("jobs"."repository_read"."checked_at" is null)
        and ("jobs"."repository_read"."checked_at" is null or ("jobs"."repository_read"."fetched_at" is not null and "jobs"."repository_read"."check_result" in ('pass','fail'))));

-- The optional selection is an immutable part of the manual direct approval.
-- Its digest lives independently of the revocable grant. Losing the grant
-- must never turn this run into an ordinary model or calculation request.
CREATE FUNCTION jobs.repository_check_required(wake uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=wake AND terms ? 'repositoryCheck')
$$;

-- Shared by replay, admission, claim and the live agent guard. The regular
-- permit still locks the connection and the exact grant for each actual use.
CREATE FUNCTION jobs.current_repository_check(wake uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM billing.agent_direct d
   JOIN jobs.task_wake k ON k.id=d.wake_id
   JOIN jobs.repository_read g ON g.wake_id=k.id
   JOIN app.repository_connection c ON c.organization_id=k.organization_id AND c.workspace_id=k.workspace_id
      AND c.enabled AND c.revision=g.revision AND c.repository_id=g.repository_id
   JOIN LATERAL app.authority(substr(k.by_actor,6),k.workspace_id) a ON a.org=k.organization_id
      AND a.stamp=g.access_stamp AND a.writable
   WHERE k.id=wake AND k.state<>'cancelled' AND k.reason='user_start_now'
     AND g.revoked_at IS NULL AND g.brief_version=(d.terms->>'brief')::int
     AND least(g.expires_at,(d.terms->>'expiresAt')::bigint)>extract(epoch FROM clock_timestamp())*1000
     AND NOT EXISTS(SELECT FROM unnest(g.paths) path WHERE path !~ '\.html?$')
     AND d.terms->>'repositoryCheck'=encode(sha256(convert_to(concat_ws(':','html_canonical',
        g.repository_id,g.revision,g.commit_sha,array_to_string(g.paths,':')),'UTF8')),'hex')
 )
$$;

-- A broker claim only reserves the fetch. The agent records a verdict only
-- after the broker recheck, the bound VM reply and the final permit recheck.
CREATE FUNCTION jobs.record_repository_check(permit jsonb,verdict text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 IF session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 r:=jobs.agent_lease((permit->>'runId')::uuid,(permit->>'generation')::integer);
 IF verdict IS NULL OR verdict NOT IN ('pass','fail') OR NOT jobs.repository_check_required(r.wake_id)
   OR jobs.repository_permit(r) IS DISTINCT FROM permit THEN RETURN false; END IF;
 UPDATE jobs.repository_read SET check_result=verdict,checked_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE wake_id=r.wake_id AND run_id=r.id AND generation=r.generation AND fetched_at IS NOT NULL AND checked_at IS NULL;
 RETURN FOUND;
END $$;

CREATE FUNCTION jobs.checked_repository(r jobs.agent_run) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_agent' OR jobs.repository_permit(r) IS NULL THEN RETURN NULL; END IF;
 RETURN (SELECT check_result FROM jobs.repository_read WHERE wake_id=r.wake_id AND run_id=r.id
   AND generation=r.generation AND checked_at IS NOT NULL);
END $$;

-- A checked run has no general-purpose writing tools. Only its settlement
-- may publish the deterministic result and the single paid explanation.
CREATE FUNCTION jobs.mutable_agent_lease(run uuid,gen integer) RETURNS jobs.agent_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF jobs.repository_check_required(r.wake_id) THEN RAISE insufficient_privilege; END IF;
 RETURN r;
END $$;

CREATE FUNCTION jobs.settle_repository_check(run uuid,gen integer,charged integer,tokens_in integer,tokens_out integer,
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
 IF verdict IS NOT NULL AND data.write_step(r.workspace_id,r.package_id,'agent:'||r.agent_id,'checked',
      'HTML canonical: '||verdict,explanation,NULL,r.id,r.provider,r.model,charged,at_ms) IS NOT NULL THEN
   PERFORM jobs.finish_agent_run(r,'completed',charged,tokens_in,tokens_out,NULL,at_ms);
   RETURN 'settled';
 END IF;
 -- A late revocation cannot erase a confirmed supplier receipt.
 PERFORM jobs.finish_agent_run(r,'cancelled',charged,tokens_in,tokens_out,'stopped',at_ms);
 RETURN 'cancelled';
END $$;

REVOKE ALL ON FUNCTION jobs.repository_check_required(uuid),jobs.current_repository_check(uuid),
 jobs.checked_repository(jobs.agent_run),jobs.mutable_agent_lease(uuid,integer),
 jobs.record_repository_check(jsonb,text),jobs.settle_repository_check(uuid,integer,integer,integer,integer,text,bigint)
 FROM PUBLIC,cf_worker,cf_app;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.record_repository_check(jsonb,text),
     jobs.settle_repository_check(uuid,integer,integer,integer,integer,text,bigint) TO cf_agent;
 END IF;
END $$;

-- Reuse the existing worker, wallet and receipt boundaries. Each substitution
-- must match exactly once on both upgraded and fresh installations.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
  direct regprocedure:='data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)';
BEGIN
 FOR fn,marker,replacement IN VALUES
 (direct,'AND jobs.agent_terms(w,task,x.terms)',
   $b$AND jobs.agent_terms(w,task,x.terms)
      AND (NOT x.terms ? 'repositoryCheck' OR jobs.current_repository_check(k.id))$b$),
 (direct,'AND x.terms @> direct_agent_start.terms',
   $b$AND x.terms @> direct_agent_start.terms
      AND x.terms->'repositoryCheck' IS NOT DISTINCT FROM direct_agent_start.terms->'repositoryCheck'
      AND (NOT x.terms ? 'repositoryCheck' OR jobs.current_repository_check(x.wake_id))$b$),
 ('app.grant_repository_read(uuid,uuid,uuid,bigint,integer,text,jsonb)'::regprocedure,
   'RETURN (SELECT expires_at FROM jobs.repository_read',
   $b$IF jobs.repository_check_required(wake) AND (NOT jobs.current_repository_check(wake)
        OR (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200)
      THEN RETURN NULL; END IF;
   RETURN (SELECT expires_at FROM jobs.repository_read$b$),
 ('app.repository_read_files(jsonb,boolean)'::regprocedure,
   'RETURN app.repository_binding(r.workspace_id);',
   $b$IF NOT claim AND jobs.repository_check_required(r.wake_id) THEN
     UPDATE jobs.repository_read SET fetched_at=floor(extract(epoch FROM clock_timestamp())*1000)
       WHERE wake_id=r.wake_id AND fetched_at IS NULL;
   END IF;
   RETURN app.repository_binding(r.workspace_id);$b$),
 -- The quote can expire before the file grant. Check after both locks too.
 ('jobs.repository_permit(jobs.agent_run)'::regprocedure,
   'IF g.run_id IS NULL THEN UPDATE jobs.repository_read',
   $b$IF jobs.repository_check_required(r.wake_id) AND NOT jobs.current_repository_check(r.wake_id)
        THEN RETURN NULL; END IF;
   IF g.run_id IS NULL THEN UPDATE jobs.repository_read$b$),
 ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)'::regprocedure,
   $a$ELSIF NOT billing.test_profile() THEN$a$,
   $b$ELSIF NOT billing.test_profile() THEN
     IF jobs.repository_check_required(k.id) THEN
       IF session_user<>'cf_agent' THEN RETURN 'disabled'; END IF;
       IF NOT jobs.current_repository_check(k.id) THEN
         UPDATE jobs.task_wake SET state='cancelled',finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
           WHERE id=k.id AND state='open';
         RETURN 'disabled';
       END IF;
     END IF;$b$),
 ('jobs.agent_direct_allowed(jobs.task_wake,text,text,integer,integer,integer,boolean)'::regprocedure,
   'AND jobs.agent_terms(k.workspace_id,k.package_id,d.terms)',
   $b$AND jobs.agent_terms(k.workspace_id,k.package_id,d.terms)
    AND (NOT d.terms ? 'repositoryCheck' OR (session_user IN ('cf_agent','cf_app') AND jobs.current_repository_check(k.id)))$b$),
 ('data.run_agenda(uuid,integer)'::regprocedure,
   $a$'createdAt',r.created_at)$a$,
   $b$'createdAt',r.created_at)
     ||CASE WHEN jobs.repository_check_required(r.wake_id) THEN '{"repositoryCheck":"html_canonical"}'::jsonb
            ELSE '{}'::jsonb END$b$),
 ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)'::regprocedure,
   'result:=app.reserve_provider_usage',
   $b$IF jobs.repository_check_required(r.wake_id) AND (n IS DISTINCT FROM 1 OR jobs.checked_repository(r) IS NULL)
        THEN RETURN 'stopped'; END IF;
   result:=app.reserve_provider_usage$b$),
 ('jobs.renew_agent_run(uuid,integer,bigint)'::regprocedure,
   'UPDATE jobs.agent_run SET lease_until',
   $b$IF jobs.repository_check_required(r.wake_id) AND jobs.checked_repository(r) IS NULL THEN RETURN false; END IF;
   UPDATE jobs.agent_run SET lease_until$b$),
 ('jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint)'::regprocedure,
   'PERFORM jobs.finish_agent_run(r,final,',
   $b$IF final='completed' AND jobs.repository_check_required(r.wake_id) THEN RETURN 'conflict'; END IF;
   PERFORM jobs.finish_agent_run(r,final,$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected check guard in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
 FOR fn IN SELECT unnest(ARRAY[
   'data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint)'::regprocedure,
   'data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint)'::regprocedure,
   'jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint)'::regprocedure,
   'data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint)'::regprocedure,
   'data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint)'::regprocedure
 ]) LOOP
   source:=pg_get_functiondef(fn);
   marker:='jobs.agent_lease(run,gen)';
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected check lease in %',fn; END IF;
   EXECUTE replace(source,marker,'jobs.mutable_agent_lease(run,gen)');
 END LOOP;
END $$;
