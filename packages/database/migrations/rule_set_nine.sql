-- Rule set 9 (16 Dec 2026). New rules from the stored observation of a page: missing
-- HSTS and other security headers, slow first byte, missing viewport, an indexable
-- page missing from complete sitemaps, a page without links to other pages, little
-- text and text only after JavaScript. Earlier runs could not check them, so a
-- comparison with an older run leaves them out instead of reporting them as new.

-- Rule levels of @crawlfoundry/contracts/evidence (ruleSeverity, ruleLevel). One
-- source for every statement below. tests/fast/audit-rules.test.ts keeps them equal.
CREATE FUNCTION data.error_rules() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['title_missing','canonical_multiple','http_error','canonical_target','link_broken',
   'form_insecure','response_very_slow']
$$;
CREATE FUNCTION data.notice_rules() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['title_long','title_short','description_long','description_short','title_heading_same',
   'robots_nofollow','canonical_missing','hreflang_invalid','hreflang_self','link_nofollow','anchor_generic',
   'anchor_conflict','link_body_missing','links_weak','image_unsized','link_script','security_headers',
   'sitemap_missing','content_short']
$$;
REVOKE ALL ON FUNCTION data.error_rules(),data.notice_rules() FROM PUBLIC;

-- Rule set 9 changes no earlier rule. Every finding of rule sets 6 to 8 stays
-- comparable. The new rules compare only between runs of rule set 9 (earlier=later).
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7,8,9) AND later IN (2,3,4,5,6,7,8,9) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7,8,9) AND later IN (3,4,5,6,7,8,9) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7,8,9) AND later IN (4,5,6,7,8,9) AND k IN ('canonical_target','hreflang_target',
   'hreflang_return','title_duplicate','description_duplicate','heading_duplicate','content_duplicate',
   'redirect_chain','meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7,8,9) AND later IN (6,7,8,9) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7,8,9) AND later IN (5,6,7,8,9) AND k IN ('title_long','title_short','description_long',
   'description_short','title_heading_same','text_encoding','robots_nofollow','canonical_missing',
   'hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large','anchor_empty',
   'anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak','image_unsized',
   'mixed_content','form_insecure','link_script','structured_fields','structured_untyped')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,9,value->>'rule'),false)
$$;

-- The proof of a finding with the severity of data.error_rules() and the measured
-- value of a rule set 9 rule as its count. Everything else comes from the existing
-- definition of audit_rule_depth.sql.
ALTER FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) RENAME TO page_observation_base;
REVOKE ALL ON FUNCTION data.page_observation_base(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
CREATE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.v||jsonb_build_object('severity',CASE WHEN rule=ANY(data.error_rules()) THEN 'error' ELSE 'warning' END)
   ||CASE WHEN rule IN ('hsts_missing','security_headers','response_slow','response_very_slow','viewport_missing',
     'sitemap_missing','links_dead_end','content_short','content_script_only') THEN jsonb_build_object('count',
     coalesce((SELECT CASE
       WHEN rule='security_headers' THEN
         (h&2=0)::int+(h&8=0 AND coalesce(p.facts#>>'{technical,response,csp}','')
           !~* '(^|;)\s*frame-ancestors\s')::int+(h&4=0)::int+(h&16=0)::int
       WHEN rule IN ('response_slow','response_very_slow') THEN (p.facts#>>'{technical,response,ttfb}')::integer
       WHEN rule IN ('content_short','content_script_only') THEN (p.facts#>>'{content,words}')::integer
       ELSE 1 END
     FROM data.audit_page p
     CROSS JOIN LATERAL (SELECT coalesce((p.facts#>>'{technical,headers}')::integer,0) AS h) m
     WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u),0))
   ELSE '{}'::jsonb END
 FROM (SELECT data.page_observation_base(w,a,u,rule,prior) AS v) x WHERE x.v IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.page_observation(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

-- Page counts per level with the shared lists. The other figures stay as computed
-- by audit_keep_complete.sql.
ALTER FUNCTION data.run_stats(uuid,uuid) RENAME TO run_stats_base;
REVOKE ALL ON FUNCTION data.run_stats_base(uuid,uuid) FROM PUBLIC;
CREATE FUNCTION data.run_stats(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 result jsonb := data.run_stats_base(w,a);
 e text[] := data.error_rules();
 n text[] := data.notice_rules();
BEGIN
 IF result IS NULL THEN RETURN NULL; END IF;
 SELECT result||jsonb_build_object(
   'errors',count(*) FILTER(WHERE p.issues && e),
   'levels',jsonb_build_object(
     'error',count(*) FILTER(WHERE p.issues && e),
     'warning',count(*) FILTER(WHERE cardinality(p.issues)>0 AND NOT p.issues && e AND NOT p.issues <@ n),
     'notice',count(*) FILTER(WHERE cardinality(p.issues)>0 AND p.issues <@ n)))
 INTO result FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.run_stats(uuid,uuid) FROM PUBLIC;

-- A comparison lists only rules both runs checked the same way (data.rule_matches),
-- so a rule the earlier run could not check never appears as new.
ALTER FUNCTION data.insight_rule_changes(uuid,uuid,uuid) RENAME TO rule_changes_base;
ALTER FUNCTION data.insight_rule_pages(uuid,uuid,uuid,text,text,int) RENAME TO rule_pages_base;
REVOKE ALL ON FUNCTION data.rule_changes_base(uuid,uuid,uuid),
 data.rule_pages_base(uuid,uuid,uuid,text,text,int) FROM PUBLIC,cf_app;
CREATE FUNCTION data.rule_versions_match(w uuid,earlier uuid,later uuid,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT data.rule_matches(x.rule_version,y.rule_version,k) FROM data.audit x, data.audit y
   WHERE x.workspace_id=w AND x.id=earlier AND y.workspace_id=w AND y.id=later),false)
$$;
REVOKE ALL ON FUNCTION data.rule_versions_match(uuid,uuid,uuid,text) FROM PUBLIC;
CREATE FUNCTION data.insight_rule_changes(w uuid,earlier uuid,later uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN x.v IS NULL THEN NULL ELSE coalesce((SELECT jsonb_object_agg(c.key,c.value)
   FROM jsonb_each(x.v) c WHERE data.rule_versions_match(w,earlier,later,c.key)),'{}'::jsonb) END
 FROM (SELECT data.rule_changes_base(w,earlier,later) AS v) x
$$;
CREATE FUNCTION data.insight_rule_pages(w uuid,earlier uuid,later uuid,rule_key text,state text,page_number int)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN x.v IS NULL OR data.rule_versions_match(w,earlier,later,rule_key) THEN x.v
   ELSE jsonb_build_object('total',0,'rows','[]'::jsonb) END
 FROM (SELECT data.rule_pages_base(w,earlier,later,rule_key,state,page_number) AS v) x
$$;
REVOKE ALL ON FUNCTION data.insight_rule_changes(uuid,uuid,uuid),
 data.insight_rule_pages(uuid,uuid,uuid,text,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_rule_changes(uuid,uuid,uuid),
 data.insight_rule_pages(uuid,uuid,uuid,text,text,int) TO cf_app;

-- Live rows of abandoned crawls end with their journal (audit_scale.sql). The
-- status trigger of audit_live_template.sql covers finished operations only.
CREATE OR REPLACE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.sweep_retention();
 DELETE FROM jobs.audit_progress p WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=p.effect_id
   WHERE j.id=p.operation_id AND j.workspace_id=p.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000-jobs.run_budget(j.input));
 DELETE FROM jobs.audit_crawl c WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=c.effect_id
   WHERE j.id=c.operation_id AND j.workspace_id=c.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000-jobs.run_budget(j.input));
 DELETE FROM jobs.crawl_pulse c WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=c.effect_id
   WHERE j.id=c.operation_id AND j.workspace_id=c.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000-jobs.run_budget(j.input));
END $$;

-- Readers without a caller: the page list and topology of audit_insights.sql and
-- the twelve argument inventory of audit_data_gaps.sql. The service passes the
-- markup type and reads reach through data.insight_reach.
DROP FUNCTION data.insight_pages(uuid,uuid,uuid,text,text,boolean,int,text,text);
DROP FUNCTION data.insight_topology(uuid,uuid);
DROP FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean);
