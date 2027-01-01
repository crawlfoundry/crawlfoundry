-- A chat answers about the original website. What somebody merely opened there is no reason to refuse.
DO $$
DECLARE
 source text:=pg_get_functiondef('app.empty_domain(app.workspace)'::regprocedure);
 marker text:=$old$AND app.empty_domain_data(s)$old$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected empty_domain definition';
 END IF;
 EXECUTE replace(source,marker,marker||$new$
   AND NOT EXISTS(SELECT FROM app.chat WHERE workspace_id=s.id)$new$);
END $$;
