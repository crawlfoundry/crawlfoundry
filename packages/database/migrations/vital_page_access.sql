-- One source snapshot owns at most its 100 highest-ranked paths. Refresh and
-- disconnect discard the entire private cache, including in-flight leases.
ALTER TABLE data.vital_page FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.vital_page TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION data.clear_vital_pages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.vital_page WHERE source=OLD.id;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_vital_pages AFTER UPDATE OF fetched_at,snapshot ON data.measurement_source
 FOR EACH ROW WHEN (OLD.provider IN ('tracking','umami') AND
  (OLD.fetched_at IS DISTINCT FROM NEW.fetched_at OR OLD.snapshot IS DISTINCT FROM NEW.snapshot))
 EXECUTE FUNCTION data.clear_vital_pages();

CREATE FUNCTION data.claim_vital_page(w uuid,source_id uuid,stamp bigint,page text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 binding data.measurement_source%ROWTYPE;
 cached jsonb;
 token uuid:=gen_random_uuid();
 at_ms bigint;
BEGIN
 PERFORM data.lock_source(w,'monitoring');
 SELECT s.* INTO binding FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE s.workspace_id=w AND s.feature='monitoring' AND s.id=source_id AND s.fetched_at=stamp
   AND s.provider IN ('tracking','umami') AND s.epoch=app.config('epoch')::uuid
   AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
   AND s.snapshot->>'kind'='traffic' AND s.snapshot->>'measuredThrough' IS NOT NULL
   AND EXISTS(SELECT FROM jsonb_array_elements(s.snapshot#>'{groups,page}') WITH ORDINALITY p(row,n)
     WHERE n<=100 AND p.row->>'name'=page AND (p.row->>'value')::bigint>0)
 FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT result INTO cached FROM data.vital_page WHERE source=source_id AND path=page AND fetched_at=stamp
   AND result IS NOT NULL AND (result->>'ok'='true' OR attempted_at>at_ms-30000);
 IF FOUND THEN RETURN cached; END IF;
 IF EXISTS(SELECT FROM data.vital_page WHERE source=source_id AND lease IS NOT NULL AND attempted_at>at_ms-90000)
 THEN RETURN jsonb_build_object('ok',false,'issue','quota'); END IF;
 INSERT INTO data.vital_page(source,path,fetched_at,attempted_at,lease) VALUES(source_id,page,stamp,at_ms,token)
 ON CONFLICT (source,path) DO UPDATE SET fetched_at=stamp,attempted_at=at_ms,lease=token,result=NULL;
 RETURN jsonb_build_object('lease',token,'provider',binding.provider,'target',binding.target,
   'sealed',binding.sealed,'measuredThrough',(binding.snapshot->>'measuredThrough')::bigint);
END $$;

CREATE FUNCTION data.publish_vital_page(w uuid,source_id uuid,stamp bigint,page text,token uuid,value jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_source(w,'monitoring');
 PERFORM 1 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE s.workspace_id=w AND s.id=source_id AND s.feature='monitoring' AND s.fetched_at=stamp
   AND s.provider IN ('tracking','umami') AND s.epoch=app.config('epoch')::uuid
   AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
 FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE data.vital_page SET result=value,lease=NULL WHERE source=source_id AND path=page AND fetched_at=stamp AND lease=token;
 RETURN FOUND;
END $$;

GRANT EXECUTE ON FUNCTION data.claim_vital_page(uuid,uuid,bigint,text),
 data.publish_vital_page(uuid,uuid,bigint,text,uuid,jsonb) TO cf_app;
