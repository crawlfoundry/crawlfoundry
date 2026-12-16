-- Successor of audit_data_gaps.sql for data.run_stats: links.orphans counts
-- pages listed in an evaluated sitemap without a referring page, so the link
-- summary stays complete after page details are removed. Unchanged otherwise.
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
     -- Listed in an evaluated sitemap without a referring page. Assessable
     -- only for a complete links run (CrawlExtent.linkMetrics).
     'orphans',CASE WHEN bool_or(facts->>'sitemap' IN ('added','unchanged')) THEN count(*) FILTER(
       WHERE ordinal>0 AND sources=0 AND facts->'fromSitemap'='true'::jsonb) END,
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

-- Successor of audit_data_gaps.sql. Each site keeps the page details of its
-- three newest runs and, when it is older, of its newest complete run, so a few
-- small partial crawls never evict the last whole-site crawl. At the largest
-- page limit that is at most four runs of 5,000 pages, about 20,000 page rows
-- (roughly 9 KB each with indexes in development, under 200 MB per site).
-- Separate slots for partial rechecks and exports, expiry and the remaining
-- clean-up are unchanged.
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.audit r SET stats=data.run_stats(w,r.id) WHERE r.workspace_id=w AND r.id IN (
   SELECT q.id FROM data.audit q WHERE q.workspace_id=w AND (q.stats IS NULL OR NOT q.stats ? 'levels'
       OR (jsonb_typeof(q.stats->'links')='object' AND jsonb_typeof(q.stats->'sitemap')='object'
         AND NOT q.stats->'links' ? 'orphans'))
     AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=q.id)
   ORDER BY q.checked_at DESC LIMIT 10);
 WITH kept AS (
    SELECT r.id,r.checked_at,r.revision,r.source,r.coverage,
      r.coverage='partial' AND (r.source='export' OR coalesce(j.input ? 'packageId',false)) AS subset
    FROM data.audit r LEFT JOIN jobs.operation j ON j.id=r.operation_id AND j.workspace_id=r.workspace_id
    WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), recent AS (
    SELECT k.*,row_number() OVER (PARTITION BY k.subset ORDER BY k.checked_at DESC,k.revision DESC) AS position
    FROM kept k
 ), whole AS (
    SELECT k.id FROM kept k WHERE NOT k.subset AND k.coverage='complete'
    ORDER BY k.checked_at DESC,k.revision DESC LIMIT 1
 ), discarded AS (
    SELECT id FROM recent WHERE (position>CASE WHEN NOT subset THEN 3 WHEN source='export' THEN 2 ELSE 1 END
         AND id NOT IN (SELECT id FROM whole))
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
