-- When no market service is installed, the suggestions worker may collect
-- free candidates. Keep the existing lease, cancellation and permission checks.
CREATE FUNCTION data.claim_free_discovery_task(new_lease uuid,wanted uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen uuid; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR new_lease IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.claim'));
 SELECT c.id INTO chosen FROM data.discovery_task c
 WHERE c.kind='collect' AND c.maximum_cents=0 AND c.run_id IS NOT NULL
   AND (wanted IS NULL OR c.id=wanted)
   AND (c.state='queued' OR (c.state='running' AND c.lease_until<=now_ms))
   AND data.discovery_room(c,now_ms)
 ORDER BY (SELECT max(r.started_at) FROM data.discovery_task r WHERE r.organization_id=c.organization_id) ASC NULLS FIRST,
   c.created_at,c.id
 LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN data.claim_discovery_task(new_lease,chosen);
END $$;
REVOKE ALL ON FUNCTION data.claim_free_discovery_task(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.claim_free_discovery_task(uuid,uuid) TO cf_worker;
