-- File verification uses a separate, once-issued challenge for one approved
-- origin. The operator distributes the random file. PostgreSQL keeps its hash.
CREATE FUNCTION app.public_file_authority(subject text,w uuid,approval uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('file',a.stamp,a.domain,approval)::text,'UTF8')),'hex')
 FROM app.authority(subject,w) a
 JOIN app.installation i ON i.epoch=app.config('epoch')::uuid AND i.operator_id=subject AND i.enabled AND NOT i.paused
 JOIN app.membership m ON m.organization_id=a.org AND m.user_id=subject AND m.active AND m.role='owner' AND m.scope='all'
 JOIN app.workspace s ON s.id=a.site AND s.id=w AND s.offline AND s.origin IS NULL
 JOIN billing.wallet wallet ON wallet.organization_id=a.org AND wallet.price=0
 WHERE a.writable
$$;

CREATE FUNCTION app.public_authority_matches(g app.public_https_approval) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.epoch::text=app.config('epoch') AND EXISTS(
   SELECT FROM app.workspace w WHERE w.id=g.workspace_id AND w.organization_id=g.organization_id
     AND w.customer_id=g.customer_id AND g.origin='https://'||w.domain AND
     CASE WHEN g.file_digest IS NOT NULL THEN g.authority=app.public_file_authority(g.actor,w.id,g.id)
       ELSE EXISTS(SELECT FROM data.measurement_source s WHERE s.id=g.source_id AND s.workspace_id=w.id
         AND g.authority=app.public_https_authority(g.actor,s.id,g.id)) END)
$$;

CREATE OR REPLACE FUNCTION app.public_https_ready(g app.public_https_approval) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.revoked_at IS NULL AND app.public_authority_matches(g)
   AND g.approved_at<=extract(epoch FROM clock_timestamp())*1000 AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
   AND g.seen BETWEEN extract(epoch FROM clock_timestamp())*1000-45000 AND extract(epoch FROM clock_timestamp())*1000
   AND EXISTS(SELECT FROM app.service_check c WHERE c.name='browser' AND c.ready
        AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000)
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
   FROM app.public_https_approval g LEFT JOIN data.measurement_source s ON s.id=g.source_id
   WHERE g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
     AND app.preferences(w) @> '{"owner":true,"operator":true}'
   ORDER BY g.version DESC LIMIT 1))
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;

-- Reusing app.claim_public_https keeps the same idempotency, operator, host
-- budget and concurrent-run checks. Only the server can generate the lease.
CREATE OR REPLACE FUNCTION app.protect_public_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mutable text[]:=ARRAY['seen','revoked_at','lease','lease_until','request','file_session','file_state','file_attempted_at'];
BEGIN
 IF (to_jsonb(OLD)-mutable)<>(to_jsonb(NEW)-mutable)
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'A new public HTTPS approval is required' USING ERRCODE='23514'; END IF;
 IF NEW.file_digest IS NOT NULL AND NEW.lease IS DISTINCT FROM OLD.lease THEN
   IF NEW.lease IS NULL THEN NEW.file_session:=NULL; NEW.file_state:=NULL;
   ELSE
     IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
       OR NEW.actor IS DISTINCT FROM app.config('actor') OR app.permits(NEW.workspace_id,true) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
     IF OLD.file_attempted_at>extract(epoch FROM clock_timestamp())*1000-10000 THEN RETURN NULL; END IF;
     NEW.file_session:=app.session_digest();
     NEW.file_state:='pending';
   END IF;
 END IF;
 RETURN NEW;
END $$;

-- A successful response is valid only for the session and single request
-- that placed the challenge. jobs.pin_public_https consumes it atomically.
CREATE OR REPLACE FUNCTION app.pending_public_https(w uuid,challenge uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.permits(w,true) AND EXISTS(SELECT FROM app.public_https_approval g
    WHERE g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
      AND (g.file_digest IS NULL OR (g.file_session=app.session_digest() AND g.file_state='verified'))
      AND g.lease=challenge AND g.lease_until>extract(epoch FROM clock_timestamp())*1000 AND app.public_https_ready(g))
$$;

CREATE FUNCTION app.file_result(w uuid,challenge uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.file_state FROM app.public_https_approval g
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,true)
   AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.actor=app.config('actor')
   AND g.file_session=app.session_digest() AND g.lease=challenge
   AND g.lease_until>extract(epoch FROM clock_timestamp())*1000 AND app.public_https_ready(g)
$$;
GRANT EXECUTE ON FUNCTION app.file_result(uuid,uuid) TO cf_app;

-- Worker access does not require exposing tokens, cookies or credentials to
-- the browser. Restrict both sides of each socket challenge to the live session.
CREATE FUNCTION app.file_active(g app.public_https_approval) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND g.lease_until>extract(epoch FROM clock_timestamp())*1000
   AND g.file_digest IS NOT NULL AND app.public_https_ready(g)
   AND EXISTS(SELECT FROM auth.session s WHERE s."userId"=g.actor AND s."expiresAt">clock_timestamp()
     AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=g.file_session)
$$;

CREATE FUNCTION app.claim_file(profile jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.public_https_approval g SET file_state='checking',file_attempted_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE g.id=(profile->>'approvalId')::uuid AND g.file_state='pending' AND app.file_active(g)
   AND profile=jsonb_build_object('kind','public','organizationId',g.organization_id,'workspaceId',g.workspace_id,
       'approvalId',g.id,'origin',g.origin,'expiresAt',g.expires_at)
 RETURNING jsonb_build_object('lease',lease,'digest',file_digest)
$$;

CREATE FUNCTION app.permits_file(approval uuid,challenge uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.public_https_approval g
   WHERE g.id=approval AND g.lease=challenge AND g.file_state='checking' AND app.file_active(g))
$$;

CREATE FUNCTION app.finish_file(approval uuid,challenge uuid,outcome text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); selected app.public_https_approval;
BEGIN
 IF session_user<>'cf_worker' OR outcome IS NULL OR outcome NOT IN ('verified','denied','unavailable')
 THEN RAISE insufficient_privilege; END IF;
 IF outcome='denied' THEN
   UPDATE app.public_https_approval g SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
   WHERE g.id=approval AND g.lease=challenge AND g.file_state='checking' AND app.file_active(g)
   RETURNING g.* INTO selected;
   IF FOUND THEN
     INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'public_https_revoked',selected.actor,approval);
     UPDATE app.workspace SET revision=revision+1 WHERE id=selected.workspace_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
 ELSE
   UPDATE app.public_https_approval g SET file_state=outcome
   WHERE g.id=approval AND g.lease=challenge AND g.file_state='checking' AND app.file_active(g);
 END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.claim_file(jsonb),app.permits_file(uuid,uuid),app.finish_file(uuid,uuid,text) TO cf_worker;
