-- Rule set 6. A link repeated across pages counts once, and main text below
-- 150 words is thin. Every other rule stays comparable with rule set 5.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6) AND later IN (2,3,4,5,6) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6) AND later IN (3,4,5,6) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6) AND later IN (4,5,6) AND k IN ('canonical_target','hreflang_target','hreflang_return',
   'title_duplicate','description_duplicate','heading_duplicate','content_duplicate','redirect_chain',
   'meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (5,6) AND later IN (5,6) AND k IN ('title_long','title_short','description_long',
   'description_short','title_heading_same','text_encoding','robots_nofollow','canonical_missing',
   'hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large','anchor_empty',
   'anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak','image_unsized',
   'mixed_content','form_insecure','link_script','structured_fields','structured_untyped')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,6,value->>'rule'),false)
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
   WHEN prior->>'rule'='content_thin' THEN (p.facts#>>'{content,words}')::integer>=150
   -- Link counts are conclusive only for a complete link list of the page.
   WHEN prior->>'rule' IN ('link_broken','link_redirect','link_noindex','link_canonical','link_nofollow',
     'anchor_empty','anchor_generic','anchor_conflict','link_body_missing') THEN p.facts#>'{links,body}' IS NOT NULL
   WHEN prior->>'rule' IN ('links_orphan','links_weak') THEN p.facts#>'{links,incoming}' IS NOT NULL
   ELSE true END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;
