-- Save only a compact observation, never property credentials, discovery
-- lists, provider responses or private URLs. A new connection starts empty.
ALTER TABLE data.inspection_history FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.inspection_history TO cf_migrate USING (true) WITH CHECK(true);
CREATE FUNCTION data.clear_inspections() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (OLD.id,OLD.epoch,OLD.workspace_id,OLD.organization_id,OLD.customer_id,OLD.target,OLD.fingerprint)
    IS DISTINCT FROM (NEW.id,NEW.epoch,NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.target,NEW.fingerprint)
 THEN DELETE FROM data.inspection_history WHERE source=OLD.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_inspections BEFORE UPDATE OF id,epoch,workspace_id,organization_id,customer_id,target,fingerprint ON data.measurement_source
 FOR EACH ROW EXECUTE FUNCTION data.clear_inspections();

CREATE FUNCTION data.inspection_authority(w uuid,source_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(app.config('stamp'),app.module_stamp(s.organization_id),app.session_digest(),
   s.id,s.fingerprint,s.target,app.google_source(w,'gsc',source_id))::text,'UTF8')),'hex')
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
 WHERE s.workspace_id=w AND w=app.module_site('googleSearch',false) AND s.feature='googleSearch' AND s.organization_id=app.config('org')::uuid
   AND s.epoch=app.config('epoch')::uuid AND s.id=source_id AND app.google_source(w,'gsc',source_id) IS NOT NULL
$$;
CREATE FUNCTION data.list_inspections(w uuid,source_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('url',h.url,'checkedAt',h.checked_at,'current',h.current,
   'previousAt',h.previous_at,'previous',h.previous,'attemptedAt',h.attempted_at,'failure',h.failure)
   ORDER BY h.checked_at DESC,h.url)
  FROM data.inspection_history h WHERE h.source=source_id),'[]'::jsonb)
 WHERE data.inspection_authority(w,source_id) IS NOT NULL
$$;
GRANT EXECUTE ON FUNCTION data.inspection_authority(uuid,uuid),data.list_inspections(uuid,uuid) TO cf_app;
