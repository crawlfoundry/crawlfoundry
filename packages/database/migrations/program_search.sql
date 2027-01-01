-- Only text searches may use a connection. Reopening targets stays personal.
DO $$
DECLARE edit record; source text;
 marker text:='app.search_person(w) IS NOT NULL';
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.search_pages(uuid,text,uuid[],integer)',
    $a$app.grant_allows(w,'content','read') AND app.grant_allows(w,'keywords','read')$a$),
   ('data.search_tasks(uuid,text,uuid[],jsonb,integer)',
    $a$app.grant_allows(w,'actions','read')$a$)
 ) v(routine,rights) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,marker,'('||marker||$guard$ OR (
     ids IS NULL AND char_length(q) BETWEEN 2 AND 100
     AND (page_no IS NULL OR page_no BETWEEN 1 AND 10000)
     AND app.channel() IN ('api','mcp') AND app.config('credential')::jsonb->>'right'='read'
     AND app.permits(w,false) AND app.grant_allows(w,'sites','read')
     AND $guard$||edit.rights||'))');
 END LOOP;
END $$;
