-- Decisions about the rows of the market views, tasks from chosen keyword gaps, and the trash for
-- saved market lists and for domain checks (docs/domain-profile.md, docs/backlinks.md, ADR 0019).

-- What people think of a linking domain. The marks count in the link profile and the link gaps.
CREATE TABLE data.link_mark (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 domain text NOT NULL,
 flag text,
 note text,
 changed_at bigint NOT NULL,
 changed_by text NOT NULL,
 CONSTRAINT link_mark_pk PRIMARY KEY (workspace_id,domain),
 CONSTRAINT link_mark_bound CHECK (domain=lower(domain) AND length(domain) BETWEEN 3 AND 253
   AND flag IN ('important','ignored') AND length(note) BETWEEN 1 AND 500 AND changed_at>0)
);
-- Keywords of competitors that do not fit the website. They stay out of the gaps.
CREATE TABLE data.keyword_gap_hidden (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 phrase text NOT NULL,
 hidden_at bigint NOT NULL,
 hidden_by text NOT NULL,
 CONSTRAINT keyword_gap_hidden_pk PRIMARY KEY (workspace_id,phrase),
 CONSTRAINT keyword_gap_hidden_bound CHECK (length(phrase) BETWEEN 1 AND 200 AND hidden_at>0)
);
-- A saved list in the trash. Its observation counts as erased meanwhile, so no figure, list or free
-- reuse sees it, and its figures wait here for the way back.
CREATE TABLE data.parked_list (
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL,
 item text NOT NULL,
 metrics jsonb NOT NULL,
 CONSTRAINT parked_list_pk PRIMARY KEY (workspace_id,document_id),
 CONSTRAINT parked_list_document FOREIGN KEY (workspace_id,document_id)
   REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX parked_list_item ON data.parked_list(workspace_id,item);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['link_mark','keyword_gap_hidden','parked_list'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
CREATE POLICY link_mark_read ON data.link_mark FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',false)));
CREATE POLICY link_mark_change ON data.link_mark FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('backlinks',true)));
CREATE POLICY keyword_gap_read ON data.keyword_gap_hidden FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY keyword_gap_change ON data.keyword_gap_hidden FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
GRANT SELECT,INSERT,DELETE ON data.link_mark,data.keyword_gap_hidden TO cf_app;
GRANT UPDATE(flag,note,changed_at,changed_by) ON data.link_mark TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.link_mark','erase','workspace_id=$1',''),
 (2,'data.keyword_gap_hidden','erase','workspace_id=$1',''),
 (3,'data.parked_list','cascade',NULL,'with data.document')) v(n,relation,mode,site,note);

-- Tasks from chosen keywords only competitors rank for, as data.derive_data_work makes them from the
-- strongest ones. known counts those that are or were a task already.
CREATE FUNCTION data.keyword_gap_tasks(w uuid,market_key text,rivals text[],phrases text[])
RETURNS TABLE(created integer,known integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; task uuid; room integer; names text[];
 moment bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'keywords');
 IF cardinality(rivals)>10 THEN RAISE check_violation; END IF;
 SELECT data.market_names(s.domain) INTO STRICT names FROM app.workspace s WHERE s.id=w;
 SELECT 200-count(*) INTO room FROM data.work_package p WHERE p.workspace_id=w AND p.decision IS NULL;
 created:=0; known:=0;
 FOR c IN
   WITH wanted AS (SELECT DISTINCT lower(x) AS phrase FROM unnest(phrases) x), lists AS (
     SELECT DISTINCT ON (x.body#>>'{report,rival}') x.id,x.body,x.body#>>'{report,rival}' AS rival FROM data.document x
     WHERE x.workspace_id=w AND x.kind='domainReport' AND x.body#>>'{report,type}'='gap'
       AND x.body#>>'{report,rival}'=ANY(rivals) AND x.body->>'domain'=ANY(names)
       AND lower(x.body#>>'{market,market}')||'-'||(x.body#>>'{market,language}')=$2
       AND data.data_day(x.body) IS NOT NULL AND data.expiry(data.data_day(x.body))>moment
       AND NOT data.domain_parked(w,x.id)
       AND (x.body->>'delivery' IS DISTINCT FROM 'purchase' OR data.market_local(w,x.id))
     ORDER BY x.body#>>'{report,rival}',x.body->>'date' DESC,x.updated_at DESC,x.id)
   -- One task per keyword, about the competitor who stands highest.
   SELECT DISTINCT ON (q.phrase) q.phrase,l.id,l.rival,l.body->'market' AS market,data.data_day(l.body) AS day,g.row AS row
   FROM lists l CROSS JOIN LATERAL jsonb_array_elements(l.body#>'{report,rows}') g(row)
   JOIN wanted q ON q.phrase=lower(g.row->>'phrase')
   WHERE jsonb_typeof(g.row->'position')='number'
   ORDER BY q.phrase,(g.row->>'position')::int,l.rival
 LOOP
   IF EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=ANY(ARRAY(
     SELECT data.data_fingerprint(jsonb_build_array('data','gap',r,c.market,c.phrase)) FROM unnest(rivals) r))) THEN
     known:=known+1;
     CONTINUE;
   END IF;
   EXIT WHEN room<=0;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),data.data_fingerprint(jsonb_build_array('data','gap',c.rival,c.market,c.phrase)),moment)
   RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,'gap',true,c.day,data.expiry(c.day),'baseline',NULL,c.id,jsonb_build_object('source','gap',
     'keyword',c.row->>'phrase','rival',c.rival,'url',data.data_page(c.row->>'url'),'position',(c.row->>'position')::int,
     'volume',CASE WHEN jsonb_typeof(c.row#>'{stats,volume}')='number' THEN (c.row#>>'{stats,volume}')::bigint END));
   created:=created+1; room:=room-1;
 END LOOP;
 IF created>0 THEN PERFORM app.changed(w); END IF;
 RETURN NEXT;
END $$;

-- ------------------------------------------------------------ saved market lists in the trash

CREATE FUNCTION data.domain_parked(w uuid,doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.parked_list p WHERE p.workspace_id=w AND p.document_id=doc)
$$;
CREATE POLICY parked_lists ON data.document AS RESTRICTIVE FOR SELECT TO cf_app
 USING (kind NOT IN ('domainSnapshot','domainReport','marketLinks','linkReport','targetReport','targetLinkReport')
   OR NOT data.domain_parked(workspace_id,id));

-- The saved lists of this website, not those of others of the customer. All pages of one delivery are
-- one list, as in data.domain_lists.
CREATE FUNCTION data.saved_lists(w uuid,labels text[])
RETURNS TABLE(item text,domain text,modules text[],market_key text,rival text,target_key text,day text,rows bigint,
 fetched_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(o.delivery,o.document_id)::text,p.domain,array_agg(DISTINCT o.module ORDER BY o.module),
   min(o.market_key),min(o.rival),min(o.target_key),max(o.observed_day),sum(o.rows)::bigint,max(o.fetched_at)
 FROM data.domain_visible(w) v JOIN data.domain_observation o ON o.workspace_id=w AND o.kind=ANY(labels)
 JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=v.organization_id AND p.customer_id=v.customer_id
 WHERE o.erased_at IS NULL AND o.compacted_at IS NULL AND data.market_source(w,o)
   AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
 GROUP BY coalesce(o.delivery,o.document_id),p.domain
 ORDER BY max(o.observed_day) DESC,max(o.fetched_at) DESC,1 LIMIT 2000
$$;

CREATE FUNCTION data.list_documents(w uuid,item text,labels text[]) RETURNS SETOF data.document
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.* FROM data.document d WHERE d.workspace_id=w AND d.kind=ANY(labels) AND d.id IN (
   SELECT o.document_id FROM data.domain_observation o WHERE o.workspace_id=w AND o.erased_at IS NULL
     AND coalesce(o.delivery,o.document_id)::text=$2
   UNION SELECT p.document_id FROM data.parked_list p WHERE p.workspace_id=w AND p.item=$2)
$$;
CREATE FUNCTION data.find_list(w uuid,item text,labels text[]) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(d.body->>'domain')||', '||max(d.body->>'date') FROM data.list_documents(w,item,labels) d
 WHERE app.preferences(w)->>'canManage'='true'
$$;
-- After the 30 days, with the same receipts as a deletion by hand (data.erase_document).
CREATE FUNCTION data.erase_list(w uuid,item text,labels text[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE d record; receipt text;
BEGIN
 -- Its figures left the profile when it went into the trash.
 PERFORM set_config('cf.domain_rebuild','later',true);
 FOR d IN SELECT x.id,x.kind,x.version FROM data.list_documents(w,item,labels) x ORDER BY x.id LOOP
   DELETE FROM data.document WHERE workspace_id=w AND id=d.id;
   receipt:=encode(sha256(convert_to('document:'||w::text||':'||d.id::text,'UTF8')),'hex');
   INSERT INTO app.erasure(digest,erased_at)
   SELECT v,floor(extract(epoch FROM clock_timestamp())*1000) FROM unnest(ARRAY[receipt,
     encode(sha256(convert_to('erase:'||receipt||':'||d.kind||':'||d.version::text,'UTF8')),'hex')]) v ON CONFLICT DO NOTHING;
 END LOOP;
 PERFORM set_config('cf.domain_rebuild','',true);
END $$;
CREATE FUNCTION data.find_market_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.find_list(w,item,ARRAY['domainSnapshot','domainReport','targetReport'])
$$;
CREATE FUNCTION data.erase_market_list(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.erase_list(w,item,ARRAY['domainSnapshot','domainReport','targetReport'])
$$;
CREATE FUNCTION data.find_link_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.find_list(w,item,ARRAY['linkReport','marketLinks','targetLinkReport'])
$$;
CREATE FUNCTION data.erase_link_list(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.erase_list(w,item,ARRAY['linkReport','marketLinks','targetLinkReport'])
$$;
CREATE FUNCTION data.park_list(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE pid uuid; profiles uuid[];
BEGIN
 INSERT INTO data.parked_list(workspace_id,document_id,item,metrics)
 SELECT w,o.document_id,$2,coalesce((SELECT jsonb_agg(to_jsonb(m)) FROM data.domain_metric m WHERE m.observation_id=o.id),'[]')
 FROM data.domain_observation o WHERE o.workspace_id=w AND o.erased_at IS NULL AND o.compacted_at IS NULL
   AND coalesce(o.delivery,o.document_id)::text=$2;
 DELETE FROM data.domain_metric m USING data.domain_observation o,data.parked_list p
 WHERE m.observation_id=o.id AND o.workspace_id=w AND o.document_id=p.document_id AND p.workspace_id=w AND p.item=$2;
 WITH gone AS (
   UPDATE data.domain_observation o SET erased_at=floor(extract(epoch FROM clock_timestamp())*1000)
   FROM data.parked_list p WHERE o.workspace_id=w AND o.document_id=p.document_id AND p.workspace_id=w AND p.item=$2
   RETURNING o.profile_id)
 SELECT array_agg(DISTINCT g.profile_id) INTO profiles FROM gone g;
 FOREACH pid IN ARRAY coalesce(profiles,'{}') LOOP PERFORM data.domain_rebuild(pid); END LOOP;
 RETURN NULL;
END $$;
CREATE FUNCTION data.unpark_list(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.parked_list; o data.domain_observation; pid uuid; profiles uuid[]:='{}';
BEGIN
 FOR p IN SELECT * FROM data.parked_list x WHERE x.workspace_id=w AND x.item=$2 ORDER BY x.document_id LOOP
   DELETE FROM data.parked_list x WHERE x.workspace_id=w AND x.document_id=p.document_id;
   UPDATE data.domain_observation x SET erased_at=NULL WHERE x.workspace_id=w AND x.document_id=p.document_id RETURNING * INTO o;
   IF FOUND THEN
     INSERT INTO data.domain_metric(observation_id,profile_id,metric,market_key,day,value)
     SELECT o.id,o.profile_id,m.metric,m.market_key,m.day,m.value
     FROM jsonb_populate_recordset(NULL::data.domain_metric,p.metrics) m ON CONFLICT DO NOTHING;
   ELSE
     -- The website changed its customer meanwhile. The list joins the profile of the new one.
     PERFORM data.domain_observe(w,p.document_id);
     SELECT * INTO o FROM data.domain_observation x WHERE x.workspace_id=w AND x.document_id=p.document_id;
   END IF;
   IF o.profile_id IS NOT NULL THEN profiles:=array_append(array_remove(profiles,o.profile_id),o.profile_id); END IF;
 END LOOP;
 FOREACH pid IN ARRAY profiles LOOP PERFORM data.domain_rebuild(pid); END LOOP;
 RETURN NULL;
END $$;

-- ------------------------------------------------------------ domain checks in the trash

-- Moved out of data.check_visible without a change. The trash still finds what the lists leave out.
DO $change$
DECLARE definition text:=pg_get_functiondef('data.check_visible(data.domain_check)'::regprocedure);
BEGIN
 IF cardinality(string_to_array(definition,'FUNCTION data.check_visible('))<>2 THEN RAISE EXCEPTION 'Unexpected check marker'; END IF;
 EXECUTE replace(definition,'FUNCTION data.check_visible(','FUNCTION data.check_readable(');
END $change$;
CREATE OR REPLACE FUNCTION data.check_visible(c data.domain_check) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.check_readable(c) AND NOT (c.kind='links' AND app.in_trash(c.organization_id,'backlinks.check',c.id::text))
$$;
CREATE FUNCTION data.find_link_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.domain||', '||to_char(to_timestamp(c.created_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') FROM data.domain_check c
 WHERE c.organization_id=team AND c.kind='links' AND c.id::text=item AND data.check_readable(c)
$$;
-- A running check is still being paid and filled.
CREATE FUNCTION data.park_link_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'conflict' FROM data.domain_check c WHERE c.organization_id=team AND c.id::text=item AND c.state='running'
$$;
CREATE FUNCTION data.erase_link_check(team uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.domain_check c WHERE c.organization_id=team AND c.kind='links' AND c.id::text=item
$$;

INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('domains.snapshot','site','keywords','data.find_market_list','data.erase_market_list','data.park_list','data.unpark_list'),
 ('backlinks.snapshot','site','backlinks','data.find_link_list','data.erase_link_list','data.park_list','data.unpark_list'),
 ('backlinks.check','organization','backlinks','data.find_link_check','data.erase_link_check','data.park_link_check',NULL);

-- ------------------------------------------------------------ files

-- The rule of data.market_export for any saved list: a file may hold only what the customer owns
-- or what its purchase releases for files.
CREATE FUNCTION data.lists_released(w uuid,docs uuid[]) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; local boolean;
BEGIN
 IF w IS NULL OR app.config('site')::uuid IS DISTINCT FROM w OR app.permits(w,false) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 local:=app.service_mode()='selfhost' AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session';
 RETURN cardinality(docs)=0 OR (SELECT count(DISTINCT o.document_id)=(SELECT count(DISTINCT x) FROM unnest(docs) x)
     AND bool_and(local OR o.source='library' OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE)
   FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(docs)
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient AND o.erased_at IS NULL
     AND o.compacted_at IS NULL AND data.market_source(w,o)) IS TRUE;
END $$;
-- The same for the pages of one part of a domain check. NULL: not visible.
CREATE FUNCTION data.check_released(team uuid,n integer,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (app.service_mode()='selfhost' AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session')
   OR NOT EXISTS(SELECT FROM data.domain_check_page p LEFT JOIN LATERAL jobs.page_order(c,p) f ON true
     LEFT JOIN jobs.check_order o ON o.id=f.check_order LEFT JOIN jobs.market_order j ON j.id=f.market_order
     WHERE p.check_id=c.id AND p.module=wanted AND CASE
       WHEN o.id IS NOT NULL THEN o.simulated OR billing.supplier_permitted(team,o.workspace_id,o.epoch,o.scope_key,
         billing.check_product(o.kind),'export',team)
       WHEN j.id IS NOT NULL THEN billing.market_receipt(j,j.workspace_id,'export',j.customer_id) END IS NOT TRUE)
 FROM data.domain_check c WHERE c.organization_id=team AND c.number=n AND c.kind='links' AND data.check_visible(c)
$$;

-- Everything that reads a market document without its observation leaves parked lists out too.
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.data_candidates(uuid,text,bigint)','x.workspace_id=w AND x.kind=''domainReport''',
    'x.workspace_id=w AND NOT data.domain_parked(w,x.id) AND x.kind=''domainReport'''),
   ('data.data_candidates(uuid,text,bigint)','x.workspace_id=w AND x.kind=''linkReport''',
    'x.workspace_id=w AND NOT data.domain_parked(w,x.id) AND x.kind=''linkReport'''),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)','x.workspace_id=w AND x.kind=''domainReport''',
    'x.workspace_id=w AND NOT data.domain_parked(w,x.id) AND x.kind=''domainReport'''),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)','x.workspace_id=w AND x.kind=''linkReport''',
    'x.workspace_id=w AND NOT data.domain_parked(w,x.id) AND x.kind=''linkReport'''),
   ('data.market_readable(data.document)','SELECT d.body->>''delivery''',
    'SELECT NOT data.domain_parked(d.workspace_id,d.id) AND d.body->>''delivery'''),
   ('data.market_readable(data.document)','OR billing.market_permitted(',
    'OR NOT data.domain_parked(d.workspace_id,d.id) AND billing.market_permitted('),
   ('jobs.saved_market(uuid,jsonb)','WHERE d.workspace_id=w AND','WHERE d.workspace_id=w AND NOT data.domain_parked(w,d.id) AND'),
   ('jobs.latest_market(uuid,text,text,uuid)','AND d.id=j.document_id AND','AND d.id=j.document_id AND NOT data.domain_parked(w,d.id) AND'),
   ('data.domain_moved()','ORDER BY body->>''date''','AND NOT data.domain_parked(NEW.id,id) ORDER BY body->>''date'''),
   ('data.adopt_check(uuid,integer,uuid)','THEN ''erased'' END;','THEN ''erased'' WHEN data.domain_parked(w,doc) THEN ''erased'' END;')
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected parked list marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;

REVOKE ALL ON FUNCTION data.keyword_gap_tasks(uuid,text,text[],text[]),data.domain_parked(uuid,uuid),
 data.saved_lists(uuid,text[]),data.list_documents(uuid,text,text[]),data.find_list(uuid,text,text[]),
 data.erase_list(uuid,text,text[]),data.find_market_list(uuid,text),data.erase_market_list(uuid,text),
 data.find_link_list(uuid,text),data.erase_link_list(uuid,text),data.park_list(uuid,text),data.unpark_list(uuid,text),
 data.check_readable(data.domain_check),data.find_link_check(uuid,text),data.park_link_check(uuid,text),
 data.erase_link_check(uuid,text),data.lists_released(uuid,uuid[]),data.check_released(uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.keyword_gap_tasks(uuid,text,text[],text[]),data.domain_parked(uuid,uuid),
 data.saved_lists(uuid,text[]),data.lists_released(uuid,uuid[]),data.check_released(uuid,integer,text) TO cf_app;
GRANT EXECUTE ON FUNCTION data.domain_parked(uuid,uuid) TO cf_worker;
