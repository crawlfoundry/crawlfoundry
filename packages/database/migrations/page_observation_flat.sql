-- Preserve the base evidence (including prior links and incomplete crawls).
-- Apply rule sets 9-13 in one pass instead of invoking every earlier wrapper.
CREATE OR REPLACE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 evidence jsonb := data.page_observation_base(w,a,u,rule,prior);
 f jsonb;
 h integer;
 amount integer;
BEGIN
 IF evidence IS NULL THEN RETURN NULL; END IF;
 evidence := evidence || jsonb_build_object('severity',CASE WHEN rule=ANY(data.error_rules()) THEN 'error' ELSE 'warning' END);
 IF rule IN ('hsts_missing','viewport_missing','sitemap_missing','links_dead_end','rendered_metadata_delta',
             'http_redirect_missing','http_redirect_temporary','device_content_delta','device_metadata_delta',
             'mobile_alternate_invalid','viewport_fixed') THEN
   RETURN evidence || '{"count":1}'::jsonb;
 END IF;

 SELECT p.facts INTO f FROM data.audit_page p
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u;
 IF rule='security_headers' THEN
   h := coalesce((f#>>'{technical,headers}')::integer,0);
   amount := (h&2=0)::int+(h&8=0 AND coalesce(f#>>'{technical,response,csp}','')
     !~* '(^|;)\s*frame-ancestors\s')::int+(h&4=0)::int+(h&16=0)::int;
 ELSE
   amount := CASE
     WHEN rule IN ('response_slow','response_very_slow') THEN (f#>>'{technical,response,ttfb}')::int
     WHEN rule IN ('content_short','content_script_only') THEN (f#>>'{content,words}')::int
     WHEN rule='external_link_broken' THEN (f#>>'{external,broken}')::int
     WHEN rule='external_link_redirect' THEN (f#>>'{external,redirected}')::int
     WHEN rule='external_link_insecure' THEN (f#>>'{external,insecure}')::int
     WHEN rule='external_anchor_empty' THEN (f#>>'{external,empty}')::int
     WHEN rule='link_environment' THEN (f#>>'{external,environment}')::int
     WHEN rule='link_redirect_broken' THEN (f#>>'{links,loops}')::int
     WHEN rule='link_self' THEN (f#>>'{links,self}')::int
     WHEN rule='links_navigation_only' THEN (f#>>'{links,incoming}')::int
     WHEN rule='depth_high' THEN (f->>'depth')::int
     WHEN rule='sitemap_redirect' THEN (f->>'listedRedirects')::int
     WHEN rule='sitemap_error' THEN (f#>>'{listing,errors}')::int
     WHEN rule='sitemap_blocked' THEN (f#>>'{listing,blocked}')::int
     WHEN rule='sitemap_unreadable' THEN (f#>>'{listing,files}')::int
     WHEN rule='hreflang_duplicate' THEN (f#>>'{technical,duplicateAlternates}')::int
     WHEN rule='hreflang_default' THEN (f#>>'{technical,alternates}')::int
     WHEN rule='hreflang_canonical' THEN (f#>>'{relations,canonicalTargets}')::int
     WHEN rule='dom_large' THEN (f#>>'{technical,elements}')::int
     WHEN rule='rendered_content_delta' THEN greatest(0,coalesce((f#>>'{render,words}')::int,0)-coalesce((f#>>'{content,words}')::int,0))
     WHEN rule='rendered_links_delta' THEN greatest(0,(f#>>'{render,added}')::int)
     WHEN rule='render_script_error' THEN greatest(0,coalesce((f#>>'{render,errors}')::int,0)+coalesce((f#>>'{render,hydration}')::int,0))
     WHEN rule='render_resource_blocked' THEN greatest(0,(f#>>'{render,blocked}')::int)
     WHEN rule='link_http_internal' THEN greatest(0,(f#>>'{links,http}')::int)
     WHEN rule='device_links_missing' THEN CASE WHEN f#>>'{device,added}' ~ '^[0-9]{1,6}$' THEN (f#>>'{device,added}')::int END
     WHEN rule='device_structured_missing' THEN greatest(0,
       CASE WHEN f#>>'{device,structured}' ~ '^[0-9]{1,6}$' THEN (f#>>'{device,structured}')::int
         - CASE WHEN f#>>'{structured,entities}' ~ '^[0-9]{1,6}$' THEN (f#>>'{structured,entities}')::int ELSE 0 END END)
     ELSE (evidence->>'count')::int
   END;
 END IF;
 RETURN evidence || jsonb_build_object('count',coalesce(amount,0));
END
$$;
