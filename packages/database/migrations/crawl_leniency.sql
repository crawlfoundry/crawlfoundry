-- Lenient site crawl (16 Dec 2026, rule set 7, ADR 0008). The crawl keeps every
-- security bound (SSRF, IP pinning, token paths, Crawl-delay, one active run per
-- website) and loosens the evidence and failure bounds. Every input, owner,
-- approval, cancellation and fence check keeps its earlier form.

-- Mirrors auditRunBudget() in @crawlfoundry/contracts/audit: 300 seconds plus
-- 3 seconds per page for HTML, 30 seconds per rendered page as before.
CREATE OR REPLACE FUNCTION jobs.run_budget(input jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(input->'pageLimit')='number' AND input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN
   CASE WHEN input ? 'render' THEN 30000+30000*(input->>'pageLimit')::bigint
   ELSE 300000+3000*(input->>'pageLimit')::bigint END ELSE 0 END
$$;

-- The page limit counts reported pages. Requests stop at twice the limit, so the
-- journal holds up to 2*pageLimit request entries plus the sitemap and fallback.
ALTER TABLE jobs.audit_crawl DROP CONSTRAINT audit_crawl_bound,
 ADD CONSTRAINT audit_crawl_bound CHECK (seq BETWEEN 0 AND 10001 AND generation>0
   AND jsonb_typeof(entry)='object' AND octet_length(entry::text)<=4194304);

CREATE OR REPLACE FUNCTION jobs.save_crawl(op uuid,fence integer,effect uuid,seq_no integer,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 BEGIN
   IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 EXCEPTION WHEN insufficient_privilege THEN RETURN false;
 END;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF j.status<>'running' OR NOT jobs.progress_eligible(j) OR seq_no IS NULL
    OR seq_no NOT BETWEEN 0 AND 2*(j.input->>'pageLimit')::integer+1
    OR jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>4194304
    OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op AND t.workspace_id=j.workspace_id
      AND t.effect_id=effect AND t.resolved_at IS NULL)
 THEN RETURN false; END IF;
 INSERT INTO jobs.audit_crawl AS c(operation_id,workspace_id,effect_id,seq,generation,entry)
 VALUES(op,j.workspace_id,effect,seq_no,fence,doc)
 ON CONFLICT(operation_id,seq) DO UPDATE SET generation=excluded.generation,entry=excluded.entry
 WHERE c.workspace_id=excluded.workspace_id AND c.effect_id=excluded.effect_id AND c.generation<=excluded.generation;
 RETURN FOUND;
END $$;

-- Pages that failed after their retries: no answer, no public address or a
-- broken or foreign redirect. A count and up to 50 examples {path, reason}.
-- NULL for runs before this log.
ALTER TABLE data.audit
 ADD COLUMN crawl_failed integer,
 ADD COLUMN crawl_failed_pages jsonb,
 ADD CONSTRAINT audit_crawl_failed CHECK ((crawl_failed IS NULL)=(crawl_failed_pages IS NULL)
   AND (crawl_failed IS NULL OR (crawl_mode IS NOT NULL AND crawl_failed BETWEEN 0 AND 1000000
     AND jsonb_typeof(crawl_failed_pages)='array' AND jsonb_array_length(crawl_failed_pages)<=least(50,crawl_failed))));

-- data.store_crawl of audit_crawl_log.sql with the optional failed pages.
CREATE OR REPLACE FUNCTION data.store_crawl(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 IF a.interrupted OR a.crawl_mode IS NOT NULL OR j.input->>'mode'<>'http'
   OR jsonb_typeof(doc) IS DISTINCT FROM 'object'
   OR doc-ARRAY['mode','stop','paused','throttled','blocked','blockedPaths','sitemapUnchecked','pages','failed','failedPages']<>'{}'::jsonb
   OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'pages')<>a.pages_checked
   OR jsonb_typeof(doc->'mode') IS DISTINCT FROM 'string' OR doc->>'mode' NOT IN ('links','sitemap','list')
   OR (j.input ? 'crawl' AND doc->>'mode'<>j.input->>'crawl')
   OR (NOT j.input ? 'crawl' AND doc->>'mode'='list')
   OR jsonb_typeof(doc->'paused') IS DISTINCT FROM 'number' OR jsonb_typeof(doc->'throttled') IS DISTINCT FROM 'number'
   OR doc->>'paused' !~ '^[0-9]{1,8}$' OR doc->>'throttled' !~ '^[0-9]{1,7}$'
   OR jsonb_typeof(doc->'blocked') IS DISTINCT FROM 'number' OR doc->>'blocked' !~ '^[0-9]{1,7}$'
   OR jsonb_typeof(doc->'blockedPaths') IS DISTINCT FROM 'array'
   OR jsonb_array_length(doc->'blockedPaths')>least(4,(doc->>'blocked')::int)
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'blockedPaths') b(path) WHERE jsonb_typeof(b.path)<>'string'
     OR octet_length(b.path#>>'{}') NOT BETWEEN 1 AND 600 OR left(b.path#>>'{}',1)<>'/')
   OR (doc ? 'failed')<>(doc ? 'failedPages')
   OR (doc ? 'failed' AND (jsonb_typeof(doc->'failed') IS DISTINCT FROM 'number' OR doc->>'failed' !~ '^[0-9]{1,7}$'
     OR jsonb_typeof(doc->'failedPages') IS DISTINCT FROM 'array'
     OR jsonb_array_length(doc->'failedPages')>least(50,(doc->>'failed')::int)
     OR EXISTS(SELECT FROM jsonb_array_elements(doc->'failedPages') f(item) WHERE jsonb_typeof(f.item)<>'object'
       OR f.item-ARRAY['path','reason']<>'{}'::jsonb OR jsonb_typeof(f.item->'path')<>'string'
       OR octet_length(f.item->>'path') NOT BETWEEN 1 AND 600 OR left(f.item->>'path',1)<>'/'
       OR coalesce(f.item->>'reason','') NOT IN ('unreachable','dns','redirect'))))
   OR NOT (doc->'sitemapUnchecked'='null'::jsonb OR coalesce(jsonb_typeof(doc->'sitemapUnchecked')='number'
     AND doc->>'sitemapUnchecked' ~ '^[0-9]{1,7}$',false))
   OR coalesce(doc->'stop'='null'::jsonb OR doc->>'stop' IN ('limit','time','throttled','unreachable','skipped'),false) IS NOT TRUE
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') e(entry) WHERE e.entry<>'null'::jsonb AND
     CASE WHEN jsonb_typeof(e.entry)<>'array' THEN true WHEN jsonb_array_length(e.entry)<>5 THEN true
       WHEN EXISTS(SELECT FROM jsonb_array_elements(e.entry) v(x)
         WHERE jsonb_typeof(v.x)<>'number' OR v.x#>>'{}' !~ '^[0-9]{1,15}$') THEN true
       -- Worker and database clocks may differ slightly. A day bounds the skew.
       ELSE (e.entry->>0)::bigint NOT BETWEEN 1 AND now_ms+86400000 OR (e.entry->>1)::bigint>86400000
         OR (e.entry->>2)::bigint>5 OR (e.entry->>3)::bigint NOT BETWEEN 1 AND 10000 OR (e.entry->>4)::bigint>1
         OR ((e.entry->>4)::bigint=1 AND a.source<>'rendered') END)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit SET crawl_mode=doc->>'mode',crawl_stop=doc->>'stop',
   crawl_paused=(doc->>'paused')::int,crawl_throttled=(doc->>'throttled')::int,
   crawl_blocked=(doc->>'blocked')::int,
   crawl_blocked_paths=ARRAY(SELECT jsonb_array_elements_text(doc->'blockedPaths')),
   crawl_sitemap_unchecked=(doc->>'sitemapUnchecked')::int,
   crawl_failed=(doc->>'failed')::int,
   crawl_failed_pages=CASE WHEN doc ? 'failedPages' THEN (SELECT coalesce(jsonb_agg(
     jsonb_build_object('path',f.item->>'path','reason',f.item->>'reason') ORDER BY n),'[]'::jsonb)
     FROM jsonb_array_elements(doc->'failedPages') WITH ORDINALITY f(item,n)) END
 WHERE id=a.id AND workspace_id=a.workspace_id;
 -- The duration stays in facts.technical.elapsed where a page has facts.
 UPDATE data.audit_page p SET fetched_at=(e.entry->>0)::bigint,
   fetch_ms=CASE WHEN p.facts IS NULL THEN (e.entry->>1)::int END,
   fetch_hops=(e.entry->>2)::smallint,fetch_tries=(e.entry->>3)::smallint,rendered=(e.entry->>4)::int=1
 FROM jsonb_array_elements(doc->'pages') WITH ORDINALITY e(entry,ord)
 WHERE p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.ordinal=e.ord-1 AND e.entry<>'null'::jsonb;
END $$;
REVOKE ALL ON FUNCTION data.store_crawl(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_crawl(uuid,jsonb) TO cf_worker;

-- data.crawl_timeline of audit_crawl_read.sql. The crawl outcome also carries the
-- failed pages (absent for older runs).
CREATE OR REPLACE FUNCTION data.crawl_timeline(w uuid,a uuid) RETURNS jsonb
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
     'blockedPaths',to_jsonb(r.crawl_blocked_paths),'sitemapUnchecked',r.crawl_sitemap_unchecked)
     || CASE WHEN r.crawl_failed IS NOT NULL THEN jsonb_build_object('failed',r.crawl_failed,
       'failedPages',r.crawl_failed_pages) ELSE '{}'::jsonb END END,
   'logged',(SELECT count(*) FROM logged),
   'startedAt',first_at,'endedAt',last_at,'bucket',width,
   'median',(SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY l.ms) FROM logged l),
   'p90',(SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY l.ms) FROM logged l),
   'points',coalesce((SELECT jsonb_agg(jsonb_build_object('at',base+i*width,'pages',coalesce(g.pages,0),
     'median',g.median,'p90',g.p90,'ok',coalesce(g.ok,0),'redirected',coalesce(g.redirected,0),
     'clientError',coalesce(g.client,0),'serverError',coalesce(g.server,0)) ORDER BY i)
     FROM generate_series(0,slots-1) i LEFT JOIN grouped g ON g.slot=i),'[]'::jsonb)));
END $$;

-- data.relation_proofs of audit_asset_access.sql with the rule set 7 bounds:
-- every language alternate (up to 512, states ok and self included) and up to
-- 50 assets per kind (150). Peers and redirects keep four.
CREATE OR REPLACE FUNCTION data.relation_proofs(stored jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object(
     'content',(stored->>'content')::int,'invalidTargets',(stored->>'invalidTargets')::int,
     'openTargets',(stored->>'openTargets')::int,'chains',(stored->>'chains')::int,
     'unverified',CASE WHEN stored->'unverified'='true'::jsonb THEN true END))
   || coalesce((SELECT jsonb_build_object('peers',jsonb_agg(jsonb_build_object('path',x->'path','fields',x->'fields') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'peers')='array' THEN stored->'peers' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('alternates',jsonb_agg(jsonb_build_object('path',x->'path','lang',x->'lang','state',x->'state')
       || CASE WHEN x->'missingReturn'='true'::jsonb THEN '{"missingReturn":true}'::jsonb ELSE '{}'::jsonb END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'alternates')='array' THEN stored->'alternates' END) WITH ORDINALITY e(x,n)
     WHERE n<=512 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('assets',jsonb_agg((CASE WHEN x->>'kind'='image'
       THEN jsonb_build_object('kind','image','path',x->'path','alt',x->'alt','width',x->'width','height',x->'height','lazy',x->'lazy')
       ELSE jsonb_build_object('kind',x->'kind','path',x->'path') END)
       || CASE WHEN x->'httpStatus'='null'::jsonb THEN '{"httpStatus":null}'::jsonb
          WHEN jsonb_typeof(x->'httpStatus')='number' AND x->>'httpStatus' ~ '^[2-5][0-9][0-9]$'
          THEN jsonb_build_object('httpStatus',(x->>'httpStatus')::int) ELSE '{}'::jsonb END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'assets')='array' THEN stored->'assets' END) WITH ORDINALITY e(x,n)
     WHERE n<=150 AND jsonb_typeof(x)='object' AND x->>'kind' IN ('image','script','style') HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('redirects',jsonb_agg(jsonb_build_object('path',x->'path','hops',x->'hops') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'redirects')='array' THEN stored->'redirects' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION data.relation_proofs(jsonb) FROM PUBLIC;

-- Rule set 7 changes no rule. Every finding compares with rule set 6 as before.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7) AND later IN (2,3,4,5,6,7) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7) AND later IN (3,4,5,6,7) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7) AND later IN (4,5,6,7) AND k IN ('canonical_target','hreflang_target','hreflang_return',
   'title_duplicate','description_duplicate','heading_duplicate','content_duplicate','redirect_chain',
   'meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7) AND later IN (6,7) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7) AND later IN (5,6,7) AND k IN ('title_long','title_short','description_long',
   'description_short','title_heading_same','text_encoding','robots_nofollow','canonical_missing',
   'hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large','anchor_empty',
   'anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak','image_unsized',
   'mixed_content','form_insecure','link_script','structured_fields','structured_untyped')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,7,value->>'rule'),false)
$$;

-- Lab measurement. 'queued' waits for the worker, 'running' measures, 'pending'
-- stays readable for older rows. Each page result is stored at once, so measured
-- and failed are live. lab_beat is the last sign of the measuring worker.
ALTER TABLE data.audit_performance DROP CONSTRAINT performance_state,
 ADD COLUMN lab_beat bigint,
 ADD CONSTRAINT performance_state CHECK (stored_at>0 AND lab_pages BETWEEN 1 AND 100
   AND lab_state IN ('pending','queued','running','measured','partial','failed','disabled','interrupted')
   AND (lab_state IN ('pending','queued','running','disabled'))=(lab_at IS NULL)
   AND (lab_beat IS NULL OR lab_beat>0)
   AND (lab_browser IS NULL OR octet_length(lab_browser) BETWEEN 1 AND 80));

-- One-time cleanup: a pending lab of a lost worker never ends otherwise.
UPDATE data.audit_performance SET lab_state='interrupted',lab_at=floor(extract(epoch FROM clock_timestamp())*1000)
WHERE lab_state='pending' AND stored_at<floor(extract(epoch FROM clock_timestamp())*1000)-7200000;

-- data.store_audit_performance of audit_performance.sql. A new lab run of a
-- website starts 'queued' and ends the waiting labs of its older runs.
CREATE OR REPLACE FUNCTION data.store_audit_performance(op uuid,effect uuid,doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; n integer; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op
   AND t.workspace_id=j.workspace_id AND t.effect_id=effect) THEN RETURN NULL; END IF;
 SELECT * INTO a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 IF j.status<>'completed' OR NOT FOUND OR j.input->>'mode'<>'http'
   OR EXISTS(SELECT FROM data.audit_performance r WHERE r.workspace_id=a.workspace_id AND r.audit_id=a.id)
 THEN RETURN '{"stored":false}'::jsonb; END IF;
 IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc-ARRAY['lab','pages']<>'{}'::jsonb
   OR jsonb_typeof(doc->'lab') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'pages')>a.pages_checked
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') e(entry) WHERE
     CASE WHEN jsonb_typeof(e.entry)<>'array' OR jsonb_array_length(e.entry)<>12 THEN true
       WHEN jsonb_typeof(e.entry->0)<>'string' OR octet_length(e.entry->>0) NOT BETWEEN 1 AND 2048 THEN true
       ELSE EXISTS(SELECT FROM jsonb_array_elements(e.entry) WITH ORDINALITY v(x,i)
         WHERE i>1 AND (jsonb_typeof(v.x)<>'number' OR v.x#>>'{}' !~ '^[0-9]{1,5}$' OR (v.x#>>'{}')::int>32767)) END)
 THEN RAISE insufficient_privilege; END IF;
 n:=coalesce((SELECT s.pages FROM app.audit_lab_setting s WHERE s.workspace_id=a.workspace_id),10);
 IF (doc->'lab')::boolean THEN
   UPDATE data.audit_performance SET lab_state='interrupted',lab_at=now_ms
   WHERE workspace_id=a.workspace_id AND lab_state IN ('pending','queued');
 END IF;
 INSERT INTO data.audit_performance(workspace_id,audit_id,stored_at,lab_pages,lab_state)
 VALUES(a.workspace_id,a.id,now_ms,n,CASE WHEN (doc->'lab')::boolean THEN 'queued' ELSE 'disabled' END);
 INSERT INTO data.audit_page_performance(workspace_id,audit_id,ordinal,scripts,inline_scripts,stylesheets,
   inline_styles,images,fonts,iframes,third_party,blocking_scripts,blocking_styles,preloads)
 SELECT DISTINCT ON (p.ordinal) a.workspace_id,a.id,p.ordinal,(e.entry->>1)::int,(e.entry->>2)::int,(e.entry->>3)::int,
   (e.entry->>4)::int,(e.entry->>5)::int,(e.entry->>6)::int,(e.entry->>7)::int,(e.entry->>8)::int,
   least((e.entry->>9)::int,(e.entry->>1)::int),least((e.entry->>10)::int,(e.entry->>3)::int),(e.entry->>11)::int
 FROM jsonb_array_elements(doc->'pages') e(entry)
 JOIN data.url_ref u ON u.workspace_id=a.workspace_id AND u.normalization=a.normalization AND u.path=e.entry->>0
 JOIN data.audit_page p ON p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.url_id=u.id
 ORDER BY p.ordinal;
 RETURN jsonb_build_object('stored',true,'pages',n);
END $$;
REVOKE ALL ON FUNCTION data.store_audit_performance(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_audit_performance(uuid,uuid,jsonb) TO cf_worker;

-- The run's own lab row, locked, if the effect belongs to the operation.
CREATE FUNCTION data.lab_row(op uuid,effect uuid) RETURNS data.audit_performance
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; r data.audit_performance;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op
   AND t.workspace_id=j.workspace_id AND t.effect_id=effect) THEN RETURN NULL; END IF;
 SELECT * INTO r FROM data.audit_performance WHERE workspace_id=j.workspace_id AND audit_id=j.result_id FOR UPDATE;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION data.lab_row(uuid,uuid) FROM PUBLIC;

-- The worker starts measuring. paths: the sample in order. Results of the same
-- path in the same workspace measured within 24 hours (measuredAt) are copied and
-- returned, so only missing or older pages are measured. NULL when the run is no
-- longer queued (superseded, interrupted or already started).
CREATE FUNCTION data.start_audit_lab(op uuid,effect uuid,paths jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_performance; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); reused jsonb;
BEGIN
 r:=data.lab_row(op,effect);
 IF r.audit_id IS NULL OR r.lab_state NOT IN ('queued','pending') THEN RETURN NULL; END IF;
 IF jsonb_typeof(paths) IS DISTINCT FROM 'array' OR jsonb_array_length(paths)>r.lab_pages
   OR EXISTS(SELECT FROM jsonb_array_elements(paths) e(x) WHERE jsonb_typeof(e.x)<>'string'
     OR octet_length(e.x#>>'{}') NOT BETWEEN 1 AND 2048)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_performance SET lab_state='running',lab_beat=now_ms
 WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id;
 WITH wanted AS (
   SELECT f.workspace_id,f.audit_id,f.ordinal,u.path,(
     SELECT o.lab FROM data.audit_page_performance o
     JOIN data.audit_page q ON q.workspace_id=o.workspace_id AND q.audit_id=o.audit_id AND q.ordinal=o.ordinal
     JOIN data.url_ref v ON v.workspace_id=q.workspace_id AND v.id=q.url_id
     JOIN data.audit b ON b.workspace_id=q.workspace_id AND b.id=q.audit_id
     WHERE o.workspace_id=r.workspace_id AND o.audit_id<>r.audit_id AND v.path=u.path
       AND b.normalization=a.normalization AND o.lab->>'state'='measured'
       AND o.lab->>'measuredAt' ~ '^[0-9]{1,15}$' AND (o.lab->>'measuredAt')::bigint>now_ms-86400000
     ORDER BY (o.lab->>'measuredAt')::bigint DESC LIMIT 1) AS lab
   FROM jsonb_array_elements_text(paths) e(path)
   JOIN data.audit a ON a.workspace_id=r.workspace_id AND a.id=r.audit_id
   JOIN data.url_ref u ON u.workspace_id=a.workspace_id AND u.normalization=a.normalization AND u.path=e.path
   JOIN data.audit_page p ON p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.url_id=u.id
   JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
 ), copied AS (
   UPDATE data.audit_page_performance f SET lab=w.lab FROM wanted w
   WHERE w.lab IS NOT NULL AND f.workspace_id=w.workspace_id AND f.audit_id=w.audit_id AND f.ordinal=w.ordinal
   RETURNING w.path
 ) SELECT coalesce(jsonb_agg(path),'[]'::jsonb) INTO reused FROM copied;
 RETURN reused;
END $$;
REVOKE ALL ON FUNCTION data.start_audit_lab(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.start_audit_lab(uuid,uuid,jsonb) TO cf_worker;

-- The result of one page of a running lab, stored at once.
CREATE FUNCTION data.store_audit_lab_page(op uuid,effect uuid,path text,result jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_performance;
BEGIN
 r:=data.lab_row(op,effect);
 IF r.audit_id IS NULL OR r.lab_state<>'running' THEN RETURN false; END IF;
 IF jsonb_typeof(result) IS DISTINCT FROM 'object' OR result->>'state' NOT IN ('measured','failed')
   OR octet_length(result::text)>32768 OR octet_length(path) NOT BETWEEN 1 AND 2048
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_performance SET lab_beat=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id;
 UPDATE data.audit_page_performance f SET lab=result
 FROM data.audit a, data.url_ref u, data.audit_page p
 WHERE a.workspace_id=r.workspace_id AND a.id=r.audit_id
   AND u.workspace_id=a.workspace_id AND u.normalization=a.normalization AND u.path=store_audit_lab_page.path
   AND p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.url_id=u.id
   AND f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.store_audit_lab_page(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_audit_lab_page(uuid,uuid,text,jsonb) TO cf_worker;

-- data.store_audit_lab of audit_performance.sql. It also ends a queued or
-- running lab. Page results already stored stay unless the document repeats them.
CREATE OR REPLACE FUNCTION data.store_audit_lab(op uuid,effect uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_performance;
BEGIN
 r:=data.lab_row(op,effect);
 IF r.audit_id IS NULL OR r.lab_state NOT IN ('pending','queued','running') THEN RETURN false; END IF;
 IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc-ARRAY['state','browser','pages']<>'{}'::jsonb
   OR doc->>'state' NOT IN ('measured','partial','failed','interrupted')
   OR NOT (doc->'browser'='null'::jsonb OR coalesce(jsonb_typeof(doc->'browser')='string'
     AND octet_length(doc->>'browser') BETWEEN 1 AND 80,false))
   OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'pages')>r.lab_pages
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') e(entry) WHERE
     jsonb_typeof(e.entry)<>'array' OR jsonb_array_length(e.entry)<>2 OR jsonb_typeof(e.entry->0)<>'string'
     OR jsonb_typeof(e.entry->1)<>'object' OR e.entry->1->>'state' NOT IN ('measured','failed')
     OR octet_length((e.entry->1)::text)>32768)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_performance SET lab_state=doc->>'state',lab_browser=doc->>'browser',
   lab_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id;
 UPDATE data.audit_page_performance f SET lab=e.entry->1
 FROM jsonb_array_elements(doc->'pages') e(entry), data.audit a, data.url_ref u, data.audit_page p
 WHERE a.workspace_id=r.workspace_id AND a.id=r.audit_id
   AND u.workspace_id=a.workspace_id AND u.normalization=a.normalization AND u.path=e.entry->>0
   AND p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.url_id=u.id
   AND f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.store_audit_lab(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_audit_lab(uuid,uuid,jsonb) TO cf_worker;

-- Called by every worker's cleanup. A running lab without a sign for ten minutes
-- and a queued one older than six hours belong to a lost worker process.
CREATE FUNCTION data.expire_audit_lab() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); n integer;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_performance SET lab_state='interrupted',lab_at=now_ms
 WHERE (lab_state='running' AND coalesce(lab_beat,stored_at)<now_ms-600000)
    OR (lab_state IN ('queued','pending') AND stored_at<now_ms-21600000);
 GET DIAGNOSTICS n = ROW_COUNT;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION data.expire_audit_lab() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.expire_audit_lab() TO cf_worker;

-- data.performance_rows of audit_live_template.sql. The lab entry also carries
-- the measurement time (UTC ms) as its ninth element, null for older results.
CREATE OR REPLACE FUNCTION data.performance_rows(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.performance_visible(w,a) THEN jsonb_build_object(
  'run',(SELECT jsonb_build_object('state',r.lab_state,'pages',r.lab_pages,'browser',r.lab_browser)
    FROM data.audit_performance r WHERE r.workspace_id=w AND r.audit_id=a),
  'setting',(SELECT s.pages FROM app.audit_lab_setting s WHERE s.workspace_id=w),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_array(p.url_id,u.path,p.status,
     CASE WHEN p.facts->'technical'->>'elapsed' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'elapsed')::int END,
     CASE WHEN p.facts->'technical'->>'bytes' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'bytes')::int END,
     CASE WHEN f.ordinal IS NOT NULL THEN jsonb_build_array(f.scripts,f.inline_scripts,f.stylesheets,
       f.inline_styles,f.images,f.fonts,f.iframes,f.third_party,f.blocking_scripts,f.blocking_styles,f.preloads) END,
     CASE WHEN f.lab IS NOT NULL THEN jsonb_build_array(f.lab->'state',f.lab->'score',f.lab->'lcp',f.lab->'cls',f.lab->'tbt',f.lab->'fcp',f.lab->'ttfb',
       CASE WHEN jsonb_typeof(f.lab->'transfer')='object' THEN f.lab->'transfer' END,
       CASE WHEN f.lab->>'measuredAt' ~ '^[0-9]{1,15}$' THEN (f.lab->>'measuredAt')::bigint END) END)
     ORDER BY p.ordinal)
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
   LEFT JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a),'[]'::jsonb)) END
$$;
