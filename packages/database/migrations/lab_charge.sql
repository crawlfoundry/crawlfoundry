-- Lighthouse of a priced crawl (compute_price.sql), the second reservation.
--
-- The measurement runs after the crawl is published and settled, so it cannot
-- share the crawl's reservation. The confirmed maximum of a crawl names its
-- Lighthouse share in jobs.operation.compute_lab. When the worker queues the
-- measurement (data.store_audit_performance), that share is reserved in the
-- wallet under the run's audit id. Without the money the measurement is left
-- out. The charge counts the sample URLs this run measured on mobile (the
-- desktop pass of the same URL is included), at the price version of the
-- crawl, rounded up once and capped by the share. URLs answered from a
-- measurement younger than 24 hours and failed URLs are free. Every end of a
-- measurement settles it: its result, a newer run that supersedes a queued
-- one and the cleanup of a lost worker. The functions below are the
-- crawl_leniency.sql texts with these steps added.
REVOKE ALL ON billing.lab_charge FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.lab_cents(version integer,urls integer,cap integer) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN coalesce(urls,0)<=0 THEN 0 ELSE least(coalesce(cap,2147483647),
   ceil(urls::numeric*p.lighthouse_per_100/100)::integer) END
 FROM billing.compute_price p WHERE p.version=lab_cents.version
$$;
REVOKE ALL ON FUNCTION billing.lab_cents(integer,integer,integer) FROM PUBLIC;

-- Settles the Lighthouse share of one run once. Repeating it changes nothing.
CREATE FUNCTION billing.settle_lab(w uuid,audit uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c billing.lab_charge; urls integer:=0; charge integer;
BEGIN
 SELECT * INTO c FROM billing.lab_charge WHERE workspace_id=w AND audit_id=audit FOR UPDATE;
 IF NOT FOUND OR c.settled_at IS NOT NULL THEN RETURN; END IF;
 IF c.started_at IS NOT NULL THEN
   SELECT greatest(count(*)::integer-c.reused,0) INTO urls FROM data.audit_page_performance f
   WHERE f.workspace_id=w AND f.audit_id=audit AND f.lab->>'state'='measured';
 END IF;
 charge:=billing.lab_cents(c.price_version,urls,c.maximum_cents);
 PERFORM billing.wallet_settle(c.organization_id,'audit',audit,charge,greatest(at_ms,c.created_at));
 UPDATE billing.lab_charge SET charged_cents=charge,measured=urls,settled_at=greatest(at_ms,c.created_at)
 WHERE workspace_id=w AND audit_id=audit;
END $$;
REVOKE ALL ON FUNCTION billing.settle_lab(uuid,uuid,bigint) FROM PUBLIC;

-- The Lighthouse share of one operation for its readers (Operation.crawlCharge).
CREATE FUNCTION billing.lab_charge_of(op uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('maximumCents',c.maximum_cents,'chargedCents',c.charged_cents,
   'urls',c.measured,'reserved',true)
 FROM billing.lab_charge c WHERE c.operation_id=op AND coalesce(app.permits(c.workspace_id,false),false)
$$;
REVOKE ALL ON FUNCTION billing.lab_charge_of(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.lab_charge_of(uuid) TO cf_app;

CREATE OR REPLACE FUNCTION data.store_audit_performance(op uuid,effect uuid,doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; n integer; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 lab boolean:=false; old record;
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
 lab:=(doc->'lab')::boolean;
 IF lab THEN
   FOR old IN UPDATE data.audit_performance SET lab_state='interrupted',lab_at=now_ms
     WHERE workspace_id=a.workspace_id AND lab_state IN ('pending','queued') RETURNING workspace_id,audit_id LOOP
     PERFORM billing.settle_lab(old.workspace_id,old.audit_id,now_ms);
   END LOOP;
   -- A priced crawl reserves its confirmed Lighthouse share now. Without the
   -- money the measurement is left out, the crawl itself is already settled.
   IF coalesce(j.compute_lab,0)>0 THEN
     lab:=billing.wallet_reserve(j.organization_id,'audit',a.id,j.actor,j.compute_lab,j.compute_lab,
       j.compute_version,now_ms);
     IF lab THEN
       INSERT INTO billing.lab_charge(workspace_id,audit_id,operation_id,organization_id,actor,price_version,
         maximum_cents,created_at)
       VALUES(a.workspace_id,a.id,j.id,j.organization_id,j.actor,j.compute_version,j.compute_lab,now_ms);
     END IF;
   END IF;
 END IF;
 INSERT INTO data.audit_performance(workspace_id,audit_id,stored_at,lab_pages,lab_state)
 VALUES(a.workspace_id,a.id,now_ms,n,CASE WHEN lab THEN 'queued' ELSE 'disabled' END);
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

CREATE OR REPLACE FUNCTION data.start_audit_lab(op uuid,effect uuid,paths jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_performance; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); reused jsonb; reused_count integer;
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
 reused_count:=jsonb_array_length(reused);
 UPDATE billing.lab_charge SET started_at=now_ms,reused=reused_count
 WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id AND started_at IS NULL;
 RETURN reused;
END $$;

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
 PERFORM billing.settle_lab(r.workspace_id,r.audit_id,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION data.expire_audit_lab() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); n integer:=0; old record;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 FOR old IN UPDATE data.audit_performance SET lab_state='interrupted',lab_at=now_ms
   WHERE (lab_state='running' AND coalesce(lab_beat,stored_at)<now_ms-600000)
      OR (lab_state IN ('queued','pending') AND stored_at<now_ms-21600000)
   RETURNING workspace_id,audit_id LOOP
   PERFORM billing.settle_lab(old.workspace_id,old.audit_id,now_ms);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
