-- Keep the last human editor private. Only the relationship to the reader leaves SQL.
ALTER TABLE data.knowledge_claim ADD COLUMN edited_by text;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.review_claim(uuid,jsonb,uuid,text,text,text)',$a$updated_at,read_at,gone)$a$,
    $b$updated_at,read_at,gone,edited_by)$b$),
   ('data.review_claim(uuid,jsonb,uuid,text,text,text)',$a$same.id IS NULL AND coalesce(before.gone,false));$a$,
    $b$same.id IS NULL AND coalesce(before.gone,false),
       CASE WHEN entry->>'edited'='true' THEN app.config('actor') ELSE coalesce(same.edited_by,before.edited_by) END);$b$),
   ('data.review_claim(uuid,jsonb,uuid,text,text,text)',$a$signature=data.claim_key(content),state=decision$a$,
    $b$edited_by=CASE WHEN entry->>'edited'='true' THEN app.config('actor') ELSE edited_by END,
   signature=data.claim_key(content),state=decision$b$),
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$'validUntil',s.until_day,$a$,
    $b$'validUntil',s.until_day,'edit',(SELECT CASE WHEN app.channel()='app' AND c.edited_by=app.config('actor')
      THEN 'mine' ELSE 'other' END FROM data.knowledge_claim c
      WHERE c.workspace_id=w AND c.id=s.claim AND c.edited_by IS NOT NULL),$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$c.document_id IS NULL AND (batch->'fingerprints') ? c.page$a$,
    $b$c.document_id IS NULL AND c.edited_by IS NULL AND (batch->'fingerprints') ? c.page$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$c.document_id IS NULL AND c.page IN (SELECT path FROM lost)$a$,
    $b$c.document_id IS NULL AND c.edited_by IS NULL AND c.page IN (SELECT path FROM lost)$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$SET gone=(batch->'gone') ? c.id::text
   WHERE c.workspace_id=w AND c.state='confirmed'$a$,
    $b$SET gone=(batch->'gone') ? c.id::text
   WHERE c.workspace_id=w AND (c.state='confirmed' OR (c.state='proposed' AND c.edited_by IS NOT NULL))$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$SET gone=true WHERE c.workspace_id=w AND c.state='confirmed'$a$,
    $b$SET gone=true WHERE c.workspace_id=w AND (c.state='confirmed' OR (c.state='proposed' AND c.edited_by IS NOT NULL))$b$),
   ('data.knowledge_entries(uuid,boolean,uuid)',$a$c.read_at,false,c.id,c.replaces$a$,
    $b$c.read_at,c.gone,c.id,c.replaces$b$),
   ('jobs.knowledge_pages(uuid)',$a$SELECT u.path,row_number()$a$,
    $b$SELECT u.path,p.facts#>>'{technical,lang}' AS lang,row_number()$b$),
   ('jobs.knowledge_pages(uuid)',$a$'paths',coalesce((
   SELECT jsonb_agg(x.path ORDER BY x.place)$a$,
    $b$'pages',coalesce((
   SELECT jsonb_agg(jsonb_build_object('path',x.path,'lang',x.lang) ORDER BY x.place)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
