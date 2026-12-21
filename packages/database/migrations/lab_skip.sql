-- Lighthouse left out for want of balance (20 Dec 2026, lab_charge.sql). Until now a
-- finished priced crawl without a Lighthouse reservation looked the same whether the
-- measurement was still to be queued, the installation measures nothing, or the
-- wallet could not hold the share. Only the last is a skip the person should read.
-- data.store_audit_performance records it in lab_unfunded when it stores the
-- static values, the same moment it tries the reservation. Older runs stay false:
-- they show no note rather than a wrong one.
ALTER TABLE data.audit_performance ADD COLUMN lab_unfunded boolean NOT NULL DEFAULT false;
ALTER TABLE data.audit_performance ADD CONSTRAINT performance_unfunded
  CHECK (NOT lab_unfunded OR lab_state='disabled');

CREATE OR REPLACE FUNCTION data.store_audit_performance(op uuid,effect uuid,doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit; n integer; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 lab boolean:=false; unfunded boolean:=false; old record;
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
     ELSE
       unfunded:=true;
     END IF;
   END IF;
 END IF;
 INSERT INTO data.audit_performance(workspace_id,audit_id,stored_at,lab_pages,lab_state,lab_unfunded)
 VALUES(a.workspace_id,a.id,now_ms,n,CASE WHEN lab THEN 'queued' ELSE 'disabled' END,unfunded);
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


-- Whether the Lighthouse share of one operation was left out for want of balance,
-- for its readers (Operation.crawlCharge.lighthouse.skipped).
CREATE FUNCTION billing.lab_skipped(op uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j JOIN data.audit_performance p
   ON p.workspace_id=j.workspace_id AND p.audit_id=j.result_id
  WHERE j.id=op AND p.lab_unfunded AND coalesce(app.permits(j.workspace_id,false),false))
$$;
REVOKE ALL ON FUNCTION billing.lab_skipped(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.lab_skipped(uuid) TO cf_app;
