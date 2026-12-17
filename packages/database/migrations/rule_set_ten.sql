-- Rule set 10 (17 Dec 2026). New rules: the status of external link targets (one
-- bounded check per run), links to development hosts and to broken redirects, self
-- links, pages linked only from navigation, click depth, sitemap entries that
-- redirect, fail, are blocked or cannot be read, hreflang duplicates, x-default and
-- canonicalized alternates and very large documents. Earlier runs could not check them, so a comparison with
-- an older run leaves them out instead of reporting them as new.

-- Rule levels of @crawlfoundry/contracts/evidence (ruleLevel). Rule set 10 adds no
-- error. tests/fast/audit-rules.test.ts keeps the lists equal.
CREATE OR REPLACE FUNCTION data.notice_rules() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['title_long','title_short','description_long','description_short','title_heading_same',
   'robots_nofollow','canonical_missing','hreflang_invalid','hreflang_self','link_nofollow','anchor_generic',
   'anchor_conflict','link_body_missing','links_weak','image_unsized','link_script','security_headers',
   'sitemap_missing','content_short','external_link_redirect','external_link_insecure','external_anchor_empty',
   'link_self','links_navigation_only','depth_high','hreflang_default','dom_large']
$$;

-- Rule set 10 keeps every earlier rule comparable except sitemap_missing: rule set 9
-- never recorded the missing sitemap entry, so it compares only within rule set 10.
-- The new rules compare only between runs of rule set 10 (earlier=later).
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7,8,9,10) AND later IN (2,3,4,5,6,7,8,9,10) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7,8,9,10) AND later IN (3,4,5,6,7,8,9,10) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7,8,9,10) AND later IN (4,5,6,7,8,9,10) AND k IN ('canonical_target','hreflang_target',
   'hreflang_return','title_duplicate','description_duplicate','heading_duplicate','content_duplicate',
   'redirect_chain','meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7,8,9,10) AND later IN (6,7,8,9,10) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7,8,9,10) AND later IN (5,6,7,8,9,10) AND k IN ('title_long','title_short',
   'description_long','description_short','title_heading_same','text_encoding','robots_nofollow',
   'canonical_missing','hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large',
   'anchor_empty','anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak',
   'image_unsized','mixed_content','form_insecure','link_script','structured_fields','structured_untyped'))
   OR (earlier IN (9,10) AND later IN (9,10) AND k IN ('hsts_missing','security_headers','response_slow',
   'response_very_slow','viewport_missing','links_dead_end','content_short','content_script_only')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,10,value->>'rule'),false)
$$;

-- The measured value of a rule set 10 rule as the count of its proof. Everything
-- else comes from the rule set 9 definition.
ALTER FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) RENAME TO page_observation_nine;
REVOKE ALL ON FUNCTION data.page_observation_nine(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
CREATE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.v||CASE WHEN rule IN ('external_link_broken','external_link_redirect','external_link_insecure',
     'external_anchor_empty','link_environment','link_redirect_broken','link_self','links_navigation_only',
     'depth_high','sitemap_redirect','sitemap_error','sitemap_blocked','sitemap_unreadable','hreflang_duplicate',
     'hreflang_default','hreflang_canonical','dom_large')
   THEN jsonb_build_object('count',coalesce((SELECT (CASE rule
       WHEN 'external_link_broken' THEN p.facts#>>'{external,broken}'
       WHEN 'external_link_redirect' THEN p.facts#>>'{external,redirected}'
       WHEN 'external_link_insecure' THEN p.facts#>>'{external,insecure}'
       WHEN 'external_anchor_empty' THEN p.facts#>>'{external,empty}'
       WHEN 'link_environment' THEN p.facts#>>'{external,environment}'
       WHEN 'link_redirect_broken' THEN p.facts#>>'{links,loops}'
       WHEN 'link_self' THEN p.facts#>>'{links,self}'
       WHEN 'links_navigation_only' THEN p.facts#>>'{links,incoming}'
       WHEN 'depth_high' THEN p.facts->>'depth'
       WHEN 'sitemap_redirect' THEN p.facts->>'listedRedirects'
       WHEN 'sitemap_error' THEN p.facts#>>'{listing,errors}'
       WHEN 'sitemap_blocked' THEN p.facts#>>'{listing,blocked}'
       WHEN 'sitemap_unreadable' THEN p.facts#>>'{listing,files}'
       WHEN 'hreflang_duplicate' THEN p.facts#>>'{technical,duplicateAlternates}'
       WHEN 'hreflang_default' THEN p.facts#>>'{technical,alternates}'
       WHEN 'hreflang_canonical' THEN p.facts#>>'{relations,canonicalTargets}'
       WHEN 'dom_large' THEN p.facts#>>'{technical,elements}'
       ELSE '1' END)::integer
     FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u),0))
   ELSE '{}'::jsonb END
 FROM (SELECT data.page_observation_nine(w,a,u,rule,prior) AS v) x WHERE x.v IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

-- When a later run may call a finding fixed. Rules that judge only pages meant for
-- the index are not checked once the page has noindex or a canonical link to another
-- URL: the finding did not go away, the page left the scope of the rule. The rest
-- repeats audit_rule_template.sql and adds the rule set 10 rules.
CREATE OR REPLACE FUNCTION data.rule_settled(w uuid,a data.audit,p data.audit_page,prior jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE
   WHEN prior->>'rule' IN ('content_thin','content_short','content_script_only','link_body_missing',
     'links_orphan','links_weak','links_dead_end','sitemap_missing','links_navigation_only','depth_high')
     AND (coalesce((p.facts->>'noindex')::boolean,false) OR p.facts#>>'{technical,canonical}' IN ('internal','external'))
     THEN false
   WHEN prior->>'rule'='canonical_missing' THEN NOT coalesce((p.facts->>'noindex')::boolean,false)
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
   WHEN prior->>'rule' IN ('hreflang_target','hreflang_return','hreflang_canonical') THEN
     p.facts ? 'technical' AND p.facts#>'{relations,unverified}' IS NULL
   WHEN prior->>'rule'='redirect_chain' THEN
     EXISTS(SELECT FROM jsonb_array_elements(p.facts#>'{relations,redirects}') x
       WHERE x->>'path'=prior->>'requested' AND (x->>'hops')::integer<2)
     OR EXISTS(SELECT FROM data.audit_page q JOIN data.url_ref t ON t.workspace_id=q.workspace_id AND t.id=q.url_id
       WHERE q.workspace_id=w AND q.audit_id=a.id AND t.normalization=a.normalization AND t.path=prior->>'requested')
   WHEN prior->>'rule'='content_thin' THEN (p.facts#>>'{content,words}')::integer>=150
   -- Link counts are conclusive only for a complete link list of the page.
   WHEN prior->>'rule' IN ('link_broken','link_redirect','link_noindex','link_canonical','link_nofollow',
     'anchor_empty','anchor_generic','anchor_conflict','link_body_missing','link_redirect_broken','link_self')
     THEN p.facts#>'{links,body}' IS NOT NULL
   WHEN prior->>'rule' IN ('links_orphan','links_weak','links_navigation_only') THEN
     p.facts#>'{links,incoming}' IS NOT NULL
   -- Rule set 10. External statuses only from a run that checked them, a click depth
   -- only for a page reached by links, sitemap findings only from a run that read them.
   WHEN prior->>'rule' IN ('external_link_broken','external_link_redirect') THEN
     NOT p.facts ? 'external' OR p.facts#>'{external,checked}' IS NOT NULL
   WHEN prior->>'rule'='depth_high' THEN p.facts ? 'depth'
   WHEN prior->>'rule'='sitemap_missing' THEN p.facts ? 'inSitemap' OR p.facts ? 'unlisted'
   WHEN prior->>'rule' IN ('sitemap_redirect','sitemap_error','sitemap_blocked','sitemap_unreadable') THEN
     EXISTS(SELECT FROM data.audit_page q WHERE q.workspace_id=w AND q.audit_id=a.id AND q.facts ? 'sitemap')
   ELSE true END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;
