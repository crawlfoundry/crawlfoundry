-- Keep a retry bound to the run, even if the order of free tasks has changed.
CREATE FUNCTION data.claim_next(w uuid,idem uuid,options jsonb,candidates uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; holder text; prior jsonb; payload jsonb:=jsonb_build_array(w,options);
 held jobs.agent_run; task uuid; result jsonb;
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid;
 SELECT h.ref INTO STRICT holder FROM jobs.task_holder() h;
 IF idem IS NULL OR options IS NULL THEN RETURN jsonb_build_object('status','invalid'); END IF;
 prior:=jobs.replay(team,holder,'task.next',idem,payload);
 IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'='same' THEN
   held:=jobs.held_task(w,(prior->>'operation')::uuid,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
   IF held.id IS DISTINCT FROM (prior->>'operation')::uuid OR held.id IS NULL
      OR data.open_task(w,held.package_id) IS NOT TRUE THEN RETURN jsonb_build_object('status','conflict'); END IF;
   RETURN jsonb_build_object('status','same','packageId',held.package_id,'runId',held.id,'leaseUntil',held.lease_until);
 END IF;
 FOREACH task IN ARRAY candidates LOOP
   result:=data.task_claim(w,task,options->>'provider',options->>'model',(options->>'minutes')::integer,gen_random_uuid());
   IF result->>'status'='claimed' THEN
     PERFORM jobs.remember(team,holder,'task.next',idem,payload,(result->>'runId')::uuid);
     RETURN result||jsonb_build_object('packageId',task);
   END IF;
   IF result->>'status' IN ('limit','invalid') THEN RETURN result; END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.claim_next(uuid,uuid,jsonb,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.claim_next(uuid,uuid,jsonb,uuid[]) TO cf_app;

-- No task transition may discard an outstanding GitHub receipt.
CREATE FUNCTION data.publication_pending(w uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.repository_publication x JOIN data.change_proposal cp ON cp.id=x.proposal_id
     WHERE x.workspace_id=w AND cp.workspace_id=w AND cp.package_id=task AND x.state IN ('draft_pending','merge_pending'))
$$;
REVOKE ALL ON FUNCTION data.publication_pending(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- A person can always drop a task whose receipt can no longer arrive: the
-- connection that sent it has ended, or its approval has. A minute covers
-- requests that were still on their way (inFlight in repository.ts).
CREATE FUNCTION data.publication_blocks_removal(w uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.publication_pending(w,task) AND (app.channel()<>'app' OR EXISTS(
   SELECT FROM data.repository_publication x JOIN data.change_proposal cp ON cp.id=x.proposal_id
   JOIN app.repository_connection b ON b.workspace_id=x.workspace_id AND b.revision=x.connection_revision
   WHERE x.workspace_id=w AND cp.workspace_id=w AND cp.package_id=task AND x.state IN ('draft_pending','merge_pending')
     AND b.enabled AND b.access<>'read' AND x.expires_at+60000>extract(epoch FROM clock_timestamp())*1000))
$$;
REVOKE ALL ON FUNCTION data.publication_blocks_removal(uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Use the same waiting state as the board. A progress note does not answer a question.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.task_claim(uuid,uuid,text,text,integer,uuid)',
    $a$IF held.id IS NOT NULL THEN$a$,
    $b$IF prior->>'state'='same' AND held.id IS DISTINCT FROM (prior->>'operation')::uuid
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF held.id IS NOT NULL THEN$b$),
   ('data.task_note(uuid,uuid,text,text,jsonb,integer,uuid)',
    $a$IF prior->>'state'='same' THEN$a$,
    $b$IF prior->>'state'='same' AND r.id IS DISTINCT FROM (prior->>'operation')::uuid
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'='same' THEN$b$),
   ('data.task_submit(uuid,uuid,text,text,jsonb,jsonb,integer,uuid)',
    $a$IF prior->>'state'<>'new' THEN$a$,
    $b$IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'='same' THEN$b$),
   ('data.task_instruct(uuid,uuid,text,uuid,integer)',
    $a$IF prior->>'state'<>'new' THEN$a$,
    $b$IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'='same' THEN$b$),
   ('data.task_claim(uuid,uuid,text,text,integer,uuid)',
    $a$IF NOT ready OR prior->>'state'='same' THEN$a$,
    $b$IF NOT ready OR prior->>'state'='same'
     OR EXISTS(SELECT FROM data.task_progress(w,task) s WHERE s.waiting)
     OR EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task
       AND data.result_state(c)='ready')
     OR data.publication_pending(w,task)
     OR EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=task AND k.state IN ('open','taken'))
    THEN$b$),
   ('data.task_note(uuid,uuid,text,text,jsonb,integer,uuid)',
    $a$n:=data.write_step(w,r.package_id,h.ref,step_kind$a$,
    $b$IF step_kind='asked' AND EXISTS(SELECT FROM data.task_progress(w,r.package_id) s WHERE s.waiting)
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 n:=data.write_step(w,r.package_id,h.ref,step_kind$b$),
   ('data.task_submit(uuid,uuid,text,text,jsonb,jsonb,integer,uuid)',
    $a$v:=data.ensure_brief(w,r.package_id,at_ms);$a$,
    $b$IF EXISTS(SELECT FROM data.task_progress(w,r.package_id) s WHERE s.waiting)
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,r.package_id,at_ms);$b$),
   ('data.action_events(uuid,bigint,integer)',
    $a$n.seq>t.seq AND n.actor LIKE 'user:%'$a$,
    $b$n.seq>t.seq AND n.actor LIKE 'user:%'
      AND n.kind NOT IN ('claimed','noted','asked','submitted','withdrawn','linked')$b$),
   -- A new instruction stops dispatch. Keep pending receipts readable until reconciliation.
   ('data.task_start(uuid,uuid,integer,uuid)',
    $a$IF p.decision IS NOT NULL THEN$a$,
    $b$IF p.decision IS NOT NULL OR data.publication_pending(w,task) THEN$b$),
   ('data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid)',
    $a$IF FOUND THEN UPDATE data.change_proposal SET state='superseded'$a$,
    $b$IF FOUND AND data.publication_pending(w,task) THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF FOUND THEN UPDATE data.change_proposal SET state='superseded'$b$),
   ('data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint)',
    $a$IF FOUND THEN UPDATE data.change_proposal SET state='superseded'$a$,
    $b$IF FOUND AND data.publication_pending(r.workspace_id,task) THEN RETURN 'conflict'; END IF;
 IF FOUND THEN UPDATE data.change_proposal SET state='superseded'$b$),
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$IF p.decision IS NOT NULL THEN$a$,
    $b$IF p.decision IS NOT NULL OR data.publication_blocks_removal(w,task) THEN$b$),
   -- Otherwise the old receipt would stop every later change of a restored task.
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$UPDATE data.change_proposal SET state='withdrawn' WHERE workspace_id=w AND package_id=task AND state='ready';$a$,
    $b$UPDATE data.repository_publication x SET state='stale',reason='unknown' FROM data.change_proposal c
   WHERE x.workspace_id=w AND x.state IN ('draft_pending','merge_pending') AND c.id=x.proposal_id
     AND c.workspace_id=w AND c.package_id=task;
 UPDATE data.change_proposal SET state='withdrawn' WHERE workspace_id=w AND package_id=task AND state='ready';$b$),
   ('data.external_assignment(uuid,uuid,integer,integer,integer,uuid,uuid,integer,text,uuid,text)',
    $a$IF prior->>'state'<>'new' OR coalesce(b.version,0)<>brief$a$,
    $b$IF data.publication_pending(w,task)
    OR prior->>'state'<>'new' OR coalesce(b.version,0)<>brief$b$),
   ('data.repository_context(uuid,uuid)',
    $a$IF NOT FOUND OR c.brief_version IS DISTINCT FROM
   (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task) THEN RETURN NULL; END IF;$a$,
    $b$IF NOT FOUND THEN RETURN NULL; END IF;
 IF c.brief_version IS DISTINCT FROM
   (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task)
   AND NOT EXISTS(SELECT FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id
     AND x.state IN ('draft_pending','merge_pending','merged','verified')) THEN RETURN NULL; END IF;$b$),
   ('data.repository_context(uuid,uuid)',
    $a$'current',receipt.reviewer=app.config('actor')$a$,
    $b$'outdated',c.brief_version IS DISTINCT FROM
          (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task),
      'current',receipt.reviewer=app.config('actor')$b$),
   ('data.publications(uuid,uuid)',
    $a$AND c.brief_version=(SELECT max(v.version) FROM data.work_brief v WHERE v.workspace_id=w AND v.package_id=p.id)$a$,
    $b$AND (r.state IN ('draft_pending','merge_pending') OR
          c.brief_version=(SELECT max(v.version) FROM data.work_brief v WHERE v.workspace_id=w AND v.package_id=p.id))$b$),
   ('data.return_result(uuid,uuid)',
    $a$UPDATE data.change_proposal c SET state='returned'$a$,
    $b$WITH stopped AS (
   UPDATE data.repository_publication x SET state='stale',reason='revision'
   FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task AND c.state='ready'
     AND x.workspace_id=w AND x.proposal_id=c.id AND x.state IN ('review','draft')
   RETURNING x.proposal_id)
 UPDATE data.change_proposal SET approved_at=NULL,approved_by=NULL
   WHERE workspace_id=w AND package_id=task AND id IN (SELECT proposal_id FROM stopped);
 UPDATE data.change_proposal c SET state='returned'$b$),
   ('data.repository_move(uuid,uuid,text,uuid,text,jsonb)',
    $a$IF target='verified' THEN$a$,
    $b$IF target IN ('draft','stale') AND phase IN ('draft_pending','merge_pending') AND EXISTS(
       SELECT FROM data.change_proposal c JOIN data.work_brief b ON b.workspace_id=c.workspace_id AND b.package_id=c.package_id
       WHERE c.workspace_id=w AND c.id=proposal AND c.package_id=task AND b.version>c.brief_version) THEN
     PERFORM data.return_result(w,task);
   END IF;
   IF target='verified' THEN$b$)
 ) changes(fn,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.fn::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected %',edit.fn; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
