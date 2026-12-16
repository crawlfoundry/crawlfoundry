-- One owner-confirmed series per operator grant. A scheduled grant cannot
-- acquire a manual request lease, even if a stale client asks it to.
ALTER TABLE app.public_https_schedule FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs.public_https_slot FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.public_https_schedule TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON jobs.public_https_slot TO cf_migrate USING (true) WITH CHECK(true);
CREATE FUNCTION app.only_single_https() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.cadence IS NOT NULL AND NEW.lease IS NOT NULL THEN RETURN NULL; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER allow_manual_https BEFORE UPDATE OF lease ON app.public_https_approval
 FOR EACH ROW EXECUTE FUNCTION app.only_single_https();

CREATE FUNCTION app.public_profile(g app.public_https_approval) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('kind','public','organizationId',g.organization_id,
   'workspaceId',g.workspace_id,'approvalId',g.id,'origin',g.origin,'expiresAt',g.expires_at,'cadence',g.cadence))
$$;
CREATE OR REPLACE FUNCTION app.mark_public_https(profile jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); g app.public_https_approval; matches boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR g IN SELECT * FROM app.public_https_approval
   WHERE seen IS NOT NULL OR id=(profile->>'approvalId')::uuid ORDER BY workspace_id FOR NO KEY UPDATE
 LOOP
   matches:=profile IS NOT NULL AND g.epoch::text=app.config('epoch')
     AND g.revoked_at IS NULL AND at_ms>=g.approved_at AND at_ms<g.expires_at AND profile=app.public_profile(g);
   UPDATE app.public_https_approval SET seen=CASE WHEN matches THEN at_ms END WHERE id=g.id;
   IF (matches AND (g.seen IS NULL OR g.seen<=at_ms-45000)) OR (NOT matches AND g.seen IS NOT NULL) THEN
     UPDATE app.workspace SET revision=revision+1 WHERE id=g.workspace_id AND organization_id=g.organization_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
 END LOOP;
END $$;

CREATE FUNCTION jobs.stop_public_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.public_https_slot SET state='stopped',lease=NULL,finished_at=NEW.revoked_at
 WHERE approval_id=NEW.id AND finished_at IS NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER end_public_schedule AFTER UPDATE OF revoked_at ON app.public_https_approval
 FOR EACH ROW WHEN (NEW.cadence IS NOT NULL AND NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL)
 EXECUTE FUNCTION jobs.stop_public_schedule();

-- Never store a cookie, a session identifier or credentials in a series.
-- All slots are explicit UTC minutes, with a five-minute start window.
CREATE FUNCTION app.schedule_public_https(w uuid,plan jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.public_https_approval; at_ms bigint; step_ms bigint;
 first_ms bigint:=(plan->>'firstAt')::bigint; total int:=(plan->>'runs')::int;
 pages int:=(plan->>'pageLimit')::int; idem uuid:=(plan->>'requestId')::uuid;
BEGIN
 PERFORM app.lock_management(w,true);
 SELECT * INTO g FROM app.public_https_approval
 WHERE id=(plan->>'approvalId')::uuid AND workspace_id=w AND organization_id=app.config('org')::uuid
   AND actor=app.config('actor') AND version=(plan->>'version')::int AND origin=plan->>'origin'
   AND cadence=plan->>'cadence' AND app.preferences(w) @> '{"owner":true,"operator":true}'
 FOR UPDATE;
 IF NOT FOUND OR app.public_https_ready(g) IS NOT TRUE OR plan->'confirmed' IS DISTINCT FROM 'true'::jsonb
    OR plan->>'zone' IS DISTINCT FROM 'UTC' OR idem IS NULL OR first_ms IS NULL OR first_ms%60000<>0
    OR (total BETWEEN 2 AND 7 AND pages BETWEEN 1 AND 25) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM billing.wallet WHERE organization_id=g.organization_id AND price=0 AND price_version=1)
 THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM app.public_https_schedule WHERE approval_id=g.id) THEN
   RETURN EXISTS(SELECT FROM app.public_https_schedule WHERE approval_id=g.id AND request_id=idem
     AND first_at=first_ms AND runs=total AND page_limit=pages);
 END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 step_ms:=CASE g.cadence WHEN 'hourly' THEN 3600000 WHEN 'daily' THEN 86400000 WHEN 'weekly' THEN 604800000 END;
 IF step_ms IS NULL OR first_ms<=at_ms OR first_ms>g.expires_at-300000-(total-1)*step_ms THEN RETURN false; END IF;
 INSERT INTO app.public_https_schedule(approval_id,request_id,created_at,first_at,page_limit,runs,zone)
 VALUES(g.id,idem,at_ms,first_ms,pages,total,'UTC') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO jobs.public_https_slot(approval_id,planned_at,state)
 SELECT g.id,first_ms+n*step_ms,'scheduled' FROM generate_series(0,total-1) n;
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION app.schedule_public_https(uuid,jsonb) TO cf_app;

-- Keep the existing status shape for single starts. The private checks, lease
-- and owner credentials never appear in the read model.
CREATE FUNCTION jobs.public_schedule_status(approval uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('firstAt',p.first_at,'runs',p.runs,'zone',p.zone,'pageLimit',p.page_limit,
    'slots',jsonb_agg(jsonb_build_object('plannedAt',s.planned_at,'reason',s.reason,
      'state',CASE WHEN s.state IN ('verifying','verified') THEN 'checking'
        WHEN j.status='acceptance_unknown' THEN 'running' WHEN j.status='unresolved' THEN 'failed'
        ELSE coalesce(j.status,s.state) END) ORDER BY s.planned_at))
 FROM app.public_https_schedule p JOIN jobs.public_https_slot s ON s.approval_id=p.approval_id
 LEFT JOIN jobs.operation j ON j.id=s.operation_id AND j.public_https_approval_id=p.approval_id
 WHERE p.approval_id=approval GROUP BY p.approval_id
$$;
CREATE OR REPLACE FUNCTION app.public_https_status(w uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'approval',(
   SELECT jsonb_build_object('approvalId',g.id,'version',g.version,'origin',g.origin,
     'method',CASE WHEN g.file_digest IS NULL THEN 'google' ELSE 'file' END,
     'property',CASE WHEN app.public_authority_matches(g) THEN s.target END,
     'expiresAt',g.expires_at,'state',CASE
       WHEN g.revoked_at IS NOT NULL THEN 'revoked'
       WHEN g.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN 'expired'
       WHEN NOT app.public_authority_matches(g) THEN 'blocked'
       WHEN app.public_https_ready(g) THEN 'ready' ELSE 'offline' END)
     || CASE WHEN g.cadence IS NULL THEN '{}'::jsonb ELSE
       jsonb_strip_nulls(jsonb_build_object('cadence',g.cadence)) ||
       coalesce((SELECT jsonb_build_object('schedule',v) FROM jobs.public_schedule_status(g.id) v WHERE v IS NOT NULL),'{}'::jsonb) END
   FROM app.public_https_approval g LEFT JOIN data.measurement_source s ON s.id=g.source_id
   WHERE g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
     AND app.preferences(w) @> '{"owner":true,"operator":true}'
   ORDER BY g.version DESC LIMIT 1))
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;

