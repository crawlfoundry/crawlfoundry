-- The first occurrence has its own nullable fact. The remaining occurrences
-- keep their capture shape. No label is reconstructed from redacted text.
CREATE OR REPLACE VIEW data.graph WITH (security_invoker=true) AS
 SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor FROM data.audit_edge
 UNION ALL
 SELECT r.workspace_id,r.audit_id,r.src,e.dst,e.placement,e.amount,e.flags,e.anchor,e.requested,e.extra,e.empty_anchor
 FROM data.edge_template r JOIN data.audit_edge e ON e.workspace_id=r.workspace_id
   AND e.audit_id=r.audit_id AND e.src=r.exemplar AND e.placement=r.placement;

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
 SELECT w,a,(e->>'from')::int,(e->>'to')::int,e->>'placement',jsonb_array_length(e->'occurrences'),
   (e#>>'{occurrences,0,flags}')::smallint,e#>>'{occurrences,0,anchor}',e#>>'{occurrences,0,requested}',
   CASE WHEN jsonb_array_length(e->'occurrences')>1 THEN (e->'occurrences')-0 END,
   (e#>>'{occurrences,0,emptyAnchor}')::boolean
 FROM jsonb_array_elements(links) e WHERE NOT EXISTS(
   SELECT FROM data.edge_template t WHERE t.workspace_id=w AND t.audit_id=a
     AND t.src=(e->>'from')::int AND t.placement=e->>'placement'
 );
END $$;

CREATE OR REPLACE FUNCTION data.insight_links(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
 RETURN (WITH sources AS (
   SELECT dst,count(DISTINCT src) AS pages FROM data.graph
   WHERE workspace_id=w AND audit_id=a AND src<>dst GROUP BY dst
 ), observed AS MATERIALIZED (
   SELECT sp.url_id AS source_id,s.path AS source_path,tp.url_id AS target_id,t.path AS target_path,
     CASE WHEN r.source<>'export' THEN tp.status END AS status,
     e.placement,occ.anchor,CASE WHEN http_measured THEN occ.requested END AS requested,occ.flags,
     CASE WHEN current_parser THEN coalesce(occ.empty_anchor,false) END AS empty_anchor,
     CASE WHEN current_parser THEN (tp.facts->>'noindex')::boolean END AS noindex,
     CASE WHEN tp.facts#>>'{technical,canonical}' IN ('internal','external')
       THEN tp.facts#>>'{technical,canonical}' END AS canonical,
     tp.facts#>>'{technical,canonicalPath}' AS canonical_path,
     coalesce(sources.pages,0) AS source_pages,
     coalesce(sources.pages=1 AND tp.ordinal<>0 AND tp.status=200 AND e.src<>e.dst,false) AS weak
   FROM data.graph e
   LEFT JOIN sources ON sources.dst=e.dst
   JOIN data.audit r ON r.workspace_id=w AND r.id=a
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=a AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=a AND tp.ordinal=e.dst
   JOIN data.url_ref s ON s.workspace_id=w AND s.id=sp.url_id
   JOIN data.url_ref t ON t.workspace_id=w AND t.id=tp.url_id
   CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested,e.empty_anchor
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean FROM jsonb_array_elements(e.extra) x
   ) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (area IS NULL OR e.placement=area)
     AND (focus IS NULL OR CASE side WHEN 'in' THEN e.dst ELSE e.src END=selected)
     AND (needle IS NULL OR strpos(lower(s.path),lower(needle))>0 OR strpos(lower(t.path),lower(needle))>0
       OR strpos(lower(occ.anchor),lower(needle))>0 OR (http_measured AND strpos(lower(occ.requested),lower(needle))>0))
 ), edges AS (
   SELECT * FROM observed
   WHERE CASE relation WHEN 'broken' THEN status>=400 WHEN 'nofollow' THEN (flags&1)=1
     WHEN 'sponsored' THEN (flags&2)=2 WHEN 'ugc' THEN (flags&4)=4
     WHEN 'redirect' THEN requested IS NOT NULL WHEN 'noindex' THEN noindex
     WHEN 'canonical' THEN canonical IS NOT NULL WHEN 'weak' THEN weak
     WHEN 'empty' THEN empty_anchor ELSE true END
 ), groups AS MATERIALIZED (
   SELECT e.*,count(*) AS amount FROM edges e
   GROUP BY e.source_id,e.source_path,e.target_id,e.target_path,e.status,e.placement,e.anchor,e.requested,e.flags,
     e.empty_anchor,e.noindex,e.canonical,e.canonical_path,e.source_pages,e.weak
 ), portion AS (
   SELECT g.*,row_number() OVER (ORDER BY g.source_path COLLATE "C",g.target_path COLLATE "C",g.placement,
     g.anchor COLLATE "C",g.requested COLLATE "C",g.flags,g.empty_anchor) AS pos FROM groups g
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',count(*),'occurrences',coalesce(sum(amount),0),
   'broken',coalesce(sum(amount) FILTER(WHERE status>=400),0),'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
   'redirects',coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0),
   'distribution',(SELECT jsonb_build_object(
     'all',count(*),'broken',CASE WHEN http_measured THEN count(*) FILTER(WHERE status>=400) END,
     'redirect',CASE WHEN http_measured THEN count(*) FILTER(WHERE requested IS NOT NULL) END,
     'nofollow',count(*) FILTER(WHERE (flags&1)=1),
     'noindex',CASE WHEN current_parser THEN count(*) FILTER(WHERE noindex) END,
     'canonical',CASE WHEN canonicals_measured THEN count(*) FILTER(WHERE canonical IS NOT NULL) END,
     'weak',count(*) FILTER(WHERE weak),
     'empty',CASE WHEN current_parser THEN count(*) FILTER(WHERE empty_anchor) END
   ) FROM observed),
   'focus',CASE WHEN focus IS NOT NULL THEN jsonb_build_object('urlId',focus,'path',focus_path) END,
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'emptyAnchor',p.empty_anchor,'targetNoindex',p.noindex,'canonical',p.canonical,
     'canonicalPath',p.canonical_path,'sourcePages',p.source_pages,'weak',p.weak,
     'status',p.status,'placement',p.placement,'count',p.amount,'anchor',p.anchor,'flags',p.flags,'requested',p.requested
   ) ORDER BY p.pos) FROM portion p),'[]'::jsonb)
 ) FROM groups);
END $$;

CREATE OR REPLACE FUNCTION data.insight_link_changes(w uuid,a uuid,prior uuid,change_filter text,page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE compatible boolean; complete boolean; compare_labels boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE OR data.insight_visible(w,prior) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR change_filter NOT IN ('added','removed','changed','uncertain')
 THEN RAISE insufficient_privilege; END IF;
 SELECT x.domain=y.domain AND x.source=y.source AND x.page_limit=y.page_limit
      AND x.rule_version=y.rule_version AND x.normalization=y.normalization,
      x.coverage='complete' AND y.coverage='complete',
      x.rule_version>=3 AND y.rule_version>=3
 INTO compatible,complete,compare_labels
 FROM data.audit x JOIN data.audit y ON y.workspace_id=w AND y.id=a
 WHERE x.workspace_id=w AND x.id=prior AND x.checked_at<y.checked_at;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN (WITH edges AS MATERIALIZED (
   SELECT e.audit_id,sp.url_id AS source_id,tp.url_id AS target_id,e.placement,
     CASE WHEN compare_labels THEN e.extra ELSE (
       SELECT jsonb_agg(x-'emptyAnchor' ORDER BY pos)
       FROM jsonb_array_elements(e.extra) WITH ORDINALITY AS extras(x,pos)
     ) END AS extra,
     jsonb_build_object('count',e.amount,'anchor',e.anchor,'flags',e.flags,
       'requested',CASE WHEN r.source<>'export' THEN e.requested END,
       'emptyAnchor',CASE WHEN compare_labels THEN coalesce(e.empty_anchor,false) END,
       'status',CASE WHEN r.source<>'export' THEN tp.status END) AS summary
   FROM data.graph e
   JOIN data.audit r ON r.workspace_id=w AND r.id=e.audit_id
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=e.audit_id AND tp.ordinal=e.dst
   WHERE e.workspace_id=w AND e.audit_id IN (prior,a)
 ), paired AS (
   SELECT source_id,target_id,placement,x.summary AS earlier,y.summary AS later FROM
     (SELECT * FROM edges WHERE audit_id=prior) x FULL JOIN (SELECT * FROM edges WHERE audit_id=a) y
     USING (source_id,target_id,placement)
   WHERE x.summary IS DISTINCT FROM y.summary OR x.extra IS DISTINCT FROM y.extra
 ), differences AS MATERIALIZED (
   SELECT p.*,s.path AS source_path,t.path AS target_path,
     CASE WHEN compatible IS NOT TRUE THEN 'uncertain'
       WHEN p.earlier IS NOT NULL AND p.later IS NOT NULL THEN 'changed'
       WHEN complete IS NOT TRUE OR NOT EXISTS (
         SELECT FROM data.audit_page other WHERE other.workspace_id=w AND other.status=200 AND other.url_id=p.source_id
           AND other.audit_id=CASE WHEN p.earlier IS NULL THEN prior ELSE a END
       ) THEN 'uncertain'
       WHEN p.earlier IS NULL THEN 'added' ELSE 'removed' END AS state
   FROM paired p JOIN data.url_ref s ON s.workspace_id=w AND s.id=p.source_id
   JOIN data.url_ref t ON t.workspace_id=w AND t.id=p.target_id
   WHERE needle IS NULL OR strpos(lower(s.path),lower(needle))>0 OR strpos(lower(t.path),lower(needle))>0
 ), selected AS (
   SELECT d.*,row_number() OVER (ORDER BY source_path COLLATE "C",target_path COLLATE "C",placement) AS pos
   FROM differences d WHERE change_filter IS NULL OR d.state=change_filter
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',count(*) FILTER(WHERE change_filter IS NULL OR state=change_filter),
   'counts',jsonb_build_object('added',count(*) FILTER(WHERE state='added'),'removed',count(*) FILTER(WHERE state='removed'),
     'changed',count(*) FILTER(WHERE state='changed'),'uncertain',count(*) FILTER(WHERE state='uncertain')),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'placement',p.placement,'state',p.state,'before',p.earlier,'after',p.later
   ) ORDER BY p.pos) FROM selected p),'[]'::jsonb)
 ) FROM differences);
END $$;
