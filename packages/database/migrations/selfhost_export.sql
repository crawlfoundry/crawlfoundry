-- In selfhost mode the operator uses their own supplier credentials directly.
-- Allow CSV and browser exports of own selfhost data from an authenticated
-- workspace session while keeping cloud, connect, API and MCP checks strict.
CREATE OR REPLACE FUNCTION data.keyword_csv(w uuid,ids uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND w=app.module_site('keywords',false)
   AND (
     (app.service_mode()='selfhost' AND session_user='cf_app'
       AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
       AND (ids IS NULL OR (cardinality(ids)>0 AND NOT EXISTS(
         SELECT FROM unnest(ids) x(term) WHERE NOT EXISTS(
           SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=x.term))))
       AND NOT EXISTS(SELECT FROM (
         SELECT DISTINCT r.order_id FROM data.keyword_matches r
         JOIN jobs.keyword_order o ON o.workspace_id=w AND o.id=r.order_id
         WHERE r.workspace_id=w AND r.source='provider'
           AND o.plan#>>'{quote,channel}' IS DISTINCT FROM 'selfhost'
           AND (ids IS NULL OR r.keyword_id=ANY(ids))
       ) orders WHERE billing.keyword_permitted(w,orders.order_id,'export',a.customer_id) IS NOT TRUE))
     OR (billing.keyword_export(w,a.customer_id,ids)
       AND NOT EXISTS(
         SELECT FROM data.domain_profile p JOIN LATERAL data.market_entities(w,p.id) e ON true
         JOIN data.domain_observation o ON o.id=e.last_observation_id AND o.source='purchase'
         JOIN data.keyword k ON k.workspace_id=w AND e.key=data.rank_fold(k.normalized) AND k.location=''
           AND e.market_key=lower(k.market)||'-'||k.language AND (ids IS NULL OR k.id=ANY(ids))
         WHERE p.organization_id=a.organization_id AND p.customer_id=a.customer_id
           AND e.kind IN ('keyword','gapKeyword') AND jsonb_typeof(e.value->'stats')='object'
           AND billing.market_permitted(o.workspace_id,o.document_id,'export',a.customer_id) IS NOT TRUE))))
$$;

CREATE OR REPLACE FUNCTION data.discovery_csv(w uuid,run_id uuid,keys text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT key FROM (
   SELECT c.key FROM data.discovery_candidate c
    WHERE app.service_mode()='selfhost' AND session_user='cf_app'
      AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
      AND w=app.module_site('keywords',false)
      AND c.workspace_id=w AND c.run_id=$2 AND c.key=ANY(keys)
   UNION ALL
   SELECT key FROM billing.discovery_keys(w,run_id,keys) key
    WHERE NOT (app.service_mode()='selfhost' AND session_user='cf_app'
      AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false))
      AND w=app.module_site('keywords',false)
 ) allowed
$$;

CREATE OR REPLACE FUNCTION data.market_export(w uuid,q jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; label text:=q->>'kind'; feature text; mod text; ids uuid[]; keys text[]; selfhost_session boolean;
BEGIN
 feature:=CASE label WHEN 'report' THEN 'reports' WHEN 'keywords' THEN 'keywords'
   WHEN 'discovery' THEN 'keywords' WHEN 'area' THEN 'keywords' WHEN 'visibility' THEN 'visibility'
   WHEN 'links' THEN 'backlinks' WHEN 'backlinks' THEN 'backlinks' END;
 IF feature IS NULL OR app.module_site(feature,false) IS DISTINCT FROM w OR w IS NULL
   THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 selfhost_session:=app.service_mode()='selfhost' AND session_user='cf_app'
   AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false);
 IF label IN ('keywords','visibility') THEN
   IF q ? 'ids' THEN
     ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(q->'ids'));
     IF cardinality(ids) NOT BETWEEN 1 AND 5000 THEN RETURN false; END IF;
   END IF;
   IF label='keywords' THEN RETURN data.keyword_csv(w,ids); END IF;
   IF selfhost_session THEN RETURN true; END IF;
   RETURN billing.visibility_export(w,recipient,ids);
 ELSIF label='discovery' THEN
   keys:=ARRAY(SELECT value FROM jsonb_array_elements_text(q->'keys'));
   IF selfhost_session THEN
     RETURN cardinality(keys)>0 AND cardinality(keys)=(
       SELECT count(*) FROM data.discovery_candidate c
       WHERE c.workspace_id=w AND c.run_id=(q->>'run')::uuid AND c.key=ANY(keys));
   END IF;
   RETURN billing.discovery_export(w,(q->>'run')::uuid,keys);
 ELSIF label='area' THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND d.kind='areaMeasurement'
     AND (selfhost_session OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND d.id=ANY(r.documents))));
 ELSIF label IN ('report','links') THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND CASE WHEN label='report' THEN d.kind='report'
       AND (selfhost_session OR app.report_channel(w,d.body,'export',recipient))
     ELSE d.kind='marketLinks' AND (selfhost_session OR billing.market_permitted(w,d.id,'export',recipient)) END);
 END IF;
 mod:=CASE q->>'table' WHEN 'domains' THEN 'referrers' WHEN 'merged' THEN 'referrers'
   WHEN 'links' THEN 'links' WHEN 'pages' THEN 'linkPages' WHEN 'anchors' THEN 'anchors' END;
 IF mod IS NULL OR q->>'domain' IS NULL THEN RETURN false; END IF;
 RETURN (SELECT max(src.observed_day)=q->>'date' AND bool_and(selfhost_session OR src.source='library'
     OR billing.market_permitted(src.workspace_id,src.document_id,'export',recipient) IS TRUE) FROM (
   SELECT o.*,dense_rank() OVER (ORDER BY o.observed_day DESC) AS day_no
   FROM data.domain_seen(w,q->>'domain') o
    WHERE o.module=mod AND o.erased_at IS NULL AND o.compacted_at IS NULL
      AND o.observed_day<=q->>'date'
 ) src WHERE src.day_no<=CASE WHEN q->>'table' IN ('links','merged','domains') THEN 2 ELSE 1 END) IS TRUE;
END $$;
