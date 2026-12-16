-- Reserve exactly one attempt before I/O, including failures and ambiguous
-- completions. A restart may consume the next due slot, never the lost one.
CREATE FUNCTION data.take_visibility(configured text,model_name text,w uuid,p uuid,revision integer,request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); subject text; consent uuid;
 auth_hash text; input jsonb; run_id uuid; scheduled boolean:=request_id IS NULL; prior data.visibility_run;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR scheduled IS DISTINCT FROM (app.config('credential') IS NULL)
   OR configured IS NULL OR model_name IS NULL THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.visibility')) THEN RETURN '"busy"'::jsonb; END IF;
 IF scheduled THEN
   SELECT v.workspace_id,v.prompt,v.actor,v.version INTO w,p,subject,consent FROM data.visibility_plan v
   WHERE v.next_at<=at_ms AND v.profile=configured AND v.model=model_name
     AND v.authority=data.visibility_authority(v.workspace_id,v.prompt,v.actor)
     AND (SELECT count(*) FROM data.visibility_run WHERE workspace_id=v.workspace_id AND started_at>at_ms-86400000)<10
   ORDER BY v.next_at,v.workspace_id,v.prompt LIMIT 1;
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSE subject:=app.config('actor');
 END IF;
 IF NOT data.lock_visibility(w,subject,scheduled) THEN RETURN NULL; END IF;
 auth_hash:=data.visibility_authority(w,p,subject);
 IF auth_hash IS NULL THEN RETURN NULL; END IF;
 SELECT body INTO input FROM data.document WHERE workspace_id=w AND id=p AND kind='prompt'
   AND (scheduled OR version=revision);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT scheduled THEN
   SELECT * INTO prior FROM data.visibility_run WHERE workspace_id=w AND request=request_id;
   IF FOUND THEN
     IF (prior.prompt,prior.actor,prior.profile,prior.model,prior.authority)
       IS DISTINCT FROM (p,subject,configured,model_name,auth_hash) THEN RETURN NULL; END IF;
     RETURN '"replay"'::jsonb;
   END IF;
 END IF;
 IF EXISTS(SELECT FROM data.visibility_run WHERE started_at>at_ms-60000 AND finished_at IS NULL)
   THEN RETURN '"busy"'::jsonb; END IF;
 IF (SELECT count(*) FROM data.visibility_run WHERE started_at>at_ms-86400000)>=100
    OR (SELECT count(*) FROM data.visibility_run WHERE workspace_id=w AND started_at>at_ms-86400000)>=10
   THEN RETURN '"quota"'::jsonb; END IF;
 IF scheduled THEN
   -- Keep the original cadence, collapsing missed dates into this attempt.
   UPDATE data.visibility_plan SET remaining=remaining-1,
     next_at=CASE WHEN remaining>1 THEN next_at+((at_ms-next_at)/(interval_days*86400000)+1)*(interval_days*86400000) END
   WHERE workspace_id=w AND prompt=p AND version=consent AND authority=auth_hash
     AND next_at<=at_ms AND profile=configured AND model=model_name AND input->>'tracked'='true';
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 INSERT INTO data.visibility_run(workspace_id,prompt,request,plan,actor,authority,profile,model,started_at)
 VALUES(w,p,request_id,consent,subject,auth_hash,configured,model_name,at_ms) RETURNING id INTO run_id;
 UPDATE app.workspace SET revision=app.workspace.revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('id',run_id,'workspaceId',w,'prompt',p,'input',input);
END $$;

CREATE FUNCTION data.continue_visibility(run_id uuid,configured text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND EXISTS(
   SELECT FROM data.visibility_run r WHERE r.id=run_id AND r.profile=configured AND r.finished_at IS NULL
   AND r.started_at>extract(epoch FROM statement_timestamp())*1000-60000
   AND r.authority=data.visibility_authority(r.workspace_id,r.prompt,r.actor)
   AND CASE WHEN r.plan IS NULL THEN r.actor=app.config('actor') AND r.workspace_id=app.module_site('visibility',true)
     ELSE app.config('credential') IS NULL AND EXISTS(
       SELECT FROM data.visibility_plan v WHERE v.workspace_id=r.workspace_id AND v.prompt=r.prompt
         AND v.version=r.plan AND v.actor=r.actor AND v.authority=r.authority AND v.profile=r.profile AND v.model=r.model)
     END)
$$;

CREATE FUNCTION data.finish_visibility(run_id uuid,configured text,result jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; at_ms bigint; payload jsonb;
BEGIN
 IF (issue IS NULL)=(result IS NULL) OR issue NOT IN ('invalid','unavailable','interrupted','revoked')
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL;
 IF NOT FOUND OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL) THEN RETURN false; END IF;
 IF NOT data.continue_visibility(run_id,configured) THEN issue:='revoked'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF issue IS NULL THEN
   IF jsonb_typeof(result->'response') IS DISTINCT FROM 'string' OR length(btrim(result->>'response')) NOT BETWEEN 1 AND 48000
      OR jsonb_typeof(result->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'citations')>50
      OR jsonb_typeof(result->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'sources')>50
     THEN RAISE insufficient_privilege; END IF;
   payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',at_ms,
     'response',result->'response','citations',result->'citations','sources',result->'sources','followUps','[]'::jsonb);
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
 END IF;
 UPDATE data.visibility_run SET finished_at=at_ms,failure=issue WHERE id=r.id AND finished_at IS NULL;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN issue IS DISTINCT FROM 'revoked';
END $$;
GRANT EXECUTE ON FUNCTION data.take_visibility(text,text,uuid,uuid,integer,uuid),
 data.continue_visibility(uuid,text),data.finish_visibility(uuid,text,jsonb,text) TO cf_app;
