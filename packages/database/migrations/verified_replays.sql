-- Avoid opening another parser for a completed upload. Lock and recheck
-- existing identifiers through the original admission policy.
CREATE FUNCTION jobs.replay_import(w uuid,idem uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR app.config('credential')::jsonb->>'kind'<>'session'
 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jobs.request r
   WHERE r.organization_id=app.config('org')::uuid AND r.actor='user:'||app.config('actor')
     AND r.command='audit.start' AND r.key=idem)
 THEN RETURN jobs.lock_request(w,idem,fingerprint); END IF;
 RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION jobs.replay_import(uuid,uuid,text) TO cf_app;
