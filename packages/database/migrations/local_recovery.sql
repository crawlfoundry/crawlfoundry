-- Returning a previous result must have the same scope as reading it. Keep
-- idempotency records private, including on reassignment before publication.
CREATE OR REPLACE FUNCTION jobs.lock_request(w uuid,idem uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.request; payer uuid:=app.config('org')::uuid; who text:='user:'||app.config('actor');
BEGIN
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO jobs.request(organization_id,actor,command,key,hash) VALUES(payer,who,'audit.start',idem,fingerprint)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT r FROM jobs.request WHERE organization_id=payer AND actor=who AND command='audit.start' AND key=idem FOR UPDATE;
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF r.hash IS DISTINCT FROM fingerprint OR (r.operation_id IS NOT NULL AND NOT EXISTS (
   SELECT FROM jobs.operation j WHERE j.id=r.operation_id AND j.workspace_id=w))
 THEN RETURN jsonb_build_object('conflict',true,'operationId',NULL,'rejected',false); END IF;
 IF r.operation_id IS NOT NULL AND NOT EXISTS (
   SELECT FROM jobs.operation j JOIN app.sites(w) s ON s.site=j.workspace_id AND s.org=j.organization_id
   WHERE j.id=r.operation_id AND (j.customer_id=s.customer OR app.admin_session()))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM set_config('cf.request',idem::text,true);
 RETURN jsonb_build_object('conflict',false,'operationId',r.operation_id,'rejected',r.rejected);
END $$;

-- Local reads cannot incur a purchase. Recover them as soon as the lease
-- expires. Keep the provider reconciliation schedule for metered effects.
CREATE OR REPLACE FUNCTION jobs.local_deadline() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.workspace_id=NEW.workspace_id
   AND j.price=0 AND j.input->>'mode' IN ('sample','http')) THEN NEW.next_check_at:=NEW.created_at; END IF;
 RETURN NEW;
END $$;
UPDATE jobs.intent i SET next_check_at=i.created_at FROM jobs.operation j
 WHERE i.operation_id=j.id AND i.workspace_id=j.workspace_id AND i.resolved_at IS NULL
 AND j.price=0 AND j.input->>'mode'='sample';

ALTER FUNCTION jobs.interrupt_http(uuid,integer,bigint) RENAME TO interrupt_local;
CREATE OR REPLACE FUNCTION jobs.interrupt_local(op uuid,fence integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM jobs.bind(op,fence);
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=op AND j.price=0 AND j.input->>'mode' IN ('sample','http')
     AND j.generation=fence AND j.status IN ('running','acceptance_unknown'))
   THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.intent SET resolved_at=at_ms WHERE operation_id=op AND resolved_at IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.finish(op,fence,'failed','interrupted',at_ms,NULL,0);
END $$;
