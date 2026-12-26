-- Domain overview, competitors and backlinks for programs (docs/adr/0020-agent-access.md).
-- Saved lists already follow the way they leave by (app.channel). What was left: files, domain
-- checks of the organization, the market of the website and the trash.

INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('domains','read','keywords'),('domains','read','backlinks'),('domains','read',''),
 ('domains','write','keywords'),('domains','write',''),
 ('domains','delete','keywords'),('domains','delete',''),
 ('competitors','read','keywords'),('competitors','read','backlinks'),('competitors','read',''),
 ('competitors','write','keywords'),('competitors','write','backlinks'),
 ('backlinks','read','backlinks'),('backlinks','read',''),
 ('backlinks','write','backlinks'),('backlinks','write',''),
 ('backlinks','run','backlinks'),
 ('backlinks','delete','backlinks'),('backlinks','delete',''),
 ('domains','buy','keywords'),('domains','buy',''),
 ('competitors','buy','keywords'),('competitors','buy','backlinks'),('competitors','buy',''),
 ('backlinks','buy','backlinks'),('backlinks','buy','');

-- Market and language of the website, which every view takes when nobody names another one. The
-- other settings stay with app.preferences and people.
CREATE FUNCTION app.site_market(w uuid) RETURNS TABLE(market text,language text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.market,s.language FROM app.workspace s
 WHERE s.id=w AND session_user='cf_app' AND app.site_open(w,false) AND app.person_or_grant(w)
$$;
-- Who may take saved lists and imports away: a person who manages the website, or a connection
-- with the right to delete there.
CREATE FUNCTION data.market_manager(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.preferences(w)->>'canManage'='true'
   ELSE app.site_open(w,true) AND app.person_or_grant(w) AND app.config('credential')::jsonb->>'right'='delete' END,false)
$$;
-- Who may name a thing for the trash. Bringing one back takes the right to write, so with it a
-- connection only finds what lies there already.
CREATE FUNCTION data.market_remover(w uuid,kind text,item text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.market_manager(w) OR (app.channel()<>'app' AND app.site_open(w,true) AND app.person_or_grant(w)
   AND app.config('credential')::jsonb->>'right'='write' AND app.in_trash(w,kind,item))
$$;
CREATE OR REPLACE FUNCTION data.find_list(w uuid,item text,labels text[]) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(d.body->>'domain')||', '||max(d.body->>'date') FROM data.list_documents(w,item,labels) d
$$;
CREATE OR REPLACE FUNCTION data.find_market_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.find_list(w,item,ARRAY['domainSnapshot','domainReport','targetReport']) WHERE data.market_remover(w,'domains.snapshot',item)
$$;
CREATE OR REPLACE FUNCTION data.find_link_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.find_list(w,item,ARRAY['linkReport','marketLinks','targetLinkReport']) WHERE data.market_remover(w,'backlinks.snapshot',item)
$$;
-- The connection behind this transaction and its customer. No row for a person.
CREATE FUNCTION app.connected_customer() RETURNS TABLE(grant_id uuid,organization_id uuid,customer_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.organization_id,g.customer_id FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 WHERE i.granted_site=app.grant_marker() AND app.channel() IN ('api','mcp')
$$;

-- Modules of these domains the customer has data of that may not leave on this way. Empty for a
-- person. Without domains every domain of the customer counts.
CREATE FUNCTION data.market_withheld(w uuid,targets text[]) RETURNS TABLE(domain text,module text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS MATERIALIZED (
   SELECT p.domain,o.module,bool_or(coalesce(data.market_source(w,o),false)) AS readable
   FROM data.domain_visible(w) v
   JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND (targets IS NULL OR p.domain=ANY(targets))
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.erased_at IS NULL
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   WHERE app.channel() IN ('api','mcp') AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
   GROUP BY p.domain,o.module)
 SELECT h.domain,h.module FROM held h WHERE NOT h.readable ORDER BY 1,2 LIMIT 5000
$$;

-- The rows of one list this website fetched itself, in the order they were saved.
CREATE FUNCTION data.saved_list_rows(w uuid,item text,labels text[],skip integer,size integer)
RETURNS TABLE(n bigint,total bigint,module text,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT row_number() OVER (ORDER BY o.module,o.page,o.document_id,r.place),count(*) OVER (),o.module,r.entry
 FROM data.domain_visible(w) v JOIN data.domain_observation o ON o.workspace_id=w AND o.kind=ANY(labels)
   AND coalesce(o.delivery,o.document_id)::text=$2
 JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=v.organization_id AND p.customer_id=v.customer_id
 JOIN data.document d ON d.workspace_id=w AND d.id=o.document_id AND d.kind=o.kind
 CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) WITH ORDINALITY r(entry,place)
 WHERE o.erased_at IS NULL AND o.compacted_at IS NULL AND data.market_source(w,o)
   AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
 ORDER BY 1 OFFSET greatest(skip,0) LIMIT least(size,500)
$$;

-- ------------------------------------------------------------ files

-- For a person as before. For a connection the file is the answer of the same program, so every
-- list needs the agreement for its way.
CREATE OR REPLACE FUNCTION data.lists_released(w uuid,docs uuid[]) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; local boolean; person boolean:=app.channel()='app';
BEGIN
 IF w IS NULL OR app.config('site')::uuid IS DISTINCT FROM w
   OR (CASE WHEN person THEN app.permits(w,false) ELSE app.site_open(w,false) AND app.person_or_grant(w) END) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 local:=app.service_mode()='selfhost' AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session';
 RETURN cardinality(docs)=0 OR (SELECT count(DISTINCT o.document_id)=(SELECT count(DISTINCT x) FROM unnest(docs) x)
     AND bool_and(CASE WHEN person THEN local OR o.source='library'
         OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE
       ELSE o.workspace_id=w AND billing.market_permitted(w,o.document_id,app.channel()) IS TRUE END)
   FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(docs)
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient AND o.erased_at IS NULL
     AND o.compacted_at IS NULL AND data.market_source(w,o)) IS TRUE;
END $$;

-- ------------------------------------------------------------ domain checks

-- A check without a website belongs to the organization. It names a customer once somebody asked
-- for it through a connection of that customer, chose the customer when starting it or took it over
-- into one of its websites. Only then do programs of this customer see it.
ALTER TABLE data.domain_check ADD COLUMN customer_id uuid,
 ADD CONSTRAINT domain_check_customer FOREIGN KEY (organization_id,customer_id) REFERENCES app.customer(organization_id,id);
CREATE INDEX domain_check_customer ON data.domain_check(organization_id,customer_id) WHERE customer_id IS NOT NULL;
UPDATE data.domain_check c SET customer_id=a.customer_id FROM (
  SELECT r.delivery,min(r.customer_id::text)::uuid AS customer_id FROM jobs.check_adoption r
  JOIN app.customer k ON k.id=r.customer_id AND k.organization_id=r.organization_id
  GROUP BY r.delivery HAVING count(DISTINCT r.customer_id)=1) a
WHERE a.delivery=c.id AND c.workspace_id IS NULL;
-- A person may name a customer without a website. A website still names its customer.
DO $change$
DECLARE rule text:=pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid='jobs.check_order'::regclass AND conname='check_order_bound'));
 prior constant text:='((workspace_id IS NULL) = (customer_id IS NULL))';
BEGIN
 IF cardinality(string_to_array(rule,prior))<>2 THEN RAISE EXCEPTION 'Unexpected order rule'; END IF;
 ALTER TABLE jobs.check_order DROP CONSTRAINT check_order_bound;
 EXECUTE 'ALTER TABLE jobs.check_order ADD CONSTRAINT check_order_bound '||replace(rule,prior,'((workspace_id IS NULL) OR (customer_id IS NOT NULL))');
END $change$;
CREATE FUNCTION data.check_customer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- With a website the website decides who sees it, otherwise the customer the order names.
 IF NEW.workspace_id IS NULL THEN
   NEW.customer_id:=(SELECT o.customer_id FROM jobs.check_order o WHERE o.id=NEW.purchase_id AND o.organization_id=NEW.organization_id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_customer BEFORE INSERT ON data.domain_check FOR EACH ROW EXECUTE FUNCTION data.check_customer();
-- The customer a new check is for: the one of the website it is asked for, or one of the customers
-- whose websites this person works on. NULL when nobody named one, or one out of reach.
CREATE FUNCTION data.check_client(team uuid,input jsonb) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.customer FROM app.sites() a WHERE a.org=team AND a.writable
   AND CASE WHEN input->>'site' IS NOT NULL THEN a.site::text=input->>'site' ELSE a.customer::text=input->>'customer' END LIMIT 1
$$;
-- As before, for the module of the check. A question asks for the one of AI visibility.
DROP FUNCTION data.check_site(uuid,uuid,boolean);
CREATE FUNCTION data.check_site(team uuid,w uuid,writing boolean,feature text DEFAULT 'visibility') RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.domain FROM app.sites() a JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
 WHERE a.site=w AND a.org=team AND (a.binding='user:'||a.actor OR app.grant_opens(a.site,NULL)) AND i.enabled AND (NOT writing OR a.writable)
   AND NOT feature=ANY(i.disabled_modules||o.disabled_modules)
$$;
-- Orders for the links of a domain that are under way for the same customer.
CREATE FUNCTION data.running_checks(team uuid,input jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(c.purchase_id ORDER BY c.number),'[]') FROM data.domain_check c
 WHERE c.organization_id=team AND c.kind='links' AND c.domain=input->>'domain' AND c.state='running' AND c.purchase_id IS NOT NULL
   AND c.customer_id=data.check_client(team,input) AND data.check_visible(c)
$$;
-- What a new check may take over from a website instead of buying it. For a customer only from its
-- own websites, and for a connection only what may leave on its way.
DROP FUNCTION data.reusable_delivery(uuid,text,text,boolean);
DROP FUNCTION data.website_delivery(uuid,text,text,boolean);
CREATE FUNCTION data.website_delivery(team uuid,target text,wanted text,sim boolean,client uuid)
RETURNS TABLE(body jsonb,day text,rows integer,total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.body,o.observed_day,o.rows,o.total
 FROM data.check_member(team,'links',false) m
 JOIN app.sites() a ON m.user_id IS NOT NULL AND a.org=team AND (client IS NULL OR a.customer=client)
 JOIN data.domain_observation o ON o.workspace_id=a.site AND o.module=wanted
 JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=team AND p.domain=target
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 WHERE data.domain_feature(wanted)='backlinks' AND o.market_key='global' AND o.rival IS NULL AND o.domains IS NULL
   AND o.source='purchase' AND o.simulated=sim AND o.erased_at IS NULL AND o.compacted_at IS NULL AND o.rows<=1000
   AND coalesce(o.page,1)=1 AND data.check_fresh('links',wanted,o.observed_day)
   AND (app.channel()='app' OR billing.market_permitted(o.workspace_id,o.document_id,app.channel()) IS TRUE)
 ORDER BY o.rows DESC,o.observed_day DESC,o.document_id LIMIT 1
$$;
CREATE FUNCTION data.reusable_delivery(team uuid,target text,wanted text,sim boolean,client uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('day',day,'rows',rows,'total',total) FROM data.website_delivery(team,lower(target),wanted,sim,client)
$$;

CREATE OR REPLACE FUNCTION data.check_readable(c data.domain_check) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN c.workspace_id IS NOT NULL THEN data.check_site(c.organization_id,c.workspace_id,false) IS NOT NULL
     WHEN app.channel()='app' THEN m.role IN ('owner','admin') OR m.scope='all' OR m.user_id=c.actor
     ELSE c.customer_id=(SELECT k.customer_id FROM app.connected_customer() k WHERE k.organization_id=c.organization_id) END
   FROM data.check_member(c.organization_id,c.kind,false) m WHERE m.user_id IS NOT NULL),false)
$$;
-- Whether one bought page may leave: into a file for a person, on its own way for a connection.
CREATE FUNCTION data.check_page_released(c data.domain_check,p data.domain_check_page) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE
     WHEN o.id IS NOT NULL THEN o.simulated OR billing.supplier_permitted(c.organization_id,o.workspace_id,o.epoch,o.scope_key,
       billing.check_product(o.kind),t.way,CASE WHEN t.way='export' THEN c.organization_id ELSE k.grant_id END)
     -- What a website of another customer bought stays in the app.
     WHEN j.id IS NOT NULL THEN (t.way='export' OR j.customer_id=c.customer_id)
       AND billing.market_receipt(j,j.workspace_id,t.way,CASE WHEN t.way='export' THEN j.customer_id ELSE k.grant_id END) END
   FROM jobs.page_order(c,p) f CROSS JOIN (SELECT CASE WHEN app.channel()='app' THEN 'export' ELSE app.channel() END AS way) t
   LEFT JOIN app.connected_customer() k ON true
   LEFT JOIN jobs.check_order o ON o.id=f.check_order LEFT JOIN jobs.market_order j ON j.id=f.market_order),false)
$$;
CREATE OR REPLACE FUNCTION data.check_released(team uuid,n integer,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (app.service_mode()='selfhost' AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session')
   OR NOT EXISTS(SELECT FROM data.domain_check_page p WHERE p.check_id=c.id AND p.module=wanted AND NOT data.check_page_released(c,p))
 FROM data.domain_check c WHERE c.organization_id=team AND c.number=n AND c.kind='links' AND data.check_visible(c)
$$;
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.reuse_delivery(uuid,integer,text)','data.website_delivery(team,c.domain,wanted,c.simulated)',
    'data.website_delivery(team,c.domain,wanted,c.simulated,c.customer_id)'),
   -- Links asked for a website count for its limits and belong to its customer. The check itself
   -- stays with the organization, for any domain.
   ('data.start_check(uuid,jsonb)','IF input->>''site'' IS NOT NULL THEN','IF input->>''site'' IS NOT NULL AND input->>''kind''<>''links'' THEN'),
   ('data.start_check(uuid,jsonb)','VALUES(team,(input->>''site'')::uuid,','VALUES(team,CASE WHEN input->>''kind''<>''links'' THEN (input->>''site'')::uuid END,'),
   -- Whoever names a customer never gets the check of another one instead.
   ('data.current_check(uuid,jsonb)','AND c.workspace_id IS NOT DISTINCT FROM (input->>''site'')::uuid',
    'AND CASE WHEN input->>''site'' IS NOT NULL AND input->>''kind''<>''links'' THEN c.workspace_id::text=input->>''site''
      WHEN coalesce(input->>''site'',input->>''customer'') IS NOT NULL THEN c.workspace_id IS NULL AND c.customer_id=data.check_client(team,input)
      ELSE c.workspace_id IS NULL END'),
   ('jobs.quote_check(uuid,jsonb,jsonb)','data.check_site(team,w,true)','data.check_site(team,w,true,CASE input->>''kind'' WHEN ''links'' THEN ''backlinks'' ELSE ''visibility'' END)'),
   -- The limits of the customer count too. More rows of a check stay with the customer it is for.
   ('jobs.quote_check(uuid,jsonb,jsonb)','IF w IS NOT NULL THEN SELECT customer_id INTO client FROM app.workspace WHERE id=w; END IF;',
    'IF w IS NOT NULL THEN SELECT customer_id INTO client FROM app.workspace WHERE id=w;
 ELSIF input->>''customer'' IS NOT NULL THEN
   client:=data.check_client(team,input);
   IF client IS NULL THEN RAISE insufficient_privilege; END IF;
 ELSIF offer->>''extends'' IS NOT NULL THEN
   client:=(SELECT c.customer_id FROM data.domain_check c WHERE c.organization_id=team AND c.number=(offer->>''extends'')::integer AND data.check_visible(c));
 END IF;'),
   ('jobs.accept_check(uuid,uuid,integer,integer,text)','data.check_site(team,o.workspace_id,true)','data.check_site(team,o.workspace_id,true,CASE o.kind WHEN ''links'' THEN ''backlinks'' ELSE ''visibility'' END)'),
   ('jobs.accept_check(uuid,uuid,integer,integer,text)','-- The offer names the customer who pays.',
    'OR (o.workspace_id IS NULL AND o.input->>''customer'' IS NOT NULL AND o.customer_id IS DISTINCT FROM data.check_client(team,o.input))
   -- The offer names the customer who pays.'),
   -- Rows and figures reach a program only with the agreement for its way.
   ('data.read_check_page(uuid,integer,text,integer)','AND data.check_visible(c)',
    'AND data.check_visible(c) AND (app.channel()=''app'' OR data.check_page_released(c,p))'),
   ('data.list_checks(uuid,integer,integer,uuid,text,integer)','WHERE p.check_id=x.id AND p.figures IS NOT NULL',
    'WHERE p.check_id=x.id AND p.figures IS NOT NULL AND (app.channel()=''app'' OR data.check_page_released((SELECT s FROM data.domain_check s WHERE s.id=x.id),p))'),
   ('data.list_checks(uuid,integer,integer,uuid,text,integer)','''domain'',x.domain,','''domain'',x.domain,''customer'',x.customer_id,'),
   -- A connection may take a check over into a website it covers.
   ('data.adopt_check(uuid,integer,uuid)','a.binding=''user:''||a.actor AND a.writable',
    '(a.binding=''user:''||a.actor OR app.grant_opens(w,''backlinks'')) AND a.writable'),
   ('data.adopt_check(uuid,integer,uuid)','IF copied>0 THEN PERFORM app.changed(w); END IF;',
    'UPDATE data.domain_check SET customer_id=client WHERE id=c.id AND customer_id IS NULL;
 IF copied>0 THEN PERFORM app.changed(w); END IF;'),
   -- Row share would wait for itself when the customer is written.
   ('data.adopt_check(uuid,integer,uuid)','AND number=n FOR SHARE','AND number=n FOR UPDATE'),
   -- A connection with the right to delete, or to write for the way back, in the area a thing is
   -- named after. The area decides in its find function which things the connection may name.
   ('app.trash_allows(uuid,uuid,app.trash_kind,boolean)','WHERE p.granted_site IS NULL AND m.organization_id=team',
    'WHERE (p.granted_site IS NULL OR (app.grant_opens_team(team,k.feature) AND app.config(''credential'')::jsonb->>''right'' IN (''delete'',''write'')
       AND app.config(''credential'')::jsonb->>''area''=split_part(k.kind,''.'',1))) AND m.organization_id=team'),
   -- Whoever manages websites may take away a check they can read, as before.
   ('app.trash_allows(uuid,uuid,app.trash_kind,boolean)','(m.level=''manage'' AND m.scope=''all'')',
    '(m.level=''manage'' AND (m.scope=''all'' OR k.kind=''backlinks.check''))')
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;

-- The trash names a check by its number, as people and programs do.
UPDATE app.trash_entry t SET item=c.number::text FROM data.domain_check c
WHERE t.kind='backlinks.check' AND t.organization_id=c.organization_id AND t.item=c.id::text;
CREATE OR REPLACE FUNCTION data.check_visible(c data.domain_check) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.check_readable(c) AND NOT (c.kind='links' AND app.in_trash(c.organization_id,'backlinks.check',c.number::text))
$$;
CREATE OR REPLACE FUNCTION data.find_link_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.domain||', '||to_char(to_timestamp(c.created_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') FROM data.domain_check c
 WHERE c.organization_id=team AND c.kind='links' AND c.number::text=item AND data.check_readable(c)
   AND (app.channel()='app' OR app.config('credential')::jsonb->>'right'='delete' OR app.in_trash(team,'backlinks.check',item))
$$;
CREATE OR REPLACE FUNCTION data.park_link_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'conflict' FROM data.domain_check c WHERE c.organization_id=team AND c.number::text=item AND c.state='running'
$$;
CREATE OR REPLACE FUNCTION data.erase_link_check(team uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.domain_check c WHERE c.organization_id=team AND c.kind='links' AND c.number::text=item
$$;

-- ------------------------------------------------------------ one saved day of links

-- The saved lists of one day as the trash names them, with the documents behind each. With a key
-- only those of that part of the domain. Replaces deleting them at once.
DROP FUNCTION data.erase_link_state(uuid,text[],text,text);
CREATE FUNCTION data.link_state_items(w uuid,targets text[],day text,part_key text) RETURNS TABLE(item text,documents integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH lists AS (
   SELECT coalesce(o.delivery,o.document_id)::text AS item,count(DISTINCT d.id)::integer AS documents FROM data.domain_visible(w) v
   JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.workspace_id=w AND o.erased_at IS NULL
     AND CASE WHEN part_key IS NULL THEN o.kind IN ('linkReport','marketLinks','targetLinkReport')
       ELSE o.kind='targetLinkReport' AND o.target_key=part_key END
   JOIN data.document d ON d.workspace_id=w AND d.id=o.document_id AND d.kind=o.kind
   WHERE v.links GROUP BY 1)
 SELECT l.item,l.documents FROM lists l WHERE $3=(SELECT max(x.observed_day) FROM data.domain_observation x
   WHERE x.workspace_id=w AND x.erased_at IS NULL AND coalesce(x.delivery,x.document_id)::text=l.item) ORDER BY 1
$$;

-- ------------------------------------------------------------ Search Console imports in the trash

CREATE POLICY not_deleted ON data.search_link_import AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT app.in_trash(workspace_id,'backlinks.import',day));
CREATE FUNCTION data.find_link_import(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'Search Console, '||x.day FROM data.search_link_import x WHERE x.workspace_id=w AND x.day=item AND data.market_remover(w,'backlinks.import',item)
$$;
CREATE FUNCTION data.erase_link_import(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.search_link_import x WHERE x.workspace_id=w AND x.day=item
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase) VALUES
 ('backlinks.import','site','backlinks','data.find_link_import','data.erase_link_import');
-- A new import of the same day replaces the one before, also one that lies in the trash.
CREATE FUNCTION data.save_link_import(w uuid,import_day text,content jsonb,domain_count integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'backlinks');
 IF app.channel()='app' AND data.market_manager(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.trash_entry t WHERE t.owner=w AND t.kind='backlinks.import' AND t.item=import_day;
 INSERT INTO data.search_link_import(workspace_id,day,body,domains,created_at,created_by)
 VALUES(w,import_day,content,domain_count,floor(extract(epoch FROM clock_timestamp())*1000),app.config('actor'))
 ON CONFLICT ON CONSTRAINT search_link_import_pk DO UPDATE SET body=excluded.body,domains=excluded.domains,
   created_at=excluded.created_at,created_by=excluded.created_by;
END $$;

-- ------------------------------------------------------------ link checks

-- A saved address without its query is another page. That is no failed visit and gets its own reason.
ALTER TABLE data.link_check_row DROP CONSTRAINT link_check_row_bound,
 ADD CONSTRAINT link_check_row_bound CHECK (place BETWEEN 1 AND 500 AND length(host) BETWEEN 3 AND 253
   AND length(source)<=2100 AND length(target)<=2100 AND length(anchor)<=300 AND length(now_target)<=2100
   AND length(now_anchor)<=300 AND status BETWEEN 100 AND 599 AND attempts BETWEEN 0 AND 3
   AND state IN ('waiting','reading','present','changed','gone','unreachable')
   AND (state IN ('waiting','reading'))=(checked_at IS NULL)
   AND (state='unreachable')=(reason IS NOT NULL)
   AND reason IN ('denied','robots','unreachable','oversize','interrupted','unsupported','busy','dns','redirect','status','address','incomplete')
   AND (state='changed')=(cardinality(changes)>0) AND changes <@ ARRAY['target','anchor','follow']);
-- The free check among everything that runs, with the columns of jobs.work_entries.
CREATE FUNCTION jobs.link_check_entries(w uuid)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,
 grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.id,'linkCheck',CASE c.state WHEN 'complete' THEN 'completed' WHEN 'stopped' THEN 'cancelled' ELSE c.state END,c.created_at,
  c.actor=app.config('actor'),'manual',NULL,
  jsonb_build_object('subject',c.domain,'finishedAt',c.finished_at,'done',n.done,'total',n.total,'maximumCents',0,'chargedCents',0,
   'heldCents',0,'reason',NULL,'cancellable',c.state='running'),
  NULL::uuid,NULL::text,NULL::text
 FROM data.link_check c CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE r.checked_at IS NOT NULL) AS done,count(*) AS total
   FROM data.link_check_row r WHERE r.check_id=c.id) n
 WHERE session_user='cf_app' AND c.workspace_id=w AND app.module_site('backlinks',false)=w
$$;

-- The orders of checks among everything that runs, each under its own ID as a purchase names it. One
-- that a program placed for a website is a run of that website.
CREATE OR REPLACE FUNCTION jobs.check_entries(team uuid,home uuid) RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,
 mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(o.id,c.id),'domainCheck',CASE WHEN x.current THEN CASE WHEN c.state='complete' THEN 'completed' ELSE c.state END
   ELSE CASE jobs.check_result(o) WHEN 'delivered' THEN 'completed' WHEN 'none' THEN 'failed' WHEN 'unclear' THEN 'unresolved' ELSE jobs.check_result(o) END END,
  coalesce(o.accepted_at,c.created_at),coalesce(o.actor,c.actor)=(SELECT p.actor FROM app.identity() p),'manual',NULL,
  jsonb_build_object('subject',c.domain,'number',c.number,'step',c.kind,'finishedAt',CASE WHEN x.current THEN c.finished_at ELSE o.settled_at END,
   'maximumCents',billing.check_limit(o),'chargedCents',CASE WHEN o.payer='wallet' THEN o.charged_cents END,
   'heldCents',CASE WHEN o.state='accepted' THEN billing.check_limit(o) ELSE 0 END,'reason',CASE WHEN x.current THEN c.reason END,
   'cancellable',coalesce(x.current AND c.state='running' AND o.state='accepted' AND o.stopped_at IS NULL,false),
   'stopping',x.current AND c.state='running' AND o.stopped_at IS NOT NULL)
   ||CASE WHEN x.current THEN jsonb_build_object('done',(SELECT count(DISTINCT p.module) FROM data.domain_check_page p WHERE p.check_id=c.id),
     'total',jsonb_array_length(CASE WHEN jsonb_typeof(c.scope->'modules')='array' THEN c.scope->'modules' ELSE '[]' END)) ELSE '{}' END,
  g.id,g.id::text,g.kind
 FROM data.domain_check c LEFT JOIN jobs.check_order o ON o.check_id=c.id AND o.accepted_at IS NOT NULL
 CROSS JOIN LATERAL (SELECT o.id IS NULL OR o.id=c.purchase_id AS current) x
 LEFT JOIN jobs.agent_order l ON l.order_id=o.id AND l.source=billing.check_source(o.kind)
 LEFT JOIN jobs.agent_offer f ON f.id=l.offer_id LEFT JOIN app.access_grant g ON g.id=f.grant_id
 WHERE session_user='cf_app' AND c.organization_id=team AND coalesce(c.workspace_id,o.workspace_id) IS NOT DISTINCT FROM home AND data.check_visible(c)
$$;

REVOKE ALL ON FUNCTION app.site_market(uuid),data.market_manager(uuid),data.market_remover(uuid,text,text),app.connected_customer(),data.market_withheld(uuid,text[]),
 data.saved_list_rows(uuid,text,text[],integer,integer),data.link_state_items(uuid,text[],text,text),data.check_customer(),data.check_client(uuid,jsonb),data.running_checks(uuid,jsonb),data.check_site(uuid,uuid,boolean,text),data.website_delivery(uuid,text,text,boolean,uuid),
 data.reusable_delivery(uuid,text,text,boolean,uuid),data.check_page_released(data.domain_check,data.domain_check_page),data.find_link_import(uuid,text),
 data.erase_link_import(uuid,text),data.save_link_import(uuid,text,jsonb,integer),jobs.link_check_entries(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_market(uuid),data.check_client(uuid,jsonb),data.running_checks(uuid,jsonb),data.reusable_delivery(uuid,text,text,boolean,uuid),data.market_manager(uuid),data.market_withheld(uuid,text[]),data.link_state_items(uuid,text[],text,text),
 data.saved_list_rows(uuid,text,text[],integer,integer),data.save_link_import(uuid,text,jsonb,integer),jobs.link_check_entries(uuid) TO cf_app;
