-- Once a worker claimed a run, a model call may already have reached the
-- provider. No receipt proves a replay safe, even after the lease expires.
CREATE OR REPLACE FUNCTION jobs.claim_agent_run(run uuid,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; a app.agent; gen integer;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND runner='platform' AND state='queued' FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO a FROM app.agent WHERE id=r.agent_id;
 IF a.state='removed' OR (a.state='paused' AND a.paused_by='user') OR NOT app.agents_enabled(r.organization_id) THEN
   PERFORM jobs.finish_agent_run(r,CASE WHEN a.state='removed' THEN 'revoked' ELSE 'cancelled' END,0,NULL,NULL,'stopped',at_ms);
   RETURN NULL;
 END IF;
 UPDATE jobs.agent_run SET state='running',generation=generation+1,lease_until=at_ms+600000,started_at=at_ms
 WHERE id=run RETURNING generation INTO gen;
 RETURN gen;
END $$;

-- A duplicate delivery can finish before the original lease expires. Sweep
-- independently of delivery retries. Only the closing step records a charge.
CREATE FUNCTION jobs.recover_agent_runs(at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; charged integer; n integer:=0;
BEGIN
 PERFORM data.worker_only();
 FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.runner='platform' AND x.failure IS DISTINCT FROM 'acceptance_unknown'
   AND ((x.state='running' AND x.lease_until<=at_ms) OR (x.state='queued' AND x.created_at<=at_ms-600000))
   AND NOT EXISTS (SELECT FROM pgboss.job q WHERE q.name='agent-v1' AND q.id=x.id AND q.state IN ('created','retry','active'))
   ORDER BY x.created_at,x.id LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
   charged:=0;
   IF r.state='running' AND r.maximum_cents>0 THEN
     SELECT max(t.cost_cents) INTO charged FROM data.task_step t
       WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id;
     -- No closing receipt. Fence the abandoned worker and retain the hold
     -- for reconciliation rather than inferring a charge from diagnostics.
     IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents THEN
       UPDATE jobs.agent_run SET failure='acceptance_unknown',generation=generation+1 WHERE id=r.id;
       CONTINUE;
     END IF;
   END IF;
   PERFORM jobs.finish_agent_run(r,'timed_out',charged,NULL,NULL,'time_limit',at_ms);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION jobs.recover_agent_runs(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.recover_agent_runs(bigint) TO cf_worker;
