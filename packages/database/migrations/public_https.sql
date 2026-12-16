-- Public HTTPS requires a separate operator approval, a matching isolated browser
-- and a new siteOwner check for each request. HTML import stays available.
ALTER TABLE app.public_https_approval FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.public_https_approval TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.protect_public_https() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (to_jsonb(OLD)-'seen'-'revoked_at'-'lease'-'lease_until'-'request')
     <>(to_jsonb(NEW)-'seen'-'revoked_at'-'lease'-'lease_until'-'request')
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'A new public HTTPS approval is required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_public_approval BEFORE UPDATE ON app.public_https_approval
 FOR EACH ROW EXECUTE FUNCTION app.protect_public_https();

-- A shared account owned by somebody else cannot prove ownership. The original
-- source, membership, site, enabled modules and Google account are all pinned.
CREATE FUNCTION app.public_https_authority(subject text,source_id uuid,approval uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(a.stamp,app.module_stamp(a.org),s.target,t.stamp)::text,'UTF8')),'hex')
 FROM data.measurement_source s
 JOIN data.google_binding b ON b.source=s.id
 JOIN app.google_account g ON g.id=b.account AND g.user_id=subject
 JOIN app.installation i ON i.epoch=s.epoch AND i.operator_id=subject AND i.enabled AND NOT i.paused
 JOIN app.membership m ON m.organization_id=s.organization_id AND m.user_id=subject
   AND m.active AND m.role='owner' AND m.scope='all' AND m.incarnation=g.incarnation
 JOIN app.workspace w ON w.id=s.workspace_id AND w.offline AND w.origin IS NULL
 JOIN billing.wallet wallet ON wallet.organization_id=s.organization_id AND wallet.price=0
 CROSS JOIN LATERAL app.authority(subject,s.workspace_id) a
 CROSS JOIN LATERAL (SELECT data.daily_authority(subject,s,approval) AS stamp) t
 WHERE s.id=source_id AND s.feature='googleSearch' AND s.provider='gsc' AND t.stamp IS NOT NULL
   AND s.target IN ('sc-domain:'||w.domain,'https://'||w.domain||'/')
$$;

-- Disconnecting a source or account cannot be undone by restoring its old binding.
CREATE FUNCTION app.end_public_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.public_https_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000),
   seen=NULL,lease=NULL,lease_until=NULL,request=NULL WHERE source_id=OLD.source AND revoked_at IS NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER end_public_binding AFTER DELETE OR UPDATE ON data.google_binding
 FOR EACH ROW EXECUTE FUNCTION app.end_public_binding();

CREATE FUNCTION app.public_https_ready(g app.public_https_approval) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.epoch::text=app.config('epoch') AND g.revoked_at IS NULL
   AND g.approved_at<=extract(epoch FROM clock_timestamp())*1000 AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
   AND g.seen BETWEEN extract(epoch FROM clock_timestamp())*1000-45000 AND extract(epoch FROM clock_timestamp())*1000
   AND EXISTS(SELECT FROM app.service_check c WHERE c.name='browser' AND c.ready
        AND c.seen>extract(epoch FROM clock_timestamp())*1000-45000)
   AND EXISTS(SELECT FROM app.workspace w JOIN data.measurement_source s ON s.workspace_id=w.id
     WHERE w.id=g.workspace_id AND w.organization_id=g.organization_id AND w.customer_id=g.customer_id
       AND g.origin='https://'||w.domain AND s.id=g.source_id AND g.authority=app.public_https_authority(g.actor,s.id,g.id))
$$;

CREATE FUNCTION app.mark_public_https(profile jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); g app.public_https_approval; matches boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR g IN SELECT * FROM app.public_https_approval
   WHERE seen IS NOT NULL OR id=(profile->>'approvalId')::uuid ORDER BY workspace_id FOR NO KEY UPDATE
 LOOP
   matches:=profile IS NOT NULL AND g.epoch::text=app.config('epoch')
     AND g.revoked_at IS NULL AND at_ms>=g.approved_at AND at_ms<g.expires_at
     AND profile=jsonb_build_object('kind','public','organizationId',g.organization_id,'workspaceId',g.workspace_id,
         'approvalId',g.id,'origin',g.origin,'expiresAt',g.expires_at);
   UPDATE app.public_https_approval SET seen=CASE WHEN matches THEN at_ms END WHERE id=g.id;
   IF (matches AND (g.seen IS NULL OR g.seen<=at_ms-45000)) OR (NOT matches AND g.seen IS NOT NULL) THEN
     UPDATE app.workspace SET revision=revision+1 WHERE id=g.workspace_id AND organization_id=g.organization_id;
     PERFORM pg_notify('cf_changes','');
   END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.mark_public_https(jsonb) TO cf_worker;
