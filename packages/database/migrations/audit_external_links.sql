-- Every external address of a run with its status and the pages linking to it (contracts/
-- external-links.ts). One packed document per run next to the other link summaries: about
-- 150 kB for 8,000 addresses on 5,000 pages, at most a few megabytes. It leaves together
-- with the single links of the run.
ALTER TABLE data.audit_link_run ADD COLUMN external jsonb,
 ADD CONSTRAINT link_run_external CHECK (external IS NULL OR jsonb_typeof(external)='array');

CREATE FUNCTION data.store_external(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF j.input->>'mode'<>'http' OR j.input ?| ARRAY['render','packageId'] OR j.public_https_approval_id IS NULL
   OR jsonb_typeof(doc) IS DISTINCT FROM 'array' OR jsonb_array_length(doc)>20000 OR octet_length(doc::text)>8388608
   OR EXISTS(SELECT FROM jsonb_array_elements(doc) e WHERE jsonb_typeof(e)<>'array' OR jsonb_array_length(e)<>5
     OR e->>0 !~ '^https?://[^/?#[:space:]]+/[^?#[:space:]]*$' OR length(e->>0)>400
     OR e->>1 !~ '^[0-4]$' OR coalesce(e->>2,'100') !~ '^[1-5][0-9][0-9]$' OR e->>3 !~ '^[1-9][0-9]{0,5}$'
     OR jsonb_typeof(e->4)<>'array' OR jsonb_array_length(e->4)%2<>0)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit_link_run SET external=doc
 WHERE workspace_id=j.workspace_id AND audit_id=j.result_id AND external IS NULL AND links_removed_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION data.store_external(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_external(uuid,jsonb) TO cf_worker;

DO $change$
DECLARE prior constant text:='UPDATE data.audit_link_run l SET links_removed_at=floor(now_ms)';
 source text:=pg_get_functiondef('data.compact(uuid)'::regprocedure);
BEGIN
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.compact'; END IF;
 EXECUTE replace(source,prior,prior||',external=NULL');
END $change$;

-- Broken addresses first, then by the number of linking pages. The first three ranges of
-- pages, or all of them for one named address. NULL for a run the reader may not see or
-- without this list.
CREATE FUNCTION data.external_links(w uuid,a uuid,q jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE doc jsonb; size int:=data.window_size(); page int:=(q->>'page')::int;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page IS NULL OR page NOT BETWEEN 1 AND 20000 THEN RAISE insufficient_privilege; END IF;
 SELECT l.external INTO doc FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a;
 IF doc IS NULL THEN RETURN NULL; END IF;
 RETURN (WITH links AS MATERIALIZED (
   SELECT e->>0 AS url,split_part(e->>0,'/',3) AS host,(e->>1)::int AS state,(e->>2)::int AS status,
     (e->>3)::int AS pages,e->4 AS ranges FROM jsonb_array_elements(doc) e
 ), matched AS MATERIALIZED (
   SELECT * FROM links WHERE (q->>'url' IS NULL OR url=q->>'url')
     AND (q->>'domain' IS NULL OR host=q->>'domain' OR right(host,length(q->>'domain')+1)='.'||(q->>'domain'))
     AND (q->>'state' IS NULL OR state=(q->>'state')::int) AND (q->>'status' IS NULL OR status=(q->>'status')::int)
     AND (q->>'term' IS NULL OR strpos(lower((url) COLLATE pg_catalog.pg_unicode_fast),lower((q->>'term') COLLATE pg_catalog.pg_unicode_fast))>0)
 ), portion AS (
   SELECT *,row_number() OVER (ORDER BY state,pages DESC,url COLLATE "C") AS pos FROM matched
   ORDER BY pos LIMIT size OFFSET (page-1)*size
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM matched),'domains',(SELECT count(DISTINCT host) FROM links),
   'states',ARRAY(SELECT count(l.url) FROM generate_series(0,4) s LEFT JOIN links l ON l.state=s GROUP BY s ORDER BY s),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('url',url,'state',state,'status',status,'pages',pages,
     'ranges',CASE WHEN q->>'url' IS NULL THEN jsonb_path_query_array(ranges,'$[0 to 5]') ELSE ranges END) ORDER BY pos)
     FROM portion),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION data.external_links(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.external_links(uuid,uuid,jsonb) TO cf_app;
