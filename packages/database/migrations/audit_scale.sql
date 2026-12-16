-- Site Audit at scale (16 Dec 2026). A site with a confirmed public owner check
-- may crawl up to 5,000 pages. Samples, previews and lab approvals stay at 100,
-- static exports at 25 and series at 25 until schedules get their own package.
-- JavaScript rendering samples up to 10 pages. Only bounds change. Every input,
-- owner, approval, cancellation and fence check keeps its earlier form.
-- The Drizzle schema keeps the earlier CHECK texts of app.workspace and
-- jobs.audit_progress. This file owns the looser bounds below.

-- Mirrors auditRunBudget() in @crawlfoundry/contracts/audit: one public request
-- per second plus robots refreshes and analysis, 30 seconds per rendered page.
CREATE FUNCTION jobs.run_budget(input jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(input->'pageLimit')='number' AND input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN
   CASE WHEN input ? 'render' THEN 30000+30000*(input->>'pageLimit')::bigint
   ELSE 90000+1500*(input->>'pageLimit')::bigint END ELSE 0 END
$$;
REVOKE ALL ON FUNCTION jobs.run_budget(jsonb) FROM PUBLIC;

-- Public single runs accept 1..5,000 pages and render at most 10.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope','assets']='{}'::jsonb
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
   IF NEW.input ?| ARRAY['render','packageId','assets'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope','assets'] AND (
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

CREATE OR REPLACE FUNCTION jobs.pin_public_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE challenge uuid:=app.config('public_lease')::uuid;
BEGIN
 IF NEW.public_https_approval_id IS NOT NULL OR NEW.owner_verified_at IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 IF challenge IS NULL THEN RETURN NEW; END IF;
 IF NEW.price<>0 OR NEW.input->>'mode' IS DISTINCT FROM 'http'
   OR ((NEW.input->>'pageLimit')::integer BETWEEN 1 AND 5000) IS NOT TRUE
   OR app.pending_public_https(NEW.workspace_id,challenge) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.public_https_approval g SET lease=NULL,lease_until=NULL,request=NULL
 WHERE g.workspace_id=NEW.workspace_id AND g.organization_id=NEW.organization_id AND g.customer_id=NEW.customer_id
   AND g.actor=NEW.actor AND g.request::text=app.config('request') AND g.lease=challenge
   AND g.lease_until>extract(epoch FROM clock_timestamp())*1000 AND app.public_https_ready(g)
   AND jobs.public_capacity(g.origin)
 RETURNING id INTO NEW.public_https_approval_id;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 NEW.owner_verified_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 RETURN NEW;
END $$;

-- Public runs 5,000, static exports 25, every other start 100.
CREATE OR REPLACE FUNCTION data.guard_target() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id
    AND (NOT w.offline OR NEW.price=0) AND (w.origin IS NULL OR app.http_ready(w.id))
    AND NEW.input->>'mode'=CASE WHEN NEW.public_https_approval_id IS NOT NULL THEN 'http'
      WHEN w.offline AND NEW.price=0 THEN 'export' WHEN w.origin IS NULL AND NOT w.offline THEN 'sample' ELSE 'http' END
    AND (NEW.input->>'pageLimit')::integer BETWEEN 1 AND CASE WHEN NEW.public_https_approval_id IS NOT NULL THEN 5000
      WHEN w.offline THEN 25 ELSE 100 END)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND data.check_recheck(NEW.workspace_id,(NEW.input->>'packageId')::uuid)
    IS DISTINCT FROM NEW.input->>'packageId' THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

-- The owner check of a confirmed public run stays valid for three minutes plus
-- the run budget of its own input, so a long crawl can finish and resume.
-- Approval, cancellation and authority are still evaluated on every call.
-- Lab HTTPS runs without owner proof accept up to 100 pages like other unverified starts.
CREATE OR REPLACE FUNCTION jobs.pin_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.https_approval_id IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id AND w.origin LIKE 'https://%') THEN
   NEW.https_approval_id:=app.active_https(NEW.workspace_id);
   IF NEW.https_approval_id IS NULL OR NEW.price<>0 OR NEW.input->>'mode' IS DISTINCT FROM 'http'
      OR ((NEW.input->>'pageLimit')::integer BETWEEN 1 AND 100) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION jobs.target_authorized(op uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j
   JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id
   WHERE j.id=op AND CASE WHEN j.public_https_approval_id IS NOT NULL THEN
     j.input->>'mode'='http' AND j.price=0 AND (j.input->>'pageLimit')::integer BETWEEN 1 AND 5000
     AND j.owner_verified_at BETWEEN extract(epoch FROM clock_timestamp())*1000-180000-jobs.run_budget(j.input) AND extract(epoch FROM clock_timestamp())*1000
     AND EXISTS(SELECT FROM app.public_https_approval g WHERE g.id=j.public_https_approval_id AND g.workspace_id=w.id
       AND g.actor=j.actor AND g.organization_id=j.organization_id AND g.customer_id=j.customer_id
       AND g.approved_at<=j.owner_verified_at AND app.public_https_ready(g))
   WHEN j.https_approval_id IS NOT NULL THEN
     j.input->>'mode'='http' AND j.price=0 AND (j.input->>'pageLimit')::integer BETWEEN 1 AND 100
     AND j.https_approval_id=app.active_https(w.id)
   ELSE w.origin IS NULL OR w.origin='http://'||w.domain END)
$$;

CREATE OR REPLACE FUNCTION data.persist_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; w uuid; total integer; warnings integer;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 w:=j.workspace_id;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=w;
 SELECT count(*),count(*) FILTER(WHERE issue->>'severity'='warning') INTO total,warnings
 FROM jsonb_array_elements(doc->'pages') page CROSS JOIN LATERAL jsonb_array_elements(page->'issues') issue;
 IF a.pages_checked<>jsonb_array_length(doc->'pages') OR a.finding_count<>total OR a.warning_count<>warnings
   OR (CASE WHEN j.input ? 'render' THEN (
        j.input->>'mode'='http' AND j.input->'render'='true'::jsonb AND j.public_https_approval_id IS NOT NULL
        AND j.owner_verified_at IS NOT NULL AND a.pages_checked BETWEEN 1 AND LEAST(10,(j.input->>'pageLimit')::integer)
        AND ((doc->>'rendering'='rendered' AND a.source='rendered' AND EXISTS(
          SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page->>'status'='200'))
          OR (doc->>'rendering'='fallback' AND a.source='http' AND a.coverage='partial')))
      ELSE (NOT (doc ? 'rendering') AND a.source=j.input->>'mode') END) IS NOT TRUE
   OR a.normalization IS DISTINCT FROM (doc->>'normalization')::integer
   OR a.rule_version IS DISTINCT FROM (doc->>'ruleVersion')::integer OR jsonb_array_length(doc->'links')>250000
   THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.url_ref(workspace_id,path,normalization)
 SELECT w,page->>'path',a.normalization FROM jsonb_array_elements(doc->'pages') page
 ON CONFLICT(workspace_id,normalization,path) DO NOTHING;
 INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,outgoing,status,facts,issues)
 SELECT w,a.id,u.id,p.ord-1,(p.page->>'outgoing')::int,(p.page->>'status')::int,nullif(p.page->'facts','null'::jsonb),
   ARRAY(SELECT issue->>'rule' FROM jsonb_array_elements(p.page->'issues') issue)
 FROM jsonb_array_elements(doc->'pages') WITH ORDINALITY p(page,ord)
 JOIN data.url_ref u ON u.workspace_id=w AND u.path=p.page->>'path' AND u.normalization=a.normalization;
 PERFORM data.store_links(w,a.id,doc->'links');
 WITH counts AS (
  SELECT dst AS page,sum(amount) AS incoming FROM data.graph
   WHERE workspace_id=w AND audit_id=a.id GROUP BY dst
 )
 UPDATE data.audit_page p SET incoming=c.incoming FROM counts c
 WHERE p.workspace_id=w AND p.audit_id=a.id AND p.ordinal=c.page;
 IF j.input ? 'packageId' THEN PERFORM data.follow_up(w,(j.input->>'packageId')::uuid,a); END IF;
 PERFORM data.compact(w);
END $$;

CREATE OR REPLACE FUNCTION app.save_preferences(w uuid,expected int,label text,market_code text,language_code text,cap int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 IF (label IS NOT NULL AND (label<>btrim(label) OR label ~ '[[:cntrl:]]' OR length(label) NOT BETWEEN 1 AND 100))
    OR market_code NOT IN ('DE','AT','CH','GB','US','CA','AU','IE') OR language_code NOT IN ('de','en') OR cap NOT BETWEEN 1 AND 5000
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET display_name=label,market=market_code,language=language_code,page_limit=cap,
     preferences_revision=preferences_revision+1,revision=revision+1
    WHERE id=w AND preferences_revision=expected;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
ALTER TABLE app.workspace DROP CONSTRAINT workspace_defaults;
ALTER TABLE app.workspace ADD CONSTRAINT workspace_defaults CHECK (market ~ '^[A-Z]{2}$' AND language IN ('de','en')
  AND page_limit BETWEEN 1 AND 5000 AND preferences_revision>=0
  AND (display_name IS NULL OR length(display_name) BETWEEN 1 AND 100) AND (NOT offline OR origin IS NULL));

CREATE OR REPLACE FUNCTION app.save_audit_preferences(w uuid,expected int,config jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rule jsonb;
BEGIN
 PERFORM app.lock_management(w,false);
 IF (config ?& ARRAY['profiles','alerts'] AND config-ARRAY['profiles','alerts','seriesAlerts']='{}'
     AND jsonb_typeof(config->'profiles')='array' AND jsonb_array_length(config->'profiles')<=5
     AND expected BETWEEN 0 AND 2147483646
     AND octet_length(config::text)<=16384) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(config->'profiles') p WHERE
   (jsonb_typeof(p)='object' AND p-ARRAY['name','pageLimit','scope','sitemap','render']='{}'
    AND jsonb_typeof(p->'name')='string' AND length(btrim(p->>'name')) BETWEEN 1 AND 60
    AND jsonb_typeof(p->'pageLimit')='number' AND p->>'pageLimit' ~ '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$'
    AND (NOT p ? 'render' OR (p->'render'='true' AND (CASE WHEN p->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (p->>'pageLimit')::int<=10 ELSE false END)))
    AND (NOT p ? 'sitemap' OR p->'sitemap'='true')
    AND (NOT p ? 'scope' OR (jsonb_typeof(p->'scope')='object' AND p->'scope'<>'{}'
         AND (p->'scope')-ARRAY['include','exclude','maxDepth']='{}'))
    AND (NOT p ?| ARRAY['sitemap','scope'] OR p->'pageLimit'<>'1')) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 FOREACH rule IN ARRAY ARRAY[config->'alerts',coalesce(config->'seriesAlerts',config->'alerts')] LOOP
   IF (jsonb_typeof(rule)='object'
       AND rule-ARRAY['enabled','triggers','recipients','severity','threshold']='{}'
       AND jsonb_typeof(rule->'enabled')='boolean' AND rule->>'severity' IN ('error','warning')
       AND rule->>'recipients' IN ('managers','editors','members')
       AND jsonb_typeof(rule->'threshold')='number' AND rule->>'threshold' ~ '^([1-9][0-9]{0,3}|10000)$'
       AND jsonb_typeof(rule->'triggers')='array'
       AND rule->'triggers' <@ '["failed","cancelled","partial","schedule","findings"]'::jsonb
       AND jsonb_array_length(rule->'triggers') BETWEEN (rule->>'enabled')::boolean::int AND 5)
     IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 END LOOP;
 -- lock_management locks the workspace even on the first write.
 IF expected IS DISTINCT FROM coalesce((SELECT revision FROM app.audit_preferences WHERE workspace_id=w),0)
 THEN RETURN false; END IF;
 INSERT INTO app.audit_preferences(workspace_id,revision,options) VALUES(w,expected+1,config)
 ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,options=excluded.options;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- Up to 50 include and 100 exclude prefixes, each at most 128 bytes.
CREATE OR REPLACE FUNCTION jobs.valid_scope(selection jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE paths jsonb;
BEGIN
 IF jsonb_typeof(selection) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 IF selection='{}'::jsonb OR selection-ARRAY['include','exclude','maxDepth']<>'{}'::jsonb THEN RETURN false; END IF;
 IF selection ? 'maxDepth' THEN
   IF jsonb_typeof(selection->'maxDepth')<>'number' THEN RETURN false; END IF;
   IF selection->>'maxDepth' !~ '^([1-9]|1[0-9]|2[0-4])$' THEN RETURN false; END IF;
 END IF;
 IF jsonb_typeof(selection->'include')='array' AND jsonb_array_length(selection->'include')>50 THEN
   RETURN false;
 END IF;
 FOREACH paths IN ARRAY ARRAY[selection->'include',selection->'exclude'] LOOP
   CONTINUE WHEN paths IS NULL;
   IF jsonb_typeof(paths)<>'array' THEN RETURN false; END IF;
   IF jsonb_array_length(paths) NOT BETWEEN 1 AND 100 THEN RETURN false; END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(paths) AS p(path) WHERE jsonb_typeof(path)<>'string') THEN
     RETURN false;
   END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements_text(paths) AS p(path)
     WHERE octet_length(path) NOT BETWEEN 2 AND 128 OR left(path,1)<>'/') THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;

-- Interim reports of a large run. The checkpoint cadence keeps about 30 saves.
CREATE OR REPLACE FUNCTION jobs.progress_valid(j jobs.operation,doc jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>67108864
    OR doc-ARRAY['ruleVersion','normalization','pages','links']<>'{}'::jsonb
    OR jsonb_typeof(doc->'ruleVersion') IS DISTINCT FROM 'number'
    OR jsonb_typeof(doc->'normalization') IS DISTINCT FROM 'number'
    OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array'
    OR jsonb_typeof(doc->'links') IS DISTINCT FROM 'array'
 THEN RETURN false; END IF;
 RETURN coalesce(jsonb_array_length(doc->'pages') BETWEEN 1 AND (j.input->>'pageLimit')::integer
   AND jsonb_array_length(doc->'links')<=250000,false);
END $$;
ALTER TABLE jobs.audit_progress DROP CONSTRAINT audit_progress_bounds;
ALTER TABLE jobs.audit_progress ADD CONSTRAINT audit_progress_bounds CHECK (generation>0 AND saved_at>0
  AND jsonb_typeof(details)='object' AND octet_length(details::text)<=67108864);

-- Reachability and authority read at most 500,000 logical links (10,000 pages).
CREATE OR REPLACE FUNCTION data.insight_reach(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)>10000
 THEN RETURN jsonb_build_object('overflow',true); END IF;
 RETURN (WITH logical AS (
   SELECT e.src,e.dst,e.placement='content' AS content,
     CASE e.placement WHEN 'content' THEN 100 WHEN 'navigation' THEN 35 WHEN 'footer' THEN 20 ELSE 50 END AS place,
     e.amount,
     CASE WHEN e.extra IS NULL THEN CASE WHEN (coalesce(e.flags,0)&1)=1 THEN e.amount ELSE 0 END
     ELSE (coalesce(e.flags,0)&1)+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) x
       WHERE (coalesce((x->>'flags')::int,0)&1)=1) END AS nofollow
   FROM data.graph e WHERE e.workspace_id=w AND e.audit_id=a LIMIT 500001
 ), pairs AS (
   -- A single occurrence contributes placement x rel exactly, counted in
   -- integer thousandths. Only repeated or inconsistent entries take the exact
   -- numeric logarithm. Both sums are exact, so the result is order independent.
   -- Self pairs stay here only to count every logical link for the overflow.
   SELECT l.src,l.dst,count(*)::int AS entries,bool_or(l.content) AS content,
     coalesce(sum(l.place*CASE l.nofollow WHEN 0 THEN 10 ELSE 2 END)
       FILTER(WHERE l.amount=1 AND l.nofollow<=1),0) AS units,
     sum(l.place*0.01*(SELECT sum(g.factor*least(1.5,1+0.1*log(2,g.n::numeric)))
       FROM (VALUES (l.amount-l.nofollow,1.0),(l.nofollow,0.2)) g(n,factor) WHERE g.n>0))
       FILTER(WHERE (l.amount=1 AND l.nofollow<=1) IS NOT TRUE) AS exact
   FROM logical l GROUP BY l.src,l.dst
 ), grouped AS (
   -- Thousandths are already exact at four decimals and convert directly.
   SELECT p.src,sum(p.entries) AS entries,
     array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.src<>p.dst) AS targets,
     coalesce(array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.content AND p.src<>p.dst),'{}'::int[]) AS content,
     array_agg(coalesce(round(p.units*0.001+p.exact,4)::float8,p.units::float8/1000) ORDER BY p.dst)
       FILTER(WHERE p.src<>p.dst) AS weights
   FROM pairs p GROUP BY p.src
 ), measured AS (
   SELECT p.ordinal,p.facts->'fromSitemap'='true'::jsonb AS listed,p.facts->>'sitemap' AS sitemap,
     coalesce(p.status=200 AND p.facts->'noindex'='false'::jsonb AND NOT (p.facts ? 'renderFailure'),false) AS eligible
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a
 )
 SELECT CASE WHEN sum(g.entries)>500000 THEN jsonb_build_object('overflow',true)
 ELSE jsonb_build_object('overflow',false,
   'links',coalesce(jsonb_agg(jsonb_build_array(g.src,g.targets,g.content,g.weights) ORDER BY g.src)
     FILTER(WHERE g.targets IS NOT NULL),'[]'::jsonb),
   'listed',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.listed),'[]'::jsonb),
   'eligible',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.eligible),'[]'::jsonb),
   'sitemap',coalesce((SELECT bool_or(m.sitemap IN ('added','unchanged')) FROM measured m),false)
 ) END FROM grouped g);
END $$;

-- One transient fetch outcome per requested path of a running confirmed public
-- HTML audit. A later generation of the same effect replays it and continues
-- without fetching a recorded path again. Derived facts, link targets and
-- parser fingerprints only, never markup. Every final state removes it.
CREATE TABLE jobs.audit_crawl (
 operation_id uuid NOT NULL REFERENCES jobs.operation(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 effect_id uuid NOT NULL REFERENCES jobs.intent(effect_id) ON DELETE CASCADE,
 seq integer NOT NULL,
 generation integer NOT NULL,
 entry jsonb NOT NULL,
 PRIMARY KEY (operation_id,seq),
 CONSTRAINT audit_crawl_bound CHECK (seq BETWEEN 0 AND 5001 AND generation>0
   AND jsonb_typeof(entry)='object' AND octet_length(entry::text)<=4194304)
);
ALTER TABLE jobs.audit_crawl ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.audit_crawl FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.audit_crawl TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION jobs.save_crawl(op uuid,fence integer,effect uuid,seq_no integer,doc jsonb) RETURNS boolean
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
    OR seq_no NOT BETWEEN 0 AND (j.input->>'pageLimit')::integer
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

-- Any bound generation of the same operation, workspace and open effect.
CREATE FUNCTION jobs.read_crawl(op uuid,fence integer,effect uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF NOT jobs.progress_eligible(j) THEN RETURN NULL; END IF;
 RETURN coalesce((SELECT jsonb_agg(c.entry ORDER BY c.seq) FROM jobs.audit_crawl c
   JOIN jobs.intent t ON t.operation_id=c.operation_id AND t.effect_id=c.effect_id AND t.resolved_at IS NULL
   WHERE c.operation_id=op AND c.workspace_id=j.workspace_id AND c.effect_id=effect),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.save_crawl(uuid,integer,uuid,integer,jsonb),jobs.read_crawl(uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.save_crawl(uuid,integer,uuid,integer,jsonb),jobs.read_crawl(uuid,integer,uuid) TO cf_worker;

-- A later generation continues the same open effect. The claim marked the job
-- acceptance_unknown because an intent exists. A local public HTML read has no
-- outside receipt, so the bound generation may return it to running.
CREATE FUNCTION jobs.resume_crawl(op uuid,fence integer,effect uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF NOT jobs.progress_eligible(j) OR j.cancel_requested_at IS NOT NULL
    OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op AND t.workspace_id=j.workspace_id
      AND t.effect_id=effect AND t.resolved_at IS NULL)
    OR NOT EXISTS(SELECT FROM jobs.audit_crawl c WHERE c.operation_id=op AND c.workspace_id=j.workspace_id
      AND c.effect_id=effect)
 THEN RETURN false; END IF;
 UPDATE jobs.operation SET status='running' WHERE id=op AND generation=fence AND status='acceptance_unknown';
 IF FOUND THEN
   UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=j.organization_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.resume_crawl(uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.resume_crawl(uuid,integer,uuid) TO cf_worker;

-- Checked and planned pages of a running audit for the run list. Counts only.
CREATE FUNCTION jobs.crawl_progress(w uuid,op uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('checked',(c.entry->>'checked')::int,
   'planned',greatest((c.entry->>'planned')::int,(c.entry->>'checked')::int))
 FROM jobs.operation j JOIN jobs.audit_crawl c ON c.operation_id=j.id AND c.workspace_id=j.workspace_id
 WHERE session_user='cf_app' AND app.permits(w,false) AND j.id=op AND j.workspace_id=w
   AND j.organization_id::text=app.config('org') AND j.status='running' AND c.entry ? 'checked'
   AND c.entry->>'checked' ~ '^[0-9]{1,4}$' AND c.entry->>'planned' ~ '^[0-9]{1,4}$'
 ORDER BY c.seq DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION jobs.crawl_progress(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.crawl_progress(uuid,uuid) TO cf_app,cf_worker;

CREATE FUNCTION jobs.drop_crawl() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM jobs.audit_crawl WHERE operation_id=NEW.id;
 RETURN NULL;
END $$;
CREATE TRIGGER drop_crawl AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.status IN ('completed','blocked','failed','unresolved','cancelled'))
 EXECUTE FUNCTION jobs.drop_crawl();

-- Remove abandoned journals and checkpoints past the scaled owner window too.
CREATE OR REPLACE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.sweep_retention();
 DELETE FROM jobs.audit_progress p WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=p.effect_id
   WHERE j.id=p.operation_id AND j.workspace_id=p.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000-jobs.run_budget(j.input));
 DELETE FROM jobs.audit_crawl c WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=c.effect_id
   WHERE j.id=c.operation_id AND j.workspace_id=c.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000-jobs.run_budget(j.input));
END $$;
