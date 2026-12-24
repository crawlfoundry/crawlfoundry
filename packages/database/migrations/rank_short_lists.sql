-- A result list that is shorter than ordered and has no proven end counts up to
-- its last organic result (docs/providers.md). Cloud orders keep such a part too,
-- not only orders on the operator's own account. A part is never charged: units
-- counts complete rows only.
--
-- The evidence of a list are the organic places it names. A place whose owner could
-- not be read counts as named. An inferred end of the list never adds to it.
CREATE FUNCTION data.rank_evidence(reading jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ((SELECT count(*) FROM jsonb_array_elements(
     CASE WHEN jsonb_typeof(reading->'results')='array' THEN reading->'results' ELSE '[]' END) e
   WHERE jsonb_typeof(e->'organic')='number')
  +CASE WHEN jsonb_typeof(reading->'unknown')='array' THEN jsonb_array_length(reading->'unknown') ELSE 0 END)::integer
$$;
REVOKE ALL ON FUNCTION data.rank_evidence(jsonb) FROM PUBLIC;

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.publish_keywords(jobs.keyword_order,jsonb,bigint)',
    $old$OR (j.plan#>'{rates,direct}' IS NOT NULL AND x->'complete'='false'::jsonb$old$,
    $new$OR (x->'complete'='false'::jsonb$new$),
   ('jobs.publish_keywords(jobs.keyword_order,jsonb,bigint)',
    $old$AND (x#>>'{value,depth}')::int=jsonb_array_length(x#>'{value,results}')))$old$,
    $new$AND (x#>>'{value,depth}')::int=data.rank_evidence(x->'value')))$new$)
 ) changes(signature,prior,replacement) LOOP
   definition:=replace(pg_get_functiondef(r.signature::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected short list marker in %',r.signature;
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
