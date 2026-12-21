ALTER TABLE jobs.area_schedule DROP CONSTRAINT area_schedule_shape,
 ADD CONSTRAINT area_schedule_shape CHECK (
   jsonb_typeof(config)='object'
   AND octet_length(config::text)<=32768
   AND jsonb_typeof(config->'location')='string'
   AND length(btrim(config->>'location')) BETWEEN 2 AND 64
   AND config->>'engine'='google'
   AND config->>'market' IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT')
   AND config->>'language' IN ('de','en')
   AND (config#>>'{center,lat}')::float8 BETWEEN -80 AND 80
   AND (config#>>'{center,lon}')::float8>=-180 AND (config#>>'{center,lon}')::float8<180
   AND (config->>'radiusM')::int BETWEEN 500 AND 100000
   AND config->>'grid' IN ('ring9','3x3','5x5','7x7','9x9','11x11','13x13','15x15')
   AND jsonb_array_length(config->'keywords') BETWEEN 1 AND 20
   AND jsonb_array_length(config->'devices') BETWEEN 1 AND 2
   AND (config->>'depth')::int IN (10,20,30,100)
   AND points_count BETWEEN 9 AND 225
   AND units_per_run BETWEEN 9 AND 9000
 );

-- The worker compares the entire card, then checks each ticket by depth.
-- Derive the additional ceilings from the approved single-page rate.
CREATE FUNCTION jobs.area_rates(card jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT card || jsonb_build_object(
   'serp20',trim_scale((card->>'serp10')::numeric*2)::text,
   'serp30',trim_scale((card->>'serp10')::numeric*3)::text)
$$;
REVOKE ALL ON FUNCTION jobs.area_rates(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.area_rates(jsonb) TO cf_app,cf_worker;

UPDATE jobs.area_schedule SET approved_rates=jobs.area_rates(approved_rates)
 WHERE approved_rates IS NOT NULL;
