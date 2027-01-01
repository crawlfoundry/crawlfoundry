-- SQL-owned queue and page cache. Old jobs start with their admission time.
ALTER TABLE jobs.knowledge_analysis ADD COLUMN progress_at bigint;
ALTER TABLE data.knowledge_page ADD COLUMN retry_at bigint;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- The oldest waiting group is next. A retry or a lease is not completed work.
   ('jobs.next_knowledge()',
    $a$ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED$a$,
    $b$ORDER BY greatest(created_at,progress_at,lease_until),id LIMIT 1 FOR UPDATE SKIP LOCKED$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',
    $a$processed=processed+n,$a$,
    $b$progress_at=CASE WHEN n>0 THEN billing.now_ms() ELSE progress_at END,processed=processed+n,$b$),
   ('jobs.close_company_briefs()',
    $a$greatest(x.created_at,coalesce(x.lease_until,0))$a$,
    $b$greatest(x.created_at,x.progress_at,x.lease_until)$b$),
   -- A group may have finished while cleanup waited for the row lock.
   ('jobs.close_company_briefs()',
    $a$lost:=a.sent;$a$,
    $b$IF greatest(a.created_at,a.progress_at,a.lease_until)>billing.now_ms()-7200000 THEN CONTINUE; END IF;
     lost:=a.sent;$b$),

   -- Failed reads go behind usable pages for a day. Keep any paid fingerprint.
   ('jobs.knowledge_pages(uuid)',
    $a$AND u.id=p.url_id$a$,
    $b$AND u.id=p.url_id
     LEFT JOIN data.knowledge_page k ON k.workspace_id=p.workspace_id AND k.page=u.path$b$),
   ('jobs.knowledge_pages(uuid)',
    $a$EXISTS(SELECT FROM data.knowledge_page k
       WHERE k.workspace_id=p.workspace_id AND k.page=u.path)$a$,
    $b$CASE WHEN k.retry_at>billing.now_ms() THEN 2
       WHEN k.page IS NULL OR k.retry_at IS NOT NULL THEN 0 ELSE 1 END,k.retry_at NULLS FIRST$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',
    $a$IF unknown THEN ending:='failed';$a$,
    $b$IF may AND n>0 THEN
   WITH current_pages AS (
     SELECT p.path,EXISTS(SELECT FROM jsonb_array_elements(batch->'unreadable') e
       WHERE e->>'path'=p.path) AS failed
     FROM jsonb_array_elements_text(a.plan->'paths') WITH ORDINALITY p(path,ord)
     WHERE p.ord BETWEEN a.processed+1 AND a.processed+n
   ), recovered AS (
     UPDATE data.knowledge_page k SET retry_at=NULL FROM current_pages p
     WHERE k.workspace_id=w AND k.page=p.path AND k.retry_at IS NOT NULL AND NOT p.failed
   )
   INSERT INTO data.knowledge_page(workspace_id,page,fingerprint,retry_at)
     SELECT w,p.path,'',billing.now_ms()+86400000 FROM current_pages p WHERE p.failed
     ON CONFLICT(workspace_id,page) DO UPDATE SET retry_at=excluded.retry_at;
 END IF;
 IF unknown THEN ending:='failed';$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
