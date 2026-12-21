-- The two private readers differ in the source of the incoming-page count.
-- Keep their original authorization, signatures and grants. A custom plan
-- folds the inactive branch before reading graph edges or stored metrics.
-- The unfiltered, precomputed fast path in data.insight_links stays intact.
CREATE FUNCTION data.audit_link_rows(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text,stored boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE selected int; focus_path text; current_parser boolean; canonicals_measured boolean; http_measured boolean;
BEGIN
 IF focus IS NOT NULL THEN
   SELECT p.ordinal,u.path INTO selected,focus_path FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=focus;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 SELECT rule_version>=3,source<>'export' INTO current_parser,http_measured FROM data.audit WHERE workspace_id=w AND id=a;
 SELECT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND facts ? 'technical')
   INTO canonicals_measured;
 -- Stored counts and raw scans count distinct source pages over the whole
 -- audit, excluding self-links. A focused incoming list needs just one target.
 RETURN (WITH scanned AS (
   SELECT dst,count(DISTINCT src) AS sources FROM data.graph
   WHERE NOT stored AND workspace_id=w AND audit_id=a AND src<>dst
     AND (side IS DISTINCT FROM 'in' OR dst=selected) GROUP BY dst
 ), grouped AS MATERIALIZED (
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
   SELECT p.ordinal,p.url_id,u.path,strpos(lower(u.path),lower(needle))>0 AS found,
     CASE WHEN http_measured THEN p.status END AS status,
     CASE WHEN current_parser THEN (p.facts->>'noindex')::boolean END AS noindex,
     CASE WHEN p.facts#>>'{technical,canonical}' IN ('internal','external')
       THEN p.facts#>>'{technical,canonical}' END AS canonical,
     p.facts#>>'{technical,canonicalPath}' AS canonical_path,
     coalesce((CASE WHEN stored THEN m.sources ELSE scanned.sources END),0) AS source_pages,
     coalesce((CASE WHEN stored THEN m.sources ELSE scanned.sources END)=1 AND p.ordinal<>0 AND p.status=200,false) AS single_source
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   LEFT JOIN data.audit_link_page m ON stored AND m.workspace_id=w AND m.audit_id=a AND m.ordinal=p.ordinal
   LEFT JOIN scanned ON NOT stored AND scanned.dst=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a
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
   SELECT g.*,s.url_id AS source_id,s.path AS source_path,t.url_id AS target_id,t.path AS target_path,
     t.canonical_path,t.source_pages
   FROM groups g
   JOIN pages s ON s.ordinal=g.src
   JOIN pages t ON t.ordinal=g.dst
   ORDER BY s.path COLLATE "C",t.path COLLATE "C",g.placement,g.anchor COLLATE "C",g.requested COLLATE "C",g.flags,g.empty_anchor
   LIMIT 20 OFFSET (page_number-1)*20
 ), labels AS MATERIALIZED (
   SELECT g.anchor COLLATE "C" AS label,sum(g.amount) AS occurrences,
     count(DISTINCT g.src) AS source_count,count(DISTINCT g.dst) AS target_count
   FROM groups g WHERE g.anchor<>'' GROUP BY 1
 )
 SELECT jsonb_build_object('total',count(*),'occurrences',coalesce(sum(amount),0),
   'broken',coalesce(sum(amount) FILTER(WHERE status>=400),0),'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
   'redirects',coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0),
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
REVOKE ALL ON FUNCTION data.audit_link_rows(uuid,uuid,uuid,text,text,text,int,text,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.link_listing(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
BEGIN
 RETURN data.audit_link_rows(w,a,focus,side,area,relation,page_number,needle,true);
END $$;

CREATE OR REPLACE FUNCTION data.insight_links_scan(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR (focus IS NULL)<>(side IS NULL) OR side NOT IN ('in','out')
   OR area NOT IN ('content','navigation','footer')
   OR relation IS NULL OR relation NOT IN ('all','broken','redirect','nofollow','noindex','canonical','empty','weak','sponsored','ugc')
 THEN RAISE insufficient_privilege; END IF;
 RETURN data.audit_link_rows(w,a,focus,side,area,relation,page_number,needle,false);
END $$;

-- Runs without stored metrics use the same bounded traversal as run_stats_base.
CREATE OR REPLACE FUNCTION data.crawl_log(w uuid,a uuid,newest boolean,after_key bigint,after_ord integer,size integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 n integer;
 known boolean;
 stored boolean;
 seen integer[];
 dir integer := CASE WHEN newest THEN -1 ELSE 1 END;
BEGIN
 IF newest IS NULL OR size IS NULL OR size NOT BETWEEN 1 AND 500 OR (after_key IS NULL)<>(after_ord IS NULL)
 THEN RAISE invalid_parameter_value; END IF;
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 SELECT NOT l.overflow INTO known FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a;
 stored := FOUND;
 IF NOT stored THEN
  seen := data.audit_link_depths(w,a,n);
  known := seen IS NOT NULL;
 END IF;
 RETURN (WITH picked AS MATERIALIZED (
   SELECT p.ordinal,coalesce(p.fetched_at,0) AS k FROM data.audit_page p
   WHERE p.workspace_id=w AND p.audit_id=a AND (after_key IS NULL
     OR (dir*coalesce(p.fetched_at,0),dir*p.ordinal)>(dir*after_key,dir*after_ord))
   ORDER BY dir*coalesce(p.fetched_at,0),dir*p.ordinal LIMIT size+1
 ), shown AS (
   SELECT k.ordinal,k.k,row_number() OVER (ORDER BY dir*k.k,dir*k.ordinal) AS pos FROM picked k
 )
 SELECT jsonb_build_object(
   'total',n,
   'logged',(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.fetched_at IS NOT NULL),
   'next',(SELECT s.k::text||'-'||s.ordinal FROM shown s WHERE s.pos=size AND EXISTS(SELECT FROM shown e WHERE e.pos>size)),
   'rows',coalesce(jsonb_agg(jsonb_build_object(
     'ordinal',p.ordinal,'urlId',p.url_id,'path',u.path,'status',p.status,'fetchedAt',p.fetched_at,
     'ms',coalesce(p.fetch_ms,CASE WHEN p.facts#>>'{technical,elapsed}' ~ '^[0-9]{1,8}$'
       THEN (p.facts#>>'{technical,elapsed}')::int END),
     'bytes',CASE WHEN p.facts#>>'{technical,bytes}' ~ '^[0-9]{1,9}$' THEN (p.facts#>>'{technical,bytes}')::int END,
     'depth',CASE WHEN known THEN CASE WHEN stored THEN m.depth::int ELSE seen[p.ordinal+1] END END,
     'tries',p.fetch_tries,'hops',p.fetch_hops,'rendered',p.rendered) ORDER BY s.pos),'[]'::jsonb))
 FROM shown s
 JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 LEFT JOIN data.audit_link_page m ON stored AND m.workspace_id=w AND m.audit_id=a AND m.ordinal=s.ordinal
 WHERE s.pos<=size);
END $$;
