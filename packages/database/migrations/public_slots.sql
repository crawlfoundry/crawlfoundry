-- Reserve the same units for both paths. This helper has no runtime grant.
-- Only the interactive entry point can reserve money. A scheduled audit
-- requires the original zero price under the same wallet lock.
CREATE FUNCTION billing.reserve_audit_units(j jobs.operation) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; time_key text; amount integer;
BEGIN
 FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) LOOP
   time_key:=CASE b.period WHEN 'daily' THEN (j.created_at/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price WHEN 'pages' THEN (j.input->>'pageLimit')::integer ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=time_key
     AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     VALUES(j.workspace_id,j.id,b.id,time_key,amount);
 END LOOP;
 INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
   VALUES(j.workspace_id,j.id,'reserve',j.price,j.created_at);
END $$;
CREATE OR REPLACE FUNCTION billing.reserve(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF app.permits(j.workspace_id,true) IS NOT TRUE OR j.actor IS DISTINCT FROM app.config('actor') OR j.status<>'queued'
   OR j.organization_id::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.wallet SET reserved=reserved+j.price
   WHERE organization_id=j.organization_id AND price=j.price AND price_version=j.price_version
     AND balance-reserved>=j.price;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 PERFORM billing.reserve_audit_units(j);
END $$;

CREATE FUNCTION jobs.slot_budget(g app.public_https_approval,pages int,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; c billing.counter; bucket text; amount integer;
BEGIN
 IF NOT jobs.public_capacity(g.origin) OR NOT EXISTS(
   SELECT FROM billing.wallet WHERE organization_id=g.organization_id AND price=0 AND price_version=1 AND balance>=reserved)
 THEN RETURN false; END IF;
 FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(g.workspace_id,g.organization_id,g.customer_id,g.actor) k ON k.id=x.id
   ORDER BY x.id FOR UPDATE OF x LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN 0 WHEN 'pages' THEN pages ELSE 1 END;
   INSERT INTO billing.counter(budget,"window") VALUES(b.id,bucket) ON CONFLICT DO NOTHING;
   SELECT * INTO STRICT c FROM billing.counter WHERE budget=b.id AND "window"=bucket FOR UPDATE;
   IF b.maximum-c.reserved-c.consumed<amount THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;

CREATE FUNCTION jobs.slot_valid(g app.public_https_approval,s jobs.public_https_slot) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.ready() AND g.cadence IS NOT NULL AND g.id=s.approval_id AND s.lease IS NOT NULL
   AND s.planned_at BETWEEN extract(epoch FROM clock_timestamp())*1000-300000 AND extract(epoch FROM clock_timestamp())*1000
   AND s.started_at BETWEEN extract(epoch FROM clock_timestamp())*1000-60000 AND extract(epoch FROM clock_timestamp())*1000
   AND app.public_https_ready(g) AND EXISTS(SELECT FROM app.authority(g.actor,g.workspace_id) a WHERE a.writable)
$$;

-- An admission cannot supply an arbitrary target or previous proof. Run after
-- the interactive pin triggers and before the existing target guard.
CREATE FUNCTION jobs.pin_scheduled_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid:=app.config('scheduled_lease')::uuid;
BEGIN
 IF token IS NULL THEN RETURN NEW; END IF;
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NEW.price<>0 OR NEW.price_version<>1
   OR NEW.status<>'queued' OR NEW.public_https_approval_id IS NOT NULL OR NEW.https_approval_id IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 SELECT g.id,s.started_at INTO NEW.public_https_approval_id,NEW.owner_verified_at
 FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
 JOIN app.public_https_approval g ON g.id=p.approval_id
 JOIN LATERAL app.authority(g.actor,g.workspace_id) a ON a.stamp=NEW.access_revision AND a.writable
 WHERE s.id=NEW.id AND s.lease=token AND s.state='verified' AND jobs.slot_valid(g,s)
   AND NEW.workspace_id=g.workspace_id AND NEW.organization_id=g.organization_id AND NEW.actor=g.actor
   AND NEW.customer_id=g.customer_id AND NEW.input=jsonb_build_object('pageLimit',p.page_limit,'mode','http');
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pin_scheduled_https BEFORE INSERT ON jobs.operation FOR EACH ROW EXECUTE FUNCTION jobs.pin_scheduled_https();

CREATE FUNCTION jobs.record_public_slot(g app.public_https_approval,s jobs.public_https_slot,pages int,at_ms bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 PERFORM set_config('cf.scheduled_lease',s.lease::text,true);
 INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
   result_id,price,price_version,access_revision)
 SELECT s.id,g.organization_id,g.workspace_id,g.customer_id,g.actor,jsonb_build_object('mode','http','pageLimit',pages),
   at_ms,'queued',gen_random_uuid(),0,1,a.stamp FROM app.authority(g.actor,g.workspace_id) a WHERE a.writable
 RETURNING * INTO STRICT j;
 PERFORM set_config('cf.scheduled_lease','',true);
 INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
 VALUES(g.organization_id,'user:'||g.actor,'audit.start',s.id,
   encode(sha256(convert_to(jsonb_build_array(g.id,s.id,s.planned_at,j.input)::text,'UTF8')),'hex'),j.id);
 PERFORM billing.reserve_audit_units(j);
 RETURN j.id;
END $$;

-- Shutdown, revocation and loss of authority never enable an older approval.
-- A lost or interrupted proof is terminal for this UTC minute.
CREATE FUNCTION jobs.close_public_slot(g app.public_https_approval,s jobs.public_https_slot,outcome text,issue text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE jobs.public_https_slot SET state=outcome,reason=issue,lease=NULL,finished_at=at_ms,
   operation_id=CASE WHEN outcome='queued' THEN s.id END
 WHERE id=s.id AND approval_id=g.id AND finished_at IS NULL;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 IF issue IN ('proof','authority') THEN
   UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL WHERE id=g.id AND revoked_at IS NULL;
   IF FOUND THEN
     INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'public_https_revoked',g.actor,g.id);
   END IF;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=g.workspace_id AND organization_id=g.organization_id;
 PERFORM pg_notify('cf_changes','');
END $$;

-- Select one finite slot in chronological order. No external operation or
-- HTTP request is performed while a transaction is open.
CREATE FUNCTION jobs.next_public_slot() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); selected uuid;
 g app.public_https_approval; s jobs.public_https_slot; pages int; result jsonb; locked boolean:=false;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready()
 THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.public.schedule')) THEN RETURN NULL; END IF;
 SELECT x.id INTO selected
 FROM jobs.public_https_slot x
 WHERE x.finished_at IS NULL AND x.planned_at<=at_ms
   AND (x.state IN ('scheduled','verified') OR x.started_at<=at_ms-60000)
 ORDER BY x.planned_at,x.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT a.* INTO STRICT g FROM app.public_https_approval a JOIN jobs.public_https_slot x ON x.approval_id=a.id WHERE x.id=selected;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||g.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(g.organization_id::text));
 IF app.public_authority_matches(g) THEN
   PERFORM billing.lock_parents(g.workspace_id,g.organization_id,g.customer_id,g.actor);
   locked:=true;
 END IF;
 SELECT * INTO g FROM app.public_https_approval WHERE id=g.id FOR UPDATE;
 SELECT * INTO s FROM jobs.public_https_slot WHERE id=selected AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT page_limit INTO STRICT pages FROM app.public_https_schedule WHERE approval_id=g.id;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF s.planned_at>at_ms THEN RETURN NULL;
 ELSIF s.planned_at<at_ms-300000 THEN PERFORM jobs.close_public_slot(g,s,'missed',NULL);
 ELSIF g.revoked_at IS NOT NULL THEN PERFORM jobs.close_public_slot(g,s,'stopped',NULL);
 ELSIF g.expires_at<=at_ms THEN PERFORM jobs.close_public_slot(g,s,'blocked','expired');
 ELSIF NOT locked OR app.public_authority_matches(g) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM app.authority(g.actor,g.workspace_id) a WHERE a.writable)
 THEN PERFORM jobs.close_public_slot(g,s,'blocked','authority');
 ELSIF s.started_at<=at_ms-60000 THEN PERFORM jobs.close_public_slot(g,s,'failed','timeout');
 ELSIF app.public_https_ready(g) IS NOT TRUE THEN PERFORM jobs.close_public_slot(g,s,'blocked','offline');
 ELSIF NOT jobs.slot_budget(g,pages,at_ms) THEN PERFORM jobs.close_public_slot(g,s,'blocked','capacity');
 ELSIF s.state='verified' THEN
   result:=jsonb_build_object('operationId',jobs.record_public_slot(g,s,pages,at_ms));
   PERFORM jobs.close_public_slot(g,s,'queued',NULL);
 ELSIF s.state='scheduled' THEN
   UPDATE jobs.public_https_slot SET started_at=at_ms,lease=gen_random_uuid(),state='checking'
   WHERE id=selected RETURNING * INTO s;
   IF g.file_digest IS NULL THEN
     SELECT jsonb_build_object('ticket',jsonb_build_object(
       'identity',jsonb_build_object('actor',g.actor,'site',g.workspace_id,'org',g.organization_id,
         'customer',g.customer_id,'domain',w.domain),
       'id',m.id,'feature',m.feature,'provider',m.provider,'target',m.target,'sealed',m.sealed,
       'google',jsonb_build_object('id',a.id,'sealed',a.sealed),'lease',s.lease,'version',g.id))
     INTO STRICT result FROM data.measurement_source m JOIN app.workspace w ON w.id=m.workspace_id
     JOIN data.google_binding b ON b.source=m.id JOIN app.google_account a ON a.id=b.account
     WHERE m.id=g.source_id AND m.provider='gsc' AND m.workspace_id=g.workspace_id AND m.organization_id=g.organization_id
       AND a.user_id=g.actor AND a.organization_id=g.organization_id AND a.provider=m.provider AND a.epoch=g.epoch;
   END IF;
   UPDATE app.workspace SET revision=revision+1 WHERE id=g.workspace_id AND organization_id=g.organization_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN result;
END $$;
GRANT EXECUTE ON FUNCTION jobs.next_public_slot() TO cf_app;

-- A worker may only verify the fixed file. Only the server can check GSC.
-- Neither of them can change the origin, the owner's identity or the schedule.
CREATE FUNCTION jobs.claim_slot_file(profile jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE jobs.public_https_slot s SET state='verifying' FROM app.public_https_approval g
 WHERE session_user='cf_worker' AND g.id=(profile->>'approvalId')::uuid AND g.file_digest IS NOT NULL
   AND s.approval_id=g.id AND s.state='checking' AND profile=app.public_profile(g) AND jobs.slot_valid(g,s)
 RETURNING jsonb_build_object('lease',s.lease,'digest',g.file_digest)
$$;
CREATE FUNCTION jobs.permits_slot_proof(approval uuid,token uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_approval g ON g.id=s.approval_id
 WHERE s.approval_id=approval AND s.lease=token AND jobs.slot_valid(g,s)
   AND ((g.file_digest IS NOT NULL AND session_user='cf_worker' AND s.state='verifying')
     OR (g.source_id IS NOT NULL AND session_user='cf_app' AND app.config('credential') IS NULL AND s.state='checking')))
$$;
CREATE FUNCTION jobs.finish_slot_proof(approval uuid,token uuid,outcome text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.public_https_approval; s jobs.public_https_slot;
BEGIN
 IF outcome IS NULL OR outcome NOT IN ('verified','denied','unavailable') THEN RAISE insufficient_privilege; END IF;
 IF NOT jobs.permits_slot_proof(approval,token) THEN RETURN; END IF;
 PERFORM FROM app.workspace w JOIN app.public_https_approval a ON a.workspace_id=w.id WHERE a.id=approval FOR UPDATE OF w;
 SELECT * INTO g FROM app.public_https_approval WHERE id=approval FOR UPDATE;
 SELECT * INTO s FROM jobs.public_https_slot WHERE approval_id=approval AND lease=token FOR UPDATE;
 IF NOT FOUND OR NOT jobs.permits_slot_proof(approval,token) THEN RETURN; END IF;
 IF outcome='verified' THEN
   UPDATE jobs.public_https_slot SET state='verified' WHERE id=s.id;
 ELSIF outcome='denied' THEN PERFORM jobs.close_public_slot(g,s,'blocked','proof');
 ELSE PERFORM jobs.close_public_slot(g,s,'failed','unavailable'); END IF;
END $$;
GRANT EXECUTE ON FUNCTION jobs.claim_slot_file(jsonb) TO cf_worker;
GRANT EXECUTE ON FUNCTION jobs.permits_slot_proof(uuid,uuid),jobs.finish_slot_proof(uuid,uuid,text) TO cf_worker,cf_app;

