-- page_observation_once.sql put the whole observation into one body of more than
-- 10,000 characters. The measured value of a rule gets its own function with the
-- same expression. The entry point, its result and its grants stay the same.
-- No subquery and no SET here, so PostgreSQL can inline it into its only caller.
CREATE FUNCTION data.observation_count(rule text,facts jsonb,status integer,hops integer) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(CASE
     WHEN rule IN ('hsts_missing','viewport_missing','sitemap_missing','links_dead_end','rendered_metadata_delta',
       'http_redirect_missing','http_redirect_temporary','device_content_delta','device_metadata_delta',
       'mobile_alternate_invalid','viewport_fixed') THEN 1
     WHEN rule='security_headers' THEN (coalesce((facts#>>'{technical,headers}')::int,0)&2=0)::int+(coalesce((facts#>>'{technical,headers}')::int,0)&4=0)::int
       +(coalesce((facts#>>'{technical,headers}')::int,0)&16=0)::int+(coalesce((facts#>>'{technical,headers}')::int,0)&8=0
         AND coalesce(facts#>>'{technical,response,csp}','') !~* '(^|;)\s*frame-ancestors\s')::int
     WHEN rule IN ('response_slow','response_very_slow') THEN (facts#>>'{technical,response,ttfb}')::int
     WHEN rule IN ('content_thin','content_short','content_script_only') THEN (facts#>>'{content,words}')::int
     WHEN rule='external_link_broken' THEN (facts#>>'{external,broken}')::int
     WHEN rule='external_link_redirect' THEN (facts#>>'{external,redirected}')::int
     WHEN rule='external_link_insecure' THEN (facts#>>'{external,insecure}')::int
     WHEN rule='external_anchor_empty' THEN (facts#>>'{external,empty}')::int
     WHEN rule='link_environment' THEN (facts#>>'{external,environment}')::int
     WHEN rule='link_redirect_broken' THEN (facts#>>'{links,loops}')::int
     WHEN rule='link_self' THEN (facts#>>'{links,self}')::int
     WHEN rule='links_navigation_only' THEN (facts#>>'{links,incoming}')::int
     WHEN rule='depth_high' THEN (facts->>'depth')::int
     WHEN rule='sitemap_redirect' THEN (facts->>'listedRedirects')::int
     WHEN rule='sitemap_error' THEN (facts#>>'{listing,errors}')::int
     WHEN rule='sitemap_blocked' THEN (facts#>>'{listing,blocked}')::int
     WHEN rule='sitemap_unreadable' THEN (facts#>>'{listing,files}')::int
     WHEN rule='hreflang_duplicate' THEN (facts#>>'{technical,duplicateAlternates}')::int
     WHEN rule IN ('hreflang_default','hreflang_self') THEN (facts#>>'{technical,alternates}')::int
     WHEN rule='hreflang_canonical' THEN (facts#>>'{relations,canonicalTargets}')::int
     WHEN rule='dom_large' THEN (facts#>>'{technical,elements}')::int
     WHEN rule='rendered_content_delta' THEN greatest(0,
       coalesce((facts#>>'{render,words}')::int,0)-coalesce((facts#>>'{content,words}')::int,0))
     WHEN rule='rendered_links_delta' THEN greatest(0,(facts#>>'{render,added}')::int)
     WHEN rule='render_script_error' THEN greatest(0,
       coalesce((facts#>>'{render,errors}')::int,0)+coalesce((facts#>>'{render,hydration}')::int,0))
     WHEN rule='render_resource_blocked' THEN greatest(0,(facts#>>'{render,blocked}')::int)
     WHEN rule='link_http_internal' THEN greatest(0,(facts#>>'{links,http}')::int)
     WHEN rule='device_links_missing' THEN
       CASE WHEN facts#>>'{device,added}' ~ '^[0-9]{1,6}$' THEN (facts#>>'{device,added}')::int END
     WHEN rule='device_structured_missing' THEN greatest(0,
       CASE WHEN facts#>>'{device,structured}' ~ '^[0-9]{1,6}$' THEN (facts#>>'{device,structured}')::int
         - CASE WHEN facts#>>'{structured,entities}' ~ '^[0-9]{1,6}$' THEN (facts#>>'{structured,entities}')::int ELSE 0 END END)
     WHEN rule IN ('title_missing','title_multiple') THEN (facts->>'titles')::integer
     WHEN rule IN ('description_missing','description_multiple') THEN (facts->>'descriptions')::integer
     WHEN rule IN ('heading_missing','heading_multiple') THEN (facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (facts->>'canonicals')::integer
     WHEN rule='jsonld_malformed' THEN (facts#>>'{structured,malformed}')::integer
     WHEN rule IN ('noindex','sitemap_noindex') THEN (facts->>'noindex')::boolean::integer
     WHEN rule='http_error' THEN status
     WHEN rule='title_duplicate' THEN (facts#>>'{relations,title}')::integer
     WHEN rule='description_duplicate' THEN (facts#>>'{relations,description}')::integer
     WHEN rule='heading_duplicate' THEN (facts#>>'{relations,h1}')::integer
     WHEN rule='content_duplicate' THEN (facts#>>'{relations,content}')::integer
     WHEN rule='canonical_target' THEN (facts#>>'{relations,canonical}' IN ('broken','redirect','noindex'))::integer
     WHEN rule='hreflang_target' THEN (facts#>>'{relations,invalidTargets}')::integer
     WHEN rule='hreflang_return' THEN (facts#>>'{relations,hreflang,missing}')::integer
     WHEN rule='redirect_chain' THEN hops
     WHEN rule='meta_refresh' THEN (facts#>'{technical,refresh}'='true'::jsonb)::integer
     WHEN rule IN ('title_long','title_short') THEN (facts#>>'{technical,titleChars}')::integer
     WHEN rule IN ('description_long','description_short') THEN (facts#>>'{technical,descriptionChars}')::integer
     WHEN rule='title_heading_same' THEN (facts#>'{technical,titleHeading}'='true'::jsonb)::integer
     WHEN rule='text_encoding' THEN (facts#>'{technical,encoding}'='true'::jsonb)::integer
     WHEN rule='robots_nofollow' THEN (facts#>'{technical,nofollow}'='true'::jsonb)::integer
     WHEN rule='canonical_missing' THEN (facts#>>'{technical,canonical}'='none')::integer
     WHEN rule='hreflang_invalid' THEN (facts#>>'{technical,invalidAlternates}')::integer
     WHEN rule='sitemap_canonical' THEN (facts#>>'{technical,canonical}' IN ('internal','external'))::integer
     WHEN rule='html_large' THEN (facts#>>'{technical,bytes}')::integer
     WHEN rule='link_broken' THEN (facts#>>'{links,broken}')::integer
     WHEN rule='link_redirect' THEN (facts#>>'{links,redirected}')::integer
     WHEN rule='link_noindex' THEN (facts#>>'{links,noindex}')::integer
     WHEN rule='link_canonical' THEN (facts#>>'{links,canonical}')::integer
     WHEN rule='link_nofollow' THEN (facts#>>'{links,nofollow}')::integer
     WHEN rule='anchor_empty' THEN (facts#>>'{links,empty}')::integer
     WHEN rule='anchor_generic' THEN (facts#>>'{links,generic}')::integer
     WHEN rule='anchor_conflict' THEN (facts#>>'{links,conflicts}')::integer
     WHEN rule='link_body_missing' THEN (facts#>>'{links,body}')::integer
     WHEN rule IN ('links_orphan','links_weak') THEN (facts#>>'{links,incoming}')::integer
     WHEN rule='image_unsized' THEN (facts#>>'{technical,unsizedImages}')::integer
     WHEN rule='mixed_content' THEN (facts#>>'{technical,mixed}')::integer
     WHEN rule='form_insecure' THEN (facts#>>'{technical,forms}')::integer
     WHEN rule='link_script' THEN (facts#>>'{technical,scriptLinks}')::integer
     WHEN rule='structured_fields' THEN (facts#>>'{structured,profiles,affected}')::integer
     WHEN rule='structured_untyped' THEN (facts#>>'{structured,untyped}')::integer END,0)
$$;
REVOKE ALL ON FUNCTION data.observation_count(text,jsonb,integer,integer) FROM PUBLIC;

DO $change$
DECLARE definition text:=pg_get_functiondef('data.page_observation(uuid,uuid,uuid,text,jsonb)'::regprocedure);
 opening text:=$m$'count',coalesce(CASE$m$; closing text:=E'::integer END,0))\n FROM data.audit_page p\n';
BEGIN
 IF cardinality(string_to_array(definition,opening))<>2 OR cardinality(string_to_array(definition,closing))<>2
   OR strpos(definition,opening)>strpos(definition,closing) THEN
   RAISE EXCEPTION 'Unexpected data.page_observation';
 END IF;
 EXECUTE split_part(definition,opening,1)
   ||E'\'count\',data.observation_count(rule,p.facts,p.status,proof.hops))\n FROM data.audit_page p\n'
   ||split_part(definition,closing,2);
END $change$;
