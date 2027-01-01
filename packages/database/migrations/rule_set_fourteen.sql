-- Existing series keep their approved input until edited.
ALTER TABLE jobs.automation_schedule ADD COLUMN file_checks boolean NOT NULL DEFAULT false;
ALTER TABLE jobs.automation_schedule ALTER COLUMN file_checks SET DEFAULT true;

-- Files use the existing public approval, scope, time window and page budget.
-- NEW.price is the base fee. Paid site crawls use compute_maximum separately.
CREATE OR REPLACE FUNCTION jobs.automation_crawl_input(s jobs.automation_schedule) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('mode','http','pageLimit',p)
   || CASE WHEN p>1 THEN '{"sitemap":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN NOT s.file_checks OR s.scope->'assets'='false'::jsonb THEN '{}'::jsonb ELSE '{"assets":true}'::jsonb END
 FROM (SELECT CASE WHEN s.scope->>'maxPages' ~ '^[0-9]{1,4}$'
   THEN least(5000,greatest(1,(s.scope->>'maxPages')::integer)) ELSE 5000 END AS p) x
$$;

CREATE OR REPLACE FUNCTION jobs.slot_input(p app.public_https_schedule) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('mode','http','pageLimit',p.page_limit)
   || CASE WHEN p.assets THEN '{"assets":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN p.sitemap THEN '{"sitemap":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN p.scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('scope',p.scope) END
$$;

CREATE FUNCTION data.asset_rule(k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT k IN ('asset_broken','asset_large','asset_empty','asset_type','asset_cache','asset_slow')
$$;
REVOKE ALL ON FUNCTION data.asset_rule(text) FROM PUBLIC;

-- NULL means the file did not supply the evidence for this rule.
CREATE FUNCTION data.asset_issue(rule text,item jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN rule='asset_broken' AND (item->>'httpStatus')::int NOT IN (401,403,429,503)
     THEN (item->>'httpStatus')::int BETWEEN 400 AND 599
   WHEN item->>'httpStatus'='200' THEN CASE rule
     WHEN 'asset_large' THEN (item->>'bytes')::bigint>1000000
     WHEN 'asset_empty' THEN (item->>'bytes')::bigint=0
     WHEN 'asset_type' THEN item#>>'{delivery,type}'<>item->>'kind'
     WHEN 'asset_cache' THEN item#>'{delivery,cache}'='false'::jsonb
     WHEN 'asset_slow' THEN (item#>>'{delivery,ttfb}')::int>800 END
   END
$$;
REVOKE ALL ON FUNCTION data.asset_issue(text,jsonb) FROM PUBLIC;

-- Keep observation_count inlineable. Count a file only once per page.
CREATE FUNCTION data.asset_count(rule text,facts jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(DISTINCT item->>'path')::int
 FROM jsonb_array_elements(facts#>'{relations,assets}') item
 WHERE data.asset_issue(rule,item)
$$;
REVOKE ALL ON FUNCTION data.asset_count(text,jsonb) FROM PUBLIC;

-- A finding belongs to the paths that failed, not to all files on the page.
-- Reverse the two runs for a new finding. Missing pages never prove a fix.
CREATE FUNCTION data.asset_clear(w uuid,affected uuid,other uuid,u uuid,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((
   SELECT q.status=200 AND q.facts IS NOT NULL AND NOT EXISTS (
     SELECT FROM jsonb_array_elements(p.facts#>'{relations,assets}') bad
     LEFT JOIN jsonb_array_elements(q.facts#>'{relations,assets}') item ON item->>'path'=bad->>'path'
        AND (k<>'asset_type' OR item->>'kind'=bad->>'kind')
     WHERE data.asset_issue(k,bad) AND (CASE
       -- A full sample cannot prove a missing path was removed.
       WHEN item IS NULL THEN (SELECT count(*) FROM jsonb_array_elements(q.facts#>'{relations,assets}') f
         WHERE f->>'kind'=bad->>'kind')<50
       ELSE NOT data.asset_issue(k,item) END) IS NOT TRUE)
   FROM data.audit_page p JOIN data.audit_page q ON q.workspace_id=w AND q.audit_id=other AND q.url_id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=affected AND p.url_id=u AND k=ANY(p.issues)
 ),false)
$$;
REVOKE ALL ON FUNCTION data.asset_clear(uuid,uuid,uuid,uuid,text) FROM PUBLIC;

-- Count each local path once, even when it occurs on hundreds of pages.
CREATE FUNCTION data.asset_coverage(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH files AS (
   SELECT DISTINCT item->>'path' AS path, CASE
     WHEN item->>'httpStatus' IN ('401','403') THEN 'restricted'
     WHEN item->>'httpStatus' IN ('429','503') THEN 'throttled'
     WHEN item->>'httpStatus' IS NOT NULL THEN 'checked'
     ELSE coalesce(item->>'unchecked','unreachable') END AS result
   FROM data.audit_page p CROSS JOIN LATERAL jsonb_array_elements(p.facts#>'{relations,assets}') item
   WHERE p.workspace_id=w AND p.audit_id=a AND item ? 'httpStatus'
 )
 SELECT jsonb_build_object(
   'checked',count(*) FILTER(WHERE result='checked'),'unchecked',count(*) FILTER(WHERE result<>'checked'),
   'limit',count(*) FILTER(WHERE result='limit'),'robots',count(*) FILTER(WHERE result='robots'),
   'restricted',count(*) FILTER(WHERE result='restricted'),'throttled',count(*) FILTER(WHERE result='throttled'),
   'unreachable',count(*) FILTER(WHERE result='unreachable'))
 FROM files
$$;
REVOKE ALL ON FUNCTION data.asset_coverage(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.run_stats(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.run_stats_base(w,a) || CASE WHEN EXISTS(
   SELECT FROM data.audit r JOIN jobs.operation j ON j.workspace_id=w AND j.id=r.operation_id
   WHERE r.workspace_id=w AND r.id=a AND r.rule_version>=14 AND j.input->'assets'='true'::jsonb)
   THEN jsonb_build_object('assets',data.asset_coverage(w,a)) ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION data.rule_versions_match(w uuid,earlier uuid,later uuid,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT data.rule_matches(x.rule_version,y.rule_version,k)
   AND (NOT data.asset_rule(k) OR
     ((x.stats#>>'{assets,checked}')::int>0 AND (y.stats#>>'{assets,checked}')::int>0))
   FROM data.audit x, data.audit y
   WHERE x.workspace_id=w AND x.id=earlier AND y.workspace_id=w AND y.id=later),false)
$$;

-- Keep only resolved differences when scoring the pages common to both runs.
CREATE OR REPLACE FUNCTION data.common_pages(w uuid,before uuid,after uuid)
RETURNS TABLE(before_issues text[],after_issues text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,before) IS NOT TRUE OR data.insight_visible(w,after) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT
   ARRAY(SELECT k FROM unnest(e.issues) k WHERE NOT data.asset_rule(k)
     OR (data.rule_versions_match(w,before,after,k) AND (k=ANY(l.issues)
       OR data.asset_clear(w,before,after,e.url_id,k)))),
   ARRAY(SELECT k FROM unnest(l.issues) k WHERE NOT data.asset_rule(k)
     OR (data.rule_versions_match(w,before,after,k) AND (k=ANY(e.issues)
       OR data.asset_clear(w,after,before,e.url_id,k))))
 FROM data.audit_page e JOIN data.audit_page l ON l.workspace_id=w AND l.audit_id=after AND l.url_id=e.url_id
 WHERE e.workspace_id=w AND e.audit_id=before;
END $$;

-- Keep both exact schedule comparisons and the independent price and lease checks.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.schedule_public_https(uuid,jsonb)',$a$zone,scope,sitemap)$a$,
    $b$zone,scope,sitemap,assets)$b$),
   ('app.schedule_public_https(uuid,jsonb)',$a$selection,discover) ON CONFLICT$a$,
    $b$selection,discover,true) ON CONFLICT$b$),
   ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)',
    $a$scope = coalesce(payload->'scope', s.scope),$a$,
    $b$scope = coalesce(payload->'scope', s.scope), file_checks = true,$b$),
   ('jobs.automation_alert_facts(uuid)',$a$x.input)=(a.domain,a.source,a.page_limit,o.input)$a$,
    $b$x.input-'assets')=(a.domain,a.source,a.page_limit,o.input-'assets')$b$),
   ('jobs.check_interactive_render()',$a$NEW.input-ARRAY['mode','pageLimit','sitemap']$a$,
    $b$NEW.input-ARRAY['mode','pageLimit','sitemap','assets']$b$),
   ('jobs.check_interactive_render()',$a$IF NEW.input ?| ARRAY['render','packageId','assets','crawl','urls','rendering']$a$,
    $b$IF NEW.input ?| ARRAY['render','packageId','crawl','urls','rendering']$b$),
   ('data.relation_proofs(jsonb)',$a$|| CASE WHEN x->'httpStatus'='null'::jsonb$a$,
    $b$|| CASE WHEN x->'httpStatus'='200'::jsonb AND jsonb_typeof(x->'bytes')='number'
          AND x->>'bytes' ~ '^[0-9]{1,16}$' AND x->'bytes'<='9007199254740991'::jsonb
          THEN jsonb_build_object('bytes',x->'bytes') ELSE '{}'::jsonb END
       || CASE WHEN x->'httpStatus'='200'::jsonb AND jsonb_typeof(x#>'{delivery,cache}')='boolean'
          THEN jsonb_build_object('delivery',jsonb_strip_nulls(jsonb_build_object(
            'cache',x#>'{delivery,cache}',
            'type',CASE WHEN x#>>'{delivery,type}' IN ('image','script','style','html','text','json','pdf')
              THEN x#>'{delivery,type}' END,
            'ttfb',CASE WHEN jsonb_typeof(x#>'{delivery,ttfb}')='number'
              AND x#>>'{delivery,ttfb}' ~ '^[0-9]{1,8}$' AND x#>'{delivery,ttfb}'<='86400000'::jsonb
              THEN x#>'{delivery,ttfb}' END))) ELSE '{}'::jsonb END
       || CASE WHEN x->'httpStatus'='null'::jsonb$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$WHEN rule='device_links_missing' THEN$a$,
    $b$WHEN data.asset_rule(rule) THEN data.asset_count(rule,facts)
     WHEN rule='device_links_missing' THEN$b$),
   ('data.rule_settled(uuid,data.audit,data.audit_page,jsonb)',$a$WHEN prior->>'rule' IN ('device_content_delta'$a$,
    $b$WHEN data.asset_rule(prior->>'rule') THEN
     data.asset_clear(w,(prior->>'assetRun')::uuid,a.id,p.url_id,prior->>'rule')
   WHEN prior->>'rule' IN ('device_content_delta'$b$),
   ('data.read_slice(uuid,uuid,uuid,text,integer,integer)',$a$data.assess(w,earlier,last_run)$a$,
    $b$data.assess(w,earlier||jsonb_build_object('assetRun',previous_id),last_run)$b$),
   ('data.read_slice(uuid,uuid,uuid,text,integer,integer)',$a$data.assess(w,later,first_run)$a$,
    $b$data.assess(w,later||jsonb_build_object('assetRun',current_id),first_run)$b$),
   ('data.follow_up(uuid,uuid,data.audit)',$a$data.assess(w,original.snapshot,a)$a$,
    $b$data.assess(w,original.snapshot||jsonb_build_object('assetRun',original.audit_id),a)$b$),
   ('data.assess(uuid,jsonb,data.audit)',$a$IF NOT data.rule_matches($a$,
    $b$IF (data.asset_rule(k) AND
        NOT data.rule_versions_match(w,(prior->>'assetRun')::uuid,a.id,k))
      OR NOT data.rule_matches($b$),
   ('data.rule_changes_base(uuid,uuid,uuid)',$a$x.url_id IS NOT NULL AS checked$a$,
    $b$x.url_id IS NOT NULL AND (NOT data.asset_rule(b.rule)
       OR data.asset_clear(w,earlier,later,b.url_id,b.rule)) AS checked,
     (NOT data.asset_rule(c.rule)
       OR data.asset_clear(w,later,earlier,c.url_id,c.rule)) AS known$b$),
   ('data.rule_changes_base(uuid,uuid,uuid)',$a$j.now AND NOT j.was$a$,
    $b$j.now AND NOT j.was AND j.known$b$),
   ('data.insight_rule_pages(uuid,uuid,uuid,text,text,integer)',$a$WHERE state='new' AND NOT EXISTS$a$,
    $b$WHERE state='new' AND (NOT data.asset_rule(rule_key)
       OR data.asset_clear(w,later,earlier,c.url_id,rule_key)) AND NOT EXISTS$b$),
   ('data.insight_rule_pages(uuid,uuid,uuid,text,text,integer)',$a$WHERE state='fixed' AND NOT EXISTS$a$,
    $b$WHERE state='fixed' AND (NOT data.asset_rule(rule_key)
       OR data.asset_clear(w,earlier,later,b.url_id,rule_key)) AND NOT EXISTS$b$),
   ('data.changed_pages(uuid,uuid,uuid)',$a$i<>ALL(coalesce(e.issues,'{}'))$a$,
    $b$i<>ALL(coalesce(e.issues,'{}')) AND (NOT data.asset_rule(i)
       OR data.asset_clear(w,later,earlier,l.url_id,i))$b$),
   ('data.changed_pages(uuid,uuid,uuid)',$a$i<>ALL(l.issues)$a$,
    $b$i<>ALL(l.issues) AND (NOT data.asset_rule(i)
       OR data.asset_clear(w,earlier,later,l.url_id,i))$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION data.error_rules() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['title_missing','canonical_multiple','http_error','canonical_target','link_broken',
   'form_insecure','response_very_slow','asset_broken']
$$;

-- Rule set 14 keeps all earlier comparisons. File rules start here.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4,5,6,7,8,9,10,11,12,13,14) AND later IN (2,3,4,5,6,7,8,9,10,11,12,13,14) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4,5,6,7,8,9,10,11,12,13,14) AND later IN (3,4,5,6,7,8,9,10,11,12,13,14) AND k IN ('noindex','jsonld_malformed'))
   OR (earlier IN (4,5,6,7,8,9,10,11,12,13,14) AND later IN (4,5,6,7,8,9,10,11,12,13,14) AND k IN ('canonical_target','hreflang_target',
   'hreflang_return','title_duplicate','description_duplicate','heading_duplicate','content_duplicate',
   'redirect_chain','meta_refresh'))
   OR (earlier IN (4,5) AND later IN (4,5) AND k='content_thin')
   OR (earlier IN (6,7,8,9,10,11,12,13,14) AND later IN (6,7,8,9,10,11,12,13,14) AND k IN ('content_thin','link_broken','link_redirect',
   'link_noindex','link_canonical','link_nofollow'))
   OR (earlier IN (5,6,7,8,9,10,11,12,13,14) AND later IN (5,6,7,8,9,10,11,12,13,14) AND k IN ('title_long','title_short',
   'description_long','description_short','title_heading_same','text_encoding','robots_nofollow',
   'canonical_missing','hreflang_invalid','hreflang_self','sitemap_noindex','sitemap_canonical','html_large',
   'anchor_empty','anchor_generic','anchor_conflict','link_body_missing','links_orphan','links_weak',
   'image_unsized','mixed_content','form_insecure','link_script','structured_fields','structured_untyped'))
   OR (earlier IN (9,10,11,12,13,14) AND later IN (9,10,11,12,13,14) AND k IN ('hsts_missing','security_headers','response_slow',
   'response_very_slow','viewport_missing','links_dead_end','content_short','content_script_only'))
   OR (earlier IN (10,11,12,13,14) AND later IN (10,11,12,13,14) AND k IN ('external_link_broken','external_link_redirect',
   'external_anchor_empty','link_environment','link_redirect_broken','link_self',
   'links_navigation_only','depth_high','sitemap_redirect','sitemap_error','sitemap_blocked','sitemap_unreadable',
   'hreflang_duplicate','hreflang_default','hreflang_canonical','dom_large','sitemap_missing'))
   OR (earlier IN (10,11) AND later IN (10,11) AND k='external_link_insecure')
   OR (earlier IN (11,12,13,14) AND later IN (11,12,13,14) AND k IN ('rendered_content_delta','rendered_metadata_delta',
   'rendered_links_delta','render_script_error','render_resource_blocked'))
   OR (earlier IN (13,14) AND later IN (13,14) AND k IN ('device_content_delta','device_metadata_delta',
   'device_structured_missing','device_links_missing','mobile_alternate_invalid','viewport_fixed'))
   OR (earlier IN (12,13,14) AND later IN (12,13,14) AND k IN ('http_redirect_missing','http_redirect_temporary',
   'link_http_internal','external_link_insecure')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,14,value->>'rule'),false)
$$;
