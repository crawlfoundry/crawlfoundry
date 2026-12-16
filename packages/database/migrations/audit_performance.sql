-- Site Audit performance (16 Dec 2026). A published run keeps eleven resource
-- counts per crawled HTML page and one lab result for a small sample of pages.
-- Response time and HTML size stay in facts.technical. No markup, bodies or
-- query strings. Rows follow the run and its pages through compaction.

-- Pages measured in the lab per run. Absent means the standard of 10.
CREATE TABLE app.audit_lab_setting (
 workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
 pages smallint NOT NULL CHECK (pages BETWEEN 1 AND 100),
 changed_at bigint NOT NULL CHECK (changed_at>0)
);

-- One row per published run with a performance record.
CREATE TABLE data.audit_performance (
 workspace_id uuid NOT NULL,
 audit_id uuid NOT NULL,
 stored_at bigint NOT NULL,
 lab_pages smallint NOT NULL,
 lab_state text NOT NULL,
 lab_browser text,
 lab_at bigint,
 PRIMARY KEY (workspace_id,audit_id),
 CONSTRAINT performance_audit FOREIGN KEY (workspace_id,audit_id)
   REFERENCES data.audit(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT performance_state CHECK (stored_at>0 AND lab_pages BETWEEN 1 AND 100
   AND lab_state IN ('pending','measured','partial','failed','disabled','interrupted')
   AND (lab_state IN ('pending','disabled'))=(lab_at IS NULL)
   AND (lab_browser IS NULL OR octet_length(lab_browser) BETWEEN 1 AND 80))
);

-- About 30 bytes of counts per page. lab exists only for sampled pages.
CREATE TABLE data.audit_page_performance (
 workspace_id uuid NOT NULL,
 audit_id uuid NOT NULL,
 ordinal integer NOT NULL,
 scripts smallint NOT NULL,
 inline_scripts smallint NOT NULL,
 stylesheets smallint NOT NULL,
 inline_styles smallint NOT NULL,
 images smallint NOT NULL,
 fonts smallint NOT NULL,
 iframes smallint NOT NULL,
 third_party smallint NOT NULL,
 blocking_scripts smallint NOT NULL,
 blocking_styles smallint NOT NULL,
 preloads smallint NOT NULL,
 lab jsonb,
 PRIMARY KEY (workspace_id,audit_id,ordinal),
 CONSTRAINT page_performance_page FOREIGN KEY (workspace_id,audit_id,ordinal)
   REFERENCES data.audit_page(workspace_id,audit_id,ordinal) ON DELETE CASCADE,
 CONSTRAINT page_performance_run FOREIGN KEY (workspace_id,audit_id)
   REFERENCES data.audit_performance(workspace_id,audit_id) ON DELETE CASCADE,
 CONSTRAINT page_performance_counts CHECK (least(scripts,inline_scripts,stylesheets,inline_styles,
   images,fonts,iframes,third_party,blocking_scripts,blocking_styles,preloads)>=0
   AND blocking_scripts<=scripts AND blocking_styles<=stylesheets),
 CONSTRAINT page_performance_lab CHECK (lab IS NULL OR (jsonb_typeof(lab)='object'
   AND lab->>'state' IN ('measured','failed') AND octet_length(lab::text)<=32768))
);

DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY['app.audit_lab_setting','data.audit_performance','data.audit_page_performance']::regclass[] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
 END LOOP;
END $$;

-- A published, unexpired run of the bound website.
CREATE FUNCTION data.performance_visible(w uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND coalesce(app.permits(w,false),false) AND EXISTS(
   SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
     AND jobs.published(r.workspace_id,r.operation_id,r.id)
     AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
$$;
REVOKE ALL ON FUNCTION data.performance_visible(uuid,uuid) FROM PUBLIC;

-- Every page of a run in report order: [url, path, status, elapsed, html bytes,
-- counts or null, [lab state, score, lcp, cls, tbt, fcp, ttfb] or null]. 5,000 pages stay
-- below 1 MB. NULL for a run the session may not read.
CREATE FUNCTION data.performance_rows(w uuid,a uuid) RETURNS jsonb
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
     CASE WHEN f.lab IS NOT NULL THEN jsonb_build_array(f.lab->'state',f.lab->'score',f.lab->'lcp',f.lab->'cls',f.lab->'tbt',f.lab->'fcp',f.lab->'ttfb') END)
     ORDER BY p.ordinal)
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
   LEFT JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a),'[]'::jsonb)) END
$$;
REVOKE ALL ON FUNCTION data.performance_rows(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.performance_rows(uuid,uuid) TO cf_app;

-- The stored lab result of one page, or SQL NULL.
CREATE FUNCTION data.performance_lab(w uuid,a uuid,u uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.lab FROM data.audit_page p
 JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
 WHERE data.performance_visible(w,a) AND p.workspace_id=w AND p.audit_id=a AND p.url_id=u
$$;
REVOKE ALL ON FUNCTION data.performance_lab(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.performance_lab(uuid,uuid,uuid) TO cf_app;

-- Members who may start crawls choose the lab sample of their website.
CREATE FUNCTION app.set_lab_pages(w uuid,n integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 IF n IS NULL OR n NOT BETWEEN 1 AND 100 THEN RAISE invalid_parameter_value; END IF;
 INSERT INTO app.audit_lab_setting(workspace_id,pages,changed_at)
 VALUES(w,n,floor(extract(epoch FROM clock_timestamp())*1000))
 ON CONFLICT(workspace_id) DO UPDATE SET pages=excluded.pages,changed_at=excluded.changed_at;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION app.set_lab_pages(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_lab_pages(uuid,integer) TO cf_app;

CREATE FUNCTION app.lab_pages(w uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT s.pages FROM app.audit_lab_setting s WHERE s.workspace_id=w),10)
 WHERE session_user='cf_app' AND app.permits(w,false)
$$;
REVOKE ALL ON FUNCTION app.lab_pages(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lab_pages(uuid) TO cf_app;

-- The worker that ran the crawl stores the counts right after publication, once.
-- doc: {lab: boolean, pages: [[path, 11 counts], ...]}. Returns NULL when the
-- effect is not this operation's, {"stored":false} when nothing is stored and
-- {"stored":true,"pages":n} with the lab sample size otherwise.
CREATE FUNCTION data.store_audit_performance(op uuid,effect uuid,doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; n integer;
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
 INSERT INTO data.audit_performance(workspace_id,audit_id,stored_at,lab_pages,lab_state)
 VALUES(a.workspace_id,a.id,floor(extract(epoch FROM clock_timestamp())*1000),n,
   CASE WHEN (doc->'lab')::boolean THEN 'pending' ELSE 'disabled' END);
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

-- The lab result of a pending run, once. doc: {state, browser, pages: [[path, result], ...]}.
CREATE FUNCTION data.store_audit_lab(op uuid,effect uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; r data.audit_performance;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op
   AND t.workspace_id=j.workspace_id AND t.effect_id=effect) THEN RETURN false; END IF;
 SELECT * INTO r FROM data.audit_performance WHERE workspace_id=j.workspace_id AND audit_id=j.result_id FOR UPDATE;
 IF NOT FOUND OR r.lab_state<>'pending' THEN RETURN false; END IF;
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
