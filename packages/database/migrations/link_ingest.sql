-- Linear link ingest. The previous edge insert filtered every link with a
-- NOT EXISTS against data.edge_template. Its cached plpgsql plan is chosen
-- while the table has no planner statistics and can rescan all stored
-- templates per link, so ingest grew quadratically with the audit.
-- Each call now resolves its templated sources once. Every distinct
-- navigation or footer source is probed through the full primary key, and
-- the hits form a jsonb object probed per link with a logarithmic key lookup.
-- The probe runs after the template insert. It therefore covers templates
-- created by this call and by earlier calls for the same audit exactly as
-- before, and a repeated template still fails on the primary key.
CREATE OR REPLACE FUNCTION data.store_links(w uuid,a uuid,links jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH blocks AS (
    SELECT (e->>'from')::int AS src, e->>'placement' AS place,
      jsonb_agg(e-'from' ORDER BY (e->>'to')::int) AS contents
    FROM jsonb_array_elements(links) e WHERE e->>'placement' IN ('navigation','footer')
    GROUP BY 1,2
 ), normalized AS (
    SELECT src,place,min(src) OVER (PARTITION BY place,contents) AS exemplar FROM blocks
 )
 INSERT INTO data.edge_template(workspace_id,audit_id,src,placement,exemplar)
 SELECT w,a,src,place,exemplar FROM normalized WHERE src<>exemplar;

 WITH sources AS (
    SELECT DISTINCT (e->>'from')::int AS src, e->>'placement' AS place
    FROM jsonb_array_elements(links) e WHERE e->>'placement' IN ('navigation','footer')
 ), templated AS MATERIALIZED (
    -- LIMIT keeps each probe a parameterized primary key lookup. A plain join
    -- could again be planned as a scan of every stored template.
    SELECT coalesce(jsonb_object_agg(s.src||':'||s.place,true),'{}'::jsonb) AS keys
    FROM sources s CROSS JOIN LATERAL (
      SELECT FROM data.edge_template t WHERE t.workspace_id=w AND t.audit_id=a
        AND t.src=s.src AND t.placement=s.place LIMIT 1
    ) hit
 )
 INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor)
 SELECT w,a,(e->>'from')::int,(e->>'to')::int,e->>'placement',n,
   (head->>'flags')::smallint,head->>'anchor',head->>'requested',
   CASE WHEN n>1 AND copies IS NOT TRUE THEN items-0 END,
   CASE WHEN copies THEN head ? 'emptyAnchor' ELSE (head->>'emptyAnchor')::boolean END
 FROM templated, jsonb_array_elements(links) e
 CROSS JOIN LATERAL (VALUES (e->'occurrences',e#>'{occurrences,0}',jsonb_array_length(e->'occurrences')))
   edge(items,head,n)
 CROSS JOIN LATERAL (
   SELECT bool_and(item=head) AS copies FROM jsonb_array_elements(items) item
   WHERE n>1 AND (NOT head ? 'emptyAnchor' OR head->'emptyAnchor'='true'::jsonb)
 ) repeated
 -- IS NOT TRUE keeps links without a usable key, as the anti-join did.
 WHERE (templated.keys ? ((e->>'from')::int||':'||(e->>'placement'))) IS NOT TRUE;
END $$;
