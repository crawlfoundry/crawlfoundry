-- pg_timezone_names reads every zone file on each use, which took about a quarter
-- of a second for each saved schedule. Names without digits cannot be POSIX rules,
-- so for them it is enough that PostgreSQL finds the zone. All others stay exact.
CREATE FUNCTION app.known_time_zone(zone text) RETURNS boolean
LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF zone='UTC' OR zone ~ '^[A-Z][a-z]+(/[A-Z][a-z][A-Za-z_-]*){1,2}$' THEN
   PERFORM now() AT TIME ZONE zone;
   RETURN true;
 END IF;
 RETURN EXISTS(SELECT FROM pg_timezone_names WHERE name=zone);
EXCEPTION WHEN invalid_parameter_value THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.known_time_zone(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.known_time_zone(text) TO cf_app,cf_worker;

DO $zones$
DECLARE entry record; definition text;
BEGIN
 FOR entry IN SELECT * FROM (VALUES
   ('jobs.valid_automation_rhythm(jsonb)',
    $t$EXISTS(SELECT FROM pg_catalog.pg_timezone_names z WHERE z.name=rhythm->>'timezone')$t$,
    $t$app.known_time_zone(rhythm->>'timezone')$t$),
   ('app.set_time_zone(uuid,text)',
    'NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone)','NOT app.known_time_zone(zone)'),
   ('billing.monthly_limit(uuid,text,integer,integer,text)',
    'NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone_name)','NOT app.known_time_zone(zone_name)')
  ) x(name,prior,next) LOOP
   definition:=pg_get_functiondef(entry.name::regprocedure);
   IF cardinality(string_to_array(definition,entry.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected time zone check'; END IF;
   EXECUTE replace(definition,entry.prior,entry.next);
 END LOOP;
END $zones$;
