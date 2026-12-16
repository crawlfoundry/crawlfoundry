-- Rule set 5. Findings from the fetched page, its robots header and the
-- measured pages of one run. Earlier snapshots stay immutable and comparable
-- for every rule whose criterion did not change.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5) AND later IN (2,3,4,5) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5) AND later IN (3,4,5) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k IN ('canonical_target','hreflang_target','hreflang_return',
   'title_duplicate','description_duplicate','heading_duplicate','content_duplicate','redirect_chain',
   'meta_refresh','content_thin')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,5,value->>'rule'),false)
$$;
-- These findings depend on peers, targets and sitemap entries chosen by the crawl selection.
CREATE OR REPLACE FUNCTION data.relational_rule(k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(k IN ('canonical_target','hreflang_target','hreflang_return','title_duplicate',
   'description_duplicate','heading_duplicate','content_duplicate','link_broken','link_redirect',
   'link_noindex','link_canonical','links_orphan','links_weak','sitemap_noindex','sitemap_canonical'),false)
$$;
REVOKE ALL ON FUNCTION data.relational_rule(text) FROM PUBLIC;

-- Proof fields per rule. Counts are bounded numbers from the stored observation.
CREATE OR REPLACE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('urlId',u,'path',url.path,'rule',rule,'status',p.status,
   'severity',CASE WHEN rule IN ('title_missing','canonical_multiple','http_error','canonical_target','link_broken',
     'form_insecure') THEN 'error' ELSE 'warning' END,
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
   'count',coalesce(CASE WHEN rule IN ('title_missing','title_multiple') THEN (p.facts->>'titles')::integer
     WHEN rule IN ('description_missing','description_multiple') THEN (p.facts->>'descriptions')::integer
     WHEN rule IN ('heading_missing','heading_multiple') THEN (p.facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (p.facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (p.facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (p.facts->>'canonicals')::integer
     WHEN rule='jsonld_malformed' THEN (p.facts#>>'{structured,malformed}')::integer
     WHEN rule='noindex' THEN (p.facts->>'noindex')::boolean::integer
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
     WHEN rule='content_thin' THEN (p.facts#>>'{content,words}')::integer
     WHEN rule IN ('title_long','title_short') THEN (p.facts#>>'{technical,titleChars}')::integer
     WHEN rule IN ('description_long','description_short') THEN (p.facts#>>'{technical,descriptionChars}')::integer
     WHEN rule='title_heading_same' THEN (p.facts#>'{technical,titleHeading}'='true'::jsonb)::integer
     WHEN rule='text_encoding' THEN (p.facts#>'{technical,encoding}'='true'::jsonb)::integer
     WHEN rule='robots_nofollow' THEN (p.facts#>'{technical,nofollow}'='true'::jsonb)::integer
     WHEN rule='canonical_missing' THEN (p.facts#>>'{technical,canonical}'='none')::integer
     WHEN rule='hreflang_invalid' THEN (p.facts#>>'{technical,invalidAlternates}')::integer
     WHEN rule='hreflang_self' THEN (p.facts#>>'{technical,alternates}')::integer
     WHEN rule='sitemap_noindex' THEN (p.facts->>'noindex')::boolean::integer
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
     WHEN rule IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate')
       THEN p.facts#>'{relations,peers}'
     WHEN rule='hreflang_return' THEN p.facts#>'{relations,alternates}' END) WITH ORDINALITY x(item,n)
   JOIN data.url_ref src ON src.workspace_id=p.workspace_id AND src.normalization=r.normalization AND src.path=x.item->>'path'
   JOIN data.audit_page sp ON sp.workspace_id=p.workspace_id AND sp.audit_id=p.audit_id AND sp.url_id=src.id
   WHERE CASE WHEN rule='hreflang_return' THEN x.item->>'state'='missing' OR x.item->'missingReturn'='true'::jsonb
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

CREATE OR REPLACE FUNCTION data.rule_settled(w uuid,a data.audit,p data.audit_page,prior jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE
   WHEN prior->>'rule' IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate') THEN
     -- A canonical link to another URL or noindex resolves an intended duplicate.
     (p.facts->>'noindex')::boolean OR p.facts#>>'{technical,canonical}' IN ('internal','external')
     OR (CASE prior->>'rule' WHEN 'title_duplicate' THEN (p.facts->>'titles')::integer=1
          WHEN 'description_duplicate' THEN (p.facts->>'descriptions')::integer=1
          WHEN 'heading_duplicate' THEN (p.facts->>'headings')::integer=1
          ELSE (p.facts#>>'{content,words}')::integer>=100 END
       AND ((prior->>'count')::integer=1 OR a.coverage='complete')
       AND EXISTS(SELECT FROM data.audit_page q WHERE q.workspace_id=w AND q.audit_id=a.id
         AND q.url_id=(prior->>'fromUrlId')::uuid AND q.status=200 AND q.facts IS NOT NULL))
   WHEN prior->>'rule'='canonical_target' THEN
     p.facts#>>'{technical,canonical}' IN ('none','self') OR p.facts#>>'{relations,canonical}'='ok'
   WHEN prior->>'rule' IN ('hreflang_target','hreflang_return') THEN
     p.facts ? 'technical' AND p.facts#>'{relations,unverified}' IS NULL
   WHEN prior->>'rule'='redirect_chain' THEN
     EXISTS(SELECT FROM jsonb_array_elements(p.facts#>'{relations,redirects}') x
       WHERE x->>'path'=prior->>'requested' AND (x->>'hops')::integer<2)
     OR EXISTS(SELECT FROM data.audit_page q JOIN data.url_ref t ON t.workspace_id=q.workspace_id AND t.id=q.url_id
       WHERE q.workspace_id=w AND q.audit_id=a.id AND t.normalization=a.normalization AND t.path=prior->>'requested')
   WHEN prior->>'rule'='content_thin' THEN (p.facts#>>'{content,words}')::integer>=50
   -- Link counts are conclusive only for a complete link list of the page.
   WHEN prior->>'rule' IN ('link_broken','link_redirect','link_noindex','link_canonical','link_nofollow',
     'anchor_empty','anchor_generic','anchor_conflict','link_body_missing') THEN p.facts#>'{links,body}' IS NOT NULL
   WHEN prior->>'rule' IN ('links_orphan','links_weak') THEN p.facts#>'{links,incoming}' IS NOT NULL
   ELSE true END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;
