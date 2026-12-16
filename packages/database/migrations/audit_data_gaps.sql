-- Audit data gaps (16 Dec 2026). Page details stay for the last three finished
-- runs of a site, stored counts gain chart buckets, link totals, severity
-- levels and structured data types, and the URL inventory filters by type.
-- Only derived numbers and allowlisted type names are stored, never markup.

-- Pages per value range. bounds are inclusive upper edges in ascending order,
-- the last bucket holds every larger value. Null without any value.
CREATE FUNCTION data.buckets(vals int[],bounds int[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN coalesce(cardinality(vals),0)>0 THEN jsonb_build_object('bounds',to_jsonb(bounds),
   'counts',(SELECT jsonb_agg(coalesce(c.n,0) ORDER BY i) FROM generate_series(0,cardinality(bounds)) i
     LEFT JOIN (SELECT width_bucket(v-1,bounds) AS k,count(*) AS n FROM unnest(vals) v GROUP BY 1) c ON c.k=i)) END
$$;
REVOKE ALL ON FUNCTION data.buckets(int[],int[]) FROM PUBLIC;

-- Successor of audit_run_stats.sql. Every earlier key keeps its meaning. New:
-- levels: each affected page once at its most severe level. The error and
-- notice rules mirror ruleSeverity and ruleLevel in the contracts package.
-- charts: bucket counts mirroring chartBounds in the contracts package.
-- linkTotals: every stored link occurrence of the run by placement and state.
-- structuredTypes: pages and typed entities per allowlisted vocabulary type.
CREATE OR REPLACE FUNCTION data.run_stats(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET enable_nestloop=off AS $$
DECLARE
 n integer;
 known boolean;
 static boolean;
 seen integer[];
 frontier integer[];
 reached integer[];
 d integer := 0;
 x integer;
 result jsonb;
BEGIN
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 IF n=0 THEN RETURN NULL; END IF;
 SELECT r.source='export' INTO static FROM data.audit r WHERE r.workspace_id=w AND r.id=a;
 known := n<=10000 AND (SELECT count(*) FROM (SELECT FROM data.graph g
   WHERE g.workspace_id=w AND g.audit_id=a LIMIT 500001) l)<=500000;
 IF known THEN
  seen := array_fill(NULL::integer,ARRAY[n]);
  seen[1] := 0;
  frontier := ARRAY[0];
  WHILE cardinality(frontier)>0 LOOP
   d := d+1;
   SELECT coalesce(array_agg(DISTINCT g.dst),'{}') INTO reached FROM data.graph g
    WHERE g.workspace_id=w AND g.audit_id=a AND g.src=ANY(frontier) AND g.dst<>g.src;
   frontier := '{}';
   FOREACH x IN ARRAY reached LOOP
    IF x BETWEEN 0 AND n-1 AND seen[x+1] IS NULL THEN
     seen[x+1] := d;
     frontier := array_append(frontier,x);
    END IF;
   END LOOP;
  END LOOP;
 END IF;
 WITH pages AS MATERIALIZED (
   SELECT p.ordinal,p.issues,p.facts,u.path,p.outgoing,
     CASE WHEN NOT static THEN p.status END AS status,
     CASE WHEN known THEN seen[p.ordinal+1] END AS depth,
     p.facts#>>'{technical,canonical}' AS canonical,
     coalesce((p.facts#>>'{technical,alternates}')::int,0) AS alternates,
     p.facts->'structured' AS markup,
     CASE WHEN p.facts#>>'{technical,elapsed}' ~ '^[0-9]{1,8}$' THEN (p.facts#>>'{technical,elapsed}')::int
       ELSE p.fetch_ms END AS elapsed
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a
 ), pairs AS (
   SELECT g.src,g.dst,bool_or(g.placement='content') AS content FROM data.graph g
   WHERE known AND g.workspace_id=w AND g.audit_id=a AND g.src<>g.dst GROUP BY g.src,g.dst
 ), sources AS (
   SELECT q.dst,count(*) AS total,count(*) FILTER(WHERE q.content) AS content FROM pairs q GROUP BY q.dst
 ), measured AS (
   SELECT pg.*,coalesce(s.total,0) AS sources,coalesce(s.content,0) AS content_sources
   FROM pages pg LEFT JOIN sources s ON s.dst=pg.ordinal
 ), groups AS (
   SELECT k.rule,count(*) AS affected FROM measured m CROSS JOIN LATERAL unnest(m.issues) AS k(rule) GROUP BY k.rule
 ), edges AS (
   SELECT e.placement,e.amount,
     CASE WHEN e.extra IS NULL THEN CASE WHEN (coalesce(e.flags,0)&1)=1 THEN e.amount ELSE 0 END
     ELSE (coalesce(e.flags,0)&1)+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) o
       WHERE (coalesce((o->>'flags')::int,0)&1)=1) END AS nofollow,
     CASE WHEN e.extra IS NULL THEN CASE WHEN e.requested IS NOT NULL THEN e.amount ELSE 0 END
     ELSE (e.requested IS NOT NULL)::int+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) o
       WHERE o->>'requested' IS NOT NULL) END AS redirect,
     coalesce(t.status>=400,false) AS broken
   FROM data.graph e LEFT JOIN pages t ON t.ordinal=e.dst
   WHERE e.workspace_id=w AND e.audit_id=a
 ), types AS (
   SELECT k.name,count(*) AS pages,
     CASE WHEN bool_and(coalesce(pg.markup->'counts' ? k.name,false))
       THEN sum((pg.markup#>>ARRAY['counts',k.name])::int) END AS occurrences
   FROM pages pg CROSS JOIN LATERAL jsonb_array_elements_text(
     CASE WHEN jsonb_typeof(pg.markup->'types')='array' THEN pg.markup->'types' ELSE '[]'::jsonb END) AS k(name)
   WHERE k.name ~ '^[A-Z][A-Za-z]{0,39}$' GROUP BY k.name
 )
 SELECT jsonb_build_object(
   'version',1,
   'checked',count(*),
   'http',jsonb_build_object(
     'ok',count(*) FILTER(WHERE status BETWEEN 200 AND 299),
     'redirect',count(*) FILTER(WHERE status BETWEEN 300 AND 399),
     'clientError',count(*) FILTER(WHERE status BETWEEN 400 AND 499),
     'serverError',count(*) FILTER(WHERE status BETWEEN 500 AND 599),
     'unknown',count(*) FILTER(WHERE status IS NULL OR status NOT BETWEEN 200 AND 599)),
   'errors',count(*) FILTER(WHERE issues && ARRAY['title_missing','canonical_multiple','http_error','canonical_target','form_insecure','link_broken']),
   'affected',count(*) FILTER(WHERE cardinality(issues)>0),
   'levels',jsonb_build_object(
     'error',count(*) FILTER(WHERE issues && ARRAY['title_missing','canonical_multiple','http_error','canonical_target','form_insecure','link_broken']),
     'warning',count(*) FILTER(WHERE cardinality(issues)>0
       AND NOT issues && ARRAY['title_missing','canonical_multiple','http_error','canonical_target','form_insecure','link_broken']
       AND NOT issues <@ ARRAY['title_long','title_short','description_long','description_short','title_heading_same','robots_nofollow','canonical_missing','hreflang_invalid','hreflang_self','link_nofollow','anchor_generic','anchor_conflict','link_body_missing','links_weak','image_unsized','link_script']),
     'notice',count(*) FILTER(WHERE cardinality(issues)>0
       AND issues <@ ARRAY['title_long','title_short','description_long','description_short','title_heading_same','robots_nofollow','canonical_missing','hreflang_invalid','hreflang_self','link_nofollow','anchor_generic','anchor_conflict','link_body_missing','links_weak','image_unsized','link_script'])),
   'rules',coalesce((SELECT jsonb_object_agg(g.rule,g.affected) FROM groups g),'{}'::jsonb),
   'indexable',count(*) FILTER(WHERE facts->'noindex'='false'::jsonb),
   'noindex',count(*) FILTER(WHERE facts->'noindex'='true'::jsonb),
   'canonical',jsonb_build_object(
     'self',count(*) FILTER(WHERE canonical='self'),
     'other',count(*) FILTER(WHERE canonical IN ('internal','external')),
     'none',count(*) FILTER(WHERE canonical='none'),
     'problem',count(*) FILTER(WHERE canonical IN ('multiple','unresolved')),
     'unmeasured',count(*) FILTER(WHERE facts IS NOT NULL AND canonical IS NULL)),
   'hreflang',jsonb_build_object(
     'with',count(*) FILTER(WHERE alternates>0),
     'problems',count(*) FILTER(WHERE alternates>0 AND (coalesce((facts#>>'{technical,invalidAlternates}')::int,0)>0
       OR issues && ARRAY['hreflang_target','hreflang_return'])),
     'without',count(*) FILTER(WHERE facts ? 'technical' AND alternates=0)),
   'markup',jsonb_build_object(
     'measured',count(markup),
     'with',count(*) FILTER(WHERE (markup->>'blocks')::int>0),
     'attention',count(*) FILTER(WHERE (markup->>'malformed')::int+(markup->>'untyped')::int+(markup->>'skipped')::int>0
       OR (markup#>>'{profiles,version}'='1' AND ((markup#>>'{profiles,affected}')::int>0 OR (markup#>>'{profiles,limited}')::int>0)))),
   'size',CASE WHEN count(facts#>'{technical,bytes}')>0 THEN jsonb_build_object(
     'measured',count(facts#>'{technical,bytes}'),
     'under50',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int<51200),
     'under100',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 51200 AND 102399),
     'under250',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 102400 AND 255999),
     'under500',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 256000 AND 499999),
     'large',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int>=500000),
     'median',percentile_disc(0.5) WITHIN GROUP (ORDER BY (facts#>>'{technical,bytes}')::int)) END,
   'sitemap',CASE WHEN bool_or(facts->>'sitemap' IN ('added','unchanged')) THEN jsonb_build_object(
     'listed',count(*) FILTER(WHERE facts->'fromSitemap'='true'::jsonb),
     'outside',count(*) FILTER(WHERE facts IS NOT NULL AND NOT coalesce(facts->'fromSitemap'='true'::jsonb,false))) END,
   'links',CASE WHEN known THEN jsonb_build_object(
     'noSources',count(*) FILTER(WHERE ordinal>0 AND sources=0),
     'oneSource',count(*) FILTER(WHERE ordinal>0 AND sources=1),
     'noContent',count(*) FILTER(WHERE ordinal>0 AND content_sources=0),
     'weak',count(*) FILTER(WHERE ordinal>0 AND path<>'/' AND depth IS DISTINCT FROM 0 AND facts IS NOT NULL
       AND status BETWEEN 200 AND 299 AND (sources<=1 OR content_sources=0))) END,
   'depth',CASE WHEN known THEN jsonb_build_object(
     'zero',count(*) FILTER(WHERE depth=0),
     'one',count(*) FILTER(WHERE depth=1),
     'two',count(*) FILTER(WHERE depth=2),
     'three',count(*) FILTER(WHERE depth=3),
     'fourFive',count(*) FILTER(WHERE depth IN (4,5)),
     'sixPlus',count(*) FILTER(WHERE depth>=6),
     'unreachable',count(*) FILTER(WHERE depth IS NULL),
     'median',coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY depth),0),
     'p90',coalesce(percentile_disc(0.9) WITHIN GROUP (ORDER BY depth),0),
     'max',coalesce(max(depth),0)) END,
   'structure',CASE WHEN known AND count(*)>1 THEN jsonb_build_object(
     'hierarchy',round(100.0*count(*) FILTER(WHERE depth<=3)/count(*))::int,
     'distribution',round(100.0*count(*) FILTER(WHERE ordinal>0 AND sources>=2)/(count(*)-1))::int,
     'density',round(100.0*count(*) FILTER(WHERE ordinal>0 AND content_sources>0)/(count(*)-1))::int) END,
   'charts',jsonb_build_object(
     'title',data.buckets(array_agg((facts#>>'{technical,titleChars}')::int)
       FILTER(WHERE facts#>>'{technical,titleChars}' ~ '^[0-9]{1,9}$'),ARRAY[0,9,29,44,60,75]),
     'description',data.buckets(array_agg((facts#>>'{technical,descriptionChars}')::int)
       FILTER(WHERE facts#>>'{technical,descriptionChars}' ~ '^[0-9]{1,9}$'),ARRAY[0,49,99,129,160,200]),
     'words',data.buckets(array_agg((facts#>>'{content,words}')::int)
       FILTER(WHERE facts#>>'{content,words}' ~ '^[0-9]{1,9}$'),ARRAY[0,99,149,299,599,999,1999]),
     'outgoing',data.buckets(array_agg(outgoing) FILTER(WHERE facts IS NOT NULL),ARRAY[0,9,24,49,99,199]),
     'elapsed',data.buckets(array_agg(elapsed) FILTER(WHERE elapsed IS NOT NULL),ARRAY[200,500,1000,2000,5000]),
     'bytes',data.buckets(array_agg((facts#>>'{technical,bytes}')::int)
       FILTER(WHERE facts#>>'{technical,bytes}' ~ '^[0-9]{1,9}$'),ARRAY[25000,50000,100000,250000,500000])),
   'linkTotals',(SELECT jsonb_build_object(
     'all',coalesce(sum(e.amount),0),
     'content',coalesce(sum(e.amount) FILTER(WHERE e.placement='content'),0),
     'navigation',coalesce(sum(e.amount) FILTER(WHERE e.placement='navigation'),0),
     'footer',coalesce(sum(e.amount) FILTER(WHERE e.placement='footer'),0),
     'nofollow',coalesce(sum(e.nofollow),0),
     'redirect',coalesce(sum(e.redirect),0),
     'broken',coalesce(sum(e.amount) FILTER(WHERE e.broken),0)) FROM edges e),
   'structuredTypes',(SELECT coalesce(jsonb_object_agg(t.name,
     jsonb_build_object('pages',t.pages,'occurrences',t.occurrences)),'{}'::jsonb) FROM types t)
 ) INTO result FROM measured;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.run_stats(uuid,uuid) FROM PUBLIC;

-- Successor of audit_run_stats.sql. A partial run counts as a finished run of
-- the site, since a large crawl usually stops at its page limit or run time.
-- Each site keeps the page details of its three newest such runs, about 15,000
-- page rows at the largest page limit. Only a partial recheck of a work package
-- or a partial static export keeps its details in a separate slot as before
-- (one recheck, two exports), so a small recheck never evicts a full run.
-- Counts of runs without the newer keys are refreshed while details remain.
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.audit r SET stats=data.run_stats(w,r.id) WHERE r.workspace_id=w AND r.id IN (
   SELECT q.id FROM data.audit q WHERE q.workspace_id=w AND (q.stats IS NULL OR NOT q.stats ? 'levels')
     AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=q.id)
   ORDER BY q.checked_at DESC LIMIT 10);
 WITH kept AS (
    SELECT r.id,r.checked_at,r.revision,r.source,
      r.coverage='partial' AND (r.source='export' OR coalesce(j.input ? 'packageId',false)) AS subset
    FROM data.audit r LEFT JOIN jobs.operation j ON j.id=r.operation_id AND j.workspace_id=r.workspace_id
    WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), recent AS (
    SELECT k.*,row_number() OVER (PARTITION BY k.subset ORDER BY k.checked_at DESC,k.revision DESC) AS position
    FROM kept k
 ), discarded AS (
    SELECT id FROM recent WHERE position>CASE WHEN NOT subset THEN 3 WHEN source='export' THEN 2 ELSE 1 END
       OR data.expiry(checked_at)<=extract(epoch FROM statement_timestamp())*1000
    ORDER BY checked_at LIMIT 10
 )
 DELETE FROM data.audit_page p USING discarded d WHERE p.workspace_id=w AND p.audit_id=d.id;
 UPDATE data.evidence SET snapshot=NULL,selection_digest=NULL,audit_id=NULL,checked_at=NULL,outcome=NULL WHERE id IN
  (SELECT e.id FROM data.evidence e WHERE e.workspace_id=w AND e.audit_id IS NOT NULL
    AND e.expires_at<=extract(epoch FROM statement_timestamp())*1000 ORDER BY e.expires_at LIMIT 100);
 DELETE FROM data.url_ref u WHERE u.workspace_id=w AND u.id IN (
   SELECT z.id FROM data.url_ref z WHERE z.workspace_id=w AND NOT EXISTS (
   SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.url_id=z.id)
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.baseline AND z.id::text IN (e.snapshot->>'urlId',e.snapshot->>'fromUrlId'))
   LIMIT 1000
 );
END $$;

-- The URL inventory window of sitemap_discovery.sql with one more filter: pages
-- whose structured data carries the given vocabulary type. Every other
-- parameter, check and projection keeps its form.
CREATE FUNCTION data.inventory_window(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean,markup_type text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE is_static boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
   OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
   OR structure_filter IS NULL OR structure_filter NOT IN ('all','with','attention','fields','without','unmeasured')
   OR criterion NOT IN ('canonical_problem','missing_return','same_title','same_description','same_h1','noindex','no_canonical','different_canonical','no_title','no_description','no_h1',
     'missing_alt','no_lang','no_viewport','no_sources','no_targets','no_markup','bad_markup','http_4xx','http_5xx')
   OR length(directory)>600 OR directory !~ '^/([^/]+/)?$' OR by_folder IS NULL
   OR (by_folder AND (focus IS NOT NULL OR directory IS NOT NULL))
   OR markup_type !~ '^[A-Z][A-Za-z]{0,39}$'
 THEN RAISE insufficient_privilege; END IF;
 SELECT source='export' INTO is_static FROM data.audit WHERE workspace_id=w AND id=a;
 RETURN (WITH connected AS MATERIALIZED (
   SELECT DISTINCT CASE WHEN criterion='no_sources' THEN e.dst ELSE e.src END AS ordinal
   FROM data.graph e WHERE criterion IN ('no_sources','no_targets')
     AND e.workspace_id=w AND e.audit_id=a AND e.src<>e.dst
 ), measured AS (
   SELECT p.ordinal,u.path,coalesce(substring(u.path FROM '^/[^/]+/'),'/') AS folder,
     CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
       WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric,
     p.status,p.facts IS NOT NULL AS analyzed,cardinality(p.issues)>0 AS affected,
     (p.facts->>'noindex')::boolean AS noindex,(p.facts->>'canonicals')::int=0 AS canonical_missing,
     (p.facts->>'titles')::int=0 AS title_missing,(p.facts->>'descriptions')::int=0 AS description_missing,
     (p.facts->>'headings')::int=0 AS h1_missing,NOT (p.facts->>'language')::boolean AS lang_missing,
     (p.facts->>'missingAlt')::int AS missing_alt,
     p.facts#>>'{relations,canonical}' IN ('noindex','redirect','broken') AS canonical_problem,
     (p.facts#>>'{relations,hreflang,missing}')::int>0 AS missing_return,
     (p.facts#>>'{relations,title}')::int>0 AS same_title,
     (p.facts#>>'{relations,description}')::int>0 AS same_description,
     (p.facts#>>'{relations,h1}')::int>0 AS same_h1,
     p.facts->'technical' IS NOT NULL AS technical,
     (p.facts#>>'{technical,canonical}') IN ('internal','external') AS different_canonical,
     NOT (p.facts#>>'{technical,viewport}')::boolean AS viewport_missing,
     (p.facts#>>'{technical,images}')::int AS images,(p.facts#>>'{technical,unsizedImages}')::int AS unsized_images,
     (p.facts#>>'{technical,lazyImages}')::int AS lazy_images,
     (p.facts#>>'{content,words}')::int AS words,(p.facts#>>'{content,paragraphs}')::int AS paragraphs,
     (p.facts#>>'{structured,blocks}')::int AS blocks,
     coalesce(p.facts#>'{structured,types}' ? markup_type,false) AS typed,
     (p.facts#>>'{structured,malformed}')::int+(p.facts#>>'{structured,untyped}')::int+
       (p.facts#>>'{structured,skipped}')::int>0 OR (p.facts#>>'{structured,profiles,version}'='1' AND (
        (p.facts#>>'{structured,profiles,affected}')::int>0 OR (p.facts#>>'{structured,profiles,limited}')::int>0)) AS markup_attention,
     p.facts#>>'{structured,profiles,version}'='1' AND (p.facts#>>'{structured,profiles,affected}')::int>0 AS field_notices
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND (focus IS NULL OR focus=p.url_id)
     AND (needle IS NULL OR strpos(lower(u.path),lower(needle))>0)
     AND CASE kind WHEN 'errors' THEN NOT is_static AND p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
       WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 ), filtered AS MATERIALIZED (
   SELECT m.* FROM measured m WHERE (directory IS NULL OR m.folder=directory)
     AND CASE structure_filter WHEN 'with' THEN m.blocks>0 WHEN 'without' THEN m.blocks=0
       WHEN 'unmeasured' THEN m.blocks IS NULL WHEN 'attention' THEN m.markup_attention
       WHEN 'fields' THEN m.field_notices ELSE true END
     AND (markup_type IS NULL OR m.typed)
     AND CASE criterion
       WHEN 'canonical_problem' THEN m.canonical_problem WHEN 'missing_return' THEN m.missing_return
       WHEN 'same_title' THEN m.same_title WHEN 'same_description' THEN m.same_description WHEN 'same_h1' THEN m.same_h1
       WHEN 'noindex' THEN m.noindex WHEN 'no_canonical' THEN m.canonical_missing
       WHEN 'different_canonical' THEN m.different_canonical WHEN 'no_title' THEN m.title_missing
       WHEN 'no_description' THEN m.description_missing WHEN 'no_h1' THEN m.h1_missing
       WHEN 'missing_alt' THEN m.missing_alt>0 WHEN 'no_lang' THEN m.lang_missing WHEN 'no_viewport' THEN m.viewport_missing
       WHEN 'no_sources' THEN m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_targets' THEN m.analyzed AND m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_markup' THEN m.blocks=0 WHEN 'bad_markup' THEN m.markup_attention
       WHEN 'http_4xx' THEN NOT is_static AND m.status BETWEEN 400 AND 499
       WHEN 'http_5xx' THEN NOT is_static AND m.status BETWEEN 500 AND 599
       ELSE true END
 ), groups AS MATERIALIZED (
   SELECT CASE WHEN by_folder THEN f.folder END AS folder,count(*) AS amount,
     jsonb_build_object(
       'checked',count(*),'affected',count(*) FILTER(WHERE affected),
       'httpErrors',CASE WHEN NOT is_static THEN count(*) FILTER(WHERE status>=400) END,
       'analyzed',count(*) FILTER(WHERE analyzed),'noindex',count(*) FILTER(WHERE noindex),
       'noCanonical',count(*) FILTER(WHERE canonical_missing),'differentCanonical',count(*) FILTER(WHERE different_canonical),
       'noTitle',count(*) FILTER(WHERE title_missing),'noDescription',count(*) FILTER(WHERE description_missing),
       'noHeading',count(*) FILTER(WHERE h1_missing),'noLanguage',count(*) FILTER(WHERE lang_missing),
       'noViewport',count(*) FILTER(WHERE viewport_missing),'technical',count(*) FILTER(WHERE technical),
       'images',coalesce(sum(images),0),'missingAlt',coalesce(sum(missing_alt),0),
       'lazyImages',coalesce(sum(lazy_images),0),'unsizedImages',coalesce(sum(unsized_images),0),
       'content',count(words),'words',coalesce(sum(words),0),'paragraphs',coalesce(sum(paragraphs),0),
       'markup',count(blocks),'withMarkup',count(*) FILTER(WHERE blocks>0),'badMarkup',count(*) FILTER(WHERE markup_attention)
     ) AS stats
   FROM filtered f GROUP BY ROLLUP(CASE WHEN by_folder THEN f.folder END)
   HAVING by_folder OR GROUPING(CASE WHEN by_folder THEN f.folder END)=1
 ), candidates AS (
   SELECT f.ordinal,f.path,f.metric,NULL::jsonb AS segment FROM filtered f WHERE NOT by_folder
   UNION ALL
   SELECT NULL,g.folder,g.amount,jsonb_build_object('folder',g.folder,'stats',g.stats)
   FROM groups g WHERE by_folder AND g.folder IS NOT NULL
 ), selected AS (
   SELECT c.*,count(*) OVER() AS total,row_number() OVER sorting AS pos
   FROM candidates c WINDOW sorting AS (ORDER BY
     CASE WHEN NOT reverse_order THEN c.metric END ASC,
     CASE WHEN reverse_order THEN c.metric END DESC,
     CASE WHEN reverse_order AND ordering='path' AND NOT by_folder THEN c.path END COLLATE "C" DESC,
     c.path COLLATE "C",c.ordinal)
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',coalesce(max(s.total),0),'stats',(SELECT stats FROM groups WHERE folder IS NULL),
   'rows',coalesce(jsonb_agg(CASE WHEN by_folder THEN s.segment ELSE jsonb_build_object(
     'ordinal',s.ordinal,'urlId',p.url_id,'path',s.path,'status',CASE WHEN NOT is_static THEN p.status END,
     'issues',p.issues,'incoming',p.incoming,'outgoing',p.outgoing,
     'facts',CASE WHEN p.facts IS NOT NULL THEN jsonb_build_object(
       'titles',p.facts->'titles','title',p.facts->'title','headings',p.facts->'headings',
       'descriptions',p.facts->'descriptions','description',p.facts->'description',
       'language',p.facts->'language','missingAlt',p.facts->'missingAlt',
       'noindex',p.facts->'noindex','canonicals',p.facts->'canonicals'
     ) || CASE WHEN p.facts->>'renderFailure' IN ('unavailable','timeout','unsupported','oversize','script')
          THEN jsonb_build_object('renderFailure',p.facts->>'renderFailure') ELSE '{}'::jsonb END
       || CASE WHEN p.facts->>'sitemap' IN ('added','unchanged','limited','unavailable')
          THEN jsonb_build_object('sitemap',p.facts->>'sitemap') ELSE '{}'::jsonb END
       || CASE WHEN p.facts->'fromSitemap'='true'::jsonb
          THEN jsonb_build_object('fromSitemap',true) ELSE '{}'::jsonb END
       || CASE WHEN p.facts ? 'relations' THEN jsonb_build_object('relations',jsonb_strip_nulls(jsonb_build_object(
         'title',(p.facts#>>'{relations,title}')::int, 'description',(p.facts#>>'{relations,description}')::int,
         'h1',(p.facts#>>'{relations,h1}')::int,'canonical',p.facts#>>'{relations,canonical}',
         'hreflang',CASE WHEN p.facts#>'{relations,hreflang}' IS NOT NULL THEN jsonb_build_object(
           'checked',(p.facts#>>'{relations,hreflang,checked}')::int,'missing',(p.facts#>>'{relations,hreflang,missing}')::int
         ) END
       ))) ELSE '{}'::jsonb END
       || CASE WHEN p.facts->'structured' IS NOT NULL THEN jsonb_build_object('structured',jsonb_build_object(
       'blocks',p.facts#>'{structured,blocks}','malformed',p.facts#>'{structured,malformed}',
       'untyped',p.facts#>'{structured,untyped}','skipped',p.facts#>'{structured,skipped}',
       'entities',p.facts#>'{structured,entities}','unknown',p.facts#>'{structured,unknown}','types',p.facts#>'{structured,types}'
     ) || CASE WHEN p.facts#>>'{structured,profiles,version}'='1' THEN jsonb_build_object('profiles',jsonb_build_object(
       'version',1,'checked',(p.facts#>>'{structured,profiles,checked}')::int,
       'limited',(p.facts#>>'{structured,profiles,limited}')::int,
       'affected',(p.facts#>>'{structured,profiles,affected}')::int,
       'hints',coalesce((SELECT jsonb_object_agg(k,v::int)
        FROM jsonb_each_text(p.facts#>'{structured,profiles,hints}') AS notices(k,v)
        WHERE k IN (
         'Product.name','Product.offers','Product.offers.price',
         'Product.offers.priceCurrency','BreadcrumbList.itemListElement','BreadcrumbList.position',
         'BreadcrumbList.name','BreadcrumbList.item','Event.name',
         'Event.location','Event.startDate','Event.previousStartDate',
         'Recipe.name','Recipe.image','VideoObject.name',
         'VideoObject.thumbnailUrl','VideoObject.uploadDate','LocalBusiness.name',
         'LocalBusiness.address'
        )),'{}'::jsonb)
     )) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN p.facts->'content' IS NOT NULL THEN jsonb_build_object('content',jsonb_build_object(
       'words',p.facts#>'{content,words}','sentences',p.facts#>'{content,sentences}',
       'paragraphs',p.facts#>'{content,paragraphs}','longestParagraph',p.facts#>'{content,longestParagraph}',
       'subheadings',p.facts#>'{content,subheadings}','lists',p.facts#>'{content,lists}'
     ) || CASE WHEN p.facts#>'{content,paragraphWords}' IS NOT NULL THEN jsonb_build_object(
       'paragraphWords',p.facts#>'{content,paragraphWords}'
     ) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN p.facts->'technical' IS NOT NULL THEN jsonb_build_object('technical',jsonb_build_object(
       'canonical',p.facts#>'{technical,canonical}','canonicalPath',p.facts#>'{technical,canonicalPath}',
       'lang',p.facts#>'{technical,lang}','alternates',p.facts#>'{technical,alternates}',
       'invalidAlternates',p.facts#>'{technical,invalidAlternates}','defaultAlternate',p.facts#>'{technical,defaultAlternate}',
       'nofollow',p.facts#>'{technical,nofollow}','viewport',p.facts#>'{technical,viewport}',
       'images',p.facts#>'{technical,images}','emptyAlt',p.facts#>'{technical,emptyAlt}',
       'unsizedImages',p.facts#>'{technical,unsizedImages}','lazyImages',p.facts#>'{technical,lazyImages}',
       'scripts',p.facts#>'{technical,scripts}','stylesheets',p.facts#>'{technical,stylesheets}',
       'titleChars',p.facts#>'{technical,titleChars}','descriptionChars',p.facts#>'{technical,descriptionChars}'
     )) ELSE '{}'::jsonb END END
   ) END ORDER BY s.pos),'[]'::jsonb))
 FROM selected s LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal);
END $$;
REVOKE ALL ON FUNCTION data.inventory_window(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) FROM PUBLIC;

-- Successor of the audit_rules.sql reader with the type filter. A page row also
-- carries its stored HTML size, response time, security header mask, the
-- recorded answer of a public crawl and the entities per structured type.
CREATE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean,markup_type text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN by_folder OR v IS NULL OR coalesce(jsonb_typeof(v->'rows'),'')<>'array' THEN v ELSE jsonb_set(v,'{rows}',(
   SELECT coalesce(jsonb_agg(CASE WHEN p.facts IS NULL OR coalesce(jsonb_typeof(r.item->'facts'),'')<>'object' THEN r.item
     ELSE jsonb_set(r.item,'{facts}',r.item->'facts'
       || CASE WHEN jsonb_typeof(p.facts->'relations')='object' THEN jsonb_build_object('relations',
         CASE WHEN jsonb_typeof(r.item#>'{facts,relations}')='object' THEN r.item#>'{facts,relations}' ELSE '{}'::jsonb END
         || data.relation_proofs(p.facts->'relations')) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'content' AND p.facts#>'{content,main}'='true'::jsonb
          THEN jsonb_build_object('content',r.item#>'{facts,content}'||'{"main":true}'::jsonb) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'structured' AND jsonb_typeof(p.facts#>'{structured,counts}')='object'
          THEN jsonb_build_object('structured',r.item#>'{facts,structured}'
            ||jsonb_build_object('counts',p.facts#>'{structured,counts}')) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'technical' THEN jsonb_build_object('technical',r.item#>'{facts,technical}'
          || CASE WHEN p.facts#>'{technical,refresh}'='true'::jsonb THEN '{"refresh":true}'::jsonb ELSE '{}'::jsonb END
          || jsonb_strip_nulls(jsonb_build_object(
            'bytes',CASE WHEN jsonb_typeof(p.facts#>'{technical,bytes}')='number' THEN p.facts#>'{technical,bytes}' END,
            'elapsed',CASE WHEN jsonb_typeof(p.facts#>'{technical,elapsed}')='number' THEN p.facts#>'{technical,elapsed}' END,
            'headers',CASE WHEN jsonb_typeof(p.facts#>'{technical,headers}')='number' THEN p.facts#>'{technical,headers}' END,
            'response',CASE WHEN jsonb_typeof(p.facts#>'{technical,response}')='object' THEN p.facts#>'{technical,response}' END)))
          ELSE '{}'::jsonb END)
     END ORDER BY r.n),'[]'::jsonb)
   FROM jsonb_array_elements(v->'rows') WITH ORDINALITY r(item,n)
   LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=(r.item->>'ordinal')::int
     AND p.url_id=(r.item->>'urlId')::uuid)) END
 FROM data.inventory_window(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,directory,by_folder,markup_type) v
$$;
REVOKE ALL ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) TO cf_app;

-- The earlier signature stays for a running older build and reads without a
-- type. Its copy of the window is no longer needed.
CREATE OR REPLACE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.insight_inventory(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,directory,by_folder,NULL::text)
$$;
DROP FUNCTION data.inventory_window(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean);

-- Idempotent: runs that still keep details and lack the newer counts.
UPDATE data.audit r SET stats=data.run_stats(r.workspace_id,r.id)
WHERE (r.stats IS NULL OR NOT r.stats ? 'levels')
  AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=r.workspace_id AND p.audit_id=r.id);
