-- Mobile and desktop per crawl (rule set 13, ADR 0008). The crawl fetches every page
-- as mobile, as Google indexes it, and the desktop version only where it can differ.
-- The differing desktop values stay on the page (facts.device), the run keeps how
-- many pages and templates it compared (data.audit.device). The lab measures the
-- desktop profile after the mobile one while the run's budget lasts.
ALTER TABLE data.audit ADD COLUMN device jsonb,
 ADD CONSTRAINT audit_device CHECK (device IS NULL OR (jsonb_typeof(device)='object'
   AND octet_length(device::text)<=16384));
GRANT SELECT (device) ON data.audit TO cf_app;

-- The worker stores the device summary of a confirmed public HTML site crawl once,
-- like data.store_render. Bounds as DeviceSummary in contracts/devices.ts.
CREATE FUNCTION data.store_device(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 IF a.interrupted OR a.device IS NOT NULL OR a.source<>'http' OR j.input->>'mode'<>'http'
   OR j.input ?| ARRAY['render','packageId']
   OR j.public_https_approval_id IS NULL OR j.https_approval_id IS NOT NULL
   OR jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>16384
   OR doc-ARRAY['state','stop','pages','checked','differing','failed','requests','groups','control',
     'controlHits','vary','separate','ms','list','desktop']<>'{}'::jsonb
   OR (doc ? 'desktop' AND (jsonb_typeof(doc->'desktop') IS DISTINCT FROM 'object'
     OR (doc->'desktop')-ARRAY['errors','affected','noindex','broken']<>'{}'::jsonb
     OR NOT (doc->'desktop') ?& ARRAY['errors','affected','noindex','broken']
     OR EXISTS(SELECT FROM unnest(ARRAY['errors','affected','noindex','broken']) k
       WHERE jsonb_typeof(doc->'desktop'->k) IS DISTINCT FROM 'number'
         OR doc->'desktop'->>k !~ '^-?[0-9]{1,4}$' OR abs((doc->'desktop'->>k)::int)>5000)))
   OR NOT doc ?& ARRAY['state','pages','checked','differing','failed','requests','groups','control',
     'controlHits','vary','separate','ms','list']
   OR doc->>'state' NOT IN ('complete','partial')
   OR (doc->>'state'='partial') IS DISTINCT FROM (doc ? 'stop')
   OR (doc ? 'stop' AND doc->>'stop' NOT IN ('time','denied'))
   OR EXISTS(SELECT FROM unnest(ARRAY['pages','checked','differing','failed','requests','groups','control',
       'controlHits','vary','separate','ms']) k
     WHERE jsonb_typeof(doc->k) IS DISTINCT FROM 'number' OR doc->>k !~ '^[0-9]{1,8}$')
   OR (doc->>'ms')::int>86400000 OR (doc->>'checked')::int>(doc->>'pages')::int
   OR (doc->>'differing')::int>(doc->>'checked')::int OR (doc->>'controlHits')::int>(doc->>'control')::int
   OR jsonb_typeof(doc->'list') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'list')>40
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'list') g(item) WHERE jsonb_typeof(g.item)<>'object'
     OR g.item-ARRAY['pattern','pages','checked','differing','decision','reasons']<>'{}'::jsonb
     OR jsonb_typeof(g.item->'pattern') IS DISTINCT FROM 'string' OR octet_length(g.item->>'pattern') NOT BETWEEN 1 AND 160
     OR left(g.item->>'pattern',1)<>'/' OR (g.item->>'pattern') ~ '[[:space:]?#\\]'
     OR g.item->>'decision' NOT IN ('desktop','same','failed','open')
     OR EXISTS(SELECT FROM unnest(ARRAY['pages','checked','differing']) k
       WHERE jsonb_typeof(g.item->k) IS DISTINCT FROM 'number' OR g.item->>k !~ '^[0-9]{1,4}$')
     OR jsonb_typeof(g.item->'reasons') IS DISTINCT FROM 'array'
     OR NOT g.item->'reasons' <@ '["status","title","robots","canonical","heading","content","links",
       "structured","viewport","vary","separate","control","failed"]'::jsonb)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit SET device=doc WHERE id=a.id AND workspace_id=a.workspace_id;
END $$;
REVOKE ALL ON FUNCTION data.store_device(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_device(uuid,jsonb) TO cf_worker;

-- The desktop view of a run for the Site Audit: the summary, how often each rule
-- appears only on desktop (gained) or only on mobile (lost), and the pages compared
-- with differing desktop values. Pages whose versions are identical carry no entry,
-- the mobile values stand for both. NULL for a run the session may not read.
CREATE FUNCTION data.audit_devices(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.performance_visible(w,a) THEN jsonb_build_object(
  'summary',(SELECT r.device FROM data.audit r WHERE r.workspace_id=w AND r.id=a),
  'rules',coalesce((SELECT jsonb_agg(jsonb_build_object('rule',x.rule,'gained',x.gained,'lost',x.lost) ORDER BY x.rule)
    FROM (SELECT d.rule,sum(d.gained)::int AS gained,sum(d.lost)::int AS lost FROM (
      SELECT g.rule,1 AS gained,0 AS lost FROM data.audit_page p,
        jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.facts#>'{device,gained}')='array'
          THEN p.facts#>'{device,gained}' ELSE '[]'::jsonb END) g(rule)
       WHERE p.workspace_id=w AND p.audit_id=a
      UNION ALL
      SELECT l.rule,0,1 FROM data.audit_page p,
        jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.facts#>'{device,lost}')='array'
          THEN p.facts#>'{device,lost}' ELSE '[]'::jsonb END) l(rule)
       WHERE p.workspace_id=w AND p.audit_id=a) d GROUP BY d.rule) x),'[]'::jsonb),
  'pages',coalesce((SELECT jsonb_agg(jsonb_build_object('urlId',p.url_id,'path',u.path,'device',p.facts->'device')
      ORDER BY p.ordinal)
    FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
    WHERE p.workspace_id=w AND p.audit_id=a AND jsonb_typeof(p.facts->'device')='object'
      AND (p.facts->'device')-'why'<>'{}'::jsonb),'[]'::jsonb)) END
$$;
REVOKE ALL ON FUNCTION data.audit_devices(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.audit_devices(uuid,uuid) TO cf_app;

-- The lab's desktop profile (desktop-dense4g-v1): one result per page next to the
-- mobile one and the state of the run's desktop pass. A tight budget leaves desktop
-- out first ('budget'). Older runs keep NULL, shown as not measured.
ALTER TABLE data.audit_page_performance ADD COLUMN lab_desktop jsonb,
 ADD CONSTRAINT page_performance_lab_desktop CHECK (lab_desktop IS NULL OR (jsonb_typeof(lab_desktop)='object'
   AND lab_desktop->>'state' IN ('measured','failed') AND octet_length(lab_desktop::text)<=32768));
ALTER TABLE data.audit_performance ADD COLUMN lab_desktop text,
 ADD CONSTRAINT performance_lab_desktop CHECK (lab_desktop IS NULL
   OR lab_desktop IN ('measured','partial','budget','none'));

-- The desktop result of one page of a running lab, stored at once.
CREATE FUNCTION data.store_audit_lab_desktop(op uuid,effect uuid,path text,result jsonb) RETURNS boolean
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
 UPDATE data.audit_page_performance f SET lab_desktop=result
 FROM data.audit a, data.url_ref u, data.audit_page p
 WHERE a.workspace_id=r.workspace_id AND a.id=r.audit_id
   AND u.workspace_id=a.workspace_id AND u.normalization=a.normalization AND u.path=store_audit_lab_desktop.path
   AND p.workspace_id=a.workspace_id AND p.audit_id=a.id AND p.url_id=u.id
   AND f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.store_audit_lab_desktop(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_audit_lab_desktop(uuid,uuid,text,jsonb) TO cf_worker;

-- The state of the desktop pass, stored before the lab run ends.
CREATE FUNCTION data.store_audit_lab_desktop_state(op uuid,effect uuid,state text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_performance;
BEGIN
 r:=data.lab_row(op,effect);
 IF r.audit_id IS NULL OR r.lab_state<>'running' THEN RETURN false; END IF;
 IF state IS NULL OR state NOT IN ('measured','partial','budget','none') THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_performance SET lab_desktop=state WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.store_audit_lab_desktop_state(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_audit_lab_desktop_state(uuid,uuid,text) TO cf_worker;

-- data.performance_rows of crawl_leniency.sql. The run also carries the state of the
-- desktop pass, every row the desktop lab entry as its eighth element, built like the
-- mobile one (null when not measured).
CREATE OR REPLACE FUNCTION data.performance_rows(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.performance_visible(w,a) THEN jsonb_build_object(
  'run',(SELECT jsonb_strip_nulls(jsonb_build_object('state',r.lab_state,'pages',r.lab_pages,'browser',r.lab_browser,
      'desktop',r.lab_desktop))||jsonb_build_object('browser',r.lab_browser)
    FROM data.audit_performance r WHERE r.workspace_id=w AND r.audit_id=a),
  'setting',(SELECT s.pages FROM app.audit_lab_setting s WHERE s.workspace_id=w),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_array(p.url_id,u.path,p.status,
     CASE WHEN p.facts->'technical'->>'elapsed' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'elapsed')::int END,
     CASE WHEN p.facts->'technical'->>'bytes' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'bytes')::int END,
     CASE WHEN f.ordinal IS NOT NULL THEN jsonb_build_array(f.scripts,f.inline_scripts,f.stylesheets,
       f.inline_styles,f.images,f.fonts,f.iframes,f.third_party,f.blocking_scripts,f.blocking_styles,f.preloads) END,
     CASE WHEN f.lab IS NOT NULL THEN jsonb_build_array(f.lab->'state',f.lab->'score',f.lab->'lcp',f.lab->'cls',f.lab->'tbt',f.lab->'fcp',f.lab->'ttfb',
       CASE WHEN jsonb_typeof(f.lab->'transfer')='object' THEN f.lab->'transfer' END,
       CASE WHEN f.lab->>'measuredAt' ~ '^[0-9]{1,15}$' THEN (f.lab->>'measuredAt')::bigint END) END,
     CASE WHEN f.lab_desktop IS NOT NULL THEN jsonb_build_array(f.lab_desktop->'state',f.lab_desktop->'score',
       f.lab_desktop->'lcp',f.lab_desktop->'cls',f.lab_desktop->'tbt',f.lab_desktop->'fcp',f.lab_desktop->'ttfb',
       CASE WHEN jsonb_typeof(f.lab_desktop->'transfer')='object' THEN f.lab_desktop->'transfer' END,
       CASE WHEN f.lab_desktop->>'measuredAt' ~ '^[0-9]{1,15}$' THEN (f.lab_desktop->>'measuredAt')::bigint END) END)
     ORDER BY p.ordinal)
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
   LEFT JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a),'[]'::jsonb)) END
$$;

-- The stored desktop lab result of one page, or SQL NULL.
CREATE FUNCTION data.performance_lab_desktop(w uuid,a uuid,u uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.lab_desktop FROM data.audit_page p
 JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
 WHERE data.performance_visible(w,a) AND p.workspace_id=w AND p.audit_id=a AND p.url_id=u
$$;
REVOKE ALL ON FUNCTION data.performance_lab_desktop(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.performance_lab_desktop(uuid,uuid,uuid) TO cf_app;
