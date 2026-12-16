-- Resolve the opaque dashboard binding under the same lock as the claim.
-- An out-of-date list must never refresh a replacement account or website.
CREATE FUNCTION data.refresh_target(w uuid,f text,expected text,measured bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source;
BEGIN
 PERFORM data.lock_source(w,f);
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id AND a.organization_id=m.organization_id
 WHERE m.workspace_id=w AND m.feature=f AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id
   AND data.period_binding(m)=expected AND m.fetched_at=measured
 FOR UPDATE OF m;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT data.period_management(s) THEN RAISE insufficient_privilege; END IF;
 RETURN s.id;
END $$;
GRANT EXECUTE ON FUNCTION data.refresh_target(uuid,text,text,bigint) TO cf_app;
