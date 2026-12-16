-- Only the message identity is delivered via pg-boss. The phrase is private
-- to the actor's current access grant and is removed on dispatch.
ALTER TABLE jobs.suggestion_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.suggestion_usage TO cf_migrate USING (true) WITH CHECK(true);
ALTER TABLE jobs.suggestion FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.suggestion TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION jobs.request_suggestion(w uuid,request_id uuid,request_hash text,query jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i jobs.suggestion; team uuid:=app.config('org')::uuid; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 stamp text;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 stamp:=app.module_stamp(team);
 PERFORM pg_advisory_xact_lock(hashtext('cf.suggest'),hashtext(team::text));
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO i FROM jobs.suggestion j WHERE j.workspace_id=w AND j.digest=request_hash FOR UPDATE;
 IF FOUND THEN
   IF i.organization_id<>team OR i.actor<>app.config('actor') THEN RAISE insufficient_privilege; END IF;
   IF i.epoch=app.config('epoch')::uuid AND i.access_stamp=app.config('stamp') AND i.modules_stamp=stamp AND i.expires_at>now_ms
     AND (i.state<>'done' OR query#>>'{query,fresh}' IS DISTINCT FROM 'true') THEN
     RETURN jsonb_build_object('id',i.id,'state',i.state,'output',i.output);
   END IF;
 END IF;
 -- Back pressure is independent of the short-lived HTTP request.
 IF (SELECT count(*) FROM jobs.suggestion_usage WHERE organization_id=team AND created_at>=now_ms-60000)>=60
   OR (SELECT count(*) FROM jobs.suggestion_usage WHERE organization_id=team AND created_at>=now_ms-60000 AND actor=app.config('actor'))>=20
   OR (SELECT count(*) FROM jobs.suggestion WHERE organization_id=team AND state IN ('queued','running') AND expires_at>now_ms)>=8
 THEN RETURN jsonb_build_object('state','limited'); END IF;
 DELETE FROM jobs.suggestion WHERE id=i.id;
 INSERT INTO jobs.suggestion_usage(id,organization_id,actor,created_at)
 VALUES(request_id,team,app.config('actor'),now_ms);
 INSERT INTO jobs.suggestion(id,workspace_id,organization_id,epoch,actor,session_hash,access_stamp,modules_stamp,digest,input,state,created_at,expires_at)
 VALUES(request_id,w,team,app.config('epoch')::uuid,app.config('actor'),app.session_digest(),app.config('stamp'),stamp,request_hash,query,'queued',now_ms,now_ms+20000);
 RETURN jsonb_build_object('state','new','id',request_id);
END $$;

CREATE FUNCTION jobs.read_suggestion(w uuid,request_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',id,'state',state,'output',output) FROM jobs.suggestion j
 WHERE app.module_site('keywords',false)=w AND j.workspace_id=w AND j.id=request_id
 AND j.organization_id=app.config('org')::uuid AND j.actor=app.config('actor')
 AND j.access_stamp=app.config('stamp') AND j.modules_stamp=app.module_stamp(j.organization_id)
 AND j.epoch=app.config('epoch')::uuid AND j.expires_at>extract(epoch FROM statement_timestamp())*1000
$$;
GRANT EXECUTE ON FUNCTION jobs.request_suggestion(uuid,uuid,text,jsonb),jobs.read_suggestion(uuid,uuid) TO cf_app;

CREATE FUNCTION jobs.suggestion_allowed(j jobs.suggestion) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=extract(epoch FROM clock_timestamp())*1000
 THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
 WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash AND s."expiresAt">clock_timestamp() AND m.active
 FOR SHARE OF s,m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org CROSS JOIN app.installation i
 WHERE p.site=j.workspace_id AND p.org=j.organization_id AND p.writable AND p.stamp=j.access_stamp
 AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules));
END $$;

CREATE FUNCTION jobs.claim_suggestion(request_id uuid,w uuid,team uuid,expected_set uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i jobs.suggestion;
BEGIN
 SELECT * INTO i FROM jobs.suggestion WHERE workspace_id=w AND id=request_id AND organization_id=team AND state='queued' AND input->>'set'=expected_set::text FOR UPDATE;
 IF NOT FOUND OR NOT jobs.suggestion_allowed(i) THEN RETURN NULL; END IF;
 IF i.expires_at<extract(epoch FROM clock_timestamp())*1000+9000 THEN RETURN NULL; END IF;
 UPDATE jobs.suggestion SET input=input-'query',state='running' WHERE id=request_id;
 RETURN i.input->'query';
END $$;

CREATE FUNCTION jobs.recheck_suggestion(request_id uuid,w uuid,team uuid,expected_set uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i jobs.suggestion;
BEGIN
 SELECT * INTO i FROM jobs.suggestion WHERE workspace_id=w AND id=request_id AND organization_id=team AND state='running'
  AND input->>'set'=expected_set::text FOR SHARE;
 IF NOT FOUND OR NOT jobs.suggestion_allowed(i) THEN RETURN false; END IF;
 RETURN i.expires_at>extract(epoch FROM clock_timestamp())*1000+1000;
END $$;

CREATE FUNCTION jobs.save_suggestion(request_id uuid,w uuid,team uuid,expected_set uuid,response jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i jobs.suggestion;
BEGIN
 SELECT * INTO i FROM jobs.suggestion WHERE workspace_id=w AND id=request_id AND organization_id=team AND state='running' AND input->>'set'=expected_set::text FOR UPDATE;
 IF NOT FOUND OR NOT jobs.suggestion_allowed(i) THEN RETURN; END IF;
 IF i.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN; END IF;
 UPDATE jobs.suggestion SET input=NULL,output=response||jsonb_build_object('fetchedAt',floor(extract(epoch FROM clock_timestamp())*1000)::bigint),state=CASE WHEN response IS NULL THEN 'failed' ELSE 'done' END,
     expires_at=CASE WHEN response IS NULL THEN i.expires_at ELSE i.created_at+2592000000 END WHERE id=request_id;
END $$;
CREATE FUNCTION jobs.expire_suggestions() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM jobs.suggestion_usage WHERE id IN (SELECT id FROM jobs.suggestion_usage
   WHERE created_at<extract(epoch FROM statement_timestamp())*1000-60000 ORDER BY created_at LIMIT 10000);
 DELETE FROM jobs.suggestion WHERE id IN (SELECT id FROM jobs.suggestion
   WHERE expires_at<extract(epoch FROM statement_timestamp())*1000 ORDER BY expires_at LIMIT 1000)
$$;
GRANT EXECUTE ON FUNCTION jobs.claim_suggestion(uuid,uuid,uuid,uuid),jobs.recheck_suggestion(uuid,uuid,uuid,uuid),jobs.save_suggestion(uuid,uuid,uuid,uuid,jsonb),jobs.expire_suggestions() TO cf_worker;
