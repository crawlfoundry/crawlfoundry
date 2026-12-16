-- Historical count-only edges have NULL extra AND NULL empty_anchor. Once
-- empty_anchor was introduced every repeated edge also stored an extra array.
-- For amount > 1, NULL extra with a known boolean can therefore encode exact
-- copies. TRUE means emptyAnchor:true, FALSE means the key was omitted.
-- Explicit false/null and mixed observations keep their original arrays.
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

 INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor)
 SELECT w,a,(e->>'from')::int,(e->>'to')::int,e->>'placement',n,
   (head->>'flags')::smallint,head->>'anchor',head->>'requested',
   CASE WHEN n>1 AND copies IS NOT TRUE THEN items-0 END,
   CASE WHEN copies THEN head ? 'emptyAnchor' ELSE (head->>'emptyAnchor')::boolean END
 FROM jsonb_array_elements(links) e
 CROSS JOIN LATERAL (VALUES (e->'occurrences',e#>'{occurrences,0}',jsonb_array_length(e->'occurrences')))
   edge(items,head,n)
 CROSS JOIN LATERAL (
   SELECT bool_and(item=head) AS copies FROM jsonb_array_elements(items) item
   WHERE n>1 AND (NOT head ? 'emptyAnchor' OR head->'emptyAnchor'='true'::jsonb)
 ) repeated
 WHERE NOT EXISTS(
   SELECT FROM data.edge_template t WHERE t.workspace_id=w AND t.audit_id=a
     AND t.src=(e->>'from')::int AND t.placement=e->>'placement'
 );
END $$;

-- Reconstruct only the projected tail. Counts and topology need no expansion.
CREATE OR REPLACE VIEW data.graph WITH (security_invoker=true) AS
 SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,
   CASE WHEN compact THEN to_jsonb(array_fill(
     jsonb_build_object('flags',flags,'anchor',anchor,'requested',requested)
       || CASE WHEN empty_anchor THEN '{"emptyAnchor":true}'::jsonb ELSE '{}'::jsonb END,
     ARRAY[amount-1])) ELSE extra END AS extra,
   CASE WHEN compact THEN nullif(empty_anchor,false) ELSE empty_anchor END AS empty_anchor
 FROM (
   SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor
   FROM data.audit_edge
   UNION ALL
   SELECT r.workspace_id,r.audit_id,r.src,e.dst,e.placement,e.amount,e.flags,e.anchor,e.requested,e.extra,e.empty_anchor
   FROM data.edge_template r JOIN data.audit_edge e ON e.workspace_id=r.workspace_id
     AND e.audit_id=r.audit_id AND e.src=r.exemplar AND e.placement=r.placement
 ) edges
 CROSS JOIN LATERAL (VALUES (amount>1 AND extra IS NULL AND empty_anchor IS NOT NULL)) encoding(compact);
