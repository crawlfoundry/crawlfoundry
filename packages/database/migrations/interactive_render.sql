-- Match the retained baseline, including an HTML fallback from a previous request.
CREATE FUNCTION data.public_recheck_matches(w uuid,task uuid,rendered boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.read_proofs(w,task) p WHERE p.baseline
   AND (p.proof->'snapshot'->>'source'='rendered')=rendered)
$$;
REVOKE ALL ON FUNCTION data.public_recheck_matches(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.public_recheck_matches(uuid,uuid,boolean) TO cf_app;

-- Validate the final target after the single-use public challenge has been pinned.
-- Scheduled runs also carry public_https_approval_id, but have no interactive lease.
CREATE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.input ? 'render' AND (session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL AND app.config('scheduled_lease') IS NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0
     AND NEW.input-ARRAY['mode','pageLimit','render','packageId']='{}'::jsonb
     AND NEW.input->>'mode'='http' AND NEW.input->'render'='true'::jsonb
     AND NEW.input->'pageLimit' IN ('1'::jsonb,'2'::jsonb,'3'::jsonb)) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.check_interactive_render() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ? 'render' OR (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();
