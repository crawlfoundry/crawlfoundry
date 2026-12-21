-- Keep the existing start command and the repository publication trigger. Only
-- the scoped result path below may approve an instruction after this upgrade.
ALTER FUNCTION data.task_approve(uuid,uuid,text) RENAME TO apply_task_approval;
REVOKE ALL ON FUNCTION data.apply_task_approval(uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION data.task_approve(w uuid,task uuid,target text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF target IS DISTINCT FROM 'start' THEN RAISE insufficient_privilege; END IF;
 RETURN data.apply_task_approval(w,task,target);
END $$;

-- A manager reviews the exact proposal already displayed. The database issues
-- a one-use request ID valid for ten minutes. The receipt binds even edits to
-- the same proposal, and a lost response can only replay the identical result.
CREATE FUNCTION data.task_result(w uuid,task uuid,proposal uuid,brief integer,rev integer,idem uuid,until_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:='user:'||app.config('actor');
 p data.work_package; c data.change_proposal; payload jsonb; result jsonb;
 reviewing boolean:=idem IS NULL AND until_ms IS NULL; at_ms bigint;
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 IF NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 SELECT * INTO c FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND id=proposal FOR UPDATE;
 IF NOT FOUND OR c.source<>'instruction' OR c.brief_version IS DISTINCT FROM brief
    OR brief IS DISTINCT FROM (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task)
    OR rev IS NULL OR p.decision IS NOT NULL OR data.withheld_work(w,task)
    OR EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF reviewing THEN idem:=gen_random_uuid(); until_ms:=at_ms+600000; END IF;
 IF idem IS NULL OR until_ms IS NULL OR until_ms<=at_ms OR until_ms>at_ms+600000
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 payload:=jsonb_build_array(team,w,task,who,app.config('epoch'),app.config('stamp'),app.session_digest(),
   app.module_stamp(team),rev,p.fingerprint,p.assignee,p.approved_by,p.approved_at,brief,c.id,c.run_id,c.actor,
   c.summary,c.instruction,c.created_at,until_ms);
 IF NOT reviewing THEN
   IF jobs.replay(team,who,'task.review',idem,payload)->>'state'<>'same'
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
   IF c.state='approved' AND jobs.replay(team,who,'task.result',idem,payload)->>'state'='same'
   THEN RETURN jsonb_build_object('status','same'); END IF;
 END IF;
 IF c.state<>'ready' OR NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=team AND revision=rev)
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF reviewing THEN
   PERFORM jobs.remember(team,who,'task.review',idem,payload,c.id);
   RETURN jsonb_build_object('status','review','key',idem,'expiresAt',until_ms);
 END IF;
 result:=data.apply_task_approval(w,task,'result');
 IF result->>'status'='approved' THEN PERFORM jobs.remember(team,who,'task.result',idem,payload,c.id); END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.task_approve(uuid,uuid,text),data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint)
 FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.task_approve(uuid,uuid,text),data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint)
 TO cf_app;
