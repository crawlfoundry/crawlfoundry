-- Rule set 3. Preserve the existing URL, referrer and run evidence.
CREATE OR REPLACE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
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
     WHEN rule='jsonld_malformed' THEN (p.facts#>>'{structured,malformed}')::integer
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
   -- A skipped block cannot clear the original finding. A confirmed
   -- failure in any parsed block is still conclusive.
   AND (rule<>'jsonld_malformed' OR (p.status=200 AND p.facts ? 'structured' AND (
     (p.facts#>>'{structured,malformed}')::integer>0 OR (p.facts#>>'{structured,skipped}')::integer=0)))
   AND NOT (rule='http_error' AND prior IS NOT NULL AND prior->>'from' IS NULL AND p.ordinal<>0)
$$;
