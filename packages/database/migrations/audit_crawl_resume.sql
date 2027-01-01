-- The admitted render job already caps the chosen page limit at 50 (render_sampling.sql).
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.persist_pages(uuid,jsonb)',
    $a$a.pages_checked BETWEEN 1 AND LEAST(10,(j.input->>'pageLimit')::integer)$a$,
    $b$(j.input->>'pageLimit')::integer BETWEEN 1 AND 50
         AND a.pages_checked BETWEEN 1 AND (j.input->>'pageLimit')::integer$b$),
   ('data.store_crawl_log(uuid,jsonb)',
    $a$jsonb_typeof(doc->'paused') IS DISTINCT FROM 'number' OR jsonb_typeof(doc->'throttled') IS DISTINCT FROM 'number'$a$,
    $b$NOT ((jsonb_typeof(doc->'paused') IS NOT DISTINCT FROM 'number'
            AND jsonb_typeof(doc->'throttled') IS NOT DISTINCT FROM 'number')
       OR (a.coverage='partial' AND doc->'paused' IS NOT DISTINCT FROM 'null'::jsonb
            AND doc->'throttled' IS NOT DISTINCT FROM 'null'::jsonb
            AND EXISTS(SELECT FROM jobs.audit_crawl c WHERE c.workspace_id=j.workspace_id AND c.operation_id=j.id
              AND c.entry ? 'observation' AND NOT c.entry ? 'throttle')))$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Only an incomplete run may lack both totals. Keep every other log constraint.
ALTER TABLE data.audit DROP CONSTRAINT audit_crawl_log,
 ADD CONSTRAINT audit_crawl_log CHECK (
   ((crawl_mode IS NULL)=(crawl_paused IS NULL) OR (coverage='partial' AND crawl_paused IS NULL))
   AND (crawl_paused IS NULL)=(crawl_throttled IS NULL) AND (crawl_mode IS NOT NULL OR crawl_stop IS NULL)
   AND (crawl_mode IS NULL OR crawl_mode IN ('links','sitemap','list'))
   AND (crawl_stop IS NULL OR crawl_stop IN ('limit','time','throttled','unreachable','skipped'))
   AND (crawl_paused IS NULL OR crawl_paused BETWEEN 0 AND 86400000)
   AND (crawl_throttled IS NULL OR crawl_throttled BETWEEN 0 AND 1000000)
   AND (crawl_mode IS NULL)=(crawl_blocked IS NULL) AND (crawl_mode IS NULL)=(crawl_blocked_paths IS NULL)
   AND (crawl_blocked IS NULL OR crawl_blocked BETWEEN 0 AND 1000000)
   AND (crawl_blocked_paths IS NULL OR (cardinality(crawl_blocked_paths)<=least(4,crawl_blocked)
     AND array_position(crawl_blocked_paths,NULL) IS NULL))
   AND (crawl_sitemap_unchecked IS NULL OR (crawl_mode IS NOT NULL AND crawl_sitemap_unchecked BETWEEN 0 AND 1000000)));
