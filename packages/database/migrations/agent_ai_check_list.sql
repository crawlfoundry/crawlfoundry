-- Keep check_visible for every row, including checks without a website.
DO $$
DECLARE
  source text := pg_get_functiondef('data.list_checks(uuid,integer,integer,uuid,text,integer)'::regprocedure);
  marker constant text := 'c.workspace_id IS NOT DISTINCT FROM home';
BEGIN
  IF cardinality(string_to_array(source,marker)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of data.list_checks';
  END IF;
  EXECUTE replace(source,marker,$body$(c.workspace_id IS NOT DISTINCT FROM home
    OR (home IS NULL AND single IS NULL AND wanted IN ('mentions','brand','prompt')
        AND app.channel() IN ('api','mcp')))$body$);
END $$;
