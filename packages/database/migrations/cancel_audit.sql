-- The original initiator can stop one attempt. Recheck the session and its
-- authorization after waiting for the same locks used by jobs.bind.
CREATE FUNCTION jobs.cancel_audit(w uuid,op uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; at_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation
   WHERE id=op AND workspace_id=w AND organization_id=app.config('org')::uuid
     AND actor=app.config('actor') AND access_revision=app.config('stamp')
   FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_parents(w,j.organization_id,j.customer_id,j.actor);
 IF app.permits(w,true) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM app.sites(w) s JOIN auth.session u ON u."userId"=s.actor
     AND u.id=app.config('credential')::jsonb->>'sessionId' AND u."expiresAt">clock_timestamp()
   WHERE s.customer=j.customer_id AND s.org=j.organization_id
     AND s.actor=j.actor AND s.stamp=j.access_revision AND s.writable)
 THEN RAISE insufficient_privilege; END IF;
 IF j.cancel_requested_at IS NOT NULL THEN RETURN true; END IF;
 IF j.status NOT IN ('queued','running','acceptance_unknown') THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.status='queued' THEN
   -- The row lock excludes claim. Late pg-boss deliveries find a closed job.
   IF EXISTS(SELECT FROM jobs.intent WHERE operation_id=op) THEN RAISE insufficient_privilege; END IF;
   PERFORM billing.settle(j,0,NULL,at_ms);
   UPDATE jobs.operation SET status='cancelled',cancel_requested_at=at_ms WHERE id=op;
 ELSE
   -- The current lease holder or its fenced successor still owns settlement.
   UPDATE jobs.operation SET cancel_requested_at=at_ms WHERE id=op;
 END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION jobs.cancel_audit(uuid,uuid) TO cf_app;

CREATE OR REPLACE TRIGGER release_export AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.input->>'mode'='export' AND NEW.status IN ('completed','blocked','failed','unresolved','cancelled'))
 EXECUTE FUNCTION data.drop_export();

-- Dispatch, lease renewal, and publication all check this predicate. A
-- negative answer leaves the worker bound for reconciliation and settlement.
ALTER FUNCTION jobs.target_allowed(uuid) RENAME TO target_authorized;
CREATE FUNCTION jobs.target_allowed(op uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation WHERE id=op AND cancel_requested_at IS NULL)
   AND jobs.target_authorized(op)
$$;

-- A cancelled local read needs no receipt. Metered dispatches retain the same
-- proof and deadline requirements as other unpublished attempts.
CREATE OR REPLACE FUNCTION jobs.finish(op uuid,fence integer,outcome text,why text,at_ms bigint,receipt_id text,actual integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; pages integer; allowed boolean; capture integer:=0;
BEGIN
 allowed:=jobs.bind(op,fence);
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF outcome='completed' THEN
   capture:=actual;
   IF NOT allowed OR receipt_id IS NULL THEN RAISE insufficient_privilege; END IF;
   SELECT pages_checked INTO STRICT pages FROM data.audit
     WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
   IF pages>(j.input->>'pageLimit')::integer OR pages<1 THEN RAISE EXCEPTION 'Inconsistent page count'; END IF;
 ELSIF outcome IN ('blocked','failed','unresolved','cancelled') THEN
   IF outcome='cancelled' THEN
     IF j.cancel_requested_at IS NULL THEN RAISE insufficient_privilege; END IF;
     IF j.price=0 AND j.input->>'mode' IN ('sample','http','export') THEN
       UPDATE jobs.intent SET resolved_at=at_ms WHERE operation_id=op AND resolved_at IS NULL;
     END IF;
   END IF;
   IF EXISTS(SELECT FROM jobs.intent WHERE operation_id=op AND resolved_at IS NULL)
     AND receipt_id IS NULL AND (outcome<>'unresolved' OR NOT EXISTS(
       SELECT FROM jobs.intent WHERE operation_id=op AND created_at+86400000<=at_ms)) THEN
     RAISE EXCEPTION 'Cannot release a pending dispatch';
   END IF;
   PERFORM app.changed(j.workspace_id);
 ELSE RAISE EXCEPTION 'Invalid outcome';
 END IF;
 IF outcome='completed' AND NOT EXISTS(SELECT FROM jobs.intent WHERE operation_id=op AND resolved_at IS NULL) THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.intent SET receipt=receipt_id,cost=CASE WHEN receipt_id IS NOT NULL THEN actual END,
   resolved_at=at_ms,alerted=alerted OR outcome='unresolved' OR (receipt_id IS NOT NULL AND capture<>actual) WHERE operation_id=op;
 PERFORM billing.settle(j,capture,pages,at_ms);
 UPDATE jobs.operation SET status=outcome,reason=why,lease_until=NULL WHERE id=op AND generation=fence
    AND lease_until>extract(epoch FROM clock_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END $$;
