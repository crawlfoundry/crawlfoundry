-- Packaged applications count dispatched HTTP work against daily job quotas,
-- including failed attempts. Parallel slots and unused money are still released.
CREATE OR REPLACE FUNCTION billing.settle(j jobs.operation,capture integer,pages integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; sent boolean:=j.input->>'mode'='http' AND EXISTS(SELECT FROM jobs.intent i WHERE i.operation_id=j.id);
BEGIN
 IF capture<0 OR capture>j.price THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.operation_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND sent THEN 1 WHEN pages IS NULL THEN 0
      WHEN h.unit='cents' THEN capture WHEN h.unit='pages' THEN pages ELSE 1 END
    WHERE budget=h.budget AND "window"=h."window";
 END LOOP;
 UPDATE billing.hold SET settled=true WHERE operation_id=j.id;
 UPDATE billing.wallet SET balance=balance-capture,reserved=reserved-j.price WHERE organization_id=j.organization_id;
 IF pages IS NOT NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'capture',capture,at_ms);
 END IF;
 IF capture<j.price OR pages IS NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'release',j.price-capture,at_ms);
 END IF;
END $$;

-- Sweep inactive sites too. The worker cannot choose a tenant or a cutoff.
CREATE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid; now_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 FOR site IN SELECT w.id FROM app.workspace w WHERE
   EXISTS (SELECT FROM data.evidence e WHERE e.workspace_id=w.id AND e.audit_id IS NOT NULL AND e.expires_at<=now_ms)
   OR EXISTS (SELECT FROM data.audit_page p JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
      WHERE p.workspace_id=w.id AND data.expiry(r.checked_at)<=now_ms)
   ORDER BY w.id LIMIT 5 FOR UPDATE SKIP LOCKED LOOP
   PERFORM data.compact(site);
   UPDATE app.workspace SET revision=revision+1 WHERE id=site;
   PERFORM pg_notify('cf_changes','');
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.sweep() TO cf_worker;

CREATE FUNCTION jobs.can_compare(op uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
  SELECT session_user='cf_worker' AND jobs.publishable(op) AND EXISTS(
    SELECT FROM jobs.operation j JOIN data.work_package p ON p.workspace_id=j.workspace_id AND p.id=(j.input->>'packageId')::uuid
    JOIN data.evidence e ON e.workspace_id=p.workspace_id AND e.package_id=p.id AND e.baseline
    WHERE j.id=op AND p.decision='applied' AND e.snapshot IS NOT NULL
       AND e.expires_at>extract(epoch FROM statement_timestamp())*1000)
$$;
GRANT EXECUTE ON FUNCTION jobs.can_compare(uuid) TO cf_worker;

-- A read-only local check has no provider acceptance to query. After the lease
-- lapses the next worker closes the attempt without sending it again.
CREATE FUNCTION jobs.local_deadline() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.workspace_id=NEW.workspace_id
   AND j.price=0 AND j.input->>'mode'='http') THEN NEW.next_check_at:=NEW.created_at; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER local_deadline BEFORE INSERT ON jobs.intent FOR EACH ROW EXECUTE FUNCTION jobs.local_deadline();

CREATE FUNCTION jobs.interrupt_http(op uuid,fence integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM jobs.bind(op,fence);
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=op AND j.price=0 AND j.input->>'mode'='http'
     AND j.generation=fence AND j.status='acceptance_unknown')
   THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.intent SET resolved_at=at_ms WHERE operation_id=op AND resolved_at IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.finish(op,fence,'failed','interrupted',at_ms,NULL,0);
END $$;
GRANT EXECUTE ON FUNCTION jobs.interrupt_http(uuid,integer,bigint) TO cf_worker;
