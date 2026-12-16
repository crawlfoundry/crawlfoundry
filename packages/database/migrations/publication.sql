-- Expire sensitive detail in bounded batches. Do not retain URL content just
-- because the proof once existed. A retained proof carries its own excerpt.
CREATE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH recent AS (
    SELECT r.id,r.checked_at,r.coverage,
        row_number() OVER (PARTITION BY r.coverage ORDER BY r.checked_at DESC,r.revision DESC) AS position
    FROM data.audit r WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), discarded AS (
    SELECT id FROM recent WHERE position>CASE coverage WHEN 'complete' THEN 3 ELSE 1 END
       OR data.expiry(checked_at)<=extract(epoch FROM statement_timestamp())*1000
    ORDER BY checked_at LIMIT 10
 )
 DELETE FROM data.audit_page p USING discarded d WHERE p.workspace_id=w AND p.audit_id=d.id;
 UPDATE data.evidence SET snapshot=NULL,audit_id=NULL,checked_at=NULL,outcome=NULL WHERE id IN
  (SELECT e.id FROM data.evidence e WHERE e.workspace_id=w AND e.audit_id IS NOT NULL
    AND e.expires_at<=extract(epoch FROM statement_timestamp())*1000 ORDER BY e.expires_at LIMIT 100);
 DELETE FROM data.url_ref u WHERE u.workspace_id=w AND u.id IN (
   SELECT z.id FROM data.url_ref z WHERE z.workspace_id=w AND NOT EXISTS (
   SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.url_id=z.id)
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.baseline AND e.snapshot->>'urlId'=z.id::text)
   LIMIT 1000
 );
END $$;

CREATE FUNCTION data.follow_up(w uuid,task uuid,a data.audit) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE original data.evidence; current_page data.audit_page; value jsonb; result text; k text;
BEGIN
 SELECT e.* INTO original FROM data.evidence e JOIN data.work_package p ON p.workspace_id=e.workspace_id AND p.id=e.package_id
 WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND p.decision='applied'
   AND e.snapshot IS NOT NULL AND e.expires_at>extract(epoch FROM statement_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RAISE insufficient_privilege; END IF;
 k:=original.snapshot->>'rule';
 SELECT * INTO current_page FROM data.audit_page WHERE workspace_id=w AND audit_id=a.id AND url_id=(original.snapshot->>'urlId')::uuid;
 IF FOUND THEN value:=data.observation(w,a.id,current_page.url_id,k,original.snapshot); END IF;
 result:=CASE
   WHEN a.checked_at<=original.checked_at OR a.rule_version<>(original.snapshot->>'ruleVersion')::integer
     OR a.coverage<>original.snapshot->>'coverage'
     OR a.normalization<>(original.snapshot->>'normalization')::integer OR a.domain<>original.snapshot->>'domain'
     OR a.source<>original.snapshot->>'source' OR a.page_limit<>(original.snapshot->>'pageLimit')::integer
     THEN 'not_comparable'
   WHEN value IS NULL OR (current_page.status<>200 AND k<>'http_error') THEN 'not_checked'
   WHEN k='http_error' AND original.snapshot->>'from' IS NOT NULL AND
    (value->>'from' IS DISTINCT FROM original.snapshot->>'from' OR value->>'placement' IS DISTINCT FROM original.snapshot->>'placement')
     THEN 'not_comparable'
   WHEN k=ANY(current_page.issues) THEN 'still_present'
   WHEN k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple') AND (value->>'count')::int<>1 THEN 'still_present'
   ELSE 'fixed' END;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
 VALUES(w,task,a.id,a.checked_at,data.expiry(a.checked_at),false,result,value,a.revision);
END $$;

CREATE FUNCTION data.store_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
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
   OR a.source<>j.input->>'mode' OR a.normalization IS DISTINCT FROM (doc->>'normalization')::integer
   OR a.rule_version IS DISTINCT FROM (doc->>'ruleVersion')::integer OR jsonb_array_length(doc->'links')>10000
   THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.url_ref(workspace_id,path,normalization)
 SELECT w,page->>'path',a.normalization FROM jsonb_array_elements(doc->'pages') page
 ON CONFLICT(workspace_id,normalization,path) DO NOTHING;
 INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues)
 SELECT w,a.id,u.id,p.ord-1,(p.page->>'status')::int,nullif(p.page->'facts','null'::jsonb),
   ARRAY(SELECT issue->>'rule' FROM jsonb_array_elements(p.page->'issues') issue)
 FROM jsonb_array_elements(doc->'pages') WITH ORDINALITY p(page,ord)
 JOIN data.url_ref u ON u.workspace_id=w AND u.path=p.page->>'path' AND u.normalization=a.normalization;
 INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount)
 SELECT w,a.id,(edge->>'from')::int,(edge->>'to')::int,edge->>'placement',(edge->>'amount')::int
 FROM jsonb_array_elements(doc->'links') edge;
 WITH edges AS (SELECT src,dst,amount FROM data.audit_edge WHERE workspace_id=w AND audit_id=a.id),
 counts AS (SELECT page, sum(in_count) AS incoming, sum(out_count) AS outgoing FROM (
   SELECT src AS page,0 AS in_count,amount AS out_count FROM edges
   UNION ALL SELECT dst AS page,amount AS in_count,0 AS out_count FROM edges
 ) directions GROUP BY page)
 UPDATE data.audit_page p SET incoming=c.incoming,outgoing=c.outgoing FROM counts c
 WHERE p.workspace_id=w AND p.audit_id=a.id AND p.ordinal=c.page;
 IF j.input ? 'packageId' THEN PERFORM data.follow_up(w,(j.input->>'packageId')::uuid,a); END IF;
 PERFORM data.compact(w);
END $$;

CREATE FUNCTION jobs.extend_http(op uuid,fence integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE jobs.operation SET lease_until=floor(extract(epoch FROM clock_timestamp())*1000)+8000
 WHERE id=op AND generation=fence AND status='running' AND input->>'mode'='http' AND price=0
 AND lease_until>extract(epoch FROM clock_timestamp())*1000;
 RETURN FOUND;
END $$;
GRANT EXECUTE ON FUNCTION data.store_pages(uuid,jsonb),jobs.extend_http(uuid,integer) TO cf_worker;
