-- Version 14 already limits cross-version comparisons to versions 2 through 14.
-- Equal versions compare, including 15. Start new baselines at this boundary.
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,15,value->>'rule'),false)
$$;

-- An empty answer (204) is a measured page without content and without an error.
ALTER TABLE data.audit_page DROP CONSTRAINT page_status,
 ADD CONSTRAINT page_status CHECK (status=200 OR status=204 OR status BETWEEN 400 AND 599);

-- The page says itself that it could not answer this check completely. Such a page
-- proves neither a pass nor a fix. Keep in sync with checkGap in audit-page.ts.
CREATE FUNCTION data.rule_incomplete(k text,f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE
   WHEN starts_with(k,'render') THEN
     coalesce(f->'render' ?| ARRAY['incomplete','blocked','unserved','errors','hydration'],false)
     OR (k='rendered_links_delta' AND f#>'{render,linksLimited}' IS NOT NULL)
   WHEN k='device_content_delta' THEN f#>'{device,contentLimited}' IS NOT NULL
   WHEN k='device_links_missing' THEN f#>'{device,linksLimited}' IS NOT NULL
   WHEN k='device_structured_missing' THEN f#>'{device,structuredLimited}' IS NOT NULL
     OR (f#>>'{structured,skipped}')::int>0 OR (f#>>'{structured,malformed}')::int>0
   WHEN k IN ('content_thin','content_short') THEN f#>'{content,uncertainWords}' IS NOT NULL
     OR f#>>'{technical,canonical}'='unresolved'
   WHEN k='viewport_fixed' THEN f#>'{technical,viewportWidth}' IS NOT NULL
   WHEN k='meta_refresh' THEN f#>'{technical,invalidRefresh}' IS NOT NULL
   WHEN starts_with(k,'hreflang_') THEN f#>'{technical,incompleteAlternates}' IS NOT NULL
   WHEN k IN ('content_script_only','link_body_missing','canonical_missing','canonical_target','sitemap_noindex',
     'sitemap_canonical') THEN
     f#>>'{technical,canonical}'='unresolved'
   WHEN k='sitemap_error' THEN coalesce(f->'listing' ?| ARRAY['transport','unknownPolicy'],false)
   WHEN k='sitemap_blocked' THEN f#>'{listing,unknownPolicy}' IS NOT NULL
   WHEN k='jsonld_malformed' THEN (f#>>'{structured,skipped}')::int>0
   WHEN k='structured_untyped' THEN (f#>>'{structured,skipped}')::int>0 OR (f#>>'{structured,malformed}')::int>0
   WHEN k='structured_fields' THEN (f#>>'{structured,skipped}')::int>0 OR (f#>>'{structured,malformed}')::int>0
     OR (f#>>'{structured,profiles,limited}')::int>0
   WHEN k='soft_404' THEN f->'errorText'='true'::jsonb OR coalesce((f#>>'{content,words}')::int,0)=0
   WHEN k='dom_large' THEN f ? 'renderFailure'
     OR coalesce(f->'render' ?| ARRAY['failure','deadline','redirect','errors','blocked','unserved'],false)
   WHEN data.asset_rule(k) THEN f#>'{technical,assetsIncomplete}' IS NOT NULL
   ELSE false END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_incomplete(text,jsonb) FROM PUBLIC;

-- A finding already proves a measurement. For the other side require positive
-- evidence from that page. File paths are compared separately by asset_clear.
CREATE FUNCTION data.rule_measured(k text,f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_typeof(f)='object' AND NOT data.rule_left_scope(k,f) AND NOT data.rule_incomplete(k,f) AND CASE
   WHEN k IN ('rendered_content_delta','rendered_metadata_delta','rendered_links_delta',
              'render_script_error','render_resource_blocked') THEN
     jsonb_typeof(f->'render')='object' AND NOT (f->'render' ?| ARRAY['failure','deadline'])
     AND NOT (f ? 'renderFailure') AND NOT (f->'render' ? 'redirect')
     AND (k<>'render_script_error' OR f#>'{render,ms}' IS NOT NULL)
     AND (k<>'rendered_content_delta' OR (f ? 'content' AND f->>'noindex'='false'))
     AND (k<>'rendered_metadata_delta' OR f ? 'technical')
     AND (k<>'rendered_links_delta' OR f#>'{links,body}' IS NOT NULL)
   WHEN k IN ('device_content_delta','device_metadata_delta','device_structured_missing',
              'device_links_missing','mobile_alternate_invalid') THEN
     jsonb_typeof(f->'device')='object' AND NOT (f->'device' ?| ARRAY['failure','status'])
     AND (f#>>'{device,why}'='separate')=(k='mobile_alternate_invalid')
     AND (k<>'mobile_alternate_invalid' OR f ? 'technical')
     AND (k<>'device_content_delta' OR (f ? 'content' AND f->>'noindex'='false'))
     AND (k<>'device_links_missing' OR f#>'{links,body}' IS NOT NULL)
     AND (k<>'device_structured_missing' OR f#>>'{structured,skipped}'='0')
   WHEN k IN ('hsts_missing','security_headers') THEN f#>'{technical,headers}' IS NOT NULL
   WHEN k='response_slow' THEN (f#>>'{technical,response,ttfb}')::int<=800
   WHEN k='response_very_slow' THEN (f#>>'{technical,response,ttfb}')::int<=1800
   WHEN k='http_redirect_missing' THEN f#>>'{http,state}' IN ('redirect','temporary')
   WHEN k='http_redirect_temporary' THEN f#>>'{http,state}'='redirect'
   WHEN k IN ('external_link_broken','external_link_redirect') THEN
     (f#>>'{external,links}')::int>0 AND f#>'{external,checked}'=f#>'{external,links}'
   WHEN k IN ('external_link_insecure','external_anchor_empty','link_environment') THEN
     (f#>>'{external,links}')::int>0 AND f#>'{links,body}' IS NOT NULL
   WHEN k IN ('link_redirect','link_broken','link_noindex','link_canonical','link_redirect_broken')
     THEN f#>>'{links,targetsChecked}'='true'
   WHEN k IN ('link_http_internal','link_self','link_nofollow','anchor_empty','anchor_generic','anchor_conflict')
     THEN f#>'{links,body}' IS NOT NULL AND (f#>>'{links,other}'='true'
       OR (f#>>'{links,body}')::int>0 OR f#>'{links,self}' IS NOT NULL)
   WHEN k='link_body_missing' THEN (f#>>'{content,words}')::int>=100 AND (f#>>'{links,body}')::int>0
   WHEN k='links_dead_end' THEN f#>>'{links,other}'='true'
   WHEN k IN ('links_orphan','links_weak','links_navigation_only') THEN (f#>>'{links,incoming}')::int>0
   WHEN k='depth_high' THEN f ? 'depth'
   WHEN k='redirect_chain' THEN f#>'{relations,redirects}' IS NOT NULL
   WHEN k='sitemap_missing' OR k='sitemap_redirect' THEN f ? 'inSitemap'
   WHEN k IN ('sitemap_noindex','sitemap_canonical') THEN f ? 'fromSitemap'
   WHEN k IN ('sitemap_error','sitemap_blocked','sitemap_unreadable') THEN f->>'sitemap' IN ('added','unchanged')
   WHEN k='canonical_target' THEN f#>>'{technical,canonical}'='self' OR f#>>'{relations,canonical}'='ok'
   WHEN k='canonical_missing' THEN f#>>'{technical,canonical}' IN ('self','internal','external','multiple')
   WHEN k='canonical_multiple' THEN f->>'canonicals'='1'
   WHEN k IN ('hreflang_target','hreflang_return','hreflang_canonical') THEN
     (f#>>'{relations,hreflang,checked}')::int>0 AND f#>'{relations,unverified}' IS NULL
   WHEN k='hreflang_default' THEN (f#>>'{technical,alternates}')::int>1
   WHEN k IN ('hreflang_self','hreflang_invalid','hreflang_duplicate') THEN
     (f#>>'{technical,alternates}')::int>0 OR f#>>'{technical,defaultAlternate}'='true'
   WHEN k IN ('jsonld_malformed','structured_untyped') THEN
     (f#>>'{structured,blocks}')::int>0 AND f#>>'{structured,skipped}'='0' AND f#>>'{structured,malformed}'='0'
   WHEN k='structured_fields' THEN (f#>>'{structured,profiles,checked}')::int>0
     AND f#>>'{structured,profiles,limited}'='0'
   WHEN k IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate') THEN
     f->>'noindex'='false' AND f#>>'{technical,canonical}' IN ('none','self') AND CASE k
       WHEN 'title_duplicate' THEN f->>'titles'='1'
       WHEN 'description_duplicate' THEN f->>'descriptions'='1'
       WHEN 'heading_duplicate' THEN f->>'headings'='1'
       ELSE (f#>>'{content,words}')::int>=100 END
   WHEN k='content_thin' THEN f#>>'{content,main}'='true' AND (f#>>'{content,words}')::int>=150
   WHEN k='content_short' THEN (f#>>'{content,words}')::int>=300
   WHEN k='content_script_only' THEN (f#>>'{content,words}')::int>0
   WHEN k='title_multiple' THEN f->>'titles'='1'
   WHEN k='description_multiple' THEN f->>'descriptions'='1'
   WHEN k='heading_multiple' THEN f->>'headings'='1'
   WHEN k IN ('title_long','title_short') THEN f ? 'technical' AND f->>'titles'='1'
   WHEN k IN ('description_long','description_short') THEN f ? 'technical' AND f->>'descriptions'='1'
   WHEN k='title_heading_same' THEN f ? 'technical' AND f->>'titles'='1' AND f->>'headings'='1'
   WHEN k='viewport_fixed' THEN f#>>'{technical,viewport}'='true'
   WHEN k IN ('alt_missing','image_unsized') THEN (f#>>'{technical,images}')::int>0
   WHEN k='html_large' THEN f#>'{technical,bytes}' IS NOT NULL
   WHEN k IN ('http_error','title_missing','description_missing','heading_missing','language_missing','noindex')
     THEN true
   WHEN k='soft_404' THEN f ? 'content'
   WHEN k IN ('robots_nofollow','meta_refresh','text_encoding','viewport_missing','dom_large',
              'mixed_content','form_insecure','link_script') THEN f ? 'technical'
   ELSE false END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_measured(text,jsonb) FROM PUBLIC;

-- Elements counted only after scripts prove nothing about a page that was not rendered.
CREATE FUNCTION data.rule_comparable(k text,found jsonb,f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.rule_measured(k,f) AND (k<>'dom_large' OR found#>'{technical,elements}' IS NOT NULL
   OR f#>'{render,elements}' IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION data.rule_comparable(text,jsonb,jsonb) FROM PUBLIC;

-- Keep the existing evidence, relationship and file checks for individual follow-ups.
DO $$
DECLARE source text; marker constant text:='WHEN data.asset_rule(prior->>''rule'') THEN';
BEGIN
 source:=pg_get_functiondef('data.rule_settled(uuid,data.audit,data.audit_page,jsonb)'::regprocedure);
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of rule_settled'; END IF;
 EXECUTE replace(source,marker,$guard$WHEN data.rule_incomplete(prior->>'rule',p.facts) THEN false
   -- A failed redirect chain names no start path. Only a complete run settles it.
   WHEN prior->>'rule'='redirect_chain' AND prior->>'requested' IS NULL THEN a.coverage='complete'
   WHEN prior->>'rule' IN ('external_link_broken','external_link_redirect') AND NOT p.facts ? 'external'
     THEN p.facts#>'{links,body}' IS NOT NULL
   WHEN (starts_with(prior->>'rule','render')
     OR starts_with(prior->>'rule','device_') OR prior->>'rule' IN ('mobile_alternate_invalid',
       'hsts_missing','security_headers','response_slow','response_very_slow',
       'external_link_broken','external_link_redirect'))
     AND NOT data.rule_measured(prior->>'rule',p.facts) THEN false
   $guard$||marker);
END $$;

-- Match URLs once. Test only differing findings, never every rule on every page.
CREATE FUNCTION data.measured_pages(w uuid,earlier uuid,later uuid,focus text)
RETURNS TABLE(url_id uuid,was text[],now text[])
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH alike AS MATERIALIZED (
   SELECT coalesce(array_agg(k.rule),'{}') AS rules FROM (
     SELECT DISTINCT unnest(p.issues) AS rule FROM data.audit_page p
     WHERE p.workspace_id=w AND p.audit_id IN (earlier,later)
   ) k WHERE (focus IS NULL OR focus=k.rule) AND data.rule_versions_match(w,earlier,later,k.rule)
 )
 SELECT e.url_id,
   ARRAY(SELECT k FROM unnest(e.issues) k WHERE k=ANY(a.rules) AND
     CASE WHEN k=ANY(l.issues) THEN true
       WHEN data.asset_rule(k) THEN data.asset_clear(w,earlier,later,e.url_id,k)
       ELSE data.rule_comparable(k,e.facts,l.facts) END),
   ARRAY(SELECT k FROM unnest(l.issues) k WHERE k=ANY(a.rules) AND
     CASE WHEN k=ANY(e.issues) THEN true
       WHEN data.asset_rule(k) THEN data.asset_clear(w,later,earlier,e.url_id,k)
       ELSE data.rule_comparable(k,l.facts,e.facts) END)
 FROM alike a CROSS JOIN data.audit_page e
 JOIN data.audit_page l ON l.workspace_id=w AND l.audit_id=later AND l.url_id=e.url_id
 WHERE e.workspace_id=w AND e.audit_id=earlier
   AND (focus IS NULL OR focus=ANY(e.issues) OR focus=ANY(l.issues))
$$;
REVOKE ALL ON FUNCTION data.measured_pages(uuid,uuid,uuid,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.common_pages(w uuid,before uuid,after uuid)
RETURNS TABLE(before_issues text[],after_issues text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,before) IS NOT TRUE OR data.insight_visible(w,after) IS NOT TRUE THEN RETURN; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (before,after)) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT p.was,p.now FROM data.measured_pages(w,before,after,NULL) p;
END $$;

CREATE OR REPLACE FUNCTION data.rule_changes_base(w uuid,earlier uuid,later uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH totals AS (
   SELECT k.rule,count(*) FILTER(WHERE NOT k.was) AS added,count(*) FILTER(WHERE NOT k.present) AS fixed,
     count(*) FILTER(WHERE k.was AND k.present) AS kept
   FROM data.measured_pages(w,earlier,later,NULL) p
   CROSS JOIN LATERAL (
     SELECT i AS rule,true AS was,i=ANY(p.now) AS present FROM unnest(p.was) i
     UNION ALL SELECT i,false,true FROM unnest(p.now) i WHERE i<>ALL(p.was)
   ) k GROUP BY k.rule
 ), gaps AS (
   SELECT k.rule,count(*) FILTER(WHERE reason.failed) AS failed,
     count(*) FILTER(WHERE NOT reason.failed) AS sampled
   FROM data.audit_page p
   LEFT JOIN data.audit_page q ON q.workspace_id=w AND q.url_id=p.url_id AND q.audit_id IN (earlier,later)
     AND q.audit_id=CASE WHEN p.audit_id=earlier THEN later ELSE earlier END
   CROSS JOIN LATERAL unnest(p.issues) k(rule)
   CROSS JOIN LATERAL (SELECT CASE WHEN starts_with(k.rule,'render') THEN 'render' ELSE 'device' END AS field) s
   CROSS JOIN LATERAL (SELECT coalesce(q.status<>200 OR q.facts->s.field ?| ARRAY['failure','deadline','status']
     OR (s.field='render' AND q.facts ? 'renderFailure'),false) AS failed) reason
   WHERE p.workspace_id=w AND p.audit_id IN (earlier,later)
     AND (starts_with(k.rule,'render') OR starts_with(k.rule,'device_') OR k.rule='mobile_alternate_invalid')
     AND k.rule<>ALL(coalesce(q.issues,'{}')) AND NOT data.rule_measured(k.rule,q.facts)
     AND (q.facts->s.field IS NULL OR reason.failed)
   GROUP BY k.rule
 )
 SELECT coalesce(jsonb_object_agg(coalesce(t.rule,g.rule),
   jsonb_build_object('new',coalesce(t.added,0),'fixed',coalesce(t.fixed,0),'unchanged',coalesce(t.kept,0))
   || CASE WHEN g.rule IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('failed',g.failed,'sampledOut',g.sampled) END),
   '{}'::jsonb)
 FROM totals t FULL JOIN gaps g ON t.rule=g.rule
 WHERE data.rule_versions_match(w,earlier,later,coalesce(t.rule,g.rule)));
END $$;

-- Scope exclusions are already applied per page in rule_measured.
CREATE OR REPLACE FUNCTION data.insight_rule_changes(w uuid,earlier uuid,later uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.rule_changes_base(w,earlier,later)
$$;

CREATE OR REPLACE FUNCTION data.insight_rule_pages(w uuid,earlier uuid,later uuid,rule_key text,state text,page_number int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF state IS NULL OR state NOT IN ('new','fixed','unchanged') OR page_number IS NULL
    OR page_number NOT BETWEEN 1 AND 500 OR rule_key IS NULL THEN RAISE insufficient_privilege; END IF;
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN NULL; END IF;
 IF data.rule_versions_match(w,earlier,later,rule_key) IS NOT TRUE THEN
   RETURN jsonb_build_object('total',0,'rows','[]'::jsonb);
 END IF;
 RETURN (WITH listed AS (
   SELECT u.id,u.path FROM data.measured_pages(w,earlier,later,rule_key) p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE (rule_key=ANY(p.was))=(state<>'new') AND (rule_key=ANY(p.now))=(state<>'fixed')
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM listed),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('urlId',l.id,'path',l.path) ORDER BY l.path,l.id)
     FROM (SELECT * FROM listed ORDER BY path,id OFFSET (page_number-1)*data.window_size() LIMIT data.window_size()) l),'[]'::jsonb)));
END $$;

CREATE OR REPLACE FUNCTION data.changed_pages(w uuid,earlier uuid,later uuid)
RETURNS TABLE(url_id uuid,path text,fresh text[],gone text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT u.id,u.path,
   ARRAY(SELECT i FROM unnest(p.now) i WHERE i<>ALL(p.was)),
   ARRAY(SELECT i FROM unnest(p.was) i WHERE i<>ALL(p.now))
 FROM data.measured_pages(w,earlier,later,NULL) p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 WHERE NOT (p.was @> p.now AND p.now @> p.was) ORDER BY u.path,u.id;
END $$;

-- The count of a finding covers losses, changed types and the new evidence.
-- Asset proofs carry their flags, and a cut file list proves no removed file.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.observation_count(text,jsonb,integer,integer)',$a$'mobile_alternate_invalid','viewport_fixed') THEN 1$a$,
    $b$'mobile_alternate_invalid','viewport_fixed','soft_404') THEN 1$b$),
   ('data.observation_count(text,jsonb,integer,integer)',
    $a$AND coalesce(facts#>>'{technical,response,csp}','') !~* '(^|;)\s*frame-ancestors\s')::int$a$,
    $b$AND NOT coalesce((facts#>>'{technical,response,frameAncestors}')::boolean,
           coalesce(facts#>>'{technical,response,csp}','') ~* '(^|;)\s*frame-ancestors\s'))::int$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$THEN (facts->>'listedRedirects')::int$a$,
    $b$THEN coalesce((facts->>'listedRedirects')::int,0)+coalesce((facts#>>'{failedRedirects,listed}')::int,0)$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$THEN (facts#>>'{technical,elements}')::int$a$,
    $b$THEN coalesce((facts#>>'{technical,elements}')::int,(facts#>>'{render,elements}')::int)$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$THEN greatest(0,
       coalesce((facts#>>'{render,words}')::int,0)-coalesce((facts#>>'{content,words}')::int,0))$a$,
    $b$THEN abs(coalesce((facts#>>'{render,words}')::int-coalesce((facts#>>'{content,words}')::int,0),0))$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$THEN greatest(0,(facts#>>'{render,added}')::int)$a$,
    $b$THEN coalesce((facts#>>'{render,added}')::int,0)+coalesce((facts#>>'{render,removed}')::int,0)$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$WHEN rule='device_structured_missing' THEN greatest(0,$a$,
    $b$WHEN rule='device_structured_missing' THEN greatest((facts#>'{device,missingType}' IS NOT NULL)::int,$b$),
   ('data.observation_count(text,jsonb,integer,integer)',
    $a$WHEN rule IN ('noindex','sitemap_noindex') THEN (facts->>'noindex')::boolean::integer$a$,
    $b$WHEN rule='noindex' THEN ((facts->>'noindex')::boolean
       OR jsonb_path_exists(facts,'$.technical.robots.*.* ? (@.noindex==true)'))::integer
     WHEN rule='sitemap_noindex' THEN (facts->>'noindex')::boolean::integer$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$THEN (facts#>'{technical,nofollow}'='true'::jsonb)::integer$a$,
    $b$THEN (facts#>'{technical,nofollow}'='true'::jsonb
       OR jsonb_path_exists(facts,'$.technical.robots.*.* ? (@.nofollow==true)'))::integer$b$),
   ('data.observation_count(text,jsonb,integer,integer)',
    $a$THEN (facts#>>'{relations,canonical}' IN ('broken','redirect','noindex'))::integer$a$,
    $b$THEN (facts#>'{relations,canonicalChain}' IS NOT NULL
       OR facts#>>'{relations,canonical}' IN ('broken','redirect','noindex'))::integer$b$),
   ('data.observation_count(text,jsonb,integer,integer)',$a$WHEN rule='redirect_chain' THEN hops$a$,
    $b$WHEN rule='redirect_chain' THEN coalesce(hops,(facts#>>'{failedRedirects,chains}')::integer)$b$),
   ('data.asset_clear(uuid,uuid,uuid,uuid,text)',$a$WHEN item IS NULL THEN EXISTS($a$,
    $b$WHEN item IS NULL THEN q.facts#>'{technical,assetsIncomplete}' IS NULL AND EXISTS($b$),
   ('data.relation_proofs(jsonb)',$a$|| CASE WHEN x->'httpStatus'='null'::jsonb$a$,
    $b$|| CASE WHEN x->'variant'='true'::jsonb THEN '{"variant":true}'::jsonb ELSE '{}'::jsonb END
       || CASE WHEN x->>'kind'='image' AND x->'candidate'='true'::jsonb THEN '{"candidate":true}'::jsonb ELSE '{}'::jsonb END
       || CASE WHEN x->'httpStatus'='null'::jsonb$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Name every fact the reader may show. The page detail needs the evidence behind each
-- check, a list only the marks of a bounded count.
CREATE FUNCTION data.kept_facts(stored jsonb,names text[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(e.key,e.value),'{}'::jsonb)
 FROM jsonb_each(CASE WHEN jsonb_typeof(stored)='object' THEN stored ELSE '{}'::jsonb END) e WHERE e.key=ANY(names)
$$;
REVOKE ALL ON FUNCTION data.kept_facts(jsonb,text[]) FROM PUBLIC;
CREATE FUNCTION data.page_evidence(shown jsonb,stored jsonb,detail boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT shown || CASE WHEN detail THEN data.kept_facts(stored,ARRAY['render','device','http','external','listing','depth',
     'listedRedirects','failedRedirects','unlisted','inSitemap','soft404','errorText']) ELSE '{}'::jsonb END
   || coalesce((SELECT jsonb_object_agg(x.part,(shown->x.part)||data.kept_facts(stored->x.part,
       x.always||CASE WHEN detail THEN x.more ELSE '{}' END)) FROM (VALUES
     ('content',ARRAY['uncertainWords'],'{}'::text[]),
     ('structured',ARRAY['clipped'],'{}'),
     ('relations',ARRAY['canonicalChain'],ARRAY['canonicalTargets']),
     ('technical',ARRAY['clipped'],ARRAY['canonicalProblem','invalidLanguage','alternateSources',
       'incompleteAlternates','robots','viewportWidth','invalidRefresh','misplacedTitles','misplacedDescriptions',
       'fallbackImages','assetsIncomplete','titleHeading','encoding','selfAlternate','mixed','forms','clickLinks',
       'scriptLinks','duplicateAlternates','elements','viewportFixed','mobileAlternate'])
   ) x(part,always,more) WHERE jsonb_typeof(shown->x.part)='object'),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION data.page_evidence(jsonb,jsonb,boolean) FROM PUBLIC;

-- Successor of the render_sampling.sql reader over the same base.
CREATE OR REPLACE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean,markup_type text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN by_folder OR v IS NULL OR coalesce(jsonb_typeof(v->'rows'),'')<>'array' THEN v
   ELSE jsonb_set(v,'{rows}',(
   SELECT coalesce(jsonb_agg(CASE WHEN coalesce(jsonb_typeof(p.facts),'')<>'object'
       OR coalesce(jsonb_typeof(r.item->'facts'),'')<>'object' THEN r.item
     ELSE jsonb_set(r.item,'{facts}',data.page_evidence(r.item->'facts',p.facts,focus IS NOT NULL)) END ORDER BY r.n),'[]'::jsonb)
   FROM jsonb_array_elements(v->'rows') WITH ORDINALITY r(item,n)
   LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=(r.item->>'ordinal')::int
     AND p.url_id=(r.item->>'urlId')::uuid)) END
 FROM data.inventory_rendered_base(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,
   directory,by_folder,markup_type) v
$$;
