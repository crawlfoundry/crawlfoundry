-- Corrections after the joint review of agents and publications.

-- Whether this computer will ever take the task as it stands. Both the plan and
-- the admission ask here, so a planned start never waits for a task that the
-- computer refuses. who started it or confirmed the schedule.
CREATE FUNCTION jobs.computer_takes(c app.agent_computer,a app.agent,w uuid,task uuid,who text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.computer_fits(c,a) AND EXISTS(SELECT FROM app.authority(c.owner_id,w) x WHERE x.writable)
  AND EXISTS(SELECT FROM data.work_package p JOIN LATERAL (SELECT x.version,x.body,x.requester FROM data.work_brief x
     WHERE x.workspace_id=w AND x.package_id=task ORDER BY x.version DESC LIMIT 1) b ON true
   WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL AND data.task_target(w,task)=a.id
    -- A subscription serves only its own person.
    AND (coalesce(c.method,'key')='key' OR (who=c.owner_id
      AND coalesce(b.body->'userInstructions'->-1->>'by',b.requester)='user:'||c.owner_id))
    -- Three tries per brief. Finished or stopped by a person means a new brief first.
    AND (SELECT count(*)<3 AND count(*) FILTER (WHERE r.state='completed'
        OR EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id))=0
      FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=task AND r.environment='own_computer' AND r.brief_version=b.version))
$$;
-- Null without a connected computer.
DROP FUNCTION jobs.computer_serves(app.agent);
CREATE FUNCTION jobs.computer_serves(a app.agent,w uuid,task uuid,who text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.computer_takes(c,a,w,task,who) FROM app.agent_computer c
 WHERE c.organization_id=a.organization_id AND c.epoch=app.config('epoch')
  AND app.environment_card(a.organization_id)->>'kind'='own_computer'
$$;
REVOKE ALL ON FUNCTION jobs.computer_takes(app.agent_computer,app.agent,uuid,uuid,text),
 jobs.computer_serves(app.agent,uuid,uuid,text) FROM PUBLIC;

DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 -- An external client counts next to the computer only while it is in use.
 ('jobs.start_candidate(app.agent,uuid,bigint)'::regprocedure,
  $a$(coalesce(jobs.computer_serves(a),false)
        OR ((jobs.computer_serves(a) IS NULL OR app.agent_device_seen(a.organization_id) IS NOT NULL)$a$,
  $b$(coalesce(jobs.computer_serves(a,w,p.id,who),false)
        OR ((jobs.computer_serves(a,w,p.id,who) IS NULL OR app.agent_device_seen(a.organization_id)>at_ms-86400000)$b$),
 ('jobs.computer_admit(boolean,text,text,bigint)',
  'AND app.computer_fits(c,a) AND jobs.computer_due(','AND jobs.computer_takes(c,a,s.id,p.id,c.owner_id) AND jobs.computer_due('),
 -- A waiting start that became impossible gives way. The plan picks again.
 ('jobs.computer_admit(boolean,text,text,bigint)','ORDER BY x.organization_id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP',
  $b$ORDER BY x.organization_id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP
  IF coalesce(app.agent_device_seen(c.organization_id)<=at_ms-86400000,true) THEN
   WITH gone AS (UPDATE jobs.task_wake k SET state='cancelled',finished_at=at_ms FROM app.agent a
     WHERE k.organization_id=c.organization_id AND k.state='open' AND k.reason='schedule' AND k.run_id IS NULL AND a.id=k.target_agent
      AND NOT jobs.computer_takes(c,a,k.workspace_id,k.package_id,substr(k.by_actor,6)) RETURNING k.id)
   DELETE FROM jobs.agent_start x USING gone WHERE x.wake_id=gone.id;
  END IF;$b$),
 -- The person who connected the computer must still work on the website.
 ('jobs.computer_poll(uuid,integer,bigint)','allowed:=app.agents_enabled(r.organization_id) AND',
  $b$allowed:=(c.id IS NULL OR EXISTS(SELECT FROM app.authority(c.owner_id,r.workspace_id) x WHERE x.writable))
  AND app.agents_enabled(r.organization_id) AND$b$),
 -- Nothing can be sent after the approval has ended, so any manager may close an
 -- unanswered draft then. A live check only reads the website. It needs no
 -- unchanged connection.
 ('data.repository_move(uuid,uuid,text,uuid,text,jsonb)','IF prior IS NULL OR NOT ((prev->>''current'')::boolean OR',
  $b$IF prior IS NULL OR NOT ((prev->>'current')::boolean OR (phase='merged' AND target='verified')
     OR (phase='draft_pending' AND target='stale' AND moment>=(prev->>'expiresAt')::bigint) OR$b$),
 ('app.open_publications()','b.revision=r.connection_revision','(b.revision=r.connection_revision OR r.state=''merged'')')
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected source of %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
