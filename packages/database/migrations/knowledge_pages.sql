-- Keep the ten-page dispatch unit. Only the number of units grows.
DO $$
DECLARE old_name name; edit record; source text;
BEGIN
 SELECT conname INTO STRICT old_name FROM pg_constraint
 WHERE conrelid='jobs.knowledge_analysis'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%jsonb_array_length%plan%paths%100%';
 EXECUTE format('ALTER TABLE jobs.knowledge_analysis DROP CONSTRAINT %I',old_name);
 ALTER TABLE jobs.knowledge_analysis ADD CONSTRAINT knowledge_analysis_paths
   CHECK (jsonb_array_length(plan->'paths') BETWEEN 1 AND 500);

 FOR edit IN SELECT * FROM (VALUES
   ('jobs.knowledge_pages(uuid)',$a$ORDER BY u.path<>'/',p.incoming DESC,p.ordinal$a$,
    $b$ORDER BY EXISTS(SELECT FROM data.knowledge_page k
       WHERE k.workspace_id=p.workspace_id AND k.page=u.path),u.path<>'/',p.incoming DESC,p.ordinal$b$),
   ('jobs.knowledge_pages(uuid)','ORDER BY place LIMIT 300','ORDER BY place LIMIT 1500'),
   ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
    $a$p_path='text/knowledge' AND part BETWEEN 1 AND 10 AND NOT EXISTS$a$,
    $b$p_path='text/knowledge' AND part BETWEEN 1 AND 50 AND NOT EXISTS$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
