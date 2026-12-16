-- Store each identical navigation or footer once per audit. Referencing
-- sources still appear in the graph and in observations of broken links.
ALTER TABLE data.edge_template FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.edge_template TO cf_migrate USING (true) WITH CHECK(true);
CREATE VIEW data.graph WITH (security_invoker=true) AS
 SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra FROM data.audit_edge
 UNION ALL
 SELECT r.workspace_id,r.audit_id,r.src,e.dst,e.placement,e.amount,e.flags,e.anchor,e.requested,e.extra
 FROM data.edge_template r JOIN data.audit_edge e ON e.workspace_id=r.workspace_id
   AND e.audit_id=r.audit_id AND e.src=r.exemplar AND e.placement=r.placement;

CREATE OR REPLACE FUNCTION data.observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('urlId',u,'path',url.path,'rule',rule,'status',p.status,
   'severity',CASE WHEN rule IN ('title_missing','canonical_multiple','http_error') THEN 'error' ELSE 'warning' END,
   'pageLimit',r.page_limit,'source',r.source,'domain',r.domain,'coverage',r.coverage,
   'ruleVersion',r.rule_version,'normalization',r.normalization,
   'criterion',CASE WHEN rule='http_error' THEN 'valid_response' ELSE 'rule_passes' END,
   'from',ref.path,'fromUrlId',ref.id,'placement',ref.placement,
   'requested',CASE WHEN rule='http_error' THEN CASE WHEN p.ordinal=0 THEN '/' ELSE ref.requested END END,
   'excerpt',CASE WHEN rule IN ('title_missing','title_multiple') THEN p.facts->>'title'
     WHEN rule IN ('description_missing','description_multiple') THEN p.facts->>'description' END,
   'count',coalesce(CASE WHEN rule LIKE 'title_%' THEN (p.facts->>'titles')::integer
     WHEN rule LIKE 'description_%' THEN (p.facts->>'descriptions')::integer
     WHEN rule LIKE 'heading_%' THEN (p.facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (p.facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (p.facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (p.facts->>'canonicals')::integer
     WHEN rule='noindex' THEN (p.facts->>'noindex')::boolean::integer
     WHEN rule='http_error' THEN p.status END,0))
 FROM data.audit_page p
 JOIN data.url_ref url ON url.workspace_id=p.workspace_id AND url.id=p.url_id
 JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
 LEFT JOIN LATERAL (
   SELECT src.path,src.id,e.placement,choice.requested FROM data.graph e
   JOIN data.audit_page sp ON sp.workspace_id=e.workspace_id AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.url_ref src ON src.workspace_id=sp.workspace_id AND src.id=sp.url_id
   CROSS JOIN LATERAL (
     SELECT coalesce(e.requested,url.path) AS requested
     UNION ALL SELECT coalesce(x->>'requested',url.path) FROM jsonb_array_elements(e.extra) x
   ) choice
   WHERE rule='http_error' AND p.ordinal<>0 AND (prior->>'requested' IS NULL OR choice.requested=prior->>'requested')
     AND e.workspace_id=p.workspace_id AND e.audit_id=p.audit_id AND e.dst=p.ordinal
   ORDER BY (src.path=prior->>'from' AND e.placement=prior->>'placement') DESC NULLS LAST,src.path,e.placement,choice.requested LIMIT 1
 ) ref ON true
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u
   AND NOT (rule='http_error' AND prior IS NOT NULL AND prior->>'from' IS NULL AND p.ordinal<>0)
$$;

-- Compare full sorted blocks. A hash collision, a reordered menu, and
-- two links that differ only by a rel flag must never change the counts.
CREATE FUNCTION data.store_links(w uuid,a uuid,links jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH blocks AS (
    SELECT (e->>'from')::int AS src, e->>'placement' AS place,
      jsonb_agg(e-'from' ORDER BY (e->>'to')::int) AS contents
    FROM jsonb_array_elements(links) e WHERE e->>'placement' IN ('navigation','footer')
    GROUP BY 1,2
 ), normalized AS (
    SELECT src,place,min(src) OVER (PARTITION BY place,contents) AS exemplar FROM blocks
 )
 INSERT INTO data.edge_template(workspace_id,audit_id,src,placement,exemplar)
 SELECT w,a,src,place,exemplar FROM normalized WHERE src<>exemplar;

 INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra)
 SELECT w,a,(e->>'from')::int,(e->>'to')::int,e->>'placement',jsonb_array_length(e->'occurrences'),
   (e#>>'{occurrences,0,flags}')::smallint,e#>>'{occurrences,0,anchor}',e#>>'{occurrences,0,requested}',
   CASE WHEN jsonb_array_length(e->'occurrences')>1 THEN (e->'occurrences')-0 END
 FROM jsonb_array_elements(links) e WHERE NOT EXISTS(
   SELECT FROM data.edge_template t WHERE t.workspace_id=w AND t.audit_id=a
     AND t.src=(e->>'from')::int AND t.placement=e->>'placement'
 );
END $$;

CREATE OR REPLACE FUNCTION data.store_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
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

CREATE OR REPLACE FUNCTION jobs.extend_http(op uuid,fence integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE jobs.operation SET lease_until=floor(extract(epoch FROM clock_timestamp())*1000)+8000
 WHERE id=op AND generation=fence AND status='running' AND input->>'mode'='http' AND price=0
 AND (NOT (input ? 'packageId') OR jobs.can_compare(op))
 AND lease_until>extract(epoch FROM clock_timestamp())*1000;
 RETURN FOUND;
END $$;
