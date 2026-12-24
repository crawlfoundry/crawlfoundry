-- One public page a person named for the text about their company. The server
-- only orders it. The worker reads it through the protected fetch service and
-- hands back its readable words. A row lives for two minutes.
CREATE TABLE jobs.company_page (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 epoch uuid NOT NULL,
 actor text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
 session_hash text NOT NULL,
 access_stamp text NOT NULL,
 modules_stamp text NOT NULL,
 origin text,
 path text,
 output jsonb,
 state text NOT NULL,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CONSTRAINT company_page_bound CHECK (
   state IN ('queued','running','done','failed') AND session_hash ~ '^[0-9a-f]{64}$' AND expires_at>created_at
   AND (origin IS NULL OR (origin ~ '^https://[^/?#@]+$' AND length(origin)<=260))
   AND (path IS NULL OR (path ~ '^/' AND length(path)<=2048)) AND (output IS NULL OR octet_length(output::text)<=131072)
   AND (state='done')=(output IS NOT NULL) AND (state='queued')=(origin IS NOT NULL AND path IS NOT NULL)
 )
);
CREATE INDEX company_page_expiry ON jobs.company_page(expires_at);
CREATE INDEX company_page_rate ON jobs.company_page(organization_id,created_at);
ALTER TABLE jobs.company_page ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.company_page FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.company_page TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.company_page FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.request_company_page(w uuid,request_id uuid,site_origin text,page_path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; now_ms bigint; known jobs.company_page;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 -- The page is read for the paid text only, so the same right decides.
 PERFORM app.lock_purchase(w);
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_page'),hashtext(team::text));
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO known FROM jobs.company_page WHERE id=request_id;
 IF FOUND THEN
   IF known.workspace_id<>w OR known.organization_id<>team OR known.actor<>app.config('actor') THEN RAISE insufficient_privilege; END IF;
   RETURN 'same';
 END IF;
 -- Nobody turns this into a crawler for foreign websites.
 IF (SELECT count(*) FROM jobs.company_page WHERE organization_id=team AND created_at>=now_ms-60000)>=6
   OR (SELECT count(*) FROM jobs.company_page WHERE organization_id=team AND state IN ('queued','running') AND expires_at>now_ms)>=2
 THEN RETURN 'limited'; END IF;
 INSERT INTO jobs.company_page(id,workspace_id,organization_id,epoch,actor,session_hash,access_stamp,modules_stamp,origin,path,state,created_at,expires_at)
 VALUES(request_id,w,team,app.config('epoch')::uuid,app.config('actor'),app.session_digest(),app.config('stamp'),app.module_stamp(team),
   site_origin,page_path,'queued',now_ms,now_ms+120000);
 RETURN 'new';
END $$;

CREATE FUNCTION jobs.read_company_page(w uuid,request_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('state',p.state,'output',p.output) FROM jobs.company_page p
 WHERE app.module_site('knowledge',false)=w AND p.workspace_id=w AND p.id=request_id
   AND p.organization_id=app.config('org')::uuid AND p.actor=app.config('actor')
   AND p.access_stamp=app.config('stamp') AND p.epoch=app.config('epoch')::uuid
   AND p.expires_at>extract(epoch FROM statement_timestamp())*1000
$$;
-- A worker with the fetch service is there. Without it nobody is offered an address.
CREATE FUNCTION jobs.company_page_ready(w uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.module_site('knowledge',false)=w,false) AND app.site_crawl_online()
$$;
REVOKE ALL ON FUNCTION jobs.request_company_page(uuid,uuid,text,text),jobs.read_company_page(uuid,uuid),
  jobs.company_page_ready(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.request_company_page(uuid,uuid,text,text),jobs.read_company_page(uuid,uuid),
  jobs.company_page_ready(uuid) TO cf_app;

-- The person still has the session, the rights and the module.
CREATE FUNCTION jobs.company_page_allowed(p jobs.company_page) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR p.epoch<>app.config('epoch')::uuid OR p.expires_at<=extract(epoch FROM clock_timestamp())*1000
 THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(p.organization_id::text));
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=p.organization_id
 WHERE s."userId"=p.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=p.session_hash AND s."expiresAt">clock_timestamp()
   AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
 FOR SHARE OF s,m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(p.actor,p.workspace_id) a JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
   WHERE a.site=p.workspace_id AND a.org=p.organization_id AND a.writable AND a.stamp=p.access_stamp
     AND p.modules_stamp=app.module_stamp(a.org) AND NOT 'knowledge'=ANY(i.disabled_modules||o.disabled_modules));
END $$;
REVOKE ALL ON FUNCTION jobs.company_page_allowed(jobs.company_page) FROM PUBLIC,cf_app,cf_worker;

-- The next page to read. The address leaves the table as soon as the worker has
-- it, and so does one whose person may no longer ask for it.
CREATE FUNCTION jobs.claim_company_page() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.company_page; permitted boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.company_page WHERE expires_at<=extract(epoch FROM clock_timestamp())*1000;
 FOR p IN SELECT * FROM jobs.company_page WHERE state='queued' ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
   permitted:=jobs.company_page_allowed(p);
   UPDATE jobs.company_page SET state=CASE WHEN permitted THEN 'running' ELSE 'failed' END,origin=NULL,path=NULL WHERE id=p.id;
   IF permitted THEN
     RETURN jsonb_build_object('id',p.id,'workspaceId',p.workspace_id,'organizationId',p.organization_id,'origin',p.origin,'path',p.path);
   END IF;
 END LOOP;
 RETURN NULL;
END $$;

-- Asked before every request of the fetch service, robots.txt included.
CREATE FUNCTION jobs.recheck_company_page(request_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.company_page;
BEGIN
 SELECT * INTO p FROM jobs.company_page WHERE id=request_id AND state='running' FOR SHARE;
 RETURN FOUND AND jobs.company_page_allowed(p);
END $$;

CREATE FUNCTION jobs.save_company_page(request_id uuid,response jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.company_page;
BEGIN
 SELECT * INTO p FROM jobs.company_page WHERE id=request_id AND state='running' FOR UPDATE;
 IF NOT FOUND OR NOT jobs.company_page_allowed(p) THEN RETURN; END IF;
 UPDATE jobs.company_page SET output=response,state=CASE WHEN response IS NULL THEN 'failed' ELSE 'done' END WHERE id=request_id;
END $$;

REVOKE ALL ON FUNCTION jobs.claim_company_page(),jobs.recheck_company_page(uuid),jobs.save_company_page(uuid,jsonb)
  FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.claim_company_page(),jobs.recheck_company_page(uuid),jobs.save_company_page(uuid,jsonb) TO cf_worker;
