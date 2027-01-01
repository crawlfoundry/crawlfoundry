-- Filter before paging. Keep the existing access checks and the five-argument reader.
DO $events$
DECLARE source text:=pg_get_functiondef('app.site_events(uuid,bigint,text,bigint,integer)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.site_events(w uuid,','app.filtered_site_events(w uuid, wanted text,'),
   ('WHERE (x.at,x.id)>','WHERE (wanted IS NULL OR x.kind=wanted) AND (x.at,x.id)>')
 ) v(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of app.site_events';
   END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $events$;
REVOKE ALL ON FUNCTION app.filtered_site_events(uuid,text,bigint,text,bigint,integer) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.filtered_site_events(uuid,text,bigint,text,bigint,integer) TO cf_app;
