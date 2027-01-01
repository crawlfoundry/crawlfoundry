-- Manual starts get a head start of one preview window. Older schedules
-- compete by age in both admission and delivery.
CREATE FUNCTION jobs.defer_schedule(scheduled boolean,requested bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT scheduled AND requested>extract(epoch FROM statement_timestamp())*1000-300000
$$;
REVOKE ALL ON FUNCTION jobs.defer_schedule(boolean,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Unapproved hints can stay open across passes. Keep them out of the
-- first page while confirmed starts fill it.
DO $changes$
DECLARE source text; edit record;
BEGIN
 source:=replace(pg_get_functiondef('jobs.open_wakes(integer)'::regprocedure),E'\r\n',E'\n');
 FOR edit IN SELECT * FROM (VALUES
   ('ORDER BY k.requested_at,k.id)',
    'ORDER BY pick.hint,pick.scheduled,pick.turn,k.requested_at,k.id)'),
   ('FROM (SELECT * FROM jobs.task_wake k WHERE',
    $a$FROM (SELECT k.id,k.requested_at,p.hint,p.scheduled,
       row_number() OVER (PARTITION BY k.organization_id,p.hint,p.scheduled ORDER BY k.requested_at,k.id) AS turn
     FROM jobs.task_wake k CROSS JOIN LATERAL
       (SELECT k.reason IN ('agent','handback') AS hint,
         jobs.defer_schedule(k.reason='schedule',k.requested_at) AS scheduled) p WHERE$a$),
   ($a$ORDER BY k.requested_at,k.id
     LIMIT least(greatest(coalesce(lim,20),1),200)) k$a$,
    $b$ORDER BY hint,scheduled,turn,k.requested_at,k.id
     LIMIT least(greatest(coalesce(lim,20),1),200)) pick
   JOIN jobs.task_wake k ON k.id=pick.id$b$)
 ) edits(marker,replacement) LOOP
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of jobs.open_wakes';
   END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $changes$;

-- Serialize just the choice and pg-boss fetch. The delivery records survive
-- worker restarts and count a slot even before claim_agent_run takes its locks.
CREATE FUNCTION jobs.next_agent_job(slots integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen uuid;
BEGIN
 PERFORM data.worker_only();
 IF slots IS NULL OR slots NOT BETWEEN 1 AND 8
    OR (app.service_mode()='cloud' AND session_user<>'cf_agent') THEN
   RAISE insufficient_privilege;
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.agent.queue')) THEN RETURN NULL; END IF;

 WITH waiting AS MATERIALIZED (
   SELECT q.id,r.organization_id,
          jobs.defer_schedule(coalesce(k.reason='schedule',true),coalesce(k.requested_at,r.created_at)) AS scheduled,
          coalesce(k.requested_at,r.created_at) AS requested,q.created_on
   FROM pgboss.job q JOIN jobs.agent_run r ON r.id=q.id AND r.runner='platform'
   LEFT JOIN jobs.task_wake k ON k.id=r.wake_id AND k.organization_id=r.organization_id
     AND k.workspace_id=r.workspace_id
   WHERE q.name='agent-v1' AND q.state IN ('created','retry') AND NOT q.blocked
     AND q.start_after<=pgboss.job_now()
     AND (session_user='cf_agent' OR NOT EXISTS(
       SELECT FROM billing.agent_sale s WHERE s.wake_id=r.wake_id))
 ), served AS (
   SELECT r.organization_id,max(q.started_on) AS last_turn,
          count(*) FILTER (WHERE q.state='active') AS busy
   FROM pgboss.job q JOIN jobs.agent_run r ON r.id=q.id AND r.runner='platform'
   WHERE q.name='agent-v1' AND q.started_on IS NOT NULL AND EXISTS(SELECT FROM waiting)
   GROUP BY r.organization_id
 )
 SELECT w.id INTO chosen FROM waiting w LEFT JOIN served s USING (organization_id)
 WHERE coalesce((SELECT sum(busy) FROM served),0)<slots
   AND (coalesce(s.busy,0)<greatest(1,slots/2)
     OR (SELECT count(DISTINCT organization_id) FROM waiting)=1)
 ORDER BY w.scheduled,coalesce(s.last_turn,to_timestamp(w.requested/1000.0)),
   w.requested,w.created_on,w.id LIMIT 1;
 RETURN chosen;
END $$;
REVOKE ALL ON FUNCTION jobs.next_agent_job(integer) FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.next_agent_job(integer) TO cf_worker;
-- pg-boss names the parent table when a delivery fails. Row rules of the partition
-- do not apply there, so the parent carries the same ones.
ALTER TABLE pgboss.job ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_services ON pgboss.job TO cf_app,cf_worker USING (true);
CREATE POLICY agent_delivery ON pgboss.job FOR INSERT
 WITH CHECK (current_user='cf_agent' AND name IN ('agent-v1','chat-v1'));
DO $$
BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT INSERT ON pgboss.job TO cf_agent;
   GRANT EXECUTE ON FUNCTION jobs.next_agent_job(integer) TO cf_agent;
 END IF;
END $$;
