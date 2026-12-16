-- Keep data.store_pages() and its original-export check intact. A browser result
-- must agree with the confirmed, interactive public operation and the observed source.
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
        AND j.owner_verified_at IS NOT NULL AND a.pages_checked BETWEEN 1 AND LEAST(3,(j.input->>'pageLimit')::integer)
        AND ((doc->>'rendering'='rendered' AND a.source='rendered' AND EXISTS(
          SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page->>'status'='200'))
          OR (doc->>'rendering'='fallback' AND a.source='http' AND a.coverage='partial')))
      ELSE (NOT (doc ? 'rendering') AND a.source=j.input->>'mode') END) IS NOT TRUE
   OR a.normalization IS DISTINCT FROM (doc->>'normalization')::integer
   OR a.rule_version IS DISTINCT FROM (doc->>'ruleVersion')::integer OR jsonb_array_length(doc->'links')>10000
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
