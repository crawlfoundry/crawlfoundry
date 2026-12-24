-- Defaults of a new crawl move from the start dialog into the website settings.
-- The dialog ignored the stored page limit and always asked for 5000 pages, while a
-- website kept the first default of 25. The setting takes over, so 25 becomes 5000.
UPDATE app.workspace SET page_limit=5000 WHERE page_limit=25;

CREATE OR REPLACE FUNCTION app.preferences(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',s.id,'name',s.display_name,'market',s.market,
   'language',s.language,'pageLimit',s.page_limit,'crawl',s.crawl,'revision',s.preferences_revision,'offline',s.offline,
   'owner',m.role='owner','operator',coalesce(i.operator_id=p.actor,false),
   'canManage',m.role IN ('owner','admin') OR m.level='manage')
 FROM app.workspace s JOIN app.identity() p ON p.granted_site IS NULL
 JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=s.organization_id
 CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) AND m.active
$$;

-- The paths were validated against CrawlScope. Shape and bounds are checked again here.
DROP FUNCTION app.save_preferences(uuid,int,text,text,text,int);
CREATE FUNCTION app.save_preferences(w uuid,expected int,label text,market_code text,language_code text,cap int,defaults jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 IF (label IS NOT NULL AND (label<>btrim(label) OR label ~ '[[:cntrl:]]' OR length(label) NOT BETWEEN 1 AND 100))
    OR market_code NOT IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT') OR language_code NOT IN ('de','en') OR cap NOT BETWEEN 1 AND 5000
 THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_typeof(defaults)='object' AND defaults ?& ARRAY['rendering','maxDepth','exclude']
     AND defaults-ARRAY['rendering','maxDepth','exclude']='{}'
     AND defaults->'rendering' <@ '["auto","all","off"]'::jsonb AND jsonb_typeof(defaults->'rendering')='string'
     AND (defaults->'maxDepth'='null' OR (jsonb_typeof(defaults->'maxDepth')='number' AND defaults->>'maxDepth' ~ '^([1-9]|1[0-9]|2[0-4])$'))
     AND CASE WHEN jsonb_typeof(defaults->'exclude')='array' THEN jsonb_array_length(defaults->'exclude')<=100
       AND NOT EXISTS(SELECT FROM jsonb_array_elements(defaults->'exclude') e
         WHERE jsonb_typeof(e)<>'string' OR length(e#>>'{}') NOT BETWEEN 2 AND 128 OR left(e#>>'{}',1)<>'/') ELSE false END)
   IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET display_name=label,market=market_code,language=language_code,page_limit=cap,crawl=defaults,
     preferences_revision=preferences_revision+1,revision=revision+1
    WHERE id=w AND preferences_revision=expected;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.save_preferences(uuid,int,text,text,text,int,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_preferences(uuid,int,text,text,text,int,jsonb) TO cf_app;

-- Everyone who can start a crawl sees the defaults it will use.
CREATE OR REPLACE FUNCTION app.site_crawl_status(w uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,
   'origin',CASE WHEN s.offline AND s.origin IS NULL
       AND s.domain !~ '(^|[.])(example|test|localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$'
     THEN 'https://'||s.domain END,
   'online',app.site_crawl_online(),
   'defaults',s.crawl||jsonb_build_object('pageLimit',s.page_limit),
   'ownerConfirmed',EXISTS(SELECT FROM app.public_https_approval g WHERE g.workspace_id=w
     AND g.organization_id=s.organization_id AND g.revoked_at IS NULL
     AND num_nonnulls(g.source_id,g.file_digest)=1
     AND g.expires_at>extract(epoch FROM clock_timestamp())*1000
     AND coalesce(app.public_authority_matches(g),false)))
 FROM app.workspace s
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND session_user='cf_app' AND app.permits(w,false)
$$;
