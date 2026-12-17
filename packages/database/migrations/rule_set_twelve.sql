-- Rule set 12 (17 Dec 2026). A confirmed public HTML crawl asks the plain http
-- address of each crawled host's homepage and of the pages other pages link over
-- http (host-rules.ts). New rules: the http address answers or leads elsewhere
-- (http_redirect_missing, warning), it reaches https only temporarily
-- (http_redirect_temporary, notice) and a page links pages of the site itself over
-- http (link_http_internal, warning). Mixed content keeps its rule set 5 rule.
CREATE OR REPLACE FUNCTION data.notice_rules() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['title_long','title_short','description_long','description_short','title_heading_same',
   'robots_nofollow','canonical_missing','hreflang_invalid','hreflang_self','link_nofollow','anchor_generic',
   'anchor_conflict','link_body_missing','links_weak','image_unsized','link_script','security_headers',
   'sitemap_missing','content_short','external_link_redirect','external_link_insecure','external_anchor_empty',
   'link_self','links_navigation_only','depth_high','hreflang_default','dom_large','http_redirect_temporary']
$$;

-- Rule set 12 keeps every rule of rule set 11 comparable except external_link_insecure:
-- links to the site itself over http now count as link_http_internal, so that rule
-- compares between runs of rule set 10 and 11 or between runs of rule set 12. The new
-- rules compare only between runs of rule set 12 (earlier=later).
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7,8,9,10,11,12) AND later IN (2,3,4,5,6,7,8,9,10,11,12) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7,8,9,10,11,12) AND later IN (3,4,5,6,7,8,9,10,11,12) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7,8,9,10,11,12) AND later IN (4,5,6,7,8,9,10,11,12) AND k IN ('canonical_target','hreflang_target',
   'hreflang_return','title_duplicate','description_duplicate','heading_duplicate','content_duplicate',
   'redirect_chain','meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7,8,9,10,11,12) AND later IN (6,7,8,9,10,11,12) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7,8,9,10,11,12) AND later IN (5,6,7,8,9,10,11,12) AND k IN ('title_long','title_short',
   'description_long','description_short','title_heading_same','text_encoding','robots_nofollow',
   'canonical_missing','hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large',
   'anchor_empty','anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak',
   'image_unsized','mixed_content','form_insecure','link_script','structured_fields','structured_untyped'))
   OR (earlier IN (9,10,11,12) AND later IN (9,10,11,12) AND k IN ('hsts_missing','security_headers','response_slow',
   'response_very_slow','viewport_missing','links_dead_end','content_short','content_script_only'))
   OR (earlier IN (10,11,12) AND later IN (10,11,12) AND k IN ('external_link_broken','external_link_redirect',
   'external_anchor_empty','link_environment','link_redirect_broken','link_self',
   'links_navigation_only','depth_high','sitemap_redirect','sitemap_error','sitemap_blocked','sitemap_unreadable',
   'hreflang_duplicate','hreflang_default','hreflang_canonical','dom_large','sitemap_missing'))
   OR (earlier IN (10,11) AND later IN (10,11) AND k='external_link_insecure')
   OR (earlier IN (11,12) AND later IN (11,12) AND k IN ('rendered_content_delta','rendered_metadata_delta',
   'rendered_links_delta','render_script_error','render_resource_blocked')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,12,value->>'rule'),false)
$$;

-- The measured value of a rule set 12 rule: 1 for an http address without a
-- permanent redirect to https, the distinct http links to the site itself.
ALTER FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) RENAME TO page_observation_eleven;
REVOKE ALL ON FUNCTION data.page_observation_eleven(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
CREATE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.v||CASE WHEN rule IN ('http_redirect_missing','http_redirect_temporary','link_http_internal')
   THEN jsonb_build_object('count',coalesce((SELECT greatest(0,CASE rule
       WHEN 'link_http_internal' THEN coalesce((p.facts#>>'{links,http}')::integer,0)
       ELSE 1 END)
     FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u),0))
   ELSE '{}'::jsonb END
 FROM (SELECT data.page_observation_eleven(w,a,u,rule,prior) AS v) x WHERE x.v IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

-- When a later run may call a finding fixed. Only a run that asked the http address
-- of the page can show that an http finding went away. The links of a page are
-- conclusive only for a complete link list. The rest repeats rule_set_eleven.sql.
ALTER FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) RENAME TO rule_settled_eleven;
REVOKE ALL ON FUNCTION data.rule_settled_eleven(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;
CREATE FUNCTION data.rule_settled(w uuid,a data.audit,p data.audit_page,prior jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN prior->>'rule' IN ('http_redirect_missing','http_redirect_temporary') THEN
     coalesce(p.facts#>>'{http,state}' IN ('redirect','temporary','served','elsewhere'),false)
   WHEN prior->>'rule'='link_http_internal' THEN p.facts#>'{links,body}' IS NOT NULL
   ELSE data.rule_settled_eleven(w,a,p,prior) END
$$;
REVOKE ALL ON FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;
