-- Crawl log readers (16 Dec 2026). Signed-in website members read the request
-- log of a published run, a compact timeline and the live state of a running
-- confirmed public crawl. Only derived numbers and paths leave the database.

-- The live reader counts answers and their times without detoasting every
-- journal entry. Both columns are derived on write and never fail it.
ALTER TABLE jobs.audit_crawl
 ADD COLUMN fetched_at bigint GENERATED ALWAYS AS (CASE
   WHEN entry ? 'path' AND entry#>>'{observation,at}' ~ '^[1-9][0-9]{0,14}$'
   THEN (entry#>>'{observation,at}')::bigint END) STORED,
 ADD COLUMN outcome smallint GENERATED ALWAYS AS (CASE
   WHEN NOT entry ? 'path' THEN NULL
   WHEN entry#>'{observation,ok}'='false'::jsonb THEN 0
   WHEN entry#>>'{observation,status}' ~ '^[1-5][0-9]{2}$'
   THEN (entry#>>'{observation,status}')::smallint END) STORED;

-- One page of the request log in fetch order. Pages of older runs sort by
-- their report order. Click depth follows data.run_stats: breadth first from
-- the entry page over distinct other targets, unknown above 10,000 pages or
-- 500,000 graph rows.
CREATE FUNCTION data.crawl_log(w uuid,a uuid,newest boolean,after_key bigint,after_ord integer,size integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 n integer;
 known boolean;
 seen integer[];
 frontier integer[];
 reached integer[];
 d integer := 0;
 x integer;
 dir integer := CASE WHEN newest THEN -1 ELSE 1 END;
BEGIN
 IF newest IS NULL OR size IS NULL OR size NOT BETWEEN 1 AND 500 OR (after_key IS NULL)<>(after_ord IS NULL)
 THEN RAISE invalid_parameter_value; END IF;
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 known := n BETWEEN 1 AND 10000 AND (SELECT count(*) FROM (SELECT FROM data.graph g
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
     'depth',CASE WHEN known THEN seen[p.ordinal+1] END,
     'tries',p.fetch_tries,'hops',p.fetch_hops,'rendered',p.rendered) ORDER BY s.pos),'[]'::jsonb))
 FROM shown s
 JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 WHERE s.pos<=size);
END $$;

-- Contiguous slots of whole minutes, at most 120, from the first request of a
-- published run, with its stored crawl outcome.
CREATE FUNCTION data.crawl_timeline(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r data.audit;
 first_at bigint;
 last_at bigint;
 base bigint;
 width bigint := 60000;
 slots integer := 0;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM data.audit WHERE workspace_id=w AND id=a;
 SELECT min(p.fetched_at),max(p.fetched_at) INTO first_at,last_at FROM data.audit_page p
 WHERE p.workspace_id=w AND p.audit_id=a AND p.fetched_at IS NOT NULL;
 IF first_at IS NOT NULL THEN
   base := first_at-first_at%60000;
   width := ceil((last_at-base+1)/(120*60000.0))::bigint*60000;
   slots := ceil((last_at-base+1)/width::numeric)::int;
 END IF;
 RETURN (WITH logged AS MATERIALIZED (
   SELECT ((p.fetched_at-base)/width)::int AS slot,p.status,p.fetch_hops AS hops,
     coalesce(p.fetch_ms,CASE WHEN p.facts#>>'{technical,elapsed}' ~ '^[0-9]{1,8}$'
       THEN (p.facts#>>'{technical,elapsed}')::int END) AS ms
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.fetched_at IS NOT NULL
 ), grouped AS (
   SELECT l.slot,count(*) AS pages,
     percentile_disc(0.5) WITHIN GROUP (ORDER BY l.ms) AS median,
     percentile_disc(0.9) WITHIN GROUP (ORDER BY l.ms) AS p90,
     count(*) FILTER(WHERE l.status<300 AND l.hops=0) AS ok,
     count(*) FILTER(WHERE l.status<300 AND l.hops>0) AS redirected,
     count(*) FILTER(WHERE l.status BETWEEN 400 AND 499) AS client,
     count(*) FILTER(WHERE l.status>=500) AS server
   FROM logged l GROUP BY l.slot
 )
 SELECT jsonb_build_object(
   'crawl',CASE WHEN r.crawl_mode IS NOT NULL THEN jsonb_build_object('mode',r.crawl_mode,'stop',r.crawl_stop,
     'paused',r.crawl_paused,'throttled',r.crawl_throttled,'blocked',r.crawl_blocked,
     'blockedPaths',to_jsonb(r.crawl_blocked_paths),'sitemapUnchecked',r.crawl_sitemap_unchecked) END,
   'logged',(SELECT count(*) FROM logged),
   'startedAt',first_at,'endedAt',last_at,'bucket',width,
   'median',(SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY l.ms) FROM logged l),
   'p90',(SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY l.ms) FROM logged l),
   'points',coalesce((SELECT jsonb_agg(jsonb_build_object('at',base+i*width,'pages',coalesce(g.pages,0),
     'median',g.median,'p90',g.p90,'ok',coalesce(g.ok,0),'redirected',coalesce(g.redirected,0),
     'clientError',coalesce(g.client,0),'serverError',coalesce(g.server,0)) ORDER BY i)
     FROM generate_series(0,slots-1) i LEFT JOIN grouped g ON g.slot=i),'[]'::jsonb)));
END $$;

-- Live state of a running confirmed public crawl for its signed-in members:
-- counts, throughput over the last minute and the newest twenty requests.
CREATE FUNCTION jobs.crawl_live(w uuid,op uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH j AS MATERIALIZED (
   SELECT j.id,j.workspace_id,CASE WHEN j.input->>'pageLimit' ~ '^[0-9]{1,4}$'
     THEN (j.input->>'pageLimit')::int END AS page_limit FROM jobs.operation j
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false) AND j.id=op AND j.workspace_id=w
     AND j.organization_id::text=app.config('org') AND j.status='running'
     AND j.public_https_approval_id IS NOT NULL
 ), c AS MATERIALIZED (
   SELECT c.seq,c.fetched_at,c.outcome FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id
   AND c.workspace_id=j.workspace_id WHERE c.outcome IS NOT NULL
 ), latest AS (
   SELECT c.entry FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id AND c.workspace_id=j.workspace_id
   WHERE c.entry->>'checked' ~ '^[0-9]{1,4}$' AND c.entry->>'planned' ~ '^[0-9]{1,4}$'
   ORDER BY c.seq DESC LIMIT 1
 ), recent AS (
   SELECT c.seq,c.entry,c.fetched_at,c.outcome FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id
   AND c.workspace_id=j.workspace_id WHERE c.outcome IS NOT NULL ORDER BY c.seq DESC LIMIT 20
 ), span AS (
   SELECT min(fetched_at) AS first_at,max(fetched_at) AS last_at FROM c
 )
 SELECT jsonb_build_object('pageLimit',j.page_limit,
   'checked',(l.entry->>'checked')::int,
   'planned',greatest((l.entry->>'planned')::int,(l.entry->>'checked')::int),
   'queued',greatest((l.entry->>'planned')::int-(l.entry->>'checked')::int,0),
   'errors',(SELECT count(*) FROM c WHERE c.outcome>=400),
   'failed',(SELECT count(*) FROM c WHERE c.outcome=0),
   'startedAt',s.first_at,'lastAt',s.last_at,
   'perSecond',coalesce(round((SELECT count(*) FROM c WHERE c.fetched_at>s.last_at-60000)
     /greatest(1.0,least(60000,s.last_at-s.first_at)/1000.0),2),0),
   'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('path',left(r.entry->>'path',600),
     'status',nullif(r.outcome,0),
     'reason',CASE WHEN r.outcome=0 THEN left(r.entry#>>'{observation,reason}',40) END,
     'fetchedAt',r.fetched_at,
     'ms',CASE WHEN r.entry#>>'{observation,ms}' ~ '^[0-9]{1,8}$' THEN (r.entry#>>'{observation,ms}')::int END,
     'hops',CASE WHEN r.entry#>>'{observation,redirects}' ~ '^[0-5]$' THEN (r.entry#>>'{observation,redirects}')::int END)
     ORDER BY r.seq DESC) FROM recent r),'[]'::jsonb))
 FROM j CROSS JOIN latest l CROSS JOIN span s WHERE j.page_limit IS NOT NULL
$$;

-- Run time of published runs for the run history: from the first claim of the
-- run's own job to the resolution of its effect. Null for imports and receipts.
CREATE FUNCTION data.crawl_durations(w uuid,ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(a.id,t.resolved_at-j.started_at),'{}'::jsonb)
 FROM data.audit a
 JOIN jobs.operation j ON j.id=a.operation_id AND j.workspace_id=a.workspace_id AND j.result_id=a.id
 JOIN jobs.intent t ON t.operation_id=j.id AND t.workspace_id=j.workspace_id
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.permits(w,false) AND j.organization_id::text=app.config('org')
   AND a.workspace_id=w AND a.id=ANY(ids) AND cardinality(ids)<=500
   AND j.started_at IS NOT NULL AND t.resolved_at>=j.started_at
$$;

REVOKE ALL ON FUNCTION data.crawl_log(uuid,uuid,boolean,bigint,integer,integer),
 data.crawl_timeline(uuid,uuid),jobs.crawl_live(uuid,uuid),data.crawl_durations(uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.crawl_log(uuid,uuid,boolean,bigint,integer,integer),
 data.crawl_timeline(uuid,uuid),jobs.crawl_live(uuid,uuid),data.crawl_durations(uuid,uuid[]) TO cf_app;
