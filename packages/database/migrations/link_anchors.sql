-- Most frequent internal link labels for the complete filtered selection.
-- Additive. Signature, security, errors, version limits and all previous fields
-- of link_review.sql stay unchanged. The summary reads only the stored,
-- already redacted label of each occurrence from the filtered groups, before
-- pagination, so it is identical on every page. A missing label is never
-- reported as empty unless the current parser confirmed it.
CREATE OR REPLACE FUNCTION data.insight_links(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE selected int; focus_path text; current_parser boolean; canonicals_measured boolean; http_measured boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR (focus IS NULL)<>(side IS NULL) OR side NOT IN ('in','out')
   OR area NOT IN ('content','navigation','footer')
   OR relation IS NULL OR relation NOT IN ('all','broken','redirect','nofollow','noindex','canonical','empty','weak','sponsored','ugc')
 THEN RAISE insufficient_privilege; END IF;
 IF focus IS NOT NULL THEN
   SELECT p.ordinal,u.path INTO selected,focus_path FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=focus;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 SELECT rule_version>=3,source<>'export' INTO current_parser,http_measured FROM data.audit WHERE workspace_id=w AND id=a;
 SELECT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND facts ? 'technical')
   INTO canonicals_measured;
 -- Count other observed source URLs across the entire run. A repeated menu,
 -- multiple anchors and the current table filters must not change this count.
 -- Incoming links of one selected page only need that target's count.
 RETURN (WITH sources AS (
   SELECT dst,count(DISTINCT src) AS pages FROM data.graph
   WHERE workspace_id=w AND audit_id=a AND src<>dst AND (side IS DISTINCT FROM 'in' OR dst=selected) GROUP BY dst
 ), grouped AS MATERIALIZED (
   -- Group occurrences on page ordinals before any URL or page fact is attached.
   -- An ordinal identifies exactly one URL of the run and every target column
   -- depends only on the page pair, so these are the same groups as before.
   SELECT e.src,e.dst,e.placement,occ.anchor,CASE WHEN http_measured THEN occ.requested END AS requested,occ.flags,
     CASE WHEN current_parser THEN coalesce(occ.empty_anchor,false) END AS empty_anchor,count(*) AS amount
   FROM data.graph e
   CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested,e.empty_anchor
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean FROM jsonb_array_elements(e.extra) x
   ) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (area IS NULL OR e.placement=area)
     AND (focus IS NULL OR CASE side WHEN 'in' THEN e.dst ELSE e.src END=selected)
   GROUP BY 1,2,3,4,5,6,7
 ), pages AS MATERIALIZED (
   -- One row per linked page. Page facts are read once instead of once per occurrence.
   SELECT p.ordinal,p.url_id,u.path,strpos(lower(u.path),lower(needle))>0 AS found,
     CASE WHEN http_measured THEN p.status END AS status,
     CASE WHEN current_parser THEN (p.facts->>'noindex')::boolean END AS noindex,
     CASE WHEN p.facts#>>'{technical,canonical}' IN ('internal','external')
       THEN p.facts#>>'{technical,canonical}' END AS canonical,
     p.facts#>>'{technical,canonicalPath}' AS canonical_path,
     coalesce(sources.pages,0) AS source_pages,
     coalesce(sources.pages=1 AND p.ordinal<>0 AND p.status=200,false) AS single_source
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   LEFT JOIN sources ON sources.dst=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a
     -- Skip the endpoint list on a site-wide query. The two joins in observed
     -- already select the participating pages. A custom plan folds this branch.
     AND (focus IS NULL OR p.ordinal IN (SELECT src FROM grouped UNION SELECT dst FROM grouped))
 ), observed AS MATERIALIZED (
   SELECT g.*,t.status,t.noindex,t.canonical,t.single_source AND g.src<>g.dst AS weak
   FROM grouped g
   JOIN pages s ON s.ordinal=g.src
   JOIN pages t ON t.ordinal=g.dst
   WHERE needle IS NULL OR s.found OR t.found
     OR strpos(lower(g.anchor),lower(needle))>0 OR strpos(lower(g.requested),lower(needle))>0
 ), groups AS NOT MATERIALIZED (
   SELECT * FROM observed
   WHERE CASE relation WHEN 'broken' THEN status>=400 WHEN 'nofollow' THEN (flags&1)=1
     WHEN 'sponsored' THEN (flags&2)=2 WHEN 'ugc' THEN (flags&4)=4
     WHEN 'redirect' THEN requested IS NOT NULL WHEN 'noindex' THEN noindex
     WHEN 'canonical' THEN canonical IS NOT NULL WHEN 'weak' THEN weak
     WHEN 'empty' THEN empty_anchor ELSE true END
 ), portion AS (
   -- Bounded sort of the requested page. URLs are joined only for ordering and output.
   SELECT g.*,s.url_id AS source_id,s.path AS source_path,t.url_id AS target_id,t.path AS target_path,
     t.canonical_path,t.source_pages
   FROM groups g
   JOIN pages s ON s.ordinal=g.src
   JOIN pages t ON t.ordinal=g.dst
   ORDER BY s.path COLLATE "C",t.path COLLATE "C",g.placement,g.anchor COLLATE "C",g.requested COLLATE "C",g.flags,g.empty_anchor
   LIMIT 20 OFFSET (page_number-1)*20
 ), labels AS MATERIALIZED (
   -- Exact equality of stored labels. Byte order keeps ties independent of the database locale.
   -- Ordinals identify source and target URLs one to one.
   SELECT g.anchor COLLATE "C" AS label,sum(g.amount) AS occurrences,
     count(DISTINCT g.src) AS source_count,count(DISTINCT g.dst) AS target_count
   FROM groups g WHERE g.anchor<>'' GROUP BY 1
 )
 SELECT jsonb_build_object('total',count(*),'occurrences',coalesce(sum(amount),0),
   'broken',coalesce(sum(amount) FILTER(WHERE status>=400),0),'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
   'redirects',coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0),
   -- Occurrences before the relation filter.
   'distribution',(SELECT jsonb_build_object(
     'all',coalesce(sum(amount),0),
     'broken',CASE WHEN http_measured THEN coalesce(sum(amount) FILTER(WHERE status>=400),0) END,
     'redirect',CASE WHEN http_measured THEN coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0) END,
     'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
     'noindex',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE noindex),0) END,
     'canonical',CASE WHEN canonicals_measured THEN coalesce(sum(amount) FILTER(WHERE canonical IS NOT NULL),0) END,
     'weak',coalesce(sum(amount) FILTER(WHERE weak),0),
     'empty',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE empty_anchor),0) END
   ) FROM observed),
   'anchors',jsonb_build_object(
     'top',coalesce((SELECT jsonb_agg(jsonb_build_object('text',l.label,'occurrences',l.occurrences,
         'sources',l.source_count,'targets',l.target_count) ORDER BY l.occurrences DESC,l.label COLLATE "C")
       FROM (SELECT * FROM labels ORDER BY occurrences DESC,label COLLATE "C" LIMIT 10) l),'[]'::jsonb),
     'distinct',(SELECT count(*) FROM labels),
     'empty',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE empty_anchor),0) END,
     'unlabelled',coalesce(sum(amount) FILTER(WHERE coalesce(anchor,'')='' AND empty_anchor IS NOT TRUE),0)),
   'focus',CASE WHEN focus IS NOT NULL THEN jsonb_build_object('urlId',focus,'path',focus_path) END,
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'emptyAnchor',p.empty_anchor,'targetNoindex',p.noindex,'canonical',p.canonical,
     'canonicalPath',p.canonical_path,'sourcePages',p.source_pages,'weak',p.weak,
     'status',p.status,'placement',p.placement,'count',p.amount,'anchor',p.anchor,'flags',p.flags,'requested',p.requested
   ) ORDER BY p.source_path COLLATE "C",p.target_path COLLATE "C",p.placement,p.anchor COLLATE "C",
     p.requested COLLATE "C",p.flags,p.empty_anchor) FROM portion p),'[]'::jsonb)
 ) FROM groups);
END $$;
