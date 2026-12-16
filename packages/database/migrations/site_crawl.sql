-- Site crawl without owner proof (16 Dec 2026, ADR 0008). A member with write
-- access crawls the website stored in the workspace. The server keeps an
-- internal site approval per member and workspace instead of an operator
-- approval, a verification file or a Search Console proof. Owner proof stays
-- optional and no longer gates a crawl. The pin trigger, the owner window of
-- the run, one active run per origin, 100 public starts per host and UTC day,
-- tenant scope, write access and every input check keep their earlier form.
-- The Drizzle schema keeps the earlier CHECK and index texts. This file owns them.

-- A site approval carries neither a Search Console source nor a file digest.
ALTER TABLE app.public_https_approval DROP CONSTRAINT public_https_method;
ALTER TABLE app.public_https_approval ADD CONSTRAINT public_https_method CHECK (
  num_nonnulls(source_id,file_digest)<=1 AND file_digest ~ '^[0-9a-f]{64}$' AND
  (file_state IS NULL OR (file_digest IS NOT NULL AND file_session IS NOT NULL AND lease IS NOT NULL
    AND file_state IN ('pending','checking','verified','denied','unavailable'))));

-- Owner proofs stay unique per origin. Site approvals are unique per member and
-- workspace, so several organizations and members can crawl their own copy.
DROP INDEX app.public_https_one_origin;
CREATE UNIQUE INDEX public_https_one_origin ON app.public_https_approval(origin)
 WHERE revoked_at IS NULL AND num_nonnulls(source_id,file_digest)=1;
CREATE UNIQUE INDEX public_https_site_once ON app.public_https_approval(workspace_id,actor)
 WHERE revoked_at IS NULL AND source_id IS NULL AND file_digest IS NULL;

-- Binds a site approval to the member's current write authority and the exact
-- website. A changed role, membership, access revision or domain ends it.
CREATE FUNCTION app.site_crawl_authority(subject text,w uuid,approval uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('site',a.stamp,a.domain,approval)::text,'UTF8')),'hex')
 FROM app.authority(subject,w) a
 JOIN app.workspace s ON s.id=a.site AND s.id=w AND s.offline AND s.origin IS NULL
 WHERE a.writable
$$;
REVOKE ALL ON FUNCTION app.site_crawl_authority(text,uuid,uuid) FROM PUBLIC;

-- The isolated fetch service reports per-job origins through the worker heartbeat.
CREATE FUNCTION app.site_crawl_online() RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.service_check c WHERE c.name='site_crawl' AND c.ready
   AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000)
$$;
REVOKE ALL ON FUNCTION app.site_crawl_online() FROM PUBLIC;

CREATE FUNCTION app.mark_site_crawl(is_ready boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); was_ready boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT ready AND seen>at_ms-45000 INTO was_ready FROM app.service_check WHERE name='site_crawl' FOR UPDATE;
 INSERT INTO app.service_check(name,seen,ready) VALUES('site_crawl',at_ms,is_ready)
 ON CONFLICT(name) DO UPDATE SET seen=EXCLUDED.seen,ready=EXCLUDED.ready;
 IF coalesce(was_ready,false)<>is_ready THEN
   UPDATE app.workspace SET revision=revision+1 WHERE offline AND origin IS NULL;
   PERFORM pg_notify('cf_changes','');
 END IF;
END $$;
REVOKE ALL ON FUNCTION app.mark_site_crawl(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_site_crawl(boolean) TO cf_worker;

-- A site approval is ready while its member may still write, the website is
-- unchanged and the fetch service accepts per-job origins. Owner proofs keep
-- their earlier check against the operator profile.
CREATE OR REPLACE FUNCTION app.public_https_ready(g app.public_https_approval) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.revoked_at IS NULL
   AND g.approved_at<=extract(epoch FROM clock_timestamp())*1000 AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
   AND CASE WHEN g.source_id IS NULL AND g.file_digest IS NULL THEN
     g.epoch::text=app.config('epoch') AND g.cadence IS NULL
     AND EXISTS(SELECT FROM app.workspace w WHERE w.id=g.workspace_id AND w.organization_id=g.organization_id
       AND w.customer_id=g.customer_id AND w.offline AND w.origin IS NULL AND g.origin='https://'||w.domain)
     AND g.authority IS NOT DISTINCT FROM app.site_crawl_authority(g.actor,g.workspace_id,g.id)
     AND app.site_crawl_online()
   ELSE coalesce(app.public_authority_matches(g),false)
     AND g.seen BETWEEN extract(epoch FROM clock_timestamp())*1000-45000 AND extract(epoch FROM clock_timestamp())*1000
     AND EXISTS(SELECT FROM app.service_check c WHERE c.name='browser' AND c.ready
          AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000) END
$$;

-- Starts a site crawl for the calling member: reuses or renews the member's site
-- approval and takes a one-minute request lease for the pin trigger. Returns the
-- lease or 'offline', 'unavailable', 'busy' (a run of this origin is active) or
-- 'limit' (100 public starts of this host today).
CREATE FUNCTION app.claim_site_crawl(w uuid,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  site app.workspace; g app.public_https_approval; target text; approval uuid; stamp text; receipt jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO site FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 target:='https://'||site.domain;
 IF NOT site.offline OR site.origin IS NOT NULL OR target !~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$'
    OR site.domain ~ '(^|[.])(example|test|localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$'
 THEN RETURN '"unavailable"'::jsonb; END IF;
 IF NOT app.site_crawl_online() THEN RETURN '"offline"'::jsonb; END IF;
 IF NOT jobs.public_capacity(target) THEN
   RETURN CASE WHEN EXISTS(SELECT FROM app.public_https_approval a
       JOIN jobs.operation j ON j.workspace_id=a.workspace_id AND j.public_https_approval_id=a.id
       WHERE a.origin=target AND j.status IN ('queued','running','acceptance_unknown'))
     THEN '"busy"'::jsonb ELSE '"limit"'::jsonb END;
 END IF;
 SELECT * INTO g FROM app.public_https_approval a WHERE a.workspace_id=w AND a.actor=app.config('actor')
   AND a.revoked_at IS NULL AND a.source_id IS NULL AND a.file_digest IS NULL FOR UPDATE;
 -- No run of this origin is active, so an outdated approval has no job left.
 IF g.id IS NOT NULL AND (g.origin<>target OR g.organization_id<>site.organization_id
     OR g.customer_id<>site.customer_id OR g.expires_at<at_ms+10800000
     OR app.public_https_ready(g) IS NOT TRUE) THEN
   UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
   WHERE id=g.id;
   g:=NULL;
 END IF;
 IF g.id IS NULL THEN
   approval:=gen_random_uuid();
   stamp:=app.site_crawl_authority(app.config('actor'),w,approval);
   IF stamp IS NULL THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,version,
     origin,authority,approved_at,expires_at)
   VALUES(approval,w,site.organization_id,site.customer_id,app.config('epoch')::uuid,app.config('actor'),
     (SELECT coalesce(max(version),0)+1 FROM app.public_https_approval WHERE workspace_id=w),
     target,stamp,at_ms,at_ms+86400000)
   RETURNING * INTO g;
 END IF;
 -- Only this member holds the approval. A newer request replaces an unused lease,
 -- so a failed start never blocks the next one. The pin trigger admits one of them.
 UPDATE app.public_https_approval SET lease=gen_random_uuid(),lease_until=at_ms+60000,request=idem
 WHERE id=g.id AND app.public_https_ready(g)
 RETURNING jsonb_build_object('lease',lease) INTO receipt;
 RETURN coalesce(receipt,'"offline"'::jsonb);
END $$;
REVOKE ALL ON FUNCTION app.claim_site_crawl(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_site_crawl(uuid,uuid) TO cf_app;

-- Any member who can read the workspace sees whether a crawl can start and
-- whether an owner proof is current. No approval, lease or credential leaves.
CREATE FUNCTION app.site_crawl_status(w uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,
   'origin',CASE WHEN s.offline AND s.origin IS NULL
       AND s.domain !~ '(^|[.])(example|test|localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$'
     THEN 'https://'||s.domain END,
   'online',app.site_crawl_online(),
   'ownerConfirmed',EXISTS(SELECT FROM app.public_https_approval g WHERE g.workspace_id=w
     AND g.organization_id=s.organization_id AND g.revoked_at IS NULL
     AND num_nonnulls(g.source_id,g.file_digest)=1
     AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
     AND coalesce(app.public_authority_matches(g),false)))
 FROM app.workspace s
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND session_user='cf_app' AND app.permits(w,false)
$$;
REVOKE ALL ON FUNCTION app.site_crawl_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_crawl_status(uuid) TO cf_app;

-- The operator dialog keeps showing owner proofs only. Site approvals never appear.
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
     AND num_nonnulls(g.source_id,g.file_digest)=1
     AND app.preferences(w) @> '{"owner":true,"operator":true}'
   ORDER BY g.version DESC LIMIT 1))
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;

-- The insert check runs as the inserting role. Without this grant every
-- interactive start with a crawl mode or URL list failed (audit_crawl_log.sql).
GRANT EXECUTE ON FUNCTION jobs.valid_crawl(jsonb) TO cf_app;
