-- Compact counts for every published run. Page details stay for the last three
-- complete runs of a site, these numbers stay with the run summary. Trends and
-- run comparisons therefore also reach older runs. Only derived counts are
-- stored, never markup, paths or excerpts.
ALTER TABLE data.audit ADD COLUMN stats jsonb;
ALTER TABLE data.audit ADD CONSTRAINT audit_stats_shape CHECK (stats IS NULL OR (
  jsonb_typeof(stats)='object' AND stats->>'version'='1' AND octet_length(stats::text)<=16384));
GRANT SELECT (stats) ON data.audit TO cf_app;

-- Counts of one run from its stored pages and link graph. Click depth follows
-- the same rules as the depth reader: breadth first from the entry page over
-- distinct other targets, unknown above 10,000 pages or 500,000 graph rows.
-- The error rules mirror ruleSeverity in the contracts package.
CREATE FUNCTION data.run_stats(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 n integer;
 known boolean;
 seen integer[];
 frontier integer[];
 reached integer[];
 d integer := 0;
 x integer;
 result jsonb;
BEGIN
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 IF n=0 THEN RETURN NULL; END IF;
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
   SELECT p.ordinal,p.issues,p.facts,u.path,
     CASE WHEN r.source<>'export' THEN p.status END AS status,
     CASE WHEN known THEN seen[p.ordinal+1] END AS depth,
     p.facts#>>'{technical,canonical}' AS canonical,
     coalesce((p.facts#>>'{technical,alternates}')::int,0) AS alternates,
     p.facts->'structured' AS markup
   FROM data.audit_page p
   JOIN data.audit r ON r.workspace_id=w AND r.id=a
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
     'density',round(100.0*count(*) FILTER(WHERE ordinal>0 AND content_sources>0)/(count(*)-1))::int) END
 ) INTO result FROM measured;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.run_stats(uuid,uuid) FROM PUBLIC;

-- Successor of export_selection.sql. Every publication path ends here, so the
-- counts of a new run are stored in the same transaction. Runs about to lose
-- their details are covered first. The retention limits stay unchanged.
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.audit r SET stats=data.run_stats(w,r.id) WHERE r.workspace_id=w AND r.id IN (
   SELECT q.id FROM data.audit q WHERE q.workspace_id=w AND q.stats IS NULL
     AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=q.id)
   ORDER BY q.checked_at DESC LIMIT 10);
 WITH recent AS (
    SELECT r.id,r.checked_at,r.coverage,r.source,
        row_number() OVER (PARTITION BY r.coverage ORDER BY r.checked_at DESC,r.revision DESC) AS position
    FROM data.audit r WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), discarded AS (
    SELECT id FROM recent WHERE position>CASE WHEN coverage='complete' THEN 3 WHEN source='export' THEN 2 ELSE 1 END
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

-- Page level changes per rule between two runs that both keep details and
-- identify pages with the same normalization. new: affected later only.
-- fixed: affected earlier, checked later without it. unchanged: both.
CREATE FUNCTION data.insight_rule_changes(w uuid,earlier uuid,later uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH b AS (
   SELECT p.url_id,k.rule FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
   WHERE p.workspace_id=w AND p.audit_id=earlier
 ), c AS (
   SELECT p.url_id,k.rule FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
   WHERE p.workspace_id=w AND p.audit_id=later
 ), present AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=later
 ), joined AS (
   SELECT coalesce(c.rule,b.rule) AS rule,b.url_id IS NOT NULL AS was,c.url_id IS NOT NULL AS now,
     x.url_id IS NOT NULL AS checked
   FROM b FULL JOIN c ON c.url_id=b.url_id AND c.rule=b.rule
   LEFT JOIN present x ON x.url_id=coalesce(c.url_id,b.url_id)
 )
 SELECT coalesce(jsonb_object_agg(t.rule,jsonb_build_object('new',t.added,'fixed',t.fixed,'unchanged',t.kept)),'{}'::jsonb)
 FROM (SELECT j.rule,count(*) FILTER(WHERE j.now AND NOT j.was) AS added,
   count(*) FILTER(WHERE j.was AND NOT j.now AND j.checked) AS fixed,
   count(*) FILTER(WHERE j.was AND j.now) AS kept FROM joined j GROUP BY j.rule) t);
END $$;

CREATE FUNCTION data.insight_rule_pages(w uuid,earlier uuid,later uuid,rule_key text,state text,page_number int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF state IS NULL OR state NOT IN ('new','fixed','unchanged') OR page_number IS NULL
    OR page_number NOT BETWEEN 1 AND 500 OR rule_key IS NULL THEN RAISE insufficient_privilege; END IF;
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH b AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=earlier AND rule_key=ANY(p.issues)
 ), c AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=later AND rule_key=ANY(p.issues)
 ), present AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=later
 ), picked AS (
   SELECT c.url_id FROM c WHERE state='new' AND NOT EXISTS(SELECT FROM b WHERE b.url_id=c.url_id)
   UNION ALL
   SELECT b.url_id FROM b WHERE state='fixed' AND NOT EXISTS(SELECT FROM c WHERE c.url_id=b.url_id)
     AND EXISTS(SELECT FROM present x WHERE x.url_id=b.url_id)
   UNION ALL
   SELECT c.url_id FROM c WHERE state='unchanged' AND EXISTS(SELECT FROM b WHERE b.url_id=c.url_id)
 ), listed AS (
   SELECT u.id,u.path FROM picked k JOIN data.url_ref u ON u.workspace_id=w AND u.id=k.url_id
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM listed),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('urlId',l.id,'path',l.path) ORDER BY l.path,l.id)
     FROM (SELECT * FROM listed ORDER BY path,id OFFSET (page_number-1)*20 LIMIT 20) l),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION data.insight_rule_changes(uuid,uuid,uuid),
 data.insight_rule_pages(uuid,uuid,uuid,text,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_rule_changes(uuid,uuid,uuid),
 data.insight_rule_pages(uuid,uuid,uuid,text,text,int) TO cf_app;

-- Idempotent: only runs that still keep details and have no counts yet.
UPDATE data.audit r SET stats=data.run_stats(r.workspace_id,r.id)
WHERE r.stats IS NULL AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=r.workspace_id AND p.audit_id=r.id);
