-- Monthly searches of any phrase since 2019, with the season read from them. A phrase measured again is
-- a row of its own.
CREATE TABLE data.search_trend(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- The purchase in data.discovery_task. Its receipt outlives it, so there is no foreign key.
 order_id uuid NOT NULL,
 phrase text NOT NULL CHECK(length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'),
 normalized text NOT NULL CHECK(length(normalized) BETWEEN 1 AND 512),
 market text NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
 language text NOT NULL CHECK(language ~ '^[a-z]{2}$'),
 measured_at bigint NOT NULL CHECK(measured_at>0),
 -- [{month,volume}], oldest first. Empty: the phrase has no known searches.
 months jsonb NOT NULL CHECK(jsonb_typeof(months)='array' AND octet_length(months::text)<=65536),
 -- Searches a month over the last twelve months, and their change in percent.
 average bigint CHECK(average>=0),
 year_change numeric(12,1),
 season text NOT NULL CHECK(season IN ('strong','mild','none','unknown')),
 -- Months above the usual level, strongest first, and every month against the average of 100.
 strong smallint[] NOT NULL CHECK(cardinality(strong)<=12),
 index smallint[] NOT NULL CHECK(cardinality(index) IN (0,12)),
 -- The strong months in a row around the strongest one, as calendar months.
 starts smallint CHECK(starts BETWEEN 1 AND 12),
 peak smallint CHECK(peak BETWEEN 1 AND 12),
 ends smallint CHECK(ends BETWEEN 1 AND 12),
 CONSTRAINT search_trend_season CHECK((season IN ('strong','mild'))=(num_nonnulls(starts,peak,ends)=3)
   AND num_nonnulls(starts,peak,ends) IN (0,3)),
 CONSTRAINT search_trend_measured UNIQUE(workspace_id,normalized,market,language,measured_at)
);
CREATE INDEX search_trend_age ON data.search_trend(measured_at);
ALTER TABLE data.search_trend ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.search_trend FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.search_trend TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY trend_read ON data.search_trend FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY not_deleted ON data.search_trend AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT id::text=ANY((SELECT app.trashed(app.module_site('keywords',false),'research.trend'))::text[]));
CREATE POLICY shared_trend ON data.search_trend AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT order_id::text||':keywordDiscovery'=ANY((SELECT data.withheld_market())::text[]));
CREATE POLICY worker_trend ON data.search_trend TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site())) WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
GRANT SELECT ON data.search_trend TO cf_app;
GRANT SELECT,INSERT ON data.search_trend TO cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.search_trend','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

CREATE FUNCTION data.trash_find_trend(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.phrase FROM data.search_trend t
 WHERE t.workspace_id=w AND t.id=data.trash_uuid(item) AND data.trash_manages(w,app.in_trash(w,'research.trend',item))
$$;
CREATE FUNCTION data.trash_erase_trend(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.search_trend WHERE workspace_id=w AND id=data.trash_uuid(item)
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('research.trend','site','keywords','data.trash_find_trend','data.trash_erase_trend',NULL,NULL);
REVOKE ALL ON FUNCTION data.trash_find_trend(uuid,text),data.trash_erase_trend(uuid,text) FROM PUBLIC;
