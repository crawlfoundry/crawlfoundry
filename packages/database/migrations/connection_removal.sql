-- The configuration surface deliberately exposes no measurements or tokens.
-- Revocation remains possible after either level disables an optional feature.
CREATE FUNCTION data.connection_labels(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'feature',s.feature,'provider',s.provider,'label',s.label)
 ORDER BY s.feature),'[]'::jsonb) FROM data.measurement_source s
 WHERE s.workspace_id=w AND s.organization_id=app.config('org')::uuid AND app.preferences(w)->>'canManage'='true'
$$;
GRANT EXECUTE ON FUNCTION data.connection_labels(uuid) TO cf_app;

CREATE OR REPLACE FUNCTION data.detach_source(w uuid,f text,source_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old_hash text;
BEGIN
 PERFORM app.lock_management(w,false);
 DELETE FROM data.measurement_source WHERE workspace_id=w AND feature=f AND id=source_id
   AND organization_id=app.config('org')::uuid RETURNING fingerprint INTO old_hash;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO app.erasure(digest,erased_at) VALUES (old_hash,floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
 PERFORM app.changed(w);
 RETURN true;
END $$;
