-- A saved or reconciled question may be outside the first page.
CREATE FUNCTION data.explorer_item(w uuid, eid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.explorer_row(e)
 FROM data.visibility_exploration e
 JOIN app.workspace s ON s.id=e.workspace_id AND s.organization_id=e.organization_id
   AND s.customer_id=e.customer_id
 WHERE e.workspace_id=w AND e.id=eid AND session_user='cf_app' AND app.ready()
   AND app.channel()='app' AND w=app.module_site('visibility',false)
   AND s.organization_id=app.config('org')::uuid
$$;
REVOKE ALL ON FUNCTION data.explorer_item(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.explorer_item(uuid,uuid) TO cf_app;
