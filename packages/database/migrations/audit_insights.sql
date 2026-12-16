-- The explorer is an interactive session surface. Recheck the authorized job
-- inside every definer, including customer reassignment and evidence expiry.
CREATE FUNCTION data.insight_visible(w uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.config('action')='read' AND app.permits(w,false)
   AND EXISTS(SELECT FROM data.audit r JOIN jobs.operation j ON j.workspace_id=w AND j.id=r.operation_id
     WHERE r.workspace_id=w AND r.id=a AND j.status='completed' AND j.result_id=a
       AND j.organization_id=app.config('org')::uuid
       AND (j.customer_id=(SELECT customer FROM app.sites(w)) OR app.admin_session())
       AND data.expiry(r.checked_at)>extract(epoch FROM statement_timestamp())*1000)
$$;
REVOKE ALL ON FUNCTION data.insight_visible(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION data.insight_overview(w uuid,a uuid,error_rules text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH measured AS MATERIALIZED (
   SELECT p.issues,p.incoming,p.facts->'structured' AS markup
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a
 ), groups AS (
   SELECT k.rule,count(*) AS affected FROM measured m CROSS JOIN LATERAL unnest(m.issues) AS k(rule) GROUP BY k.rule
 )
 SELECT jsonb_build_object(
   'checked',count(*),'errors',count(*) FILTER(WHERE issues && error_rules),
   'affected',count(*) FILTER(WHERE cardinality(issues)>0),
   'links',coalesce(sum(incoming),0),'broken',coalesce(sum(incoming) FILTER(WHERE 'http_error'=ANY(issues)),0),
   'measured',count(markup),'withMarkup',count(*) FILTER(WHERE (markup->>'blocks')::int>0),
   'attention',count(*) FILTER(WHERE (markup->>'malformed')::int+(markup->>'untyped')::int+(markup->>'skipped')::int>0),
   'rules',coalesce((SELECT jsonb_object_agg(rule,affected) FROM groups),'{}'::jsonb)
 ) FROM measured);
END $$;

-- Project selected fields after pagination. Do not grant the app raw facts.
CREATE FUNCTION data.insight_pages(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
   OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
   OR structure_filter IS NULL OR structure_filter NOT IN ('all','with','attention','without','unmeasured')
 THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH candidates AS (
   SELECT p.url_id,u.path,p.ordinal,CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
     WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND (focus IS NULL OR focus=p.url_id)
     AND (needle IS NULL OR strpos(lower(u.path),lower(needle))>0)
     AND CASE kind WHEN 'errors' THEN p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
       WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
     AND CASE structure_filter WHEN 'with' THEN (p.facts#>>'{structured,blocks}')::int>0
       WHEN 'without' THEN (p.facts#>>'{structured,blocks}')::int=0
       WHEN 'unmeasured' THEN p.facts->'structured' IS NULL
       WHEN 'attention' THEN (p.facts#>>'{structured,malformed}')::int+(p.facts#>>'{structured,untyped}')::int+(p.facts#>>'{structured,skipped}')::int>0
       ELSE true END
 ), selected AS (
   SELECT c.*,count(*) OVER() AS total,row_number() OVER sorting AS pos
   FROM candidates c WINDOW sorting AS (ORDER BY
     CASE WHEN NOT reverse_order THEN c.metric END ASC,
     CASE WHEN reverse_order THEN c.metric END DESC,
     CASE WHEN reverse_order AND ordering='path' THEN c.path END COLLATE "C" DESC,
     c.path COLLATE "C",c.url_id)
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',coalesce(max(s.total),0),'rows',coalesce(jsonb_agg(jsonb_build_object(
   'ordinal',s.ordinal,'urlId',s.url_id,'path',s.path,'status',CASE WHEN r.source<>'export' THEN p.status END,
   'issues',p.issues,'incoming',p.incoming,'outgoing',p.outgoing,
   'facts',CASE WHEN p.facts IS NOT NULL THEN jsonb_build_object(
     'titles',p.facts->'titles','title',p.facts->'title','headings',p.facts->'headings',
     'descriptions',p.facts->'descriptions','description',p.facts->'description',
     'language',p.facts->'language','missingAlt',p.facts->'missingAlt',
     'noindex',p.facts->'noindex','canonicals',p.facts->'canonicals'
   ) || CASE WHEN p.facts->'structured' IS NOT NULL THEN jsonb_build_object('structured',jsonb_build_object(
     'blocks',p.facts#>'{structured,blocks}','malformed',p.facts#>'{structured,malformed}',
     'untyped',p.facts#>'{structured,untyped}','skipped',p.facts#>'{structured,skipped}',
     'entities',p.facts#>'{structured,entities}','unknown',p.facts#>'{structured,unknown}','types',p.facts#>'{structured,types}'
   )) ELSE '{}'::jsonb END || CASE WHEN p.facts->'content' IS NOT NULL THEN jsonb_build_object('content',jsonb_build_object(
     'words',p.facts#>'{content,words}','sentences',p.facts#>'{content,sentences}',
     'paragraphs',p.facts#>'{content,paragraphs}','longestParagraph',p.facts#>'{content,longestParagraph}',
     'subheadings',p.facts#>'{content,subheadings}','lists',p.facts#>'{content,lists}'
   ) || CASE WHEN p.facts#>'{content,paragraphWords}' IS NOT NULL THEN jsonb_build_object(
     'paragraphWords',p.facts#>'{content,paragraphWords}'
   ) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END END
 ) ORDER BY s.pos),'[]'::jsonb))
 FROM selected s JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal
 JOIN data.audit r ON r.workspace_id=w AND r.id=a);
END $$;

-- Use compact run-local ordinals for reachability, never send a full adjacency
-- list to the browser. The extra row detects graphs beyond the analysis limit.
CREATE FUNCTION data.insight_topology(w uuid,a uuid) RETURNS TABLE(src int,dst int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT DISTINCT e.src,e.dst FROM data.graph e WHERE e.workspace_id=w AND e.audit_id=a LIMIT 10001;
END $$;

-- Expand identical navigation/footer templates before filtering. Keep each
-- distinct anchor, requested path and rel combination, including repetitions.
CREATE FUNCTION data.insight_links(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE selected int; focus_path text;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR (focus IS NULL)<>(side IS NULL) OR side NOT IN ('in','out')
   OR area NOT IN ('content','navigation','footer')
   OR relation IS NULL OR relation NOT IN ('all','broken','redirect','nofollow')
 THEN RAISE insufficient_privilege; END IF;
 IF focus IS NOT NULL THEN
   SELECT p.ordinal,u.path INTO selected,focus_path FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=focus;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 RETURN (WITH edges AS (
   SELECT sp.url_id AS source_id,s.path AS source_path,tp.url_id AS target_id,t.path AS target_path,
     CASE WHEN r.source<>'export' THEN tp.status END AS status,
     e.placement,occ.anchor,occ.requested,occ.flags
   FROM data.graph e
   JOIN data.audit r ON r.workspace_id=w AND r.id=a
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=a AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=a AND tp.ordinal=e.dst
   JOIN data.url_ref s ON s.workspace_id=w AND s.id=sp.url_id
   JOIN data.url_ref t ON t.workspace_id=w AND t.id=tp.url_id
   CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested' FROM jsonb_array_elements(e.extra) x
   ) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (area IS NULL OR e.placement=area)
     AND (focus IS NULL OR CASE side WHEN 'in' THEN e.dst ELSE e.src END=selected)
     AND (needle IS NULL OR strpos(lower(s.path),lower(needle))>0 OR strpos(lower(t.path),lower(needle))>0
       OR strpos(lower(occ.anchor),lower(needle))>0 OR strpos(lower(occ.requested),lower(needle))>0)
     AND CASE relation WHEN 'broken' THEN tp.status>=400 AND r.source<>'export' WHEN 'nofollow' THEN (occ.flags&1)=1
       WHEN 'redirect' THEN occ.requested IS NOT NULL ELSE true END
 ), groups AS MATERIALIZED (
   SELECT e.*,count(*) AS amount FROM edges e
   GROUP BY e.source_id,e.source_path,e.target_id,e.target_path,e.status,e.placement,e.anchor,e.requested,e.flags
 ), portion AS (
   SELECT g.*,row_number() OVER (ORDER BY g.source_path COLLATE "C",g.target_path COLLATE "C",g.placement,
     g.anchor COLLATE "C",g.requested COLLATE "C",g.flags) AS pos FROM groups g
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',count(*),'occurrences',coalesce(sum(amount),0),
   'broken',coalesce(sum(amount) FILTER(WHERE status>=400),0),'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
   'redirects',coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0),
   'focus',CASE WHEN focus IS NOT NULL THEN jsonb_build_object('urlId',focus,'path',focus_path) END,
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'status',p.status,'placement',p.placement,'count',p.amount,'anchor',p.anchor,'flags',p.flags,'requested',p.requested
   ) ORDER BY p.pos) FROM portion p),'[]'::jsonb)
 ) FROM groups);
END $$;

GRANT EXECUTE ON FUNCTION data.insight_overview(uuid,uuid,text[]),
 data.insight_pages(uuid,uuid,uuid,text,text,boolean,int,text,text),data.insight_topology(uuid,uuid),
 data.insight_links(uuid,uuid,uuid,text,text,text,int,text) TO cf_app;
