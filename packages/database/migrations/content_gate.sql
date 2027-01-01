-- Read the locked proposal in the same transaction as the existing approval.
CREATE FUNCTION data.task_content(w uuid, task uuid, proposal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.change_proposal; p data.work_package; ctx jsonb; binding jsonb;
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager)
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 SELECT * INTO c FROM data.change_proposal
   WHERE workspace_id=w AND package_id=task AND id=proposal AND state IN ('ready','approved') FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) OR (p.decision IS NOT NULL AND c.state<>'approved')
   OR c.brief_version IS DISTINCT FROM (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task)
   OR EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
 THEN RETURN NULL; END IF;
 binding:=app.repository_binding(w);
 IF binding->>'access' IN ('merge','pull_request') AND EXISTS(
   SELECT FROM data.change_files f WHERE f.workspace_id=w AND f.proposal_id=c.id
   AND f.files IS NOT NULL AND f.repository_id=(binding->>'repositoryId')::bigint
   AND (binding->>'root'='' OR NOT EXISTS(
     SELECT FROM jsonb_array_elements(f.files) item
     WHERE NOT starts_with(item->>'path',(binding->>'root')||'/')))) THEN
   ctx:=data.repository_context(w,task);
   IF ctx->>'proposalId' IS DISTINCT FROM c.id::text
      OR ctx#>>'{change,repositoryId}' IS DISTINCT FROM ctx#>>'{connection,repositoryId}'
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN jsonb_build_object('pages',c.instruction->'pages','files',ctx#>'{change,files}');
END $$;

-- Keep the decision in the task history even after a draft expires or its files are removed.
CREATE FUNCTION data.content_override(w uuid, task uuid, proposal uuid, checksum text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.change_proposal;
BEGIN
 SELECT * INTO c FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND id=proposal
   AND approved_by='user:'||app.config('actor') AND approved_at IS NOT NULL;
 IF NOT FOUND OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR checksum IS NULL OR checksum !~ '^[a-f0-9]{64}$' THEN RAISE insufficient_privilege; END IF;
 -- The locked task serializes these receipts, including those after the last regular step.
 INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,run_id,kind,summary,result,brief_version)
 SELECT w,task,coalesce(max(seq),0)+1,c.approved_at,c.approved_by,c.run_id,'decided','Content override',
   c.id::text||':'||checksum,c.brief_version
 FROM data.task_step WHERE workspace_id=w AND package_id=task;
END $$;

-- The history names who made an exception, to everybody who may read the task.
DO $$
DECLARE source text:=pg_get_functiondef('data.task_extras(uuid,uuid)'::regprocedure);
 marker text:=$a$SELECT jsonb_build_object('number',p.number,$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected data.task_extras'; END IF;
 EXECUTE replace(source,marker,$b$SELECT jsonb_build_object('people',coalesce((SELECT jsonb_agg(DISTINCT jsonb_build_object('id',u.id,'name',u.name))
   FROM data.task_step s JOIN auth."user" u ON s.actor='user:'||u.id
   WHERE s.workspace_id=w AND s.package_id=task AND s.kind='decided' AND s.summary='Content override'),'[]'::jsonb),'number',p.number,$b$);
END $$;

-- An instruction hands a waiting result back to the team. Nobody can approve it from then on
-- (data.task_result), so it no longer holds the task: a person or the confirmed schedule may start
-- the next run. The result stays readable. Results of programs keep their own rule (data.result_state,
-- data.external_assignment), and a change on its way through GitHub ends there first.
CREATE FUNCTION data.return_result(w uuid,task uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE returned uuid;
BEGIN
 UPDATE data.change_proposal c SET state='returned' WHERE c.workspace_id=w AND c.package_id=task AND c.state='ready'
   AND c.grant_id IS NULL AND NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.id=c.run_id AND r.runner='external_mcp')
   AND NOT EXISTS(SELECT FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id
     AND x.state IN ('draft_pending','merge_pending','merged'))
 RETURNING c.id INTO returned;
 IF FOUND THEN PERFORM data.drop_change(w,returned); END IF;
END $$;
REVOKE ALL ON FUNCTION data.return_result(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE patch jsonb; source text;
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('data.task_instruct(uuid,uuid,text,uuid,integer)',
   $a$v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);$a$,
   $b$v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);
 PERFORM data.return_result(w,task);$b$),
  -- The plan says that the last result went back, until the next one is there.
  jsonb_build_array('data.task_overlay(uuid)',
   $a$'proposal',(SELECT c.state FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND data.result_state(c) IN ('ready','approved'))$a$,
   $b$'proposal',coalesce((SELECT c.state FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND data.result_state(c) IN ('ready','approved')),
      (SELECT n.state FROM (SELECT c.state FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id
        ORDER BY c.created_at DESC,c.id LIMIT 1) n WHERE n.state='returned'))$b$)
 )) LOOP
   source:=pg_get_functiondef((patch->>0)::regprocedure);
   IF cardinality(string_to_array(source,patch->>1))<>2 THEN RAISE EXCEPTION 'Unexpected %',patch->>0; END IF;
   EXECUTE replace(source,patch->>1,patch->>2);
 END LOOP;
END $$;

-- Extend the current receipt, including its access, expiry and replay checks.
DO $$
DECLARE source text:=pg_get_functiondef('data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('idem uuid, until_ms bigint)', 'idem uuid, until_ms bigint, proof jsonb)'),
   ('c.summary,c.instruction,c.created_at,until_ms);',
    $a$c.summary,c.instruction,c.created_at,until_ms,proof->>'seal');$a$),
   ($a$result:=data.apply_task_approval(w,task,'result');$a$,
    $b$IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
       OR (proof->>'seal' IS NULL AND (jsonb_path_exists(c.instruction,'$.pages[*].after')
         OR EXISTS(SELECT FROM data.change_files WHERE workspace_id=w AND proposal_id=c.id)))
     THEN RAISE insufficient_privilege; END IF;
     result:=data.apply_task_approval(w,task,'result');
     IF result->>'status'='approved' AND proof->>'override'='true' THEN
       PERFORM data.content_override(w,task,c.id,proof->>'checksum');
     END IF;$b$)
 ) v(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected data.task_result'; END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $$;
DROP FUNCTION data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint);
REVOKE ALL ON FUNCTION data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint,jsonb),data.task_content(uuid,uuid,uuid),
 data.content_override(uuid,uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint,jsonb),
 data.task_content(uuid,uuid,uuid) TO cf_app;

-- External receipts never authorize a new write. Only a reviewed operation can dispatch.
DO $$
DECLARE source text:=pg_get_functiondef('data.repository_move(uuid,uuid,text,uuid,text,jsonb)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ($a$IF target='review' THEN$a$,
    $b$IF (phase='review' AND target IN ('draft_pending','draft')) OR (phase='draft' AND target='merge_pending') THEN
       IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
         OR jobs.replay(app.config('org')::uuid,actor_ref,'content.review',prior,
           jsonb_build_array(w,task,proposal,event->>'seal'))->>'state' IS DISTINCT FROM 'same'
       THEN RETURN false; END IF;
     END IF;
     IF target='review' THEN$b$),
   ($a$UPDATE data.repository_publication SET state='stale' WHERE operation_key=prior AND workspace_id=w;$a$,
    $b$IF event->>'seal' ~ '^[a-f0-9]{64}$' THEN
       PERFORM jobs.remember(app.config('org')::uuid,actor_ref,'content.review',(event->>'operationKey')::uuid,
         jsonb_build_array(w,task,proposal,event->>'seal'),proposal);
     END IF;
     UPDATE data.repository_publication SET state='stale' WHERE operation_key=prior AND workspace_id=w;$b$),
   ($a$note:='Publication approved';$a$,
    $b$IF event->>'override'='true' THEN
       PERFORM data.content_override(w,task,proposal,event->>'checksum');
     END IF;
     note:='Publication approved';$b$)
 ) v(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected data.repository_move'; END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $$;
