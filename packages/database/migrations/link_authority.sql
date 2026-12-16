-- Relative internal authority input on the same bounded reach read. Every
-- link entry now also carries one weight per target in target order. A pair
-- sums one contribution per placement and nofollow group:
-- placement (content 1, navigation 0.35, footer 0.2, other 0.5)
-- x rel (nofollow 0.2, otherwise 1) x min(1.5, 1+0.1*log2(occurrences)).
-- Templates expand through data.graph. The head occurrence and the stored
-- tail give exact nofollow counts. Compact and count-only edges carry the
-- head flags for every occurrence. Weights cover all edges without self links.
-- The caller removes ineligible sources and targets.
-- Eligible pages are successful HTML measurements of this run: status 200,
-- which always stores facts, an explicit noindex=false observation and no
-- render failure. Failed fetches keep a 4xx/5xx status without facts and
-- robots-blocked URLs are never fetched. Every parser version records noindex.
CREATE OR REPLACE FUNCTION data.insight_reach(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)>10000
 THEN RETURN jsonb_build_object('overflow',true); END IF;
 RETURN (WITH logical AS (
   SELECT e.src,e.dst,e.placement='content' AS content,
     CASE e.placement WHEN 'content' THEN 100 WHEN 'navigation' THEN 35 WHEN 'footer' THEN 20 ELSE 50 END AS place,
     e.amount,
     CASE WHEN e.extra IS NULL THEN CASE WHEN (coalesce(e.flags,0)&1)=1 THEN e.amount ELSE 0 END
     ELSE (coalesce(e.flags,0)&1)+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) x
       WHERE (coalesce((x->>'flags')::int,0)&1)=1) END AS nofollow
   FROM data.graph e WHERE e.workspace_id=w AND e.audit_id=a LIMIT 200001
 ), pairs AS (
   -- A single occurrence contributes placement x rel exactly, counted in
   -- integer thousandths. Only repeated or inconsistent entries take the exact
   -- numeric logarithm. Both sums are exact, so the result is order independent.
   -- Self pairs stay here only to count every logical link for the overflow.
   SELECT l.src,l.dst,count(*)::int AS entries,bool_or(l.content) AS content,
     coalesce(sum(l.place*CASE l.nofollow WHEN 0 THEN 10 ELSE 2 END)
       FILTER(WHERE l.amount=1 AND l.nofollow<=1),0) AS units,
     sum(l.place*0.01*(SELECT sum(g.factor*least(1.5,1+0.1*log(2,g.n::numeric)))
       FROM (VALUES (l.amount-l.nofollow,1.0),(l.nofollow,0.2)) g(n,factor) WHERE g.n>0))
       FILTER(WHERE (l.amount=1 AND l.nofollow<=1) IS NOT TRUE) AS exact
   FROM logical l GROUP BY l.src,l.dst
 ), grouped AS (
   -- Thousandths are already exact at four decimals and convert directly.
   SELECT p.src,sum(p.entries) AS entries,
     array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.src<>p.dst) AS targets,
     coalesce(array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.content AND p.src<>p.dst),'{}'::int[]) AS content,
     array_agg(coalesce(round(p.units*0.001+p.exact,4)::float8,p.units::float8/1000) ORDER BY p.dst)
       FILTER(WHERE p.src<>p.dst) AS weights
   FROM pairs p GROUP BY p.src
 ), measured AS (
   SELECT p.ordinal,p.facts->'fromSitemap'='true'::jsonb AS listed,p.facts->>'sitemap' AS sitemap,
     coalesce(p.status=200 AND p.facts->'noindex'='false'::jsonb AND NOT (p.facts ? 'renderFailure'),false) AS eligible
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a
 )
 SELECT CASE WHEN sum(g.entries)>200000 THEN jsonb_build_object('overflow',true)
 ELSE jsonb_build_object('overflow',false,
   'links',coalesce(jsonb_agg(jsonb_build_array(g.src,g.targets,g.content,g.weights) ORDER BY g.src)
     FILTER(WHERE g.targets IS NOT NULL),'[]'::jsonb),
   'listed',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.listed),'[]'::jsonb),
   'eligible',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.eligible),'[]'::jsonb),
   'sitemap',coalesce((SELECT bool_or(m.sitemap IN ('added','unchanged')) FROM measured m),false)
 ) END FROM grouped g);
END $$;
REVOKE ALL ON FUNCTION data.insight_reach(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_reach(uuid,uuid) TO cf_app;
