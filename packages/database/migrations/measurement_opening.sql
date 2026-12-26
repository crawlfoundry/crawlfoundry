-- Rankings, local rankings and AI visibility for connections (docs/adr/0020-agent-access.md).
-- Ranking tables already follow the agreement of the order behind each reading (data.rank_profile,
-- jobs.keyword_readable). What was left: stored questions, answers and grids, the management rule
-- behind grids and the trash, and the facts other areas lend to the diagnosis.
-- '' opens what has no module: stored audits, files and the trash, from which 'write' brings back.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('rankings','read','keywords'),('rankings','read',''),
 ('rankings','write','keywords'),('rankings','write',''),
 ('rankings','run','keywords'),('rankings','run',''),
 ('rankings','delete','keywords'),('rankings','delete',''),
 ('local','read','keywords'),('local','read',''),
 ('local','write','keywords'),('local','write',''),
 ('local','run','keywords'),('local','run',''),
 ('local','delete','keywords'),('local','delete',''),
 -- Ideas for questions and the confirmed rivals come from the module of keywords.
 ('ai_visibility','read','visibility'),('ai_visibility','read','competition'),('ai_visibility','read','keywords'),('ai_visibility','read',''),
 ('ai_visibility','write','visibility'),('ai_visibility','write','competition'),('ai_visibility','write','keywords'),('ai_visibility','write',''),
 ('ai_visibility','run','visibility'),('ai_visibility','run',''),
 ('ai_visibility','delete','visibility'),('ai_visibility','delete','competition'),('ai_visibility','delete','');

-- A person who manages the website, or a connection. Its right was checked for the module already,
-- and only owners open one.
CREATE FUNCTION data.measure_manager(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.preferences(w)->>'canManage'='true'
   ELSE app.site_open(w,false) AND app.person_or_grant(w) END,false)
$$;
-- Who may delete a thing here. Bringing it back is a change like any other.
CREATE FUNCTION data.measure_remover(w uuid,item text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.measure_manager(w) AND (app.channel()='app' OR app.config('credential')::jsonb->>'right'='delete'
   OR (app.config('credential')::jsonb->>'right'='write' AND EXISTS(SELECT FROM app.trash_entry t WHERE t.owner=w AND t.item=$2)))
$$;
-- What another area lends to an answer of this one. A connection needs the right to read there.
CREATE FUNCTION data.lends(w uuid,field text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.site_open(w,false) AND (app.channel()='app' OR (app.person_or_grant(w) AND app.grant_allows(w,field,'read'))),false)
$$;
-- The module Search Console, for the person or with the right of its own area.
CREATE FUNCTION data.lends_search(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN w=app.module_site('googleSearch',false)
   ELSE data.lends(w,'search_console') AND EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
     WHERE o.id=app.config('org')::uuid AND NOT 'googleSearch'=ANY(i.disabled_modules||o.disabled_modules)) END,false)
$$;

-- ------------------------------------------------------------ what may leave

-- A grid somebody imported belongs to the customer. A bought one needs an agreement for this way.
CREATE FUNCTION data.area_run_shared(r jobs.area_run) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT s.simulated OR billing.supplier_permitted(r.organization_id,r.workspace_id,r.epoch,
    billing.cloud_metrics_profile((s.approved_rates->>'accountId')::uuid),CASE r.surface WHEN 'maps' THEN 'areaMaps' ELSE 'area' END,
    app.channel(),app.market_recipient(r.workspace_id,app.channel()))
  FROM jobs.area_schedule s WHERE s.id=r.schedule_id),false)
$$;
CREATE FUNCTION data.grid_shared(w uuid,doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND doc=ANY(r.documents) AND NOT data.area_run_shared(r))
$$;
CREATE OR REPLACE FUNCTION data.document_shared(w uuid,doc uuid,label text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' OR label IN ('profile','note') THEN true
   WHEN label IN ('domainSnapshot','domainReport','marketLinks','linkReport','targetReport','targetLinkReport') THEN data.market_local(w,doc)
   WHEN app.current_connection() IS NULL THEN false
   -- Questions, brands and competitors are entries of the customer.
   WHEN label IN ('prompt','competitor') THEN true
   WHEN label='answer' THEN billing.visibility_permitted(w,doc,app.channel())
   WHEN label IN ('areaMeasurement','mapsMeasurement') THEN data.grid_shared(w,doc)
   ELSE false END $$;

-- The answers this connection may read. Set based, a website keeps tens of thousands.
CREATE FUNCTION data.visibility_open() RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=app.module_site('visibility',false); way text:=app.channel();
BEGIN
 IF w IS NULL OR way NOT IN ('api','mcp') OR app.current_connection() IS NULL THEN RETURN; END IF;
 RETURN QUERY
 WITH account AS MATERIALIZED (SELECT x.hash FROM (SELECT DISTINCT d.account_hash AS hash FROM jobs.visibility_dispatch d
     JOIN jobs.visibility_batch b ON b.id=d.run_id WHERE b.workspace_id=w) x
   WHERE billing.supplier_permitted(app.config('org')::uuid,w,app.config('epoch')::uuid,x.hash,'visibility_app',way,app.market_recipient(w,way)))
 SELECT a.answer FROM data.visibility_answer a LEFT JOIN data.visibility_run r ON r.workspace_id=w AND r.id=a.answer
 WHERE a.workspace_id=w AND CASE WHEN r.id IS NULL THEN billing.visibility_permitted(w,a.answer,way)
   ELSE NOT billing.visibility_supplied(r.provider)
    OR coalesce(r.receipt->'simulated'='true'::jsonb AND r.receipt->>'provider'=r.provider,false)
    OR EXISTS(SELECT FROM jobs.visibility_task t JOIN jobs.visibility_dispatch d ON d.id=t.dispatch_id
      WHERE t.answer=r.id AND d.account_hash IN (SELECT hash FROM account)) END;
END $$;
-- Answers of a period that exist but stay in the app, by assistant, or a single one. Nothing for a person.
CREATE FUNCTION data.visibility_withheld(w uuid,since_ms bigint,until_ms bigint,only_id uuid DEFAULT NULL) RETURNS TABLE(provider text,answers bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.provider,count(*) FROM data.visibility_answer a JOIN data.document q ON q.workspace_id=w AND q.id=a.prompt
 WHERE app.channel() IN ('api','mcp') AND w=app.module_site('visibility',false) AND a.workspace_id=w AND CASE WHEN only_id IS NULL THEN q.body->>'tracked'='true' ELSE a.answer=only_id END
  AND (since_ms IS NULL OR a.measured_at>=since_ms) AND (until_ms IS NULL OR a.measured_at<until_ms)
  AND a.answer NOT IN (SELECT data.visibility_open()) GROUP BY a.provider ORDER BY 2 DESC,1
$$;
-- The same for stored grids and their searches, all of the website or a single one.
CREATE FUNCTION data.grids_withheld(w uuid,only_id uuid DEFAULT NULL) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel() IN ('api','mcp') AND w=app.module_site('keywords',false) THEN
  (SELECT count(*) FROM data.document d WHERE d.workspace_id=w AND (only_id IS NULL OR d.id=only_id)
    AND d.kind IN ('areaMeasurement','mapsMeasurement') AND NOT data.grid_shared(w,d.id))::integer
  +(SELECT count(*) FROM jobs.area_run r WHERE r.workspace_id=w AND r.schedule_id=only_id AND r.found IS NOT NULL
    AND NOT data.area_run_shared(r))::integer ELSE 0 END
$$;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['visibility_answer','visibility_citation','visibility_mention'] LOOP
  EXECUTE format('ALTER POLICY shared_only_in_app ON data.%I USING ((SELECT app.channel())=''app''
   OR (SELECT app.current_connection()) IS NULL OR answer IN (SELECT data.visibility_open()))',name);
 END LOOP;
END $$;
-- How far the free recount got says nothing about an answer.
DROP POLICY shared_only_in_app ON data.visibility_recount;

-- ------------------------------------------------------------ AI checks of the organization

-- Whether a check may leave on this way. Its answers were bought in one order. Never NULL.
CREATE FUNCTION data.ai_check_shared(team uuid,n integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT app.channel()='app' OR (SELECT bool_and(o.simulated OR billing.supplier_permitted(team,o.workspace_id,o.epoch,o.scope_key,
    billing.check_product(o.kind),app.channel(),(SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE i.granted_site=app.grant_marker())))
   FROM jobs.check_order o WHERE o.check_id=c.id AND o.state<>'quoted') IS TRUE
 FROM data.domain_check c WHERE c.organization_id=team AND c.number=n AND c.kind<>'links' AND data.check_visible(c)),false)
$$;
-- A check of one website is listed there only. A program that names just the number learns which one.
CREATE FUNCTION data.ai_check_home(team uuid,n integer) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.workspace_id FROM data.domain_check c WHERE c.organization_id=team AND c.number=n AND c.kind<>'links' AND data.check_visible(c)
$$;
-- The trash names a check by its number, as people and programs do. A connection deletes with the
-- right to delete, and brings back with the right to write.
CREATE FUNCTION data.find_ai_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT left(concat_ws(', ',c.domain,to_char(to_timestamp(c.created_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')),200) FROM data.domain_check c
 WHERE c.organization_id=team AND c.kind<>'links' AND c.number::text=item AND data.check_readable(c)
  AND (app.channel()='app' OR app.config('credential')::jsonb->>'right'='delete'
   OR (app.config('credential')::jsonb->>'right'='write' AND app.in_trash(team,'ai_visibility.check',c.number::text)))
$$;
CREATE FUNCTION data.park_ai_check(team uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'conflict' FROM data.domain_check c WHERE c.organization_id=team AND c.number::text=item AND c.state='running'
$$;
CREATE FUNCTION data.erase_ai_check(team uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.domain_check c WHERE c.organization_id=team AND c.kind<>'links' AND c.number::text=item
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park) VALUES
 ('ai_visibility.check','organization','visibility','data.find_ai_check','data.erase_ai_check','data.park_ai_check');

REVOKE ALL ON FUNCTION data.measure_manager(uuid),data.measure_remover(uuid,text),data.lends(uuid,text),data.lends_search(uuid),data.area_run_shared(jobs.area_run),data.grid_shared(uuid,uuid),
 data.visibility_open(),data.visibility_withheld(uuid,bigint,bigint,uuid),data.grids_withheld(uuid,uuid),data.ai_check_shared(uuid,integer),data.ai_check_home(uuid,integer),
 data.find_ai_check(uuid,text),data.park_ai_check(uuid,text),data.erase_ai_check(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.measure_manager(uuid),data.lends(uuid,text),data.lends_search(uuid),data.visibility_open(),
 data.visibility_withheld(uuid,bigint,bigint,uuid),data.grids_withheld(uuid,uuid),data.ai_check_shared(uuid,integer),data.ai_check_home(uuid,integer) TO cf_app;

-- ------------------------------------------------------------ watching

-- A paid schedule measures at every run whatever is watched then. So whoever watches a keyword
-- decides what the schedule spends, and unwatching decides what it still measures.
CREATE FUNCTION jobs.tracking_reads(filter_kind text,tag_name text,keyword_ids uuid[],device_name text,market_code text,k data.keyword) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (filter_kind<>'starred' OR k.priority='high' OR 'important'=ANY(k.lists))
   AND (filter_kind<>'tag' OR (coalesce(tag_name,'')<>'' AND (tag_name=ANY(k.lists) OR k.topic=tag_name)))
   AND (filter_kind<>'selected' OR k.id=ANY(coalesce(keyword_ids,ARRAY[]::uuid[])))
   AND (coalesce(device_name,'all')='all' OR k.device=device_name)
   AND (coalesce(market_code,'')='' OR upper(k.market)=upper(market_code))
$$;
-- The name of a running paid schedule that reads this keyword. With before only one that did not
-- read it so far. An unknown answer counts as not read, hence IS NOT TRUE.
CREATE FUNCTION jobs.tracking_reader(k data.keyword,before data.keyword DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.name FROM jobs.automation_schedule s
 CROSS JOIN LATERAL (SELECT coalesce(s.scope->>'filter','all') AS kind,s.scope->>'tag' AS tag,
   ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(nullif(s.scope->'keywordIds','null'),'[]')) x) AS ids,
   s.scope->>'device' AS device,s.scope->>'market' AS market) f
 WHERE s.workspace_id=(k).workspace_id AND s.tool_kind='tracking' AND jobs.automation_status(s)='active'
   AND jobs.tracking_reads(f.kind,f.tag,f.ids,f.device,f.market,k)
   AND ((before).id IS NULL OR jobs.tracking_reads(f.kind,f.tag,f.ids,f.device,f.market,before) IS NOT TRUE)
 ORDER BY s.created_at,s.id LIMIT 1
$$;
-- An approved campaign that still measures it. Any change of the keyword blocks the whole campaign.
CREATE FUNCTION jobs.campaign_holds(w uuid,keyword uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.rank_campaign c WHERE c.workspace_id=w AND c.state<>'ended' AND c.reason IS DISTINCT FROM 'selection'
   AND (c.state<>'complete' OR EXISTS(SELECT FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.settled_at IS NULL))
   AND c.plan#>'{quote,items}' @> jsonb_build_array(jsonb_build_object('id',keyword)))
$$;
-- In the app nothing changes. A connection watches only in the area of rankings, and only with the
-- right to buy what a schedule reads. Whoever may delete keywords puts a watched one into the trash
-- as well: every run then measures less, and it comes back unwatched.
-- A schedule may read only starred keywords or one group. A watched keyword that joins them costs
-- the same as a newly watched one, so the same rule holds. Leaving them stays free.
-- CONSTRAINT and DETAIL tell the service what stood in the way (packages/database/src/watching.ts).
CREATE FUNCTION data.guard_watching() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE before boolean:=TG_OP='UPDATE' AND OLD.tracked; c jsonb; parked boolean; reader text;
BEGIN
 IF app.channel()='app' THEN RETURN NEW; END IF;
 c:=app.config('credential')::jsonb;
 IF NEW.tracked=before THEN
   IF before AND (NEW.priority,NEW.lists,NEW.topic,NEW.device,NEW.market) IS DISTINCT FROM (OLD.priority,OLD.lists,OLD.topic,OLD.device,OLD.market)
     AND (c->>'area'='rankings' AND app.grant_allows(NEW.workspace_id,'rankings','buy')) IS NOT TRUE THEN
     reader:=jobs.tracking_reader(NEW,OLD);
     IF reader IS NOT NULL THEN
       RAISE EXCEPTION 'a watched keyword joins a paid schedule' USING ERRCODE='CF403',CONSTRAINT='watching_schedule',DETAIL=reader;
     END IF;
   END IF;
   RETURN NEW;
 END IF;
 parked:=before AND NEW.removal IS NOT NULL AND coalesce(c->>'area'='keywords' AND c->>'right'='delete',false);
 IF NOT parked AND (c->>'area'='rankings' AND c->>'right'='write' AND app.grant_allows(NEW.workspace_id,'rankings','write')) IS NOT TRUE THEN
   RAISE EXCEPTION 'watching belongs to rankings' USING ERRCODE='CF403';
 END IF;
 IF before AND jobs.campaign_holds(NEW.workspace_id,NEW.id) THEN
   RAISE EXCEPTION 'watching is fixed by a campaign' USING ERRCODE='CF403',CONSTRAINT='watching_campaign';
 END IF;
 IF parked OR app.grant_allows(NEW.workspace_id,'rankings','buy') THEN RETURN NEW; END IF;
 reader:=coalesce(jobs.tracking_reader(NEW),CASE WHEN before THEN jobs.tracking_reader(OLD) END);
 IF reader IS NOT NULL THEN
   RAISE EXCEPTION 'watching changes a paid schedule' USING ERRCODE='CF403',CONSTRAINT='watching_schedule',DETAIL=reader;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_watching BEFORE INSERT OR UPDATE OF tracked,priority,lists,topic,device,market ON data.keyword FOR EACH ROW EXECUTE FUNCTION data.guard_watching();
-- What a change of the watched keywords costs is counted per running schedule.
CREATE FUNCTION jobs.tracking_schedules(w uuid) RETURNS TABLE(id uuid,name text,scope jsonb,limit_cents integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.id,s.name,s.scope,s.cap_per_run_cents FROM jobs.automation_schedule s
 WHERE w=app.module_site('keywords',false) AND s.workspace_id=w AND s.tool_kind='tracking' AND jobs.automation_status(s)='active'
 ORDER BY s.created_at,s.id
$$;
REVOKE ALL ON FUNCTION jobs.tracking_reads(text,text,uuid[],text,text,data.keyword),jobs.tracking_reader(data.keyword,data.keyword),
 jobs.campaign_holds(uuid,uuid),data.guard_watching(),jobs.tracking_schedules(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.tracking_schedules(uuid) TO cf_app;

-- Questions work alike: a paid schedule asks every assistant all watched questions, or its chosen ones
-- while they are watched. The name of a running one that asks this question.
CREATE FUNCTION jobs.visibility_reader(w uuid,question uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.name FROM jobs.automation_schedule s
 WHERE s.workspace_id=w AND s.tool_kind='visibility' AND jobs.automation_status(s)='active'
   AND (s.scope->>'prompts'='tracked' OR s.scope->'promptIds' ? question::text)
   AND jsonb_path_exists(s.scope,'$.agreed.lines[*] ? (@.maximumMicros > 0)')
 ORDER BY s.created_at,s.id LIMIT 1
$$;
CREATE FUNCTION data.guard_question() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE q data.document:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; c jsonb; reader text;
BEGIN
 IF app.channel()='app' THEN RETURN q; END IF;
 c:=app.config('credential')::jsonb;
 IF (c->>'area'='ai_visibility' AND c->>'right' IN ('write','delete') AND app.grant_allows(q.workspace_id,'ai_visibility',c->>'right')) IS NOT TRUE THEN
   RAISE EXCEPTION 'watching belongs to AI visibility' USING ERRCODE='CF403';
 END IF;
 IF app.grant_allows(q.workspace_id,'ai_visibility','buy') THEN RETURN q; END IF;
 reader:=jobs.visibility_reader(q.workspace_id,q.id);
 IF reader IS NOT NULL THEN
   RAISE EXCEPTION 'watching changes a paid schedule' USING ERRCODE='CF403',CONSTRAINT='watching_schedule',DETAIL=reader;
 END IF;
 RETURN q;
END $$;
CREATE TRIGGER guard_question_added BEFORE INSERT ON data.document FOR EACH ROW
 WHEN (NEW.kind='prompt' AND NEW.body->>'tracked'='true') EXECUTE FUNCTION data.guard_question();
-- Its words count too: a schedule that has not asked yet would pay for another question.
CREATE TRIGGER guard_question_changed BEFORE UPDATE OF body ON data.document FOR EACH ROW
 WHEN (NEW.kind='prompt' AND NEW.body IS DISTINCT FROM OLD.body AND 'true' IN (NEW.body->>'tracked',OLD.body->>'tracked')) EXECUTE FUNCTION data.guard_question();
CREATE TRIGGER guard_question_removed BEFORE DELETE ON data.document FOR EACH ROW
 WHEN (OLD.kind='prompt' AND OLD.body->>'tracked'='true') EXECUTE FUNCTION data.guard_question();
-- The running paid schedules with the questions their next run reads and the price a person agreed to.
CREATE FUNCTION jobs.visibility_schedules(w uuid) RETURNS TABLE(id uuid,name text,questions integer,limit_cents integer,agreed jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.id,s.name,(SELECT count(*) FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'
     AND (s.scope->>'prompts'='tracked' OR s.scope->'promptIds' ? q.id::text))::integer,s.cap_per_run_cents,s.scope->'agreed'
 FROM jobs.automation_schedule s
 WHERE w=app.module_site('visibility',false) AND s.workspace_id=w AND s.tool_kind='visibility' AND jobs.automation_status(s)='active'
   AND jsonb_path_exists(s.scope,'$.agreed.lines[*] ? (@.maximumMicros > 0)')
 ORDER BY s.created_at,s.id
$$;
REVOKE ALL ON FUNCTION jobs.visibility_reader(uuid,uuid),data.guard_question(),jobs.visibility_schedules(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.visibility_schedules(uuid) TO cf_app;

-- Questions somebody asked in the former explorer. Answers of the market supplier stay in the app,
-- because no order names the account they were bought with.
CREATE FUNCTION data.explorations(w uuid,term text,size integer,skip integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH matching AS NOT MATERIALIZED (SELECT * FROM data.visibility_exploration e WHERE e.workspace_id=w
   AND (term='' OR strpos(lower((e.prompt_text) COLLATE pg_catalog.pg_unicode_fast),lower((term) COLLATE pg_catalog.pg_unicode_fast))>0 OR strpos(lower((e.brand) COLLATE pg_catalog.pg_unicode_fast),lower((term) COLLATE pg_catalog.pg_unicode_fast))>0))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM matching),'items',coalesce((SELECT jsonb_agg(data.explorer_row(e)
     ||CASE WHEN app.channel()='app' THEN '{}'::jsonb ELSE jsonb_build_object('results',(SELECT coalesce(jsonb_agg(CASE
         WHEN billing.visibility_supplied(r->>'provider') THEN r||'{"response":null,"citations":[],"sources":[],"followUps":[],"brands":[],"mentioned":false,"cited":false}'::jsonb
         ELSE r END ORDER BY i),'[]') FROM jsonb_array_elements(e.results) WITH ORDINALITY x(r,i))) END ORDER BY e.created_at DESC,e.id DESC)
   FROM (SELECT * FROM matching ORDER BY created_at DESC,id DESC LIMIT least(size,20) OFFSET greatest(skip,0)) e),'[]'::jsonb))
 WHERE w=app.module_site('visibility',false)
$$;
REVOKE ALL ON FUNCTION data.explorations(uuid,text,integer,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.explorations(uuid,text,integer,integer) TO cf_app;

-- ------------------------------------------------------------ runs

-- One reader lists the runs of every area. A connection sees the kinds whose area it may read.
CREATE FUNCTION jobs.run_shown(w uuid,area text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR app.grant_allows(w,area,'read') $$;
-- Purchases and their prices are for people who may see them, also through a connection.
CREATE FUNCTION jobs.run_costs(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()<>'app' AND app.person_or_grant(w) AND EXISTS(SELECT FROM app.identity() i JOIN app.workspace a ON a.id=w
   JOIN app.membership m ON m.user_id=i.actor AND m.organization_id=a.organization_id WHERE m.active AND m.role IN ('owner','admin')) $$;
REVOKE ALL ON FUNCTION jobs.run_shown(uuid,text),jobs.run_costs(uuid) FROM PUBLIC,cf_app,cf_worker;

-- ------------------------------------------------------------ existing functions

DO $$
DECLARE source text; r record; edit text[];
BEGIN
 FOR r IN SELECT v.routine,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  ('billing.visibility_permitted(uuid,uuid,text,uuid)','r.receipt->''simulated''=''true''::jsonb AND r.receipt->>''provider''=r.provider,false);',
   'r.receipt->''simulated''=''true''::jsonb AND r.receipt->>''provider''=r.provider,false)
     -- The apps answer through an order that names its account.
     OR (channel IN (''api'',''mcp'') AND EXISTS(SELECT FROM jobs.visibility_task t JOIN jobs.visibility_dispatch d ON d.id=t.dispatch_id
       WHERE t.answer=r.id AND billing.supplier_permitted(app.config(''org'')::uuid,w,app.config(''epoch'')::uuid,d.account_hash,
         ''visibility_app'',channel,coalesce(recipient,app.market_recipient(w,channel)))));'),
  -- The list also names answers a connection may not read. Whether one names the brand is their content.
  ('data.visibility_outcomes(uuid,uuid[],text,bigint,integer,integer)','JOIN watched q ON q.prompt=a.prompt WHERE a.workspace_id=w',
   'JOIN watched q ON q.prompt=a.prompt WHERE a.workspace_id=w
     AND (app.channel()=''app'' OR a.answer IN (SELECT data.visibility_open()))'),
  ('jobs.area_schedule_row(uuid,uuid)','app.config(''credential'')::jsonb->>''kind''=''session''','app.person_or_grant(w)'),
  ('jobs.area_schedule_row(uuid,uuid)','app.preferences(w)->>''canManage''=''true''','data.measure_manager(w)'),
  ('jobs.area_schedules(uuid,integer)','app.config(''credential'')::jsonb->>''kind''=''session''','app.person_or_grant(w)'),
  ('jobs.area_schedules(uuid,integer)','app.preferences(w)->>''canManage''=''true''','data.measure_manager(w)'),
  ('jobs.area_runs(uuid,uuid,integer)','app.preferences(w)->>''canManage''=''true''','data.measure_manager(w)'),
  ('jobs.area_last_run(uuid,uuid)','app.preferences(w)->>''canManage''=''true''','data.measure_manager(w)'),
  ('data.local_businesses(uuid)','app.preferences(w)->>''canManage''=''true''','data.measure_manager(w)'),
  -- Places a search found were bought like a grid.
  ('data.local_businesses(uuid)','(SELECT r.found->''places'' FROM jobs.area_run r WHERE r.schedule_id=(s.c).id LIMIT 1)',
   '(SELECT r.found->''places'' FROM jobs.area_run r WHERE r.schedule_id=(s.c).id AND (app.channel()=''app'' OR data.area_run_shared(r)) LIMIT 1)'),
  ('jobs.trash_find_grid(uuid,text)','app.preferences(w)->>''canManage''=''true''','data.measure_remover(w,$2)'),
  ('data.trash_find_measured(uuid,text,text[])','app.preferences(w)->>''canManage''=''true''','data.measure_remover(w,$2)'),
  -- Whoever may edit the website deletes these three, as before.
  ('data.trash_find_reading(uuid,text)','JOIN data.keyword k ON k.workspace_id=w AND k.id=x.keyword',
   'JOIN data.keyword k ON k.workspace_id=w AND k.id=x.keyword AND (app.channel()=''app'' OR data.measure_remover(w,$2))'),
  ('data.trash_find_business(uuid,text)','AND b.id=data.trash_id($2)','AND b.id=data.trash_id($2) AND (app.channel()=''app'' OR data.measure_remover(w,$2))'),
  ('app.trash_find_view(uuid,text)','AND v.user_id=app.config(''actor'')','AND v.user_id=app.config(''actor'') AND (app.channel()=''app'' OR data.measure_remover(w,item))'),
  ('data.change_local_business(uuid,jsonb)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',
   'app.person_or_grant(w) IS NOT TRUE'),
  -- A connection prepares a grid and takes it back. What costs money needs the right to buy.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',
   'app.person_or_grant(w) IS NOT TRUE
   OR (app.channel()<>''app'' AND action_name IS DISTINCT FROM ''save'')'),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)','PERFORM app.lock_management(w,false);','IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false); END IF;'),
  ('jobs.automation_tracking_keywords(uuid,text,text,uuid[],text,text)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',
   'app.person_or_grant(w) IS NOT TRUE'),
  ('jobs.automation_tracking_keywords(uuid,text,text,uuid[],text,text)','(filter_kind<>''starred'' OR k.priority=''high'' OR ''important''=ANY(k.lists))
      AND (filter_kind<>''tag'' OR (coalesce(tag_name,'''')<>'''' AND (tag_name=ANY(k.lists) OR k.topic=tag_name)))
      AND (filter_kind<>''selected'' OR k.id=ANY(coalesce(keyword_ids,ARRAY[]::uuid[])))
      AND (coalesce(device_name,''all'')=''all'' OR k.device=device_name)
      AND (coalesce(market_code,'''')='''' OR upper(k.market)=upper(market_code))',
   'jobs.tracking_reads(filter_kind,tag_name,keyword_ids,device_name,market_code,k)'),
  ('jobs.run_entries(uuid)','AND app.config(''credential'')::jsonb->>''kind''=''session''','AND app.person_or_grant(w)'),
  ('jobs.run_entries(uuid)','billing.wallet_summary(a.organization_id) IS NOT NULL AS costs',
   '(billing.wallet_summary(a.organization_id) IS NOT NULL OR jobs.run_costs(w)) AS costs'),
  ('jobs.run_entries(uuid)','JOIN jobs.operation j ON j.workspace_id=w','JOIN jobs.operation j ON jobs.run_shown(w,''audit'') AND j.workspace_id=w'),
  ('jobs.purchase_entries(uuid,uuid,boolean)','AND app.config(''credential'')::jsonb->>''kind''=''session''
     AND app.preferences(w)->>''canBuy''=''true''','AND (jobs.run_costs(w) OR app.preferences(w)->>''canBuy''=''true'')'),
  ('jobs.purchase_entries(uuid,uuid,boolean)','AND q->>''kind'' IN (''metrics'',''serp'',''tracking'')',
   'AND q->>''kind'' IN (''metrics'',''serp'',''tracking'') AND jobs.run_shown(w,CASE q->>''kind'' WHEN ''tracking'' THEN ''rankings'' ELSE ''keywords'' END)'),
  ('jobs.purchase_entries(uuid,uuid,boolean)','((s.domains AND j.kind=''domainSnapshot'') OR (s.links AND j.kind=''marketLinks''))',
   '((s.domains AND j.kind=''domainSnapshot'' AND jobs.run_shown(w,''domains'')) OR (s.links AND j.kind=''marketLinks'' AND jobs.run_shown(w,''backlinks'')))'),
  ('jobs.purchase_entries(uuid,uuid,boolean)','WHERE s.keywords AND j.accepted_at','WHERE s.keywords AND jobs.run_shown(w,''keywords'') AND j.accepted_at'),
  ('jobs.work_entries(uuid)','app.preferences(w)->>''canManage''=''true'' AS manages','(app.preferences(w)->>''canManage''=''true'' OR (app.channel()<>''app'' AND jobs.run_shown(w,''local''))) AS manages'),
  ('jobs.work_entries(uuid)','JOIN data.discovery_task t ON s.keywords','JOIN data.discovery_task t ON s.keywords AND jobs.run_shown(w,''research'')'),
  ('data.checks_around(uuid,text,integer)','w=app.module_site(''keywords'',false) AND','w=app.module_site(''keywords'',false) AND data.lends(w,''audit'') AND'),
  ('data.search_around(uuid,text,text,date)','w=app.module_site(''googleSearch'',false)','data.lends_search(w)'),
  ('data.rank_search_positions(uuid,text[])','w=app.module_site(''googleSearch'',false)','data.lends_search(w)'),
  -- For a connection the file is the answer of the same program. Its rows already follow the agreements.
  ('data.market_export(uuid,jsonb)','IF label=''keywords'' THEN RETURN data.keyword_csv(w,ids); END IF;',
   'IF app.channel()<>''app'' AND app.config(''credential'')::jsonb->>''area'' IN (''rankings'',''ai_visibility'') THEN
     RETURN label=''keywords'' OR NOT EXISTS(SELECT FROM unnest(ids) x WHERE x NOT IN (SELECT data.visibility_open()));
   END IF;
   IF label=''keywords'' THEN RETURN data.keyword_csv(w,ids); END IF;'),
  ('data.market_export(uuid,jsonb)','(selfhost_session OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND d.id=ANY(r.documents)))',
   'CASE WHEN app.channel()=''app'' THEN selfhost_session OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND d.id=ANY(r.documents))
       ELSE data.grid_shared(w,d.id) END'),
  -- What a check found reaches a connection only with the agreement of its order.
  ('data.list_checks(uuid,integer,integer,uuid,text,integer)','WHERE p.check_id=x.id AND p.figures IS NOT NULL',
   'WHERE p.check_id=x.id AND p.figures IS NOT NULL AND (x.kind=''links'' OR app.channel()=''app'' OR data.ai_check_shared(team,x.number))'),
  ('data.read_check_page(uuid,integer,text,integer)','AND data.check_visible(c)',
   'AND data.check_visible(c) AND (c.kind=''links'' OR app.channel()=''app'' OR data.ai_check_shared(team,n))'),
  -- A file with the answers of a check.
  ('app.export_open(uuid,uuid,text,text,text)','app.org_info(team) IS NOT NULL',
   '(app.org_info(team) IS NOT NULL OR (kind_name=''ai_visibility.check'' AND app.grant_opens_team(team,''visibility'')))'),
  ('app.export_find(uuid,uuid,uuid)','app.org_info(team) IS NOT NULL',
   '(app.org_info(team) IS NOT NULL OR (f.kind=''ai_visibility.check'' AND app.grant_opens_team(team,''visibility'')))'),
  ('data.check_visible(data.domain_check)','data.check_readable(c) AND','data.check_readable(c) AND NOT (c.kind<>''links'' AND app.in_trash(c.organization_id,''ai_visibility.check'',c.number::text)) AND')
  ) v(routine,old_text,new_text) GROUP BY v.routine LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY r.edits LOOP
    -- Another area may have opened the function to connections before.
    IF edit[2]='app.person_or_grant(w) IS NOT TRUE' AND strpos(source,edit[1])=0 AND strpos(source,'NOT app.person_or_grant(w)')>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(edit[1],60); END IF;
    source:=replace(source,edit[1],edit[2]);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;

-- A thing of the organization goes to the trash and comes back with the rights of the area it is
-- named after. Its find function decides what the connection may name.
-- market_opening.sql brings the same rule for the checks of links.
DO $$
DECLARE source text:=pg_get_functiondef('app.trash_allows(uuid,uuid,app.trash_kind,boolean)'::regprocedure);
BEGIN
 IF strpos(source,'WHERE p.granted_site IS NULL AND m.organization_id=team')>0 THEN
  source:=replace(source,'WHERE p.granted_site IS NULL AND m.organization_id=team',
   'WHERE (p.granted_site IS NULL OR (app.grant_opens_team(team,k.feature) AND app.config(''credential'')::jsonb->>''right'' IN (''delete'',''write'')
       AND app.config(''credential'')::jsonb->>''area''=split_part(k.kind,''.'',1))) AND m.organization_id=team');
 END IF;
 IF strpos(source,'k.kind=''backlinks.check''')>0 THEN
  source:=replace(source,'k.kind=''backlinks.check''','k.kind IN (''backlinks.check'',''ai_visibility.check'')');
 ELSE
  source:=replace(source,'(m.level=''manage'' AND m.scope=''all'')','(m.level=''manage'' AND (m.scope=''all'' OR k.kind=''ai_visibility.check''))');
 END IF;
 IF strpos(source,'ai_visibility.check')=0 OR strpos(source,'split_part(k.kind')=0 THEN RAISE EXCEPTION 'Unexpected definition of app.trash_allows'; END IF;
 EXECUTE source;
END $$;
-- It also asks for the order of each page, which only checks of links have.
DO $$
DECLARE source text; released regprocedure:=to_regprocedure('data.check_page_released(data.domain_check,data.domain_check_page)');
BEGIN
 IF released IS NULL THEN RETURN; END IF;
 source:=pg_get_functiondef(released);
 IF cardinality(string_to_array(source,'SELECT coalesce((SELECT CASE'))<>2 OR cardinality(string_to_array(source,'o.id=f.check_order LEFT JOIN jobs.market_order j ON j.id=f.market_order),false)'))<>2
  THEN RAISE EXCEPTION 'Unexpected definition of data.check_page_released'; END IF;
 source:=replace(source,'SELECT coalesce((SELECT CASE','SELECT CASE WHEN c.kind<>''links'' AND app.channel() IS DISTINCT FROM ''app'' THEN data.ai_check_shared(c.organization_id,c.number) ELSE coalesce((SELECT CASE');
 EXECUTE replace(source,'LEFT JOIN jobs.market_order j ON j.id=f.market_order),false)','LEFT JOIN jobs.market_order j ON j.id=f.market_order),false) END');
END $$;
