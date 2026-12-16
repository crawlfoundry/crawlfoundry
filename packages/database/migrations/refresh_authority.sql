-- A normal refresh may make several requests. Recheck the live lease, site and
-- session between provider calls and once more before accepting the report.
CREATE FUNCTION data.refresh_authority(w uuid,f text,source_id uuid,token uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.period_authority(s) FROM data.measurement_source s
 JOIN app.workspace a ON s.workspace_id=a.id AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
 WHERE s.workspace_id=w AND w=app.module_site(f,true) AND s.feature=f AND s.organization_id=app.config('org')::uuid
   AND s.epoch=app.config('epoch')::uuid AND s.id=source_id AND data.period_management(s)
   AND s.lease=token AND s.attempted_at>extract(epoch FROM statement_timestamp())*1000-90000
$$;
GRANT EXECUTE ON FUNCTION data.refresh_authority(uuid,text,uuid,uuid) TO cf_app;
