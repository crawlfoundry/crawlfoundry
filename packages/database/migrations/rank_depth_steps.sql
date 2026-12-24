-- Rankings and result lists can be measured in steps of ten, not only 10 or 100.
-- Prices stay per page of ten results (packages/core/src/keyword-quote.ts).
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.valid_automation_scope(text,jsonb)',$old$'^(10|100)$'$old$,$new$'^([1-9]0|100)$'$new$),
   ('jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb)',
    $old$terms#>>'{quote,depth}' IN ('10','100')$old$,$new$terms#>>'{quote,depth}' ~ '^([1-9]0|100)$'$new$)
 ) changes(signature,prior,replacement) LOOP
   definition:=replace(pg_get_functiondef(r.signature::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected ranking depth in %',r.signature;
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
