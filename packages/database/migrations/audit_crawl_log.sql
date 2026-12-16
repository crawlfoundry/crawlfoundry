-- Site Audit throughput (16 Dec 2026). A confirmed public HTML run may choose
-- sitemap mode or a pasted path list. Published runs keep a compact request log:
-- four narrow columns per page and four per run. No markup, headers or bodies.

-- A confirmed single public run also accepts crawl 'sitemap', or crawl 'list'
-- with 1..pageLimit distinct local paths. Neither combines with rendering, a
-- recheck or the sitemap option, and a list excludes a scope. Series and
-- scheduled slots never carry them. Every other check keeps its earlier form.
CREATE FUNCTION jobs.valid_crawl(input jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN NOT input ?| ARRAY['crawl','urls'] THEN true
   WHEN input ?| ARRAY['render','packageId','sitemap'] THEN false
   WHEN input->'crawl'='"sitemap"'::jsonb THEN NOT input ? 'urls'
   WHEN input->'crawl'='"list"'::jsonb THEN coalesce(
     NOT input ? 'scope' AND jsonb_typeof(input->'urls')='array'
     AND jsonb_array_length(input->'urls') BETWEEN 1 AND
       CASE WHEN input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (input->>'pageLimit')::int ELSE 0 END
     AND NOT EXISTS(SELECT FROM jsonb_array_elements(input->'urls') u(path)
       WHERE jsonb_typeof(u.path)<>'string' OR octet_length(u.path#>>'{}') NOT BETWEEN 1 AND 600
         OR left(u.path#>>'{}',1)<>'/' OR (u.path#>>'{}') ~ '[?#\\[:cntrl:]]'
         OR lower(u.path#>>'{}')='/crawl-foundry-verification.txt')
     AND (SELECT count(DISTINCT u.path)=count(*) FROM jsonb_array_elements(input->'urls') u(path)),false)
   ELSE false END
$$;
REVOKE ALL ON FUNCTION jobs.valid_crawl(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 IF jobs.valid_crawl(NEW.input) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope','assets','crawl','urls']='{}'::jsonb
   AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
   AND NEW.input->>'pageLimit' ~ '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$'
   AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
        AND (CASE WHEN NEW.input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (NEW.input->>'pageLimit')::int<=10 ELSE false END)))
   AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
   AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
        (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   AND (NOT NEW.input ? 'assets' OR (NEW.input->'assets'='true'::jsonb
        AND NOT NEW.input ?| ARRAY['render','packageId']));
 IF app.config('scheduled_lease') IS NOT NULL THEN
   IF NEW.input ?| ARRAY['render','packageId','assets','crawl','urls'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope','assets','crawl','urls'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ?| ARRAY['render','sitemap','scope','assets','crawl','urls'] OR
   (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();

-- A links run that falls back to its sitemaps journals the fallback as one more
-- entry. Positions run from 0 to pageLimit+1. Every other check is unchanged.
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
    OR seq_no NOT BETWEEN 0 AND (j.input->>'pageLimit')::integer+1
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

-- Request log of a published page. Fetched at in UTC milliseconds, followed
-- redirects and requests including rate limited repeats. The route (HTTP or
-- rendered) is a flag. The duration is stored once: a measured page keeps it as
-- facts.technical.elapsed, fetch_ms holds it only for a page without facts.
-- Pages of older runs keep NULL.
ALTER TABLE data.audit_page
 ADD COLUMN fetched_at bigint,
 ADD COLUMN fetch_ms integer,
 ADD COLUMN fetch_hops smallint,
 ADD COLUMN fetch_tries smallint,
 ADD COLUMN rendered boolean,
 ADD CONSTRAINT audit_page_fetch CHECK ((fetched_at IS NOT NULL OR fetch_ms IS NULL)
   AND (fetched_at IS NULL)=(fetch_hops IS NULL) AND (fetched_at IS NULL)=(fetch_tries IS NULL)
   AND (fetched_at IS NULL)=(rendered IS NULL) AND (fetched_at IS NULL OR (fetched_at>0
   AND (fetch_ms IS NULL OR fetch_ms BETWEEN 0 AND 86400000) AND fetch_hops BETWEEN 0 AND 5 AND fetch_tries BETWEEN 1 AND 10000)));

-- How the run ended: its final mode, the first reason for unchecked pages, the
-- waiting for a rate limited host, robots.txt refusals with up to four example
-- paths and sitemap entries left unchecked (NULL without a sitemap read).
-- NULL for runs before this log.
ALTER TABLE data.audit
 ADD COLUMN crawl_mode text,
 ADD COLUMN crawl_stop text,
 ADD COLUMN crawl_paused integer,
 ADD COLUMN crawl_throttled integer,
 ADD COLUMN crawl_blocked integer,
 ADD COLUMN crawl_blocked_paths text[],
 ADD COLUMN crawl_sitemap_unchecked integer,
 ADD CONSTRAINT audit_crawl_log CHECK ((crawl_mode IS NULL)=(crawl_paused IS NULL)
   AND (crawl_mode IS NULL)=(crawl_throttled IS NULL) AND (crawl_mode IS NOT NULL OR crawl_stop IS NULL)
   AND (crawl_mode IS NULL OR crawl_mode IN ('links','sitemap','list'))
   AND (crawl_stop IS NULL OR crawl_stop IN ('limit','time','throttled','unreachable','skipped'))
   AND (crawl_paused IS NULL OR crawl_paused BETWEEN 0 AND 86400000)
   AND (crawl_throttled IS NULL OR crawl_throttled BETWEEN 0 AND 1000000)
   AND (crawl_mode IS NULL)=(crawl_blocked IS NULL) AND (crawl_mode IS NULL)=(crawl_blocked_paths IS NULL)
   AND (crawl_blocked IS NULL OR crawl_blocked BETWEEN 0 AND 1000000)
   AND (crawl_blocked_paths IS NULL OR (cardinality(crawl_blocked_paths)<=least(4,crawl_blocked)
     AND array_position(crawl_blocked_paths,NULL) IS NULL))
   AND (crawl_sitemap_unchecked IS NULL OR (crawl_mode IS NOT NULL AND crawl_sitemap_unchecked BETWEEN 0 AND 1000000)));

-- The publishing generation writes the log right after its pages, inside the
-- same transaction. One entry per stored page in report order. Interrupted
-- reports and exports keep no log. Rendered pages exist only in rendered runs.
CREATE FUNCTION data.store_crawl(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 IF a.interrupted OR a.crawl_mode IS NOT NULL OR j.input->>'mode'<>'http'
   OR jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc-ARRAY['mode','stop','paused','throttled','blocked','blockedPaths','sitemapUnchecked','pages']<>'{}'::jsonb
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
   crawl_sitemap_unchecked=(doc->>'sitemapUnchecked')::int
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
