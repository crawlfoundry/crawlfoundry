-- Page URLs with a query (16 Dec 2026, rule set 8, ADR 0008). A crawl checks
-- /list?page=2 as its own page. The worker normalizes the query (pageQuery in
-- @crawlfoundry/contracts/fetch): tracking and session parameters removed, secrets
-- refused, at most 50 variants per path. The paths are stored in data.url_ref as
-- before. Every security bound stays.

-- Query variants beyond 50 per path that were not checked. NULL for older runs.
ALTER TABLE data.audit ADD COLUMN crawl_variants_skipped integer,
 ADD CONSTRAINT audit_crawl_variants CHECK (crawl_variants_skipped IS NULL
   OR (crawl_mode IS NOT NULL AND crawl_variants_skipped BETWEEN 0 AND 1000000));

-- data.store_crawl of crawl_leniency.sql stays the one check of the crawl log. The
-- new entry point takes the optional count and hands the rest over unchanged.
ALTER FUNCTION data.store_crawl(uuid,jsonb) RENAME TO store_crawl_log;
REVOKE ALL ON FUNCTION data.store_crawl_log(uuid,jsonb) FROM PUBLIC, cf_worker;
CREATE FUNCTION data.store_crawl(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF doc ? 'variantsSkipped' AND (jsonb_typeof(doc->'variantsSkipped') IS DISTINCT FROM 'number'
   OR doc->>'variantsSkipped' !~ '^[0-9]{1,7}$')
 THEN RAISE insufficient_privilege; END IF;
 PERFORM data.store_crawl_log(op,doc-'variantsSkipped');
 IF doc ? 'variantsSkipped' THEN
   SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
   UPDATE data.audit SET crawl_variants_skipped=(doc->>'variantsSkipped')::int
   WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 END IF;
END $$;
REVOKE ALL ON FUNCTION data.store_crawl(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_crawl(uuid,jsonb) TO cf_worker;

-- data.crawl_timeline of crawl_leniency.sql with the skipped variants in the crawl outcome.
ALTER FUNCTION data.crawl_timeline(uuid,uuid) RENAME TO crawl_timeline_log;
REVOKE ALL ON FUNCTION data.crawl_timeline_log(uuid,uuid) FROM PUBLIC, cf_app;
CREATE FUNCTION data.crawl_timeline(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; skipped integer;
BEGIN
 result:=data.crawl_timeline_log(w,a);
 IF result IS NULL OR jsonb_typeof(result->'crawl') IS DISTINCT FROM 'object' THEN RETURN result; END IF;
 SELECT r.crawl_variants_skipped INTO skipped FROM data.audit r WHERE r.workspace_id=w AND r.id=a;
 IF skipped IS NULL THEN RETURN result; END IF;
 RETURN jsonb_set(result,'{crawl,variantsSkipped}',to_jsonb(skipped));
END $$;
REVOKE ALL ON FUNCTION data.crawl_timeline(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.crawl_timeline(uuid,uuid) TO cf_app;

-- Rule set 8 changes no rule. Every finding compares with rule sets 6 and 7 as before.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7,8) AND later IN (2,3,4,5,6,7,8) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7,8) AND later IN (3,4,5,6,7,8) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7,8) AND later IN (4,5,6,7,8) AND k IN ('canonical_target','hreflang_target','hreflang_return',
   'title_duplicate','description_duplicate','heading_duplicate','content_duplicate','redirect_chain',
   'meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7,8) AND later IN (6,7,8) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7,8) AND later IN (5,6,7,8) AND k IN ('title_long','title_short','description_long',
   'description_short','title_heading_same','text_encoding','robots_nofollow','canonical_missing',
   'hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large','anchor_empty',
   'anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak','image_unsized',
   'mixed_content','form_insecure','link_script','structured_fields','structured_untyped')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,8,value->>'rule'),false)
$$;
