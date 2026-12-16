-- The operator can inspect or revoke an exact approval from their signed-in session.
-- Neither the browser profile nor a credential is returned to the web client.
CREATE FUNCTION app.public_https_status(w uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'approval',(
   SELECT jsonb_build_object('approvalId',g.id,'version',g.version,'origin',g.origin,
     'property',CASE WHEN g.authority=app.public_https_authority(g.actor,g.source_id,g.id) THEN s.target END,
     'expiresAt',g.expires_at,'state',CASE
       WHEN g.revoked_at IS NOT NULL THEN 'revoked'
       WHEN g.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN 'expired'
       WHEN g.epoch::text IS DISTINCT FROM app.config('epoch')
         OR g.authority IS DISTINCT FROM app.public_https_authority(g.actor,g.source_id,g.id) THEN 'blocked'
       WHEN app.public_https_ready(g) THEN 'ready' ELSE 'offline' END)
   FROM app.public_https_approval g LEFT JOIN data.measurement_source s ON s.id=g.source_id
   WHERE g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
     AND app.preferences(w) @> '{"owner":true,"operator":true}'
   ORDER BY g.version DESC LIMIT 1))
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;
GRANT EXECUTE ON FUNCTION app.public_https_status(uuid) TO cf_app;

CREATE FUNCTION app.revoke_public_https(w uuid,approval uuid,ver int,site_origin text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_management(w,true);
 UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
 WHERE id=approval AND workspace_id=w AND organization_id=app.config('org')::uuid AND actor=app.config('actor')
   AND version=ver AND origin=site_origin AND revoked_at IS NULL
   AND app.preferences(w) @> '{"owner":true,"operator":true}';
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'public_https_revoked',app.config('actor'),approval);
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION app.revoke_public_https(uuid,uuid,int,text) TO cf_app;

-- Accounting releases unsuccessful jobs. Count all accepted public attempts,
-- even failures, before using another owner check. Match the exact hostname
-- across organizations and previous approvals, including after a renewal.
CREATE FUNCTION jobs.public_capacity(site_origin text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.public_https_approval g
   JOIN jobs.operation j ON j.workspace_id=g.workspace_id AND j.public_https_approval_id=g.id
   WHERE g.origin=site_origin AND j.status IN ('queued','running','acceptance_unknown'))
 AND NOT EXISTS(SELECT FROM app.public_https_approval g
   JOIN jobs.operation j ON j.workspace_id=g.workspace_id AND j.public_https_approval_id=g.id
   WHERE g.origin=site_origin AND j.owner_verified_at>=floor(extract(epoch FROM clock_timestamp())/86400)*86400000
   OFFSET 99)
$$;

-- An opaque single-use challenge lets the server fetch the owner check without
-- keeping a database transaction open. No challenge travels over the public API.
CREATE FUNCTION app.claim_public_https(w uuid,approval uuid,ver int,site_origin text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE receipt jsonb;
BEGIN
 PERFORM app.lock_management(w,true);
 UPDATE app.public_https_approval g SET lease=gen_random_uuid(),
   lease_until=floor(extract(epoch FROM clock_timestamp())*1000)+60000,request=idem
 WHERE g.id=approval AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
   AND g.version=ver AND g.origin=site_origin AND app.public_https_ready(g)
   AND (g.lease_until IS NULL OR g.lease_until<=extract(epoch FROM clock_timestamp())*1000)
 RETURNING jsonb_build_object('lease',lease,'sourceId',source_id) INTO receipt;
 IF receipt IS NOT NULL AND NOT jobs.public_capacity(site_origin) THEN
   UPDATE app.public_https_approval SET lease=NULL,lease_until=NULL,request=NULL WHERE id=approval;
   RETURN '"limit"'::jsonb;
 END IF;
 RETURN receipt;
END $$;
GRANT EXECUTE ON FUNCTION app.claim_public_https(uuid,uuid,int,text,uuid) TO cf_app;

CREATE FUNCTION app.pending_public_https(w uuid,challenge uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.permits(w,true) AND EXISTS(SELECT FROM app.public_https_approval g
    WHERE g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
      AND g.lease=challenge AND g.lease_until>extract(epoch FROM clock_timestamp())*1000 AND app.public_https_ready(g))
$$;
GRANT EXECUTE ON FUNCTION app.pending_public_https(uuid,uuid) TO cf_app;

CREATE FUNCTION app.release_public_https(w uuid,challenge uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,true);
 UPDATE app.public_https_approval SET lease=NULL,lease_until=NULL,request=NULL
 WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND actor=app.config('actor') AND lease=challenge;
END $$;
GRANT EXECUTE ON FUNCTION app.release_public_https(uuid,uuid) TO cf_app;

CREATE FUNCTION jobs.pin_public_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE challenge uuid:=app.config('public_lease')::uuid;
BEGIN
 IF NEW.public_https_approval_id IS NOT NULL OR NEW.owner_verified_at IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 IF challenge IS NULL THEN RETURN NEW; END IF;
 IF NEW.price<>0 OR NEW.input->>'mode' IS DISTINCT FROM 'http'
   OR ((NEW.input->>'pageLimit')::integer BETWEEN 1 AND 25) IS NOT TRUE
   OR app.pending_public_https(NEW.workspace_id,challenge) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.public_https_approval g SET lease=NULL,lease_until=NULL,request=NULL
 WHERE g.workspace_id=NEW.workspace_id AND g.organization_id=NEW.organization_id AND g.customer_id=NEW.customer_id
   AND g.actor=NEW.actor AND g.request::text=app.config('request') AND g.lease=challenge
   AND g.lease_until>extract(epoch FROM clock_timestamp())*1000 AND app.public_https_ready(g)
   AND jobs.public_capacity(g.origin)
 RETURNING id INTO NEW.public_https_approval_id;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 NEW.owner_verified_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 RETURN NEW;
END $$;
CREATE TRIGGER pin_public_https BEFORE INSERT ON jobs.operation FOR EACH ROW EXECUTE FUNCTION jobs.pin_public_https();

-- A workspace with a public approval keeps its original HTML import mode.
-- Only the pinned, explicitly confirmed operation may use HTTPS.
CREATE OR REPLACE FUNCTION data.guard_target() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id
    AND (NOT w.offline OR NEW.price=0) AND (w.origin IS NULL OR app.http_ready(w.id))
    AND NEW.input->>'mode'=CASE WHEN NEW.public_https_approval_id IS NOT NULL THEN 'http'
      WHEN w.offline AND NEW.price=0 THEN 'export' WHEN w.origin IS NULL AND NOT w.offline THEN 'sample' ELSE 'http' END
    AND (NEW.input->>'pageLimit')::integer BETWEEN 1 AND CASE WHEN w.origin IS NULL AND NOT w.offline THEN 100 ELSE 25 END)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND data.check_recheck(NEW.workspace_id,(NEW.input->>'packageId')::uuid)
    IS DISTINCT FROM NEW.input->>'packageId' THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

-- Existing claim, lease renewal, network authorization and settlement call
-- jobs.bind. Re-evaluate the exact proof and approval there and again at COMMIT.
CREATE OR REPLACE FUNCTION jobs.target_allowed(op uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j
   JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id
   WHERE j.id=op AND CASE WHEN j.public_https_approval_id IS NOT NULL THEN
     j.input->>'mode'='http' AND j.price=0 AND (j.input->>'pageLimit')::integer BETWEEN 1 AND 25
     AND j.owner_verified_at BETWEEN extract(epoch FROM clock_timestamp())*1000-180000 AND extract(epoch FROM clock_timestamp())*1000
     AND EXISTS(SELECT FROM app.public_https_approval g WHERE g.id=j.public_https_approval_id AND g.workspace_id=w.id
       AND g.actor=j.actor AND g.organization_id=j.organization_id AND g.customer_id=j.customer_id
       AND g.approved_at<=j.owner_verified_at AND app.public_https_ready(g))
   WHEN j.https_approval_id IS NOT NULL THEN
     j.input->>'mode'='http' AND j.price=0 AND (j.input->>'pageLimit')::integer BETWEEN 1 AND 25
     AND j.https_approval_id=app.active_https(w.id)
   ELSE w.origin IS NULL OR w.origin='http://'||w.domain END)
$$;
CREATE CONSTRAINT TRIGGER current_public_https_approval AFTER UPDATE ON jobs.operation
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.status='completed' AND NEW.public_https_approval_id IS NOT NULL)
 EXECUTE FUNCTION jobs.check_https_completion();
