-- Area imports use the interactive keyword permission. They never enter
-- keyword readings, campaign admission, reader grants or public reports.
CREATE OR REPLACE FUNCTION data.document_module(label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label WHEN 'traffic' THEN 'monitoring' WHEN 'search' THEN 'googleSearch'
 WHEN 'competitor' THEN 'competition' WHEN 'links' THEN 'backlinks'
 WHEN 'prompt' THEN 'visibility' WHEN 'answer' THEN 'visibility'
 WHEN 'profile' THEN 'knowledge' WHEN 'note' THEN 'knowledge'
 WHEN 'report' THEN 'reports' WHEN 'review' THEN 'content'
 WHEN 'domainSnapshot' THEN 'keywords' WHEN 'marketLinks' THEN 'backlinks'
 WHEN 'areaMeasurement' THEN 'keywords' END
$$;

-- Group by the search context and area. Point comparisons additionally
-- check the coordinates and the available depth at each observation.
CREATE FUNCTION data.area_scope(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT value - ARRAY['observedAt','points','rivals']
$$;
GRANT EXECUTE ON FUNCTION data.area_scope(jsonb) TO cf_app;

CREATE FUNCTION data.guard_area_measurement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 value jsonb:=NEW.body;
 lat float8:=(value#>>'{center,lat}')::float8;
 lon float8:=(value#>>'{center,lon}')::float8;
 radius int:=(value->>'radiusM')::int;
 depth int:=(value->>'depth')::int;
 pts jsonb:=value->'points';
BEGIN
 IF TG_OP='UPDATE' OR app.module_site('keywords',true) IS DISTINCT FROM NEW.workspace_id
    OR NOT EXISTS(SELECT FROM app.workspace WHERE id=NEW.workspace_id AND domain=value->>'domain')
    OR (value->>'kind'=NEW.kind AND octet_length(value::text)<=1100000
      AND jsonb_typeof(value->'observedAt')='number'
      AND (value->>'observedAt')::bigint BETWEEN 631152000000 AND floor(extract(epoch FROM clock_timestamp())*1000)
      AND jsonb_typeof(value->'source')='string' AND length(btrim(value->>'source')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'sourceVersion')='string' AND length(btrim(value->>'sourceVersion')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'phrase')='string' AND length(btrim(value->>'phrase')) BETWEEN 1 AND 180
      AND value#>>'{market,engine}'='google' AND value#>>'{market,device}' IN ('desktop','mobile')
      AND value#>>'{market,market}' IN ('DE','AT','CH','GB','US','CA','AU','IE')
      AND value#>>'{market,language}' IN ('de','en')
      AND jsonb_typeof(value#>'{market,location}')='string' AND length(btrim(value#>>'{market,location}')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'depth')='number' AND depth BETWEEN 1 AND 100
      AND jsonb_typeof(value->'radiusM')='number' AND radius BETWEEN 1 AND 100000
      AND jsonb_typeof(value#>'{center,lat}')='number' AND lat BETWEEN -90 AND 90
      AND jsonb_typeof(value#>'{center,lon}')='number' AND lon>=-180 AND lon<180
      AND (abs(lat)<90 OR lon=0)
      AND jsonb_array_length(value->'rivals')<=4 AND jsonb_array_length(pts) BETWEEN 1 AND 225
    ) IS DISTINCT FROM true
 THEN RAISE insufficient_privilege; END IF;

 IF EXISTS(SELECT FROM data.document d WHERE d.workspace_id=NEW.workspace_id AND d.kind=NEW.kind
     AND d.body->'observedAt'=value->'observedAt' AND data.area_scope(d.body)=data.area_scope(value))
    OR EXISTS(
      WITH domains AS (
        SELECT host,idx FROM jsonb_array_elements_text(jsonb_build_array(value->'domain') || (value->'rivals'))
        WITH ORDINALITY AS domain(host,idx)
      )
      SELECT FROM domains a WHERE a.host IS NULL OR length(a.host)>253
        OR a.host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$'
        OR a.host ~ '\.(local|localhost|internal|onion)$'
        OR EXISTS(SELECT FROM domains b WHERE b.idx<>a.idx
          AND (a.host=b.host OR right(a.host,length(b.host)+1)='.'||b.host)))
    OR EXISTS(SELECT FROM jsonb_array_elements(pts) p GROUP BY p->'lat',p->'lon' HAVING count(*)>1)
    OR EXISTS(
      SELECT FROM jsonb_array_elements(pts) p
      CROSS JOIN LATERAL (VALUES ((p->>'lat')::float8,(p->>'lon')::float8)) c(x,y)
      WHERE (jsonb_typeof(p->'lat')='number' AND x BETWEEN -90 AND 90
        AND jsonb_typeof(p->'lon')='number' AND y>=-180 AND y<180 AND (abs(x)<90 OR y=0)
        AND sin(radians(x-lat)/2)^2 + cos(radians(lat))*cos(radians(x))*sin(radians(y-lon)/2)^2
          <=sin(radius/(2*6371008.8))^2
        AND CASE WHEN p->'urls'='null'::jsonb THEN true ELSE
          jsonb_array_length(p->'urls') BETWEEN 1 AND depth AND NOT EXISTS(
            SELECT FROM jsonb_array_elements_text(p->'urls') u
            GROUP BY u HAVING count(*)>1 OR u IS NULL OR length(u)>1024 OR u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$'
          ) END
      ) IS DISTINCT FROM true)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
EXCEPTION WHEN data_exception THEN RAISE insufficient_privilege;
END $$;
CREATE TRIGGER area_measurement BEFORE INSERT OR UPDATE ON data.document
 FOR EACH ROW WHEN (NEW.kind='areaMeasurement' AND session_user='cf_app')
 EXECUTE FUNCTION data.guard_area_measurement();
