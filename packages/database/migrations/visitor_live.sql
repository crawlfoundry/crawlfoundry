-- Bounded, read-only ticket for a single current binding. The credential
-- never leaves the server. A new snapshot invalidates outstanding reads.
CREATE FUNCTION data.visitor_ticket(w uuid,f text,source_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('provider',s.provider,'target',s.target,'sealed',s.sealed,
    'stamp',data.period_authority(s),'fetchedAt',s.fetched_at)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
    AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
 WHERE s.workspace_id=w AND w=app.module_site(f,true) AND s.feature=f
    AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid
    AND s.id=source_id AND data.period_management(s)
    AND ((f='monitoring' AND s.provider IN ('tracking','umami')) OR (f='googleSearch' AND s.provider='gsc'))
$$;
GRANT EXECUTE ON FUNCTION data.visitor_ticket(uuid,text,uuid) TO cf_app;
