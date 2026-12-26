-- Content and knowledge on the server. The inventory, the care list and the link
-- suggestions are computed from the stored audit, so people and their agents get the
-- same answer. New here: decisions about pages and links, briefings, the page a person
-- names for a check or an import, and the trash of both areas.

-- Decisions name paths, not rows of one audit, so they survive the next one. A page of
-- another host of the website starts with //host, as in the crawl.
CREATE TABLE data.content_decision(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id),
 kind text NOT NULL,
 source text NOT NULL,
 target text NOT NULL DEFAULT '',
 decision text NOT NULL,
 reason text,
 until text,
 decided_at bigint NOT NULL,
 decided_by text NOT NULL,
 CONSTRAINT content_decision_workspace_id_kind_source_target_pk PRIMARY KEY(workspace_id,kind,source,target),
 CONSTRAINT content_decision_bound CHECK(
  length(source) BETWEEN 1 AND 900 AND length(target)<=900 AND (kind='link')=(target<>'')
  AND CASE kind WHEN 'page' THEN decision='leave' WHEN 'link' THEN decision IN ('done','rejected') AND until IS NULL ELSE false END
  AND length(reason) BETWEEN 1 AND 500 AND (decision<>'rejected' OR reason IS NOT NULL)
  AND until ~ '^\d{4}-\d{2}-\d{2}$' AND decided_by IN ('person','connection'))
);
-- A dated collection of what was stored. It never changes.
CREATE TABLE data.content_brief(
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id),
 keyword text NOT NULL,
 url text,
 body jsonb NOT NULL,
 created_at bigint NOT NULL,
 CONSTRAINT content_brief_bound CHECK(length(keyword) BETWEEN 1 AND 180 AND length(url)<=1100
  AND jsonb_typeof(body)='object' AND octet_length(body::text)<=262144)
);
CREATE INDEX content_brief_recent ON data.content_brief(workspace_id,created_at DESC,id);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['content_decision','content_brief'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
  EXECUTE format('REVOKE ALL ON data.%I FROM PUBLIC,cf_worker',t);
  EXECUTE format('GRANT SELECT ON data.%I TO cf_app',t);
 END LOOP;
END $$;
CREATE POLICY read_decision ON data.content_decision FOR SELECT TO cf_app
 USING(workspace_id=app.module_site('content',false));
CREATE POLICY read_brief ON data.content_brief FOR SELECT TO cf_app
 USING(workspace_id=app.module_site('content',false) AND NOT app.in_trash(workspace_id,'content.brief',id::text));
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM (VALUES
 (1,'data.content_decision'),(2,'data.content_brief')) v(n,relation);

CREATE FUNCTION data.page_key(p_path text,p_host text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT coalesce('//'||p_host,'')||p_path $$;

-- What the assessment of a page reads, for every page of one audit.
CREATE FUNCTION data.content_pages(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('ordinal',p.ordinal,'urlId',p.url_id,'path',u.path,'host',h.name,
  'status',CASE WHEN r.source<>'export' THEN p.status END,'incoming',p.incoming,'outgoing',p.outgoing,'issues',p.issues,
  'facts',CASE WHEN p.facts IS NOT NULL THEN jsonb_build_object(
   'titles',p.facts->'titles','title',p.facts->'title','description',p.facts->'description',
   'noindex',p.facts->'noindex','canonicals',p.facts->'canonicals')
   ||CASE WHEN p.facts ? 'content' THEN jsonb_build_object('content',jsonb_strip_nulls(jsonb_build_object(
     'words',p.facts#>'{content,words}','sentences',p.facts#>'{content,sentences}','paragraphs',p.facts#>'{content,paragraphs}',
     'paragraphWords',p.facts#>'{content,paragraphWords}','subheadings',p.facts#>'{content,subheadings}'))) ELSE '{}' END
   ||CASE WHEN p.facts ? 'structured' THEN jsonb_build_object('structured',jsonb_build_object('types',p.facts#>'{structured,types}')) ELSE '{}' END
   ||CASE WHEN p.facts ? 'technical' THEN jsonb_build_object('technical',jsonb_build_object('canonical',p.facts#>'{technical,canonical}')) ELSE '{}' END
  END) ORDER BY p.ordinal),'[]'::jsonb)
 FROM data.audit_page p JOIN data.audit r ON r.workspace_id=w AND r.id=a
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 LEFT JOIN data.site_host h ON h.workspace_id=w AND h.id=u.host AND u.host<>0
 WHERE p.workspace_id=w AND p.audit_id=a AND data.insight_visible(w,a) AND app.module_site('content',false)=w
$$;
-- Every pair [from, to] of pages that link to or from the given ones.
CREATE FUNCTION data.content_links(w uuid,a uuid,ordinals integer[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_array(e.src,e.dst) ORDER BY e.src,e.dst),'[]'::jsonb) FROM (
  SELECT DISTINCT g.src,g.dst FROM data.graph g WHERE g.workspace_id=w AND g.audit_id=a AND g.src<>g.dst
   AND (g.src=ANY(ordinals) OR g.dst=ANY(ordinals))) e
 WHERE cardinality(ordinals)<=50 AND data.insight_visible(w,a) AND app.module_site('content',false)=w
$$;

-- pairs: [[page],…] or [[source,target],…] of url_ref IDs. All of them or none.
CREATE FUNCTION data.decide_content(w uuid,label text,pairs jsonb,choice text,words text,last_day text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'content');
 IF (label IN ('page','link') AND jsonb_typeof(pairs)='array' AND jsonb_array_length(pairs) BETWEEN 1 AND 100) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT jsonb_agg(jsonb_build_array(data.page_key(s.path,sh.name),CASE WHEN label='link' THEN data.page_key(t.path,th.name) ELSE '' END))
 INTO chosen FROM jsonb_array_elements(pairs) e
 JOIN data.url_ref s ON s.workspace_id=w AND s.id=(e->>0)::uuid
 LEFT JOIN data.site_host sh ON sh.workspace_id=w AND sh.id=s.host AND s.host<>0
 LEFT JOIN data.url_ref t ON t.workspace_id=w AND t.id=(e->>1)::uuid
 LEFT JOIN data.site_host th ON th.workspace_id=w AND th.id=t.host AND t.host<>0
 WHERE label='page' OR (t.id IS NOT NULL AND t.id<>s.id);
 IF coalesce(jsonb_array_length(chosen),0)<>jsonb_array_length(pairs) THEN RETURN 'not_found'; END IF;
 IF choice='open' THEN
  DELETE FROM data.content_decision d USING jsonb_array_elements(chosen) c
  WHERE d.workspace_id=w AND d.kind=label AND d.source=c->>0 AND d.target=c->>1;
 ELSE
  INSERT INTO data.content_decision AS d(workspace_id,kind,source,target,decision,reason,until,decided_at,decided_by)
  SELECT DISTINCT w,label,c->>0,c->>1,choice,words,last_day,at_ms,
   CASE WHEN app.config('credential')::jsonb->>'kind'='session' THEN 'person' ELSE 'connection' END
  FROM jsonb_array_elements(chosen) c
  ON CONFLICT(workspace_id,kind,source,target) DO UPDATE SET decision=excluded.decision,reason=excluded.reason,
   until=excluded.until,decided_at=excluded.decided_at,decided_by=excluded.decided_by;
  IF (SELECT count(*) FROM data.content_decision d WHERE d.workspace_id=w)>20000 THEN RETURN 'limit_reached'; END IF;
 END IF;
 PERFORM app.changed(w);
 RETURN 'saved';
END $$;
CREATE FUNCTION data.save_brief(w uuid,brief uuid,phrase text,address text,content jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'content');
 IF EXISTS(SELECT FROM data.content_brief b WHERE b.id=brief) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.content_brief b WHERE b.workspace_id=w)>=2000 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO data.content_brief(id,workspace_id,keyword,url,body,created_at)
 VALUES(brief,w,phrase,address,content,floor(extract(epoch FROM clock_timestamp())*1000));
 PERFORM app.changed(w);
 RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION data.page_key(text,text),data.content_pages(uuid,uuid),data.content_links(uuid,uuid,integer[]),
 data.decide_content(uuid,text,jsonb,text,text,text),data.save_brief(uuid,uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.content_pages(uuid,uuid),data.content_links(uuid,uuid,integer[]),
 data.decide_content(uuid,text,jsonb,text,text,text),data.save_brief(uuid,uuid,text,text,jsonb) TO cf_app;

-- One protected way to read a page, now for three reasons: the text about the company,
-- a check of an own page and a page taken over into the knowledge.
ALTER TABLE jobs.company_page ADD COLUMN purpose text NOT NULL DEFAULT 'company',
 DROP CONSTRAINT company_page_bound,
 ADD CONSTRAINT company_page_bound CHECK (
   state IN ('queued','running','done','failed') AND session_hash ~ '^[0-9a-f]{64}$' AND expires_at>created_at
   AND purpose IN ('company','content','import')
   AND (origin IS NULL OR (origin ~ '^https://[^/?#@]+$' AND length(origin)<=260))
   AND (path IS NULL OR (path ~ '^/' AND length(path)<=2048))
   AND (output IS NULL OR octet_length(output::text)<=CASE purpose WHEN 'company' THEN 131072 ELSE 1048576 END)
   AND (state='done')=(output IS NOT NULL) AND (state='queued')=(origin IS NOT NULL AND path IS NOT NULL)
 );
CREATE FUNCTION jobs.page_module(purpose text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE purpose WHEN 'content' THEN 'content' WHEN 'company' THEN 'knowledge' WHEN 'import' THEN 'knowledge' END
$$;
CREATE FUNCTION jobs.request_page(w uuid,request_id uuid,reason text,site_origin text,page_path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; now_ms bigint; known jobs.company_page;
BEGIN
 PERFORM app.lock_module(w,jobs.page_module(reason));
 -- The page is read for the paid text only, so the same right decides.
 IF reason='company' THEN PERFORM app.lock_purchase(w); END IF;
 -- A check reads the own website, never another one.
 IF reason='content' AND NOT EXISTS(SELECT FROM app.workspace s WHERE s.id=w
   AND regexp_replace(split_part(site_origin,'/',3),'^www[.]','') IN (regexp_replace(s.domain,'^www[.]',''),
     regexp_replace(split_part(s.origin,'/',3),'^www[.]','')))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_page'),hashtext(team::text));
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO known FROM jobs.company_page WHERE id=request_id;
 IF FOUND THEN
   IF known.workspace_id<>w OR known.organization_id<>team OR known.actor<>app.config('actor') OR known.purpose<>reason
   THEN RAISE insufficient_privilege; END IF;
   RETURN 'same';
 END IF;
 -- Nobody turns this into a crawler for foreign websites.
 IF (SELECT count(*) FROM jobs.company_page WHERE organization_id=team AND created_at>=now_ms-60000)>=6
   OR (SELECT count(*) FROM jobs.company_page WHERE organization_id=team AND state IN ('queued','running') AND expires_at>now_ms)>=2
 THEN RETURN 'limited'; END IF;
 INSERT INTO jobs.company_page(id,workspace_id,organization_id,epoch,actor,session_hash,access_stamp,modules_stamp,purpose,origin,path,state,created_at,expires_at)
 VALUES(request_id,w,team,app.config('epoch')::uuid,app.config('actor'),app.session_digest(),app.config('stamp'),app.module_stamp(team),
   reason,site_origin,page_path,'queued',now_ms,now_ms+120000);
 RETURN 'new';
END $$;
-- The earlier name stays for a running older build.
CREATE OR REPLACE FUNCTION jobs.request_company_page(w uuid,request_id uuid,site_origin text,page_path text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.request_page(w,request_id,'company',site_origin,page_path)
$$;
CREATE FUNCTION jobs.page_ready(w uuid,reason text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.module_site(jobs.page_module(reason),false)=w,false) AND app.site_crawl_online()
$$;
REVOKE ALL ON FUNCTION jobs.page_module(text),jobs.request_page(uuid,uuid,text,text,text),jobs.page_ready(uuid,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.request_page(uuid,uuid,text,text,text),jobs.page_ready(uuid,text) TO cf_app;

-- One place each in functions that exist already.
DO $$
DECLARE change jsonb; source text; changes jsonb:=jsonb_build_array(
  jsonb_build_array('jobs.read_company_page(uuid,uuid)',$a$app.module_site('knowledge',false)=w AND p.workspace_id=w$a$,
   $b$app.module_site(jobs.page_module(p.purpose),false)=w AND p.workspace_id=w$b$),
  jsonb_build_array('jobs.company_page_allowed(jobs.company_page)',$a$NOT 'knowledge'=ANY($a$,$b$NOT jobs.page_module(p.purpose)=ANY($b$),
  jsonb_build_array('jobs.claim_company_page()',$a$'origin',p.origin,'path',p.path$a$,$b$'origin',p.origin,'path',p.path,'purpose',p.purpose$b$),
  -- A briefing quotes the knowledge about a client, as documents do.
  jsonb_build_array('app.transfer_blocks(app.workspace,uuid,text)',$a$OR EXISTS(SELECT FROM data.company_proposal WHERE workspace_id=s.id)$a$,
   $b$OR EXISTS(SELECT FROM data.company_proposal WHERE workspace_id=s.id) OR EXISTS(SELECT FROM data.content_brief WHERE workspace_id=s.id)$b$),
  -- A note in the trash is no knowledge and cannot be changed.
  jsonb_build_array('data.company_ready(uuid)',$a$WHERE d.workspace_id=w AND ($a$,
   $b$WHERE d.workspace_id=w AND NOT app.in_trash(w,'knowledge.document',d.id::text) AND ($b$),
  jsonb_build_array('data.company_overview(uuid)',$a$AND d.body->>'category'='goal' ORDER BY$a$,
   $b$AND d.body->>'category'='goal' AND NOT app.in_trash(w,'knowledge.document',d.id::text) ORDER BY$b$),
  jsonb_build_array('data.save_document(uuid,uuid,text,text,jsonb,integer,text)',
   $a$ THEN RETURN 'conflict'; END IF;
 IF label='answer'$a$,
   $b$   OR app.in_trash(w,'knowledge.document',doc::text)
 THEN RETURN 'conflict'; END IF;
 IF label='answer'$b$));
BEGIN
 FOR change IN SELECT * FROM jsonb_array_elements(changes) LOOP
  source:=pg_get_functiondef((change->>0)::regprocedure);
  IF cardinality(string_to_array(source,change->>1))<>2 THEN RAISE EXCEPTION 'Unexpected function %',change->>0; END IF;
  EXECUTE replace(source,change->>1,change->>2);
 END LOOP;
END $$;

-- The profile and its open proposal for the knowledge alone, without the agents.
CREATE FUNCTION data.profile_state(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.module_site('knowledge',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('workspaceId',w,'canManage',app.preferences(w)->'canManage',
  'profile',(SELECT jsonb_build_object('id',d.id,'version',d.version,'updatedAt',d.updated_at,'brand',d.body->'brand',
     'audience',d.body->'audience','offer',d.body->'offer','tone',d.body->'tone')
   FROM data.document d WHERE d.workspace_id=w AND d.kind='profile'),
  'goals',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'version',g.version,'title',g.title,
     'content',left(g.body->>'content',4000),'reviewed',g.body->'reviewed') ORDER BY g.updated_at DESC,g.id)
   FROM (SELECT * FROM data.document d WHERE d.workspace_id=w AND d.kind='note' AND d.body->>'category'='goal'
     AND NOT app.in_trash(w,'knowledge.document',d.id::text) ORDER BY d.updated_at DESC,d.id LIMIT 10) g),'[]'::jsonb),
  'proposal',(SELECT jsonb_build_object('id',p.id,'createdAt',p.created_at,'body',p.body,
     'changedSince',p.base_stamp IS DISTINCT FROM data.company_stamp(w))
   FROM data.company_proposal p WHERE p.workspace_id=w AND p.state='open')));
END $$;
-- A proposal without a run comes from a person or their own agent. It never changes the
-- profile. Only a person can accept it (data.decide_company).
ALTER TABLE data.company_proposal ALTER COLUMN run_id DROP NOT NULL;
CREATE FUNCTION data.suggest_company(w uuid,proposal uuid,content jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); known data.company_proposal;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 IF (proposal IS NOT NULL AND jsonb_typeof(content)='object' AND octet_length(content::text)<=32768
   AND jsonb_typeof(content->'statements')='array' AND jsonb_typeof(content->'questions')='array'
   AND content->'statements'<>'[]'::jsonb
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(content->'statements') s
     WHERE jsonb_typeof(s->'sources') IS DISTINCT FROM 'array' OR s->'sources'='[]'::jsonb)) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_proposal'),hashtext(w::text));
 SELECT * INTO known FROM data.company_proposal WHERE id=proposal;
 IF FOUND THEN RETURN CASE WHEN known.workspace_id=w AND known.run_id IS NULL AND known.body=content THEN 'same' ELSE 'conflict' END; END IF;
 -- Sent again with nothing new in between: the open proposal stays as it is.
 IF EXISTS(SELECT FROM data.company_proposal p WHERE p.workspace_id=w AND p.state='open' AND p.run_id IS NULL
   AND p.body=content AND p.base_stamp=data.company_stamp(w)) THEN RETURN 'same'; END IF;
 UPDATE data.company_proposal SET state='superseded',decided_at=at_ms WHERE workspace_id=w AND state='open';
 INSERT INTO data.company_proposal(id,workspace_id,base_stamp,body,state,created_at)
 VALUES(proposal,w,data.company_stamp(w),content,'open',at_ms);
 PERFORM app.changed(w);
 RETURN 'open';
END $$;
REVOKE ALL ON FUNCTION data.profile_state(uuid),data.suggest_company(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.profile_state(uuid),data.suggest_company(uuid,uuid,jsonb) TO cf_app;

-- Trash. A note in it disappears for every reader of the app at once. The profile is
-- left out on purpose: without it all agents lose their basis.
CREATE POLICY not_deleted ON data.document AS RESTRICTIVE FOR SELECT TO cf_app
 USING(kind<>'note' OR NOT app.in_trash(workspace_id,'knowledge.document',id::text));
CREATE FUNCTION data.trash_find_document(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT title FROM data.document WHERE workspace_id=w AND id::text=item AND kind='note'
  AND app.preferences(w)->'canManage'='true'::jsonb
$$;
-- As data.erase_document: the ID can never be saved again.
CREATE FUNCTION data.trash_erase_document(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH gone AS (DELETE FROM data.document WHERE workspace_id=w AND id::text=item AND kind='note' RETURNING id)
 INSERT INTO app.erasure(digest,erased_at)
 SELECT encode(sha256(convert_to('document:'||w::text||':'||id::text,'UTF8')),'hex'),floor(extract(epoch FROM clock_timestamp())*1000)
 FROM gone ON CONFLICT DO NOTHING
$$;
CREATE FUNCTION data.trash_find_brief(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT keyword FROM data.content_brief WHERE workspace_id=w AND id::text=item
$$;
CREATE FUNCTION data.trash_erase_brief(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.content_brief WHERE workspace_id=w AND id::text=item
$$;
REVOKE ALL ON FUNCTION data.trash_find_document(uuid,text),data.trash_erase_document(uuid,text),
 data.trash_find_brief(uuid,text),data.trash_erase_brief(uuid,text) FROM PUBLIC;
INSERT INTO app.trash_kind(kind,level,feature,find,erase) VALUES
 ('knowledge.document','site','knowledge','data.trash_find_document','data.trash_erase_document'),
 ('content.brief','site','content','data.trash_find_brief','data.trash_erase_brief');
