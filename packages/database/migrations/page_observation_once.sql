-- Build the complete observation from the selected audit page. Keep the same
-- entry point for comparisons, package evidence and the per-URL findings.
CREATE OR REPLACE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
 SET plan_cache_mode=force_generic_plan AS $$
 SELECT jsonb_build_object('urlId',u,'path',url.path,'rule',rule,'status',p.status,
   'severity',CASE WHEN rule=ANY(data.error_rules()) THEN 'error' ELSE 'warning' END,
   'pageLimit',r.page_limit,'source',r.source,'domain',r.domain,'coverage',r.coverage,
   'ruleVersion',r.rule_version,'normalization',r.normalization,
   'criterion',CASE WHEN rule='http_error' THEN 'valid_response' ELSE 'rule_passes' END,
   'from',coalesce(ref.path,peer.path),'fromUrlId',coalesce(ref.id,peer.id),'placement',ref.placement,
   'requested',CASE WHEN rule='http_error' THEN CASE WHEN p.ordinal=0 THEN '/' ELSE ref.requested END
     WHEN rule IN ('canonical_target','sitemap_canonical') THEN p.facts#>>'{technical,canonicalPath}'
     WHEN rule IN ('hreflang_target','redirect_chain') THEN proof.path END,
   'excerpt',CASE WHEN rule IN ('title_missing','title_multiple','title_duplicate','title_long','title_short',
       'title_heading_same','text_encoding') THEN p.facts->>'title'
     WHEN rule IN ('description_missing','description_multiple','description_duplicate','description_long',
       'description_short') THEN p.facts->>'description'
     WHEN rule='hreflang_target' THEN proof.lang WHEN rule='hreflang_return' THEN peer.lang END,
   'count',coalesce(CASE
     WHEN rule IN ('hsts_missing','viewport_missing','sitemap_missing','links_dead_end','rendered_metadata_delta',
       'http_redirect_missing','http_redirect_temporary','device_content_delta','device_metadata_delta',
       'mobile_alternate_invalid','viewport_fixed') THEN 1
     WHEN rule='security_headers' THEN (
       SELECT (h&2=0)::int+(h&4=0)::int+(h&16=0)::int+
         (h&8=0 AND coalesce(p.facts#>>'{technical,response,csp}','') !~* '(^|;)\s*frame-ancestors\s')::int
       FROM (VALUES (coalesce((p.facts#>>'{technical,headers}')::int,0))) AS headers(h)
     )
     WHEN rule IN ('response_slow','response_very_slow') THEN (p.facts#>>'{technical,response,ttfb}')::int
     WHEN rule IN ('content_thin','content_short','content_script_only') THEN (p.facts#>>'{content,words}')::int
     WHEN rule='external_link_broken' THEN (p.facts#>>'{external,broken}')::int
     WHEN rule='external_link_redirect' THEN (p.facts#>>'{external,redirected}')::int
     WHEN rule='external_link_insecure' THEN (p.facts#>>'{external,insecure}')::int
     WHEN rule='external_anchor_empty' THEN (p.facts#>>'{external,empty}')::int
     WHEN rule='link_environment' THEN (p.facts#>>'{external,environment}')::int
     WHEN rule='link_redirect_broken' THEN (p.facts#>>'{links,loops}')::int
     WHEN rule='link_self' THEN (p.facts#>>'{links,self}')::int
     WHEN rule='links_navigation_only' THEN (p.facts#>>'{links,incoming}')::int
     WHEN rule='depth_high' THEN (p.facts->>'depth')::int
     WHEN rule='sitemap_redirect' THEN (p.facts->>'listedRedirects')::int
     WHEN rule='sitemap_error' THEN (p.facts#>>'{listing,errors}')::int
     WHEN rule='sitemap_blocked' THEN (p.facts#>>'{listing,blocked}')::int
     WHEN rule='sitemap_unreadable' THEN (p.facts#>>'{listing,files}')::int
     WHEN rule='hreflang_duplicate' THEN (p.facts#>>'{technical,duplicateAlternates}')::int
     WHEN rule IN ('hreflang_default','hreflang_self') THEN (p.facts#>>'{technical,alternates}')::int
     WHEN rule='hreflang_canonical' THEN (p.facts#>>'{relations,canonicalTargets}')::int
     WHEN rule='dom_large' THEN (p.facts#>>'{technical,elements}')::int
     WHEN rule='rendered_content_delta' THEN greatest(0,
       coalesce((p.facts#>>'{render,words}')::int,0)-coalesce((p.facts#>>'{content,words}')::int,0))
     WHEN rule='rendered_links_delta' THEN greatest(0,(p.facts#>>'{render,added}')::int)
     WHEN rule='render_script_error' THEN greatest(0,
       coalesce((p.facts#>>'{render,errors}')::int,0)+coalesce((p.facts#>>'{render,hydration}')::int,0))
     WHEN rule='render_resource_blocked' THEN greatest(0,(p.facts#>>'{render,blocked}')::int)
     WHEN rule='link_http_internal' THEN greatest(0,(p.facts#>>'{links,http}')::int)
     WHEN rule='device_links_missing' THEN
       CASE WHEN p.facts#>>'{device,added}' ~ '^[0-9]{1,6}$' THEN (p.facts#>>'{device,added}')::int END
     WHEN rule='device_structured_missing' THEN greatest(0,
       CASE WHEN p.facts#>>'{device,structured}' ~ '^[0-9]{1,6}$' THEN (p.facts#>>'{device,structured}')::int
         - CASE WHEN p.facts#>>'{structured,entities}' ~ '^[0-9]{1,6}$' THEN (p.facts#>>'{structured,entities}')::int ELSE 0 END END)
     WHEN rule IN ('title_missing','title_multiple') THEN (p.facts->>'titles')::integer
     WHEN rule IN ('description_missing','description_multiple') THEN (p.facts->>'descriptions')::integer
     WHEN rule IN ('heading_missing','heading_multiple') THEN (p.facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (p.facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (p.facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (p.facts->>'canonicals')::integer
     WHEN rule='jsonld_malformed' THEN (p.facts#>>'{structured,malformed}')::integer
     WHEN rule IN ('noindex','sitemap_noindex') THEN (p.facts->>'noindex')::boolean::integer
     WHEN rule='http_error' THEN p.status
     WHEN rule='title_duplicate' THEN (p.facts#>>'{relations,title}')::integer
     WHEN rule='description_duplicate' THEN (p.facts#>>'{relations,description}')::integer
     WHEN rule='heading_duplicate' THEN (p.facts#>>'{relations,h1}')::integer
     WHEN rule='content_duplicate' THEN (p.facts#>>'{relations,content}')::integer
     WHEN rule='canonical_target' THEN (p.facts#>>'{relations,canonical}' IN ('broken','redirect','noindex'))::integer
     WHEN rule='hreflang_target' THEN (p.facts#>>'{relations,invalidTargets}')::integer
     WHEN rule='hreflang_return' THEN (p.facts#>>'{relations,hreflang,missing}')::integer
     WHEN rule='redirect_chain' THEN proof.hops
     WHEN rule='meta_refresh' THEN (p.facts#>'{technical,refresh}'='true'::jsonb)::integer
     WHEN rule IN ('title_long','title_short') THEN (p.facts#>>'{technical,titleChars}')::integer
     WHEN rule IN ('description_long','description_short') THEN (p.facts#>>'{technical,descriptionChars}')::integer
     WHEN rule='title_heading_same' THEN (p.facts#>'{technical,titleHeading}'='true'::jsonb)::integer
     WHEN rule='text_encoding' THEN (p.facts#>'{technical,encoding}'='true'::jsonb)::integer
     WHEN rule='robots_nofollow' THEN (p.facts#>'{technical,nofollow}'='true'::jsonb)::integer
     WHEN rule='canonical_missing' THEN (p.facts#>>'{technical,canonical}'='none')::integer
     WHEN rule='hreflang_invalid' THEN (p.facts#>>'{technical,invalidAlternates}')::integer
     WHEN rule='sitemap_canonical' THEN (p.facts#>>'{technical,canonical}' IN ('internal','external'))::integer
     WHEN rule='html_large' THEN (p.facts#>>'{technical,bytes}')::integer
     WHEN rule='link_broken' THEN (p.facts#>>'{links,broken}')::integer
     WHEN rule='link_redirect' THEN (p.facts#>>'{links,redirected}')::integer
     WHEN rule='link_noindex' THEN (p.facts#>>'{links,noindex}')::integer
     WHEN rule='link_canonical' THEN (p.facts#>>'{links,canonical}')::integer
     WHEN rule='link_nofollow' THEN (p.facts#>>'{links,nofollow}')::integer
     WHEN rule='anchor_empty' THEN (p.facts#>>'{links,empty}')::integer
     WHEN rule='anchor_generic' THEN (p.facts#>>'{links,generic}')::integer
     WHEN rule='anchor_conflict' THEN (p.facts#>>'{links,conflicts}')::integer
     WHEN rule='link_body_missing' THEN (p.facts#>>'{links,body}')::integer
     WHEN rule IN ('links_orphan','links_weak') THEN (p.facts#>>'{links,incoming}')::integer
     WHEN rule='image_unsized' THEN (p.facts#>>'{technical,unsizedImages}')::integer
     WHEN rule='mixed_content' THEN (p.facts#>>'{technical,mixed}')::integer
     WHEN rule='form_insecure' THEN (p.facts#>>'{technical,forms}')::integer
     WHEN rule='link_script' THEN (p.facts#>>'{technical,scriptLinks}')::integer
     WHEN rule='structured_fields' THEN (p.facts#>>'{structured,profiles,affected}')::integer
     WHEN rule='structured_untyped' THEN (p.facts#>>'{structured,untyped}')::integer END,0))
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
 -- A compared page of the same run. Keep the earlier example while it still matches.
 LEFT JOIN LATERAL (
   SELECT src.path,src.id,x.item->>'lang' AS lang
   FROM jsonb_array_elements(CASE
     WHEN rule='hreflang_return' THEN p.facts#>'{relations,alternates}'
     ELSE p.facts#>'{relations,peers}' END) WITH ORDINALITY x(item,n)
   JOIN data.url_ref src ON src.workspace_id=p.workspace_id AND src.normalization=r.normalization AND src.path=x.item->>'path'
   JOIN data.audit_page sp ON sp.workspace_id=p.workspace_id AND sp.audit_id=p.audit_id AND sp.url_id=src.id
   WHERE rule IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate','hreflang_return')
     AND CASE WHEN rule='hreflang_return' THEN x.item->>'state'='missing' OR x.item->'missingReturn'='true'::jsonb
     ELSE x.item->'fields' ? CASE rule WHEN 'title_duplicate' THEN 'title' WHEN 'description_duplicate' THEN 'description'
       WHEN 'heading_duplicate' THEN 'h1' ELSE 'content' END END
   ORDER BY (src.path=prior->>'from') DESC NULLS LAST,x.n LIMIT 1
 ) peer ON true
 -- A failing language target or the requested start of a redirect.
 LEFT JOIN LATERAL (
   SELECT x.item->>'path' AS path,x.item->>'lang' AS lang,(x.item->>'hops')::integer AS hops
   FROM jsonb_array_elements(CASE WHEN rule='hreflang_target' THEN p.facts#>'{relations,alternates}'
     WHEN rule='redirect_chain' THEN p.facts#>'{relations,redirects}' END) WITH ORDINALITY x(item,n)
   WHERE CASE WHEN rule='hreflang_target' THEN x.item->>'state' IN ('broken','redirect','noindex')
     ELSE (x.item->>'hops')::integer>1 OR x.item->>'path'=prior->>'requested' END
   ORDER BY (x.item->>'path'=prior->>'requested') DESC NULLS LAST,x.n LIMIT 1
 ) proof ON true
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u
   -- A skipped block cannot clear the original finding. A confirmed
   -- failure in any parsed block is still conclusive.
   AND (rule<>'jsonld_malformed' OR (p.status=200 AND p.facts ? 'structured' AND (
     (p.facts#>>'{structured,malformed}')::integer>0 OR (p.facts#>>'{structured,skipped}')::integer=0)))
   AND NOT (rule='http_error' AND prior IS NOT NULL AND prior->>'from' IS NULL AND p.ordinal<>0)
$$;

-- The superseded rule-set wrappers have no service grants. Retire the base last.
DROP FUNCTION data.page_observation_twelve(uuid,uuid,uuid,text,jsonb) RESTRICT;
DROP FUNCTION data.page_observation_eleven(uuid,uuid,uuid,text,jsonb) RESTRICT;
DROP FUNCTION data.page_observation_ten(uuid,uuid,uuid,text,jsonb) RESTRICT;
DROP FUNCTION data.page_observation_nine(uuid,uuid,uuid,text,jsonb) RESTRICT;
DROP FUNCTION data.page_observation_base(uuid,uuid,uuid,text,jsonb) RESTRICT;
