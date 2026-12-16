-- One OAuth transaction belongs to one signed-in browser, workspace, purpose,
-- membership revision and installation. Store only digests of the two bearers.
ALTER TABLE app.google_request FORCE ROW LEVEL SECURITY;
ALTER TABLE app.google_account FORCE ROW LEVEL SECURITY;
ALTER TABLE data.google_binding FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.google_request TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON app.google_account TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON data.google_binding TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION app.google_module(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'gsc' THEN 'googleSearch' WHEN 'ga4' THEN 'monitoring' END
$$;

CREATE FUNCTION app.session_digest() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(app.config('credential')::jsonb->>'sessionId','UTF8')),'hex')
$$;

CREATE FUNCTION app.module_stamp(team uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_array(o.modules_version,i.modules_version)::text FROM app.organization o CROSS JOIN app.installation i WHERE o.id=team
$$;

CREATE FUNCTION app.begin_google(w uuid,kind text,request_hash text,description text,share boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_source(w,app.google_module(kind));
 DELETE FROM app.google_request WHERE expires_at<=at_ms OR epoch<>app.config('epoch')::uuid OR
    (workspace_id=w AND session_hash=app.session_digest() AND provider=kind);
 INSERT INTO app.google_request(digest,workspace_id,organization_id,epoch,user_id,session_hash,access_stamp,provider,label,shared,expires_at,modules_stamp)
 VALUES(request_hash,w,app.config('org')::uuid,app.config('epoch')::uuid,app.config('actor'),app.session_digest(),app.config('stamp'),kind,description,share,at_ms+600000,app.module_stamp(app.config('org')::uuid));
END $$;

CREATE FUNCTION app.finish_google(request_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pending app.google_request;
BEGIN
 UPDATE app.google_request r SET claimed=true WHERE r.digest=request_hash AND NOT r.claimed
   AND r.modules_stamp=app.module_stamp(r.organization_id) AND session_user='cf_app'
   AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND r.expires_at>extract(epoch FROM clock_timestamp())*1000 AND EXISTS(
    SELECT FROM app.sites(r.workspace_id) p WHERE p.org=r.organization_id AND p.actor=r.user_id AND p.stamp=r.access_stamp AND p.writable
   ) RETURNING * INTO pending;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('site',pending.workspace_id,'org',pending.organization_id,'provider',pending.provider,
   'label',pending.label,'shared',pending.shared,'stamp',pending.access_stamp);
END $$;

CREATE FUNCTION app.register_google(w uuid,kind text,account_id uuid,request_hash text,login text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pending app.google_request; team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM data.lock_source(w,app.google_module(kind));
 PERFORM pg_advisory_xact_lock(hashtext('cf.google.'||kind),hashtext(team::text));
 -- A new sign-in, a revoked module or a changed membership supersedes a
 -- response even if the earlier exchange has already left the installation.
 DELETE FROM app.google_request r WHERE r.digest=request_hash AND r.claimed
   AND r.workspace_id=w AND r.provider=kind AND r.organization_id=team AND r.modules_stamp=app.module_stamp(team)
   AND r.user_id=app.config('actor') AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND r.access_stamp=app.config('stamp') AND r.expires_at>extract(epoch FROM clock_timestamp())*1000 RETURNING * INTO pending;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM app.google_account WHERE organization_id=team AND epoch=app.config('epoch')::uuid AND provider=kind)>=100
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.google_account(id,organization_id,epoch,user_id,incarnation,provider,label,shared,sealed,created_at)
 SELECT account_id,team,pending.epoch,m.user_id,m.incarnation,kind,pending.label,pending.shared,login,floor(extract(epoch FROM clock_timestamp())*1000)
 FROM app.membership m WHERE m.user_id=pending.user_id AND m.organization_id=team AND m.active;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM app.changed(w);
END $$;

-- Removing management permission also invalidates the consent. An invitation
-- at a later date never restores the earlier token. Reports stay on their site.
CREATE FUNCTION app.drop_google_permission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.active AND NEW.incarnation=OLD.incarnation
   AND (NEW.role IN ('owner','admin') OR NEW.level='manage') THEN RETURN NEW; END IF;
 DELETE FROM app.google_request WHERE organization_id=OLD.organization_id AND user_id=OLD.user_id;
 DELETE FROM data.google_binding b USING app.google_account a
 WHERE b.account=a.id AND a.organization_id=OLD.organization_id AND a.user_id=OLD.user_id;
 DELETE FROM app.google_account WHERE organization_id=OLD.organization_id AND user_id=OLD.user_id;
 IF FOUND THEN
   UPDATE app.workspace SET revision=revision+1 WHERE organization_id=OLD.organization_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER google_membership AFTER UPDATE OR DELETE ON app.membership FOR EACH ROW EXECUTE FUNCTION app.drop_google_permission();

CREATE FUNCTION app.google_accounts(w uuid,kind text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'label',a.label,'own',a.user_id=app.config('actor'),
   'shared',a.shared,'createdAt',a.created_at,'inUse',EXISTS(SELECT FROM data.google_binding b WHERE b.account=a.id))
   ORDER BY a.created_at DESC,a.id),'[]'::jsonb)
 FROM app.google_account a JOIN app.membership m ON m.organization_id=a.organization_id AND m.user_id=a.user_id AND m.active AND m.incarnation=a.incarnation AND (m.role IN ('owner','admin') OR m.level='manage')
 WHERE app.preferences(w)->>'canManage'='true'
  AND a.organization_id=app.config('org')::uuid AND a.provider=kind AND a.epoch=app.config('epoch')::uuid
  AND (a.user_id=app.config('actor') OR a.shared)
$$;

CREATE FUNCTION app.use_google(w uuid,kind text,account_id uuid,source_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE login text;
BEGIN
 PERFORM data.lock_source(w,app.google_module(kind));
 SELECT a.sealed INTO login FROM app.google_account a JOIN app.membership m ON m.organization_id=a.organization_id AND m.user_id=a.user_id AND m.active AND m.incarnation=a.incarnation AND (m.role IN ('owner','admin') OR m.level='manage')
 WHERE a.organization_id=app.config('org')::uuid AND a.id=account_id AND a.provider=kind AND a.epoch=app.config('epoch')::uuid
   AND (a.user_id=app.config('actor') OR a.shared) FOR SHARE OF a,m;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF source_id IS NOT NULL AND NOT EXISTS(
  SELECT FROM data.google_binding b JOIN data.measurement_source s ON s.id=b.source WHERE b.account=account_id AND b.source=source_id
   AND s.workspace_id=w AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid AND s.provider=kind
 ) THEN RAISE insufficient_privilege; END IF;
 RETURN login;
END $$;

-- A management role alone does not grant use of a colleague's private account.
CREATE FUNCTION app.google_source(w uuid,kind text,source_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('account',a.id,'target',s.target)
 FROM data.measurement_source s JOIN data.google_binding b ON b.source=s.id
 JOIN app.google_account a ON a.id=b.account AND a.organization_id=s.organization_id AND a.provider=s.provider AND a.epoch=s.epoch
 JOIN app.membership m ON m.organization_id=a.organization_id AND m.user_id=a.user_id AND m.active AND m.incarnation=a.incarnation AND (m.role IN ('owner','admin') OR m.level='manage')
 WHERE app.module_site(app.google_module(kind),false)=w AND app.preferences(w)->>'canManage'='true'
  AND s.workspace_id=w AND s.id=source_id AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid
  AND s.provider=kind AND (a.user_id=app.config('actor') OR a.shared)
$$;
GRANT EXECUTE ON FUNCTION app.google_source(uuid,text,uuid) TO cf_app;

CREATE FUNCTION data.bind_google(w uuid,kind text,account_id uuid,source_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.use_google(w,kind,account_id,NULL);
 INSERT INTO data.google_binding(source,account) SELECT s.id,account_id FROM data.measurement_source s
 WHERE s.id=source_id AND s.workspace_id=w AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid AND s.provider=kind
 ON CONFLICT DO NOTHING;
 PERFORM app.use_google(w,kind,account_id,source_id);
END $$;

CREATE FUNCTION app.forget_google(w uuid,kind text,account_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 PERFORM FROM app.google_account a WHERE a.id=account_id AND a.organization_id=app.config('org')::uuid AND a.provider=kind
  AND (a.user_id=app.config('actor') OR (a.shared AND app.preferences(w)->>'owner'='true')) FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM data.google_binding WHERE account=account_id) THEN RETURN false; END IF;
 DELETE FROM app.google_account WHERE id=account_id;
 INSERT INTO app.erasure(digest,erased_at) VALUES(encode(sha256(convert_to('google:'||account_id::text,'UTF8')),'hex'),
  floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION app.begin_google(uuid,text,text,text,boolean),app.finish_google(text),
 app.register_google(uuid,text,uuid,text,text),app.google_accounts(uuid,text),app.use_google(uuid,text,uuid,uuid),
 data.bind_google(uuid,text,uuid,uuid),app.forget_google(uuid,text,uuid) TO cf_app;

CREATE FUNCTION data.connection_request(w uuid,f text,request_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result uuid;
BEGIN
 PERFORM data.lock_source(w,f);
 IF EXISTS(SELECT FROM app.erasure WHERE digest=request_hash) THEN RETURN 'removed'; END IF;
 SELECT s.id INTO result FROM data.measurement_source s WHERE s.workspace_id=w AND s.feature=f
  AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid AND s.fingerprint=request_hash;
 RETURN result::text;
END $$;

-- Re-authorization cannot switch the attached property or reuse a previous
-- request. Replacing the source ID invalidates all old leases atomically.
CREATE FUNCTION data.reconnect_google(w uuid,f text,original uuid,replacement uuid,kind text,remote text,description text,login text,request_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seen text; original_hash text;
BEGIN
 seen:=data.connection_request(w,f,request_hash);
 IF seen='removed' THEN RETURN NULL; ELSIF seen IS NOT NULL THEN RETURN seen::uuid; END IF;
 IF app.google_module(kind) IS DISTINCT FROM f THEN RAISE insufficient_privilege; END IF;
 SELECT s.fingerprint INTO original_hash FROM data.measurement_source s
 WHERE s.workspace_id=w AND s.organization_id=app.config('org')::uuid AND s.id=original AND s.provider=kind
   AND s.feature=f AND s.target=remote FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 DELETE FROM data.google_binding WHERE source=original;
 UPDATE data.measurement_source SET id=replacement,epoch=app.config('epoch')::uuid,
    label=description,sealed=login,fingerprint=request_hash,lease=NULL,attempted_at=NULL,failure=NULL WHERE id=original;
 INSERT INTO app.erasure(digest,erased_at) VALUES(original_hash,floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
 PERFORM app.changed(w);
 RETURN replacement;
END $$;
GRANT EXECUTE ON FUNCTION data.connection_request(uuid,text,text),
 data.reconnect_google(uuid,text,uuid,uuid,text,text,text,text,text) TO cf_app;

CREATE OR REPLACE FUNCTION data.publish_measurement(w uuid,f text,source_id uuid,token uuid,value jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_source(w,f);
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty') THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM data.measurement_source WHERE id=source_id AND provider IN ('ga4','gsc')) THEN
   PERFORM app.use_google(w,s.provider,b.account,s.id) FROM data.measurement_source s JOIN data.google_binding b ON b.source=s.id
   WHERE s.id=source_id AND s.workspace_id=w AND s.feature=f;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 UPDATE data.measurement_source SET lease=NULL,failure=issue,
   snapshot=coalesce(value,snapshot),fetched_at=CASE WHEN issue IS NULL THEN floor(extract(epoch FROM clock_timestamp())*1000) ELSE fetched_at END
 WHERE workspace_id=w AND feature=f AND id=source_id AND epoch=app.config('epoch')::uuid
   AND organization_id=app.config('org')::uuid AND lease=token;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;
