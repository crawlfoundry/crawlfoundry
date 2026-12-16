-- A reader key stays valid until its owner revokes it or until an optional,
-- owner-chosen end date. It never outlives its binding: membership, role,
-- assignment, workspace and installation changes still revoke it through
-- app.invalidate_grants(), and every request rechecks identity and authority.
-- Existing keys keep their issued end date. Nothing is extended retroactively.

-- Last use lives beside the grant so a read never rewrites the bound credential
-- row or bumps workspace revisions. Writes are coarsened to one per minute.
CREATE TABLE app.access_grant_use (
 grant_id uuid PRIMARY KEY REFERENCES app.access_grant(id) ON DELETE CASCADE,
 used_at bigint NOT NULL CHECK (used_at>0)
);
ALTER TABLE app.access_grant_use ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.access_grant_use FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.access_grant_use TO cf_migrate USING (true) WITH CHECK (true);

-- Only revocation and an earlier end date may change an issued grant.
CREATE OR REPLACE FUNCTION app.lock_grant() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (to_jsonb(OLD)-'revoked'-'expires_at')<>(to_jsonb(NEW)-'revoked'-'expires_at')
    OR (OLD.revoked AND NOT NEW.revoked) OR NEW.expires_at>OLD.expires_at
 THEN RAISE EXCEPTION 'A new grant is required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

-- Same issuance policy as before, without the one-hour end date.
CREATE OR REPLACE FUNCTION app.issue_reader(subject text,w uuid,channel text,label text,endpoint text,fingerprint text,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; key_id uuid:=gen_random_uuid();
BEGIN
 IF session_user='cf_app' THEN
   IF subject IS DISTINCT FROM app.config('actor') THEN RAISE insufficient_privilege; END IF;
   PERFORM app.lock_management(w,true);
 ELSIF session_user='cf_migrate' THEN
   PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 ELSE RAISE insufficient_privilege; END IF;
 SELECT a.org INTO team FROM app.authority(subject,w) a JOIN app.membership m
 ON m.user_id=subject AND m.organization_id=a.org AND m.role='owner' AND m.active
 WHERE a.site=w AND a.writable;
 IF team IS NULL OR request_key IS NULL OR channel NOT IN ('mcp','api') OR label !~ '^[A-Za-z0-9._-]{1,80}$'
    OR fingerprint !~ '^[a-f0-9]{64}$' OR length(endpoint)>512
    OR endpoint !~ '^https?://[^/@?#[:space:]]+/(mcp|api/v1)$'
    OR (channel='mcp') IS DISTINCT FROM (right(endpoint,4)='/mcp')
 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.access_grant g WHERE g.workspace_id=w AND g.user_id=subject
      AND (g.request_id=request_key OR (g.kind=channel AND g.client=label AND g.expires_at>clock_timestamp() AND NOT g.revoked)))
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 -- Abuse guard: at most 20 live keys per person and website.
 IF (SELECT count(*) FROM app.access_grant g WHERE g.workspace_id=w AND g.user_id=subject
    AND g.expires_at>clock_timestamp() AND NOT g.revoked)>=20
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at,request_id)
 VALUES(key_id,subject,w,team,channel,label,endpoint,'audit:read',fingerprint,app.config('epoch')::uuid,'infinity',request_key);
 INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_created',subject,key_id);
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('id',key_id,'expires',NULL);
END $$;

-- The owner may give a key of their own an earlier end date, never a later one.
CREATE FUNCTION app.limit_reader(w uuid,key_id uuid,days integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE until_at timestamptz;
BEGIN
 IF session_user<>'cf_app' OR days IS NULL OR days NOT IN (30,90,365) OR app.permits(w,true) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 until_at:=clock_timestamp()+days*interval '1 day';
 UPDATE app.access_grant SET expires_at=until_at
  WHERE id=key_id AND workspace_id=w AND organization_id=app.config('org')::uuid
    AND user_id=app.config('actor') AND NOT revoked AND expires_at>until_at;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN floor(extract(epoch FROM until_at)*1000)::bigint;
END $$;

-- An open-ended key has no end date in the listing.
CREATE OR REPLACE FUNCTION app.list_readers(w uuid) RETURNS TABLE(id uuid,kind text,client text,resource text,expires bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.kind,g.client,g.resource,
   CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END
 FROM app.access_grant g WHERE session_user='cf_app' AND (app.preferences(w)->>'owner')::boolean
   AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.user_id=app.config('actor')
   AND g.scope='audit:read' AND g.epoch=app.config('epoch')::uuid AND NOT g.revoked AND g.expires_at>statement_timestamp()
 ORDER BY g.expires_at DESC,g.id LIMIT 100
$$;

CREATE FUNCTION app.reader_connections(w uuid)
RETURNS TABLE(id uuid,kind text,client text,resource text,expires bigint,market boolean,measurements text[],used bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id,p.kind,p.client,p.resource,p.expires,p.market,p.measurements,u.used_at
 FROM app.reader_permissions(w) p LEFT JOIN app.access_grant_use u ON u.grant_id=p.id
 ORDER BY p.client,p.kind,p.id
$$;

-- Record use of the presented credential only after it resolved to a live grant.
CREATE FUNCTION app.touch_reader() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.access_grant_use AS u(grant_id,used_at)
 SELECT substr(i.binding,7)::uuid,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
 FROM app.identity() i WHERE session_user='cf_app' AND i.binding LIKE 'grant:%'
 ON CONFLICT (grant_id) DO UPDATE SET used_at=EXCLUDED.used_at WHERE u.used_at<=EXCLUDED.used_at-60000
$$;

GRANT EXECUTE ON FUNCTION app.limit_reader(uuid,uuid,integer),app.reader_connections(uuid),app.touch_reader() TO cf_app;
