-- The queue message carries no actor or tenant. Take an operation before setting a worker scope.
CREATE FUNCTION jobs.claim(op uuid,at_ms bigint) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 j jobs.operation;
 t jobs.intent;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op FOR UPDATE;
 IF NOT FOUND OR j.status NOT IN ('queued','running','acceptance_unknown') THEN RETURN NULL; END IF;
 IF j.lease_until>now_ms THEN RETURN NULL; END IF;
 SELECT * INTO t FROM jobs.intent WHERE operation_id=op;
 IF FOUND AND t.next_check_at>at_ms AND t.created_at+86400000>at_ms THEN RETURN NULL; END IF;
 UPDATE jobs.operation SET generation=generation+1,lease_until=now_ms+8000,started_at=coalesce(started_at,at_ms),
    status=CASE WHEN t.operation_id IS NULL THEN 'running' ELSE 'acceptance_unknown' END
 WHERE id=op RETURNING generation INTO j.generation;
 IF j.status='queued' OR (j.status='running' AND t.operation_id IS NOT NULL) THEN
   UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=j.organization_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN j.generation;
END $$;

CREATE FUNCTION jobs.bind(op uuid,fence integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op AND generation=fence FOR UPDATE;
 IF NOT FOUND OR j.status NOT IN ('running','acceptance_unknown') OR
    j.lease_until IS NULL OR j.lease_until<=extract(epoch FROM clock_timestamp())*1000 THEN
    RAISE insufficient_privilege;
 END IF;
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 PERFORM set_config('cf.action','process',true),set_config('cf.job',op::text,true),
    set_config('cf.generation',fence::text,true),set_config('cf.actor',j.actor,true),
    set_config('cf.site',j.workspace_id::text,true),set_config('cf.org',j.organization_id::text,true);
 IF app.permits(j.workspace_id,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN EXISTS (SELECT FROM app.authority(j.actor,j.workspace_id) a JOIN billing.wallet b ON b.organization_id=a.org
   WHERE a.org=j.organization_id AND a.customer=j.customer_id AND a.writable AND a.stamp=j.access_revision
     AND b.price_version=j.price_version AND b.price=j.price);
END $$;

CREATE FUNCTION jobs.dispatch(op uuid,fence integer,at_ms bigint,effect uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.bind(op,fence) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO jobs.intent(workspace_id,operation_id,effect_id,created_at,next_check_at)
   VALUES(app.config('site')::uuid,op,effect,at_ms,at_ms+60000);
END $$;

CREATE FUNCTION jobs.defer(op uuid,fence integer,at_ms bigint,due_ms bigint,alert boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM jobs.bind(op,fence);
 UPDATE jobs.intent SET checks=checks+1,next_check_at=least(created_at+86400000,due_ms),
  alerted=alerted OR alert WHERE operation_id=op AND resolved_at IS NULL AND at_ms<created_at+86400000;
 IF NOT FOUND THEN RAISE EXCEPTION 'No pending dispatch'; END IF;
 IF EXISTS(SELECT FROM jobs.operation WHERE id=op AND status<>'acceptance_unknown') OR alert THEN
  PERFORM app.changed(app.config('site')::uuid);
 END IF;
 UPDATE jobs.operation SET status='acceptance_unknown',reason='reconcile',lease_until=NULL WHERE id=op;
END $$;

CREATE FUNCTION jobs.finish(op uuid,fence integer,outcome text,why text,at_ms bigint,receipt_id text,actual integer)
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
 ELSIF outcome IN ('blocked','failed','unresolved') THEN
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

CREATE FUNCTION jobs.due(at_ms bigint,skipped jsonb) RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.id FROM jobs.operation j LEFT JOIN jobs.intent t ON t.operation_id=j.id
 WHERE app.ready() AND NOT (skipped ? j.id::text) AND j.status IN ('running','acceptance_unknown')
   AND coalesce(j.lease_until,0)<=extract(epoch FROM statement_timestamp())*1000
   AND (t.operation_id IS NULL OR t.next_check_at<=at_ms OR t.created_at+86400000<=at_ms)
 ORDER BY t.next_check_at NULLS LAST,j.created_at LIMIT 50
$$;
CREATE FUNCTION jobs.late_receipt(effect uuid,proof text,actual integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT app.ready() OR actual<0 THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.intent t SET receipt=proof,cost=actual,alerted=true FROM jobs.operation j
   WHERE j.id=t.operation_id AND t.effect_id=effect AND j.status='unresolved' AND t.receipt IS NULL;
 RETURN FOUND;
END $$;
GRANT EXECUTE ON FUNCTION jobs.claim(uuid,bigint),jobs.bind(uuid,integer),
  jobs.dispatch(uuid,integer,bigint,uuid),jobs.defer(uuid,integer,bigint,bigint,boolean),
  jobs.finish(uuid,integer,text,text,bigint,text,integer),jobs.due(bigint,jsonb),jobs.late_receipt(uuid,text,integer) TO cf_worker;
