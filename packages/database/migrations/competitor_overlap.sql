-- PostgreSQL's least ignores nulls. Apply the fallback before the cap.
DO $change$
DECLARE
 definition text:=pg_get_functiondef('data.competitor_discover(uuid)'::regprocedure);
 marker text:='least(10000,(r.shared*10000/nullif(m.keywords,0)))';
BEGIN
 IF cardinality(string_to_array(definition,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected competitor_discover definition';
 END IF;
 EXECUTE replace(definition,marker,'least(10000,coalesce(r.shared*10000/nullif(m.keywords,0),0))');
END
$change$;

UPDATE data.competitor SET overlap=0 WHERE shared=0 AND overlap>0;
