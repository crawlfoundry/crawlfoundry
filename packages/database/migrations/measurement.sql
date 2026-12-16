-- No direct SELECT of the login, request fingerprint or refresh lease, even for
-- a tenant manager. Restore changes the epoch and suspends the whole connection.
ALTER TABLE data.measurement_source FORCE ROW LEVEL SECURITY;
ALTER TABLE data.page_behavior FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.measurement_source TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON data.page_behavior TO cf_migrate USING (true) WITH CHECK(true);

CREATE OR REPLACE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id OR ((NEW.customer_id<>OLD.customer_id OR NEW.domain<>OLD.domain) AND (
   EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.document WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=OLD.id)
 )) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION data.lock_source(w uuid,f text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF f NOT IN ('monitoring','googleSearch') OR f IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,f);
 PERFORM app.lock_management(w,false);
END $$;

CREATE FUNCTION data.source_status(w uuid,f text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',s.id,'provider',s.provider,'target',s.target,'label',s.label,
   'restored',s.epoch<>app.config('epoch')::uuid,'createdAt',s.created_at,'attemptedAt',s.attempted_at,
   'fetchedAt',s.fetched_at,'receivedAt',s.received_at,'failure',s.failure,'snapshot',s.snapshot,
   'loading',s.lease IS NOT NULL AND s.attempted_at>extract(epoch FROM statement_timestamp())*1000-90000)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE w=app.module_site(f,false) AND s.workspace_id=w AND s.feature=f
   AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
$$;

CREATE FUNCTION data.attach_source(w uuid,f text,source_id uuid,kind text,remote text,description text,login text,request_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result uuid;
BEGIN
 PERFORM data.lock_source(w,f);
 IF EXISTS(SELECT FROM app.erasure WHERE digest=request_hash) THEN RETURN NULL; END IF;
 SELECT id INTO result FROM data.measurement_source WHERE workspace_id=w AND feature=f
  AND epoch=app.config('epoch')::uuid AND fingerprint=request_hash;
 IF FOUND THEN RETURN result; END IF;
 INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,label,sealed,fingerprint,created_at)
 SELECT w,s.organization_id,s.customer_id,f,source_id,app.config('epoch')::uuid,kind,remote,description,login,request_hash,floor(extract(epoch FROM clock_timestamp())*1000)
 FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND (kind<>'tracking' OR (remote=source_id::text AND description=s.domain))
 ON CONFLICT DO NOTHING RETURNING id INTO result;
 IF FOUND THEN PERFORM app.changed(w); END IF;
 RETURN result;
END $$;

-- External I/O happens strictly between claim and publish, never inside a
-- database transaction. A late response cannot resurrect a removed binding.
CREATE FUNCTION data.claim_source(w uuid,f text,source_id uuid,automatic boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_source(w,f);
 UPDATE data.measurement_source SET lease=gen_random_uuid(),attempted_at=at_ms
 WHERE workspace_id=w AND feature=f AND id=source_id
   AND organization_id=app.config('org')::uuid AND epoch=app.config('epoch')::uuid
   AND (attempted_at IS NULL OR (lease IS NULL AND NOT automatic AND received_at>attempted_at AND snapshot#>>'{current,values,views}'='0') OR (attempted_at<=(at_ms-CASE WHEN automatic THEN CASE WHEN f='monitoring' THEN 300000 ELSE 3600000 END ELSE 30000 END)
     AND (lease IS NULL OR attempted_at<=at_ms-90000)))
 RETURNING jsonb_build_object('lease',lease,'provider',provider,'target',target,'sealed',sealed) INTO result;
 RETURN result;
END $$;

CREATE FUNCTION data.publish_measurement(w uuid,f text,source_id uuid,token uuid,value jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_source(w,f);
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup') THEN RAISE insufficient_privilege; END IF;
 UPDATE data.measurement_source SET lease=NULL,failure=issue,
   snapshot=coalesce(value,snapshot),fetched_at=CASE WHEN issue IS NULL THEN floor(extract(epoch FROM clock_timestamp())*1000) ELSE fetched_at END
 WHERE workspace_id=w AND feature=f AND id=source_id AND epoch=app.config('epoch')::uuid
   AND organization_id=app.config('org')::uuid AND lease=token;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;

CREATE FUNCTION data.detach_source(w uuid,f text,source_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old_hash text;
BEGIN
 PERFORM data.lock_source(w,f);
 DELETE FROM data.measurement_source WHERE workspace_id=w AND feature=f AND id=source_id
   AND organization_id=app.config('org')::uuid RETURNING fingerprint INTO old_hash;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO app.erasure(digest,erased_at) VALUES (old_hash,floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.source_status(uuid,text),data.attach_source(uuid,text,uuid,text,text,text,text,text),
 data.claim_source(uuid,text,uuid,boolean),data.publish_measurement(uuid,text,uuid,uuid,jsonb,text),
 data.detach_source(uuid,text,uuid) TO cf_app;
