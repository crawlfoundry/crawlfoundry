ALTER TABLE data.keyword FORCE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_reading FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON data.keyword_reading TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY keyword_select ON data.keyword FOR SELECT TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY keyword_change ON data.keyword FOR ALL TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',true))) WITH CHECK(workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY reading_select ON data.keyword_reading FOR SELECT TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY reading_change ON data.keyword_reading FOR ALL TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',true))) WITH CHECK(workspace_id=(SELECT app.module_site('keywords',true)));
GRANT SELECT ON data.keyword,data.keyword_reading TO cf_app;
GRANT INSERT(workspace_id,phrase,normalized,topic,source,market,language,device,location,engine,lists,tracked,created_at,updated_at),
 UPDATE(lists,tracked,topic,version,updated_at) ON data.keyword TO cf_app;
GRANT INSERT ON data.keyword_reading TO cf_app;

-- Keep deletions privileged. The import operation can prune just the
-- oldest entry of a full series and cannot erase a complete series.
CREATE FUNCTION data.prune_readings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE oldest bigint;
BEGIN
 SELECT observed_at INTO oldest FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
  AND keyword_id=NEW.keyword_id AND kind=NEW.kind ORDER BY observed_at DESC
  OFFSET CASE WHEN NEW.kind='metrics' THEN 23 ELSE 364 END LIMIT 1;
 IF FOUND THEN
   IF NEW.observed_at<=oldest THEN RAISE insufficient_privilege; END IF;
   DELETE FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
     AND keyword_id=NEW.keyword_id AND kind=NEW.kind AND observed_at=oldest;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reading_bound BEFORE INSERT ON data.keyword_reading FOR EACH ROW EXECUTE FUNCTION data.prune_readings();

CREATE FUNCTION data.erase_keywords(w uuid,ids uuid[]) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE removed integer;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' OR coalesce(cardinality(ids),0) NOT BETWEEN 1 AND 100
 THEN RAISE insufficient_privilege; END IF;
 WITH deleted AS (
    DELETE FROM data.keyword WHERE workspace_id=w AND id=ANY(ids) RETURNING id
 )
 INSERT INTO app.erasure(digest,erased_at)
 SELECT encode(sha256(convert_to('keyword:'||w::text||':'||id::text,'UTF8')),'hex'),
 floor(extract(epoch FROM clock_timestamp())*1000) FROM deleted;
 GET DIAGNOSTICS removed=ROW_COUNT;
 IF removed<>cardinality(ids) THEN RAISE insufficient_privilege; END IF;
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.erase_keywords(uuid,uuid[]) TO cf_app;

-- An administrative reassignment cannot transfer another customer's research.
CREATE OR REPLACE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id OR (NEW.customer_id<>OLD.customer_id AND (
   EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
 )) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
