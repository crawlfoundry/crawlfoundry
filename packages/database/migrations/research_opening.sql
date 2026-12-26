-- Keywords and keyword research for programs (docs/adr/0020-agent-access.md).
-- '' opens what has no module of its own: the trash and files. A research starts from search
-- queries too, which need the right to read Search Console besides (discovery-sources.ts).
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('keywords','read',''),('keywords','write',''),
 ('keywords','delete','keywords'),('keywords','delete',''),
 ('research','read','keywords'),('research','read','competition'),('research','read','googleSearch'),('research','read',''),
 ('research','write','keywords'),('research','write',''),
 ('research','run','keywords'),('research','run','googleSearch'),
 ('research','delete','keywords'),('research','delete','');

-- ------------------------------------------------------------ who paid

-- The fingerprint of the supplier account behind a research, as installationAccount in the server
-- builds it. New purchases name it. An older one of this installation is known as long as its
-- account is still stored here with the same login.
CREATE FUNCTION billing.discovery_account(plan jsonb) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(plan#>>'{binding,accountHash}',plan->>'account',(
   SELECT encode(sha256(convert_to('["dataforseo/installation/v1",'||to_json(p.id)||','||to_json(p.login)||']','UTF8')),'hex')
   FROM (SELECT grant_id::text AS id,settings->>'login' AS login FROM app.provider_setting WHERE kind='dataforseo'
     UNION ALL SELECT profile->>'grant_id',profile#>>'{settings,login}' FROM app.provider_shelf) p
   WHERE p.id=plan#>>'{binding,grantId}' LIMIT 1))
$$;
-- It outlives a deleted research, because the figures the research bought stay with the website.
CREATE OR REPLACE VIEW billing.discovery_live WITH (security_invoker=true) AS
 SELECT id,organization_id,workspace_id,customer_id,kind,accepted_at,finished_at,state,
   maximum_cents,charged_cents,held_cents,held_until,(progress->>'confirmedEur')::numeric AS confirmed,
   CASE WHEN kind<>'fanout' THEN billing.discovery_account(plan) END AS account_hash
 FROM data.discovery_task WHERE kind<>'collect' AND accepted_at IS NOT NULL;
ALTER TABLE billing.discovery_archive ADD COLUMN account_hash text;

-- What the website bought and may not hand out on this way, with the moment after which nothing of
-- it can have reached the figures of a research. Those come from research itself, from saved
-- keywords and from domain lists, which a research reuses for up to 30 days.
CREATE FUNCTION billing.discovery_uncovered(w uuid) RETURNS TABLE(source text,until_ms bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH bought AS MATERIALIZED (
   SELECT x.source,x.organization_id,x.epoch,x.account,x.product,max(coalesce(x.at,9007199254740991)) AS until_ms FROM (
     SELECT d.kind AS source,d.organization_id,i.epoch,d.account_hash AS account,'keywordDiscovery' AS product,d.finished_at AS at
      FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d CROSS JOIN app.installation i
      WHERE d.workspace_id=w AND d.kind IN ('metrics','related','competitor')
     UNION ALL SELECT CASE WHEN o.plan#>>'{quote,kind}'='metrics' THEN 'saved' ELSE 'serp_related' END,o.organization_id,o.epoch,
       o.scope_key,billing.keyword_product(o.plan#>>'{quote,kind}'),o.settled_at
      FROM jobs.keyword_order o WHERE o.workspace_id=w AND o.accepted_at IS NOT NULL AND o.delivered>0
       AND o.plan#>'{quote,simulated}' IS DISTINCT FROM 'true'::jsonb
     UNION ALL SELECT 'domains',o.organization_id,o.epoch,o.scope_key,o.kind,o.settled_at+2678400000
      FROM jobs.market_order o WHERE o.workspace_id=w AND o.kind='domainSnapshot' AND o.state='complete'
       AND o.plan->'simulated' IS DISTINCT FROM 'true'::jsonb) x
   GROUP BY x.source,x.organization_id,x.epoch,x.account,x.product)
 SELECT b.source,max(b.until_ms) FROM bought b CROSS JOIN (SELECT app.market_recipient(w,app.channel()) AS id) t
 WHERE b.account IS NULL OR billing.supplier_permitted(b.organization_id,w,b.epoch,b.account,b.product,app.channel(),t.id) IS NOT TRUE
 GROUP BY b.source
$$;

-- ------------------------------------------------------------ what stays in the app

-- Sources of a research this program may not see. 'ranking' is no source of a keyword but of the
-- own position next to it. Search Console has a right of its own.
CREATE FUNCTION data.discovery_withheld() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' THEN '{}' ELSE ARRAY(
   SELECT CASE u.source WHEN 'domains' THEN 'competitor' ELSE u.source END
    FROM billing.discovery_uncovered(s.id) u WHERE u.source IN ('related','competitor','domains','serp_related')
   UNION SELECT 'ranking' WHERE 'serp'=ANY(jobs.withheld_keyword_data(s.id))
   UNION SELECT 'search_console' WHERE app.grant_allows(s.id,'search_console','read') IS NOT TRUE) END
 FROM (SELECT app.module_site('keywords',false) AS id) s
$$;
-- Figures measured after this moment may leave.
CREATE FUNCTION data.discovery_free_after() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' THEN 0 ELSE coalesce((SELECT max(u.until_ms)
   FROM billing.discovery_uncovered(app.module_site('keywords',false)) u WHERE u.source<>'serp_related'),0) END
$$;
-- Figures the website entered itself. They may always leave.
CREATE FUNCTION data.discovery_own() RETURNS TABLE(market text,language text,key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT m.market,m.language,m.key FROM data.keyword k
 JOIN data.keyword_reading r ON r.workspace_id=k.workspace_id AND r.keyword_id=k.id AND r.kind='metrics' AND r.source IN ('manual','file')
 JOIN data.discovery_metric m ON m.workspace_id=k.workspace_id AND m.market=k.market AND m.language=k.language
   AND m.key=data.rank_fold(k.normalized) AND m.measured_at=r.observed_at
 WHERE k.workspace_id=app.module_site('keywords',false) AND billing.discovery_import(m)
$$;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_candidate','discovery_fanout','discovery_metric','discovery_run','discovery_task','discovery_topic'] LOOP
   EXECUTE format('DROP POLICY shared_only_in_app ON data.%I',name);
 END LOOP;
END $$;
-- A keyword that came from one free source stays, without the names of the others (data.discovery_item).
CREATE POLICY shared_candidate ON data.discovery_candidate AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app' OR NOT sources <@ (SELECT data.discovery_withheld()));
CREATE POLICY shared_metric ON data.discovery_metric AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app' OR measured_at>(SELECT data.discovery_free_after())
   OR (market,language,key) IN (SELECT o.market,o.language,o.key FROM data.discovery_own() o));
-- AI models answer with the own access of the installation. Answers of the search engine are bought.
CREATE POLICY shared_fanout ON data.discovery_fanout AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app' OR provider NOT IN ('google_ai_overview','google_ai_mode'));
-- What every reader uses instead of the table.
CREATE VIEW data.discovery_item WITH (security_invoker=true) AS
 SELECT c.run_id,c.workspace_id,c.key,c.phrase,c.words,c.question,
  CASE WHEN (SELECT data.discovery_withheld())='{}' THEN c.sources
    ELSE ARRAY(SELECT s FROM unnest(c.sources) WITH ORDINALITY x(s,n) WHERE s<>ALL((SELECT data.discovery_withheld())::text[]) ORDER BY n) END AS sources,
  CASE WHEN (SELECT data.discovery_withheld())='{}' THEN c.provenance
    ELSE (SELECT coalesce(jsonb_agg(e ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(c.provenance) WITH ORDINALITY x(e,n)
      WHERE e->>'source'<>ALL((SELECT data.discovery_withheld())::text[])) END AS provenance,
  c.created_at,c.saved,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c."position" END AS "position",
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_url END AS position_url,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_source END AS position_source,
  c.topic,c.terms
 FROM data.discovery_candidate c;
-- What a program misses in one research, or without a number in the figures of the website:
-- keywords, figures, positions, search_console.
CREATE FUNCTION data.discovery_gaps(run uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH g AS MATERIALIZED (SELECT app.module_site('keywords',false) AS w,data.discovery_withheld() AS held,data.discovery_free_after() AS free),
 c AS MATERIALIZED (SELECT c.*,d.market,d.language FROM g JOIN data.discovery_run d ON d.workspace_id=g.w AND d.id=run AND NOT d.removed
   JOIN data.discovery_candidate c ON c.workspace_id=d.workspace_id AND c.run_id=d.id WHERE app.channel()<>'app')
 SELECT ARRAY(
  SELECT 'keywords' FROM g WHERE EXISTS(SELECT FROM c WHERE c.sources <@ g.held AND NOT 'search_console'=ANY(c.sources))
  UNION ALL SELECT 'figures' FROM g WHERE app.channel()<>'app' AND g.free>0 AND CASE WHEN run IS NULL
    THEN EXISTS(SELECT FROM data.discovery_metric m WHERE m.workspace_id=g.w AND m.measured_at<=g.free)
    ELSE EXISTS(SELECT FROM c JOIN data.discovery_metric m ON m.workspace_id=c.workspace_id AND m.market=c.market
      AND m.language=c.language AND m.key=c.key WHERE m.measured_at<=g.free) END
  UNION ALL SELECT 'positions' FROM g WHERE 'ranking'=ANY(g.held) AND EXISTS(SELECT FROM c WHERE c.position_source='ranking')
  UNION ALL SELECT 'search_console' FROM g WHERE 'search_console'=ANY(g.held)
    AND EXISTS(SELECT FROM c WHERE c.position_source='search_console' OR 'search_console'=ANY(c.sources)))
$$;
-- Figures of a research that were copied to a saved keyword follow the same rule there.
CREATE FUNCTION data.discovery_copy_open(w uuid,term uuid,measured_at bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT measured_at>data.discovery_free_after() OR billing.discovery_reading_free(w,term,measured_at)
$$;
CREATE POLICY shared_copy ON data.keyword_reading AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app' OR kind<>'metrics' OR source<>'file' OR data.discovery_copy_open(workspace_id,keyword_id,observed_at));
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.keyword_source_metrics(uuid,uuid[],boolean)','     AND (r.source<>''provider'' OR j.state IN (''completed'',''partial'',''unresolved''))','     AND (r.source<>''provider'' OR j.state IN (''completed'',''partial'',''unresolved''))
     AND ((SELECT app.channel())=''app'' OR r.source<>''file'' OR data.discovery_copy_open(w,r.original,r.observed_at))'),
  -- Suggestions while typing only count against a limit, so the right to read is enough.
  ('data.take_discovery_usage(uuid,integer,text)','IF app.module_site(''keywords'',true) IS DISTINCT FROM w OR who',
   'IF app.module_site(''keywords'',kind<>''live'' OR app.channel()=''app'') IS DISTINCT FROM w OR who'),
  ('jobs.withheld_keyword_data(uuid)','   UNION ALL SELECT ''local'' FROM','   UNION ALL SELECT ''metrics'' FROM (SELECT data.discovery_free_after() AS free) f
     WHERE f.free>0 AND EXISTS(SELECT FROM data.discovery_metric m WHERE m.workspace_id=w AND m.measured_at<=f.free)
   UNION ALL SELECT ''local'' FROM')) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;
-- Of these phrases (data.rank_fold) the ones whose figures exist but may not leave.
CREATE FUNCTION data.discovery_held(m text,l text,keys text[]) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH g AS MATERIALIZED (SELECT app.module_site('keywords',false) AS w,data.discovery_free_after() AS free,
   ARRAY(SELECT jobs.shared_keyword_orders(app.module_site('keywords',false))) AS orders WHERE app.channel()<>'app')
 SELECT ARRAY(SELECT d.key FROM g JOIN data.discovery_metric d ON d.workspace_id=g.w AND d.market=m AND d.language=l
    AND d.key=ANY(keys) AND d.measured_at<=g.free
    WHERE NOT EXISTS(SELECT FROM data.discovery_own() o WHERE (o.market,o.language,o.key)=(m,l,d.key))
  UNION SELECT data.rank_fold(k.normalized) FROM g JOIN data.keyword k ON k.workspace_id=g.w AND k.market=m AND k.language=l
    AND k.location='' AND data.rank_fold(k.normalized)=ANY(keys) AND k.removal IS NULL
    JOIN data.keyword_reading r ON r.workspace_id=k.workspace_id AND r.keyword_id=k.id AND r.kind='metrics'
    WHERE (r.source='provider' AND r.order_id<>ALL(g.orders)) OR (r.source='file' AND NOT data.discovery_copy_open(g.w,k.id,r.observed_at)))
$$;
-- How full a research is, also with keywords the asking program does not see.
CREATE FUNCTION data.discovery_size(run uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)::integer FROM data.discovery_candidate c WHERE c.run_id=run
   AND c.workspace_id=CASE session_user WHEN 'cf_worker' THEN data.discovery_lease_site() ELSE app.module_site('keywords',false) END
$$;

-- ------------------------------------------------------------ files

-- For a connection the file is the answer of the same program. Its rows already follow the
-- agreements for that way, so nothing is left to hold back.
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.discovery_csv(uuid,uuid,text[])',' SELECT key FROM (',' SELECT c.key FROM data.discovery_candidate c WHERE app.channel()<>''app''
   AND w=app.module_site(''keywords'',false) AND c.workspace_id=w AND c.run_id=$2 AND c.key=ANY(keys)
 UNION ALL SELECT key FROM ('),
  ('data.discovery_csv(uuid,uuid,text[])',' ) allowed',' ) allowed WHERE app.channel()=''app'''),
  ('data.keyword_csv(uuid,uuid[])','   AND (
     (app.service_mode()=''selfhost''','   AND (app.channel()<>''app'' OR
     (app.service_mode()=''selfhost''')) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- ------------------------------------------------------------ trash

-- A person who manages the website, or a connection with the right to delete. Bringing something
-- back is a change like any other, so there the right to edit is enough.
DROP FUNCTION data.trash_manages(uuid);
CREATE FUNCTION data.trash_manages(w uuid,parked boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.preferences(w)->>'canManage'='true'
   ELSE app.grant_opens(w,'keywords') AND app.config('credential')::jsonb->>'right'=ANY(CASE WHEN parked THEN ARRAY['delete','write'] ELSE ARRAY['delete'] END) END,false)
$$;
CREATE OR REPLACE FUNCTION data.trash_find_keyword(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE count(*) WHEN 1 THEN min(k.phrase) ELSE count(*)||' Keywords' END FROM data.keyword k
 WHERE k.workspace_id=w AND (k.removal=data.trash_uuid(item) OR (k.removal IS NULL AND k.id=data.trash_uuid(item)))
 HAVING count(*)>0 AND data.trash_manages(w,bool_and(k.removal IS NOT NULL))
$$;
CREATE OR REPLACE FUNCTION data.trash_find_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(l.removed_name,l.name) FROM data.keyword_list l
 WHERE l.workspace_id=w AND l.id=data.trash_uuid(item) AND data.trash_manages(w,l.removed_name IS NOT NULL)
$$;
-- Whoever may edit the website deletes a saved view, as before.
CREATE OR REPLACE FUNCTION data.trash_find_view(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(v.removed_name,v.name) FROM data.keyword_saved_view v WHERE v.workspace_id=w AND v.id=data.trash_uuid(item)
   AND (app.channel()='app' OR data.trash_manages(w,v.removed_name IS NOT NULL))
$$;
CREATE OR REPLACE FUNCTION data.trash_find_run(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT left(coalesce(r.name,(SELECT string_agg(seed,', ' ORDER BY n) FROM jsonb_array_elements_text(r.seeds) WITH ORDINALITY x(seed,n))),200)
 FROM data.discovery_run r WHERE r.workspace_id=w AND r.id=data.trash_uuid(item) AND data.trash_manages(w,r.removed)
$$;

-- A paid schedule measures whatever is watched, so a program never switches that on. A keyword it
-- brings back is not watched any more, also when it deleted it itself.
CREATE OR REPLACE FUNCTION data.trash_restore_keyword(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword SET removal=NULL,tracked=removed_tracked AND app.channel()='app',removed_tracked=NULL,version=version+1
 WHERE workspace_id=w AND removal=data.trash_uuid(item);
 SELECT NULL::text;
$$;
-- A research in the trash is named by its number too.
CREATE FUNCTION data.deleted_discovery_run(n integer) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id FROM data.discovery_run r WHERE r.workspace_id=app.module_site('keywords',true) AND r.number=n AND r.removed
$$;

REVOKE ALL ON data.discovery_item FROM PUBLIC;
GRANT SELECT ON data.discovery_item TO cf_app,cf_worker;
REVOKE ALL ON FUNCTION billing.discovery_account(jsonb),billing.discovery_uncovered(uuid),data.discovery_withheld(),data.discovery_free_after(),
 data.discovery_own(),data.discovery_gaps(uuid),data.discovery_size(uuid),data.discovery_copy_open(uuid,uuid,bigint),data.discovery_held(text,text,text[]),data.trash_manages(uuid,boolean),
 data.deleted_discovery_run(integer) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.discovery_withheld(),data.discovery_size(uuid) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.discovery_free_after(),data.discovery_own(),data.discovery_gaps(uuid),
 data.discovery_copy_open(uuid,uuid,bigint),data.discovery_held(text,text,text[]),data.deleted_discovery_run(integer) TO cf_app;
