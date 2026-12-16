-- One bounded reachability read for dense link inventories. Return only run-local
-- ordinals grouped by source page: distinct other targets and the subset linked
-- from content. Navigation and footer templates expand through data.graph. More
-- than 200000 logical links or 10000 pages only report an overflow marker.
CREATE FUNCTION data.insight_reach(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)>10000
 THEN RETURN jsonb_build_object('overflow',true); END IF;
 RETURN (WITH logical AS MATERIALIZED (
   SELECT e.src,e.dst,e.placement='content' AS content FROM data.graph e
   WHERE e.workspace_id=w AND e.audit_id=a LIMIT 200001
 ), grouped AS (
   SELECT l.src,array_agg(DISTINCT l.dst ORDER BY l.dst) AS targets,
     coalesce(array_agg(DISTINCT l.dst ORDER BY l.dst) FILTER(WHERE l.content),'{}'::int[]) AS content
   FROM logical l WHERE l.src<>l.dst GROUP BY l.src
 ), measured AS (
   SELECT p.ordinal,p.facts->'fromSitemap'='true'::jsonb AS listed,p.facts->>'sitemap' AS sitemap
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a
 )
 SELECT CASE WHEN (SELECT count(*) FROM logical)>200000 THEN jsonb_build_object('overflow',true)
 ELSE jsonb_build_object('overflow',false,
   'links',coalesce((SELECT jsonb_agg(jsonb_build_array(g.src,g.targets,g.content) ORDER BY g.src) FROM grouped g),'[]'::jsonb),
   'listed',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.listed),'[]'::jsonb),
   'sitemap',coalesce((SELECT bool_or(m.sitemap IN ('added','unchanged')) FROM measured m),false)
 ) END);
END $$;
REVOKE ALL ON FUNCTION data.insight_reach(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_reach(uuid,uuid) TO cf_app;
