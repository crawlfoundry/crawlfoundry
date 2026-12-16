-- This is an isolated lab grant, never authority to contact a public address.
ALTER TABLE app.https_approval FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.https_approval TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.protect_https_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (to_jsonb(OLD)-'seen'-'revoked_at')<>(to_jsonb(NEW)-'seen'-'revoked_at')
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'A new HTTPS approval is required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_approval BEFORE UPDATE ON app.https_approval
 FOR EACH ROW EXECUTE FUNCTION app.protect_https_approval();

-- A pulse for one browser profile does not make any other workspace ready.
CREATE FUNCTION app.mark_https(profile jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); g app.https_approval; matches boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR g IN SELECT * FROM app.https_approval
   WHERE seen IS NOT NULL OR id=(profile->>'approvalId')::uuid ORDER BY workspace_id FOR NO KEY UPDATE
 LOOP
   matches:=profile IS NOT NULL AND g.epoch::text=app.config('epoch')
     AND g.revoked_at IS NULL AND at_ms>=g.approved_at AND at_ms<g.expires_at
     AND profile=jsonb_build_object('organizationId',g.organization_id,'workspaceId',g.workspace_id,
         'approvalId',g.id,'origin',g.origin,'slot',g.slot,'expiresAt',g.expires_at);
   UPDATE app.https_approval SET seen=CASE WHEN matches THEN at_ms END WHERE id=g.id;
   IF (matches AND (g.seen IS NULL OR g.seen<=at_ms-45000)) OR (NOT matches AND g.seen IS NOT NULL) THEN
     UPDATE app.workspace SET revision=revision+1 WHERE id=g.workspace_id AND organization_id=g.organization_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.mark_https(jsonb) TO cf_worker;

-- The operator, owner membership and current incarnation must still be the ones that approved.
CREATE FUNCTION app.active_https(site uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.https_approval g
 JOIN app.workspace w ON w.id=g.workspace_id AND w.organization_id=g.organization_id
 JOIN app.installation i ON i.epoch=g.epoch AND i.operator_id=g.actor AND i.enabled AND NOT i.paused
 JOIN app.service_check c ON c.name='browser' AND c.ready AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000
 JOIN app.membership m ON m.organization_id=g.organization_id AND m.user_id=g.actor
   AND m.incarnation=g.membership AND m.revision=g.member_revision AND m.active AND m.role='owner' AND m.scope='all'
 WHERE w.id=site AND g.origin=w.origin AND g.origin='https://'||w.domain AND NOT w.offline
   AND app.ready() AND g.revoked_at IS NULL AND g.seen IS NOT NULL
   AND g.seen BETWEEN extract(epoch FROM clock_timestamp())*1000-45000 AND extract(epoch FROM clock_timestamp())*1000
   AND g.approved_at<=extract(epoch FROM clock_timestamp())*1000 AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
   AND g.version=(SELECT max(a.version) FROM app.https_approval a WHERE a.workspace_id=site)
$$;

CREATE OR REPLACE FUNCTION app.http_ready(w uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.permits(w,false) AND EXISTS(
   SELECT FROM app.workspace s WHERE s.id=w AND
   CASE WHEN s.origin='https://'||s.domain THEN app.active_https(s.id) IS NOT NULL
        ELSE s.origin='http://'||s.domain AND EXISTS(SELECT FROM app.service_check c
           WHERE c.name='http' AND c.ready AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000) END)
$$;

-- The insert trigger assigns the approval itself. No client-supplied ID is trusted.
CREATE FUNCTION jobs.pin_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.https_approval_id IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id AND w.origin LIKE 'https://%') THEN
   NEW.https_approval_id:=app.active_https(NEW.workspace_id);
   IF NEW.https_approval_id IS NULL OR NEW.price<>0 OR NEW.input->>'mode' IS DISTINCT FROM 'http'
      OR ((NEW.input->>'pageLimit')::integer BETWEEN 1 AND 25) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pin_https BEFORE INSERT ON jobs.operation FOR EACH ROW EXECUTE FUNCTION jobs.pin_https();

CREATE FUNCTION jobs.target_allowed(op uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j
   JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id
   WHERE j.id=op AND CASE WHEN j.https_approval_id IS NOT NULL THEN
     j.input->>'mode'='http' AND j.price=0 AND (j.input->>'pageLimit')::integer BETWEEN 1 AND 25
     AND j.https_approval_id=app.active_https(w.id)
   ELSE w.origin IS NULL OR w.origin='http://'||w.domain END)
$$;

-- Dispatch, lease extension, and settlement already call jobs.bind while holding the job
-- and workspace locks. Preserve that order and the ability to settle a blocked operation.
ALTER FUNCTION jobs.bind(uuid,integer) RENAME TO bind_authority;
REVOKE EXECUTE ON FUNCTION jobs.bind_authority(uuid,integer) FROM cf_worker;
CREATE FUNCTION jobs.bind(op uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.bind_authority(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 RETURN jobs.target_allowed(op);
END $$;
GRANT EXECUTE ON FUNCTION jobs.bind(uuid,integer) TO cf_worker;

CREATE OR REPLACE FUNCTION jobs.publishable(op uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j CROSS JOIN LATERAL app.authority(j.actor,j.workspace_id) a
   WHERE j.id=op AND j.access_revision=a.stamp AND a.org=j.organization_id AND a.writable
     AND j.id::text=app.config('job') AND app.permits(j.workspace_id,true) AND jobs.target_allowed(op))
$$;

-- A transaction may wait after inserting the report. An expired approval
-- must also fail the same transaction's final publication check.
CREATE FUNCTION jobs.check_https_completion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT jobs.target_allowed(NEW.id) THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER current_https_approval AFTER UPDATE ON jobs.operation
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.status='completed' AND NEW.https_approval_id IS NOT NULL)
 EXECUTE FUNCTION jobs.check_https_completion();
