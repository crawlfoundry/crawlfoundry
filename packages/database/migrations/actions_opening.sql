-- Tasks and agents for programs (docs/adr/0020-agent-access.md, ADR 0012).
-- The commands on tasks follow whoever is signed in already (task_work.sql). What was left: the
-- rights, bought findings that may not leave, the trash and the agents of the team.

INSERT INTO app.grant_opening(area,need,feature)
SELECT 'actions',n.need,f.feature FROM unnest(ARRAY['read','write','delete','run']) n(need)
 CROSS JOIN unnest(ARRAY['','agents','keywords','backlinks','googleSearch']) f(feature);

-- ------------------------------------------------------------ bought findings

-- A ranking, a gap, a link target or a market figure behind a task was bought under an agreement.
-- A program gets it only when that agreement covers its way. The app shows everything as before.
CREATE FUNCTION data.finding_shared(w uuid,kind text,word uuid,doc uuid,moment bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN true
  WHEN kind='ranking' THEN (SELECT bool_and(r.order_id IS NULL OR jobs.keyword_readable(w,r.order_id)) FROM data.keyword_reading r
    WHERE r.workspace_id=w AND r.keyword_id=word AND r.kind='serp' AND r.profile='' AND r.observed_at=moment)
  WHEN doc IS NOT NULL THEN billing.market_permitted(w,doc,app.channel())
  -- Market and spam findings name no document. Every list of that day has to be shared.
  WHEN kind IN ('market','spam') THEN (SELECT bool_and(data.market_source(w,o)) FROM app.workspace a
    CROSS JOIN LATERAL unnest(data.market_names(lower(a.domain))) n(name)
    JOIN data.domain_profile p ON p.organization_id=a.organization_id AND p.customer_id=a.customer_id AND p.domain=n.name
    JOIN data.domain_observation o ON o.profile_id=p.id AND o.erased_at IS NULL
     AND data.domain_entity_kind(o.module)=CASE kind WHEN 'spam' THEN 'referrer' ELSE 'keyword' END
     AND o.observed_day=to_char(to_timestamp(moment/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')
    WHERE a.id=w) END,false)
$$;
CREATE OR REPLACE FUNCTION data.data_proof(e data.data_evidence) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN e.id IS NULL THEN NULL
   WHEN e.expires_at<=extract(epoch FROM statement_timestamp())*1000
     THEN jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','expired')
   WHEN NOT data.finding_shared(e.workspace_id,e.source,e.keyword_id,e.document_id,e.checked_at)
     THEN jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','withheld')
   ELSE jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','retained',
     'checkedAt',e.checked_at,'outcome',e.outcome,'snapshot',e.snapshot) END
$$;
-- The same for figures an agent of the team noted from bought lists.
CREATE OR REPLACE FUNCTION data.brief_card(b data.work_brief) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('packageId',b.package_id,'version',b.version,'reason',b.reason,'actor',b.actor,'agentId',b.agent_id,
   'requester',b.requester,'createdAt',b.created_at,'body',CASE WHEN app.channel()='app' THEN b.body
     ELSE jsonb_set(b.body,'{evidence}',coalesce((SELECT jsonb_agg(CASE WHEN x->>'source' IN ('rankings','competitors','domain_profile')
       THEN x-'value' ELSE x END ORDER BY n) FROM jsonb_array_elements(b.body->'evidence') WITH ORDINALITY e(x,n)),'[]'::jsonb)) END)
$$;

-- A person who asks a program for changes gets the task done again: from then on nobody can approve the
-- older result (data.task_result), so it waits for no one and the task is free. Results of the agents of
-- Crawl Foundry stay until a manager assigns the task again.
CREATE FUNCTION data.result_state(c data.change_proposal) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.state='ready' AND c.grant_id IS NOT NULL AND c.brief_version<(SELECT max(b.version) FROM data.work_brief b
   WHERE b.workspace_id=c.workspace_id AND b.package_id=c.package_id) THEN 'superseded' ELSE c.state END
$$;

DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('data.task_overlay(uuid)',jsonb_build_array(
   'c.package_id=p.id AND c.state IN (''ready'',''approved''))','c.package_id=p.id AND data.result_state(c) IN (''ready'',''approved''))')),
  jsonb_build_array('data.task_record(uuid,uuid)',jsonb_build_array('''state'',c.state','''state'',data.result_state(c)')),
  jsonb_build_array('data.task_extras(uuid,uuid)',jsonb_build_array('''state'',c.state','''state'',data.result_state(c)'),
   jsonb_build_array('FROM (SELECT * FROM data.change_proposal x
     WHERE x.workspace_id=w AND x.package_id=task ORDER BY x.created_at DESC,x.id LIMIT 20) c','FROM data.change_proposal c
     WHERE c.id IN (SELECT x.id FROM data.change_proposal x WHERE x.workspace_id=w AND x.package_id=task ORDER BY x.created_at DESC,x.id LIMIT 20)')),
  jsonb_build_array('data.action_events(uuid,bigint,integer)',jsonb_build_array('c.state=''ready''','data.result_state(c)=''ready''')),
  jsonb_build_array('app.site_approvals(uuid)',jsonb_build_array('c.state=''ready''','data.result_state(c)=''ready'''),
   jsonb_build_array('c.state IN (''ready'',''approved'')','data.result_state(c) IN (''ready'',''approved'')')),
  jsonb_build_array('data.task_suggestions(uuid)',
   jsonb_build_array('IS NOT DISTINCT FROM w','IS NOT DISTINCT FROM w AND data.finding_shared(w,c.source,c.keyword_id,c.document_id,c.checked_at)')),
  jsonb_build_array('data.derive_data_work(uuid,text[])',
   jsonb_build_array('IS DISTINCT FROM w','IS DISTINCT FROM w OR NOT data.finding_shared(w,c.source,c.keyword_id,c.document_id,c.checked_at)')),
  -- A program that stops a run is named as such, not as the person behind it.
  jsonb_build_array('jobs.cancel_agent_run(uuid,uuid)',
   jsonb_build_array('''user:''||app.config(''actor'')','(SELECT h.ref FROM jobs.task_holder() h)')),
  -- Deferring needs the right to write. Taking a task away needs the right to delete.
  jsonb_build_array('data.dismiss_work(uuid,uuid,text,text,uuid)',
   jsonb_build_array('PERFORM data.lock_manager(w);','PERFORM data.lock_manager(w);
 IF app.channel()<>''app'' AND code_name IS DISTINCT FROM ''not_now'' AND app.config(''credential'')::jsonb->>''right'' IS DISTINCT FROM ''delete''
 THEN RAISE insufficient_privilege; END IF;'))
 )) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

-- ------------------------------------------------------------ trash

-- A removed task keeps its place on the board and its reason. The entry in the trash follows the
-- dismissal, whichever way the task was removed or brought back. A deferred task is not deleted.
CREATE FUNCTION data.find_task(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT '#'||p.number||coalesce(' '||(SELECT b.body->>'goal' FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=p.id
   ORDER BY b.version DESC LIMIT 1),'')
 FROM data.work_package p WHERE p.workspace_id=w AND p.id=data.trash_uuid(item) AND p.decision IS DISTINCT FROM 'applied'
   AND NOT data.withheld_work(w,p.id)
$$;
CREATE FUNCTION data.park_task(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE outcome text;
BEGIN
 UPDATE data.work_dismissal d SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000)
 FROM data.work_package p WHERE p.workspace_id=w AND p.id=data.trash_uuid(item) AND d.workspace_id=w
   AND d.fingerprint=p.fingerprint AND d.until IS NOT NULL AND d.revoked_at IS NULL;
 outcome:=data.dismiss_work(w,data.trash_uuid(item),'not_relevant',NULL,gen_random_uuid())->>'status';
 RETURN CASE WHEN outcome NOT IN ('removed','same') THEN 'conflict' END;
END $$;
CREATE FUNCTION data.recall_task(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE r.outcome WHEN 'restored' THEN NULL WHEN 'same' THEN NULL WHEN 'limit_reached' THEN 'limit_reached' ELSE 'conflict' END
 FROM (SELECT data.task_restore(w,data.trash_uuid(item)) AS outcome) r
$$;
-- The reason stays, so that the same finding does not come back as a new task.
CREATE FUNCTION data.keep_task(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$ SELECT $$;

-- An agent of one website. Agents for all websites belong to the organization and to people.
CREATE FUNCTION app.find_agent(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(a.name,a.type) FROM app.agent a WHERE a.workspace_id=w AND a.id=data.trash_uuid(item)
$$;
CREATE FUNCTION app.park_agent(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.remove_agent(a.organization_id,a.id,a.revision)->>'status' NOT IN ('removed','same') THEN 'conflict' END
 FROM app.agent a WHERE a.workspace_id=w AND a.id=data.trash_uuid(item)
$$;
-- Comes back paused. Whether it works again is a decision of its own.
CREATE FUNCTION app.recall_agent(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.agent_manager((SELECT s.organization_id FROM app.workspace s WHERE s.id=w),w);
 UPDATE app.agent SET state='paused',paused_by='user',removed_at=NULL,revision=revision+1
 WHERE workspace_id=w AND id=data.trash_uuid(item) AND state='removed';
 RETURN NULL;
EXCEPTION WHEN unique_violation THEN RETURN 'duplicate';
END $$;
CREATE FUNCTION app.keep_agent(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$ SELECT $$;

INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('actions.task','site','agents','data.find_task','data.keep_task','data.park_task','data.recall_task'),
 ('actions.agent','site','agents','app.find_agent','app.keep_agent','app.park_agent','app.recall_agent');

CREATE FUNCTION data.follow_dismissal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.until IS NOT NULL THEN RETURN NULL; END IF;
 IF NEW.revoked_at IS NOT NULL THEN
   DELETE FROM app.trash_entry x WHERE x.owner=NEW.workspace_id AND x.kind='actions.task' AND x.item=NEW.package_id::text;
 ELSE
   INSERT INTO app.trash_entry(workspace_id,kind,item,label,actor,grant_id,at,expires_at,epoch)
   SELECT NEW.workspace_id,'actions.task',NEW.package_id::text,left(f.name,200),p.actor,
     CASE WHEN p.binding LIKE 'grant:%' THEN substr(p.binding,7)::uuid END,NEW.at,NEW.at+2592000000,i.epoch
   FROM app.identity() p CROSS JOIN app.installation i
   CROSS JOIN LATERAL data.find_task(NEW.workspace_id,NEW.package_id::text) f(name) WHERE f.name IS NOT NULL
   ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER follow_dismissal AFTER INSERT OR UPDATE ON data.work_dismissal FOR EACH ROW EXECUTE FUNCTION data.follow_dismissal();

-- ------------------------------------------------------------ agents of the team

-- Who reads agents: a person of the organization, or a connection with the right to read tasks,
-- which sees the agents of its websites and those that work on all websites.
CREATE FUNCTION app.agent_reader(team uuid) RETURNS TABLE(who text,person boolean,manages boolean,costs boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.actor,c.card IS NOT NULL,
   coalesce(c.card->>'role' IN ('owner','admin') OR (c.card->>'level'='manage' AND c.card->>'scope'='all'),false),
   app.agent_costs(team,p.actor)
 FROM app.identity() p CROSS JOIN LATERAL (SELECT app.org_info(team) AS card) c
 WHERE session_user='cf_app' AND app.agents_enabled(team) AND (c.card IS NOT NULL OR app.grant_opens_team(team,'agents'))
$$;
-- Setting up agents. A connection changes agents of its own websites, never those for all websites.
CREATE OR REPLACE FUNCTION app.agent_manager(team uuid,w uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text; person boolean:=app.channel()='app';
BEGIN
 IF session_user<>'cf_app' OR team IS NULL OR person IS NULL THEN RAISE insufficient_privilege; END IF;
 IF person THEN
   card:=app.org_info(team);
   SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 ELSE
   SELECT s.actor INTO who FROM app.sites(w) s WHERE w IS NOT NULL AND s.org=team AND s.writable AND app.grant_opens(w,'agents');
 END IF;
 IF who IS NULL OR NOT app.agents_enabled(team)
    OR (person AND (card IS NULL
      OR NOT (card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND (w IS NOT NULL OR card->>'scope'='all')))
      OR (w IS NOT NULL AND NOT EXISTS(SELECT FROM app.authority(who,w) a WHERE a.org=team))))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 RETURN who;
END $$;
-- What a program may set: never more money, another model or a start. A new agent is paused and
-- has no budget until a person gives it one. Only with the right to buy it lets one work again.
-- New words of a program are not the ones a person confirmed the schedule with: the schedule forgets
-- this agent and says so (jobs.schedule_block), and a confirmation under way has to look again.
CREATE FUNCTION app.agent_bound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel() IN ('api','mcp') AND (CASE WHEN TG_OP='INSERT'
   THEN NEW.budget_cents>0 OR NEW.state<>'paused' OR NEW.model_policy<>'auto'
   ELSE NEW.budget_cents>OLD.budget_cents
     OR (NEW.model_policy,NEW.fixed_provider,NEW.fixed_model,NEW.fixed_connection)
       IS DISTINCT FROM (OLD.model_policy,OLD.fixed_provider,OLD.fixed_model,OLD.fixed_connection)
     OR (NEW.state='active' AND OLD.state<>'active' AND NOT app.grant_allows(NEW.workspace_id,'actions','buy')) END)
 THEN RAISE insufficient_privilege; END IF;
 IF app.channel() IN ('api','mcp') AND TG_OP='UPDATE'
   AND (NEW.name,NEW.instructions,NEW.work_types) IS DISTINCT FROM (OLD.name,OLD.instructions,OLD.work_types)
 THEN UPDATE app.agent_schedule SET terms=terms #- ARRAY['agents',NEW.id::text],revision=revision+1
   WHERE organization_id=NEW.organization_id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER agent_bound BEFORE INSERT OR UPDATE ON app.agent FOR EACH ROW EXECUTE FUNCTION app.agent_bound();

DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('app.agent_overview(uuid)',
   jsonb_build_array('DECLARE card jsonb; who text;','DECLARE me record;'),
   jsonb_build_array('costs boolean;',''),
   jsonb_build_array(' card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN',' SELECT * INTO me FROM app.agent_reader(team);
 IF NOT FOUND THEN'),
   jsonb_build_array(' costs:=app.agent_costs(team,who);
',''),
   jsonb_build_array('card->>''role'' IN (''owner'',''admin'') OR (card->>''level''=''manage'' AND card->>''scope''=''all'')','me.manages'),
   jsonb_build_array('''costs'',costs','''costs'',me.costs'),
   -- What an agent for all websites spent says something about the others.
   jsonb_build_array('CASE WHEN costs THEN','CASE WHEN me.costs AND (me.person OR a.workspace_id IS NOT NULL) THEN'),
   jsonb_build_array('EXISTS(SELECT FROM app.authority(who,a.workspace_id) s WHERE','EXISTS(SELECT FROM app.sites(a.workspace_id) s WHERE'),
   jsonb_build_array('WHERE costs AND','WHERE me.costs AND'),
   jsonb_build_array('app.authority(who,c.workspace_id)','app.sites(c.workspace_id)')),
  jsonb_build_array('app.agent_schedule_view(uuid)',
   jsonb_build_array('DECLARE card jsonb; who text;','DECLARE me record;'),
   jsonb_build_array('costs boolean; manager boolean;',''),
   jsonb_build_array(' card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN',' SELECT * INTO me FROM app.agent_reader(team);
 IF NOT FOUND THEN'),
   jsonb_build_array(' costs:=app.agent_costs(team,who);
 manager:=costs AND (card->>''role'' IN (''owner'',''admin'') OR (card->>''level''=''manage'' AND card->>''scope''=''all''));
',''),
   jsonb_build_array('app.schedule_terms(team,who)','app.schedule_terms(team,me.who)'),
   jsonb_build_array('s.approved_by=who','s.approved_by=me.who'),
   jsonb_build_array('''canConfirm'',manager','''canConfirm'',me.costs AND me.manages'),
   jsonb_build_array('jobs.schedule_allowance(team,who,','jobs.schedule_allowance(team,me.who,'),
   jsonb_build_array('CASE WHEN NOT costs THEN','CASE WHEN NOT (me.costs AND me.person) THEN'),
   jsonb_build_array('app.authority(who,w.id) y','app.sites(w.id) y')),
  jsonb_build_array('app.agent_model_view(uuid)',
   jsonb_build_array('DECLARE card jsonb; who text;','DECLARE me record;'),
   jsonb_build_array(' OR app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',''),
   jsonb_build_array(' card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN',' SELECT * INTO me FROM app.agent_reader(team);
 IF NOT FOUND THEN'),
   jsonb_build_array('card->>''role'' IN (''owner'',''admin'') OR (card->>''level''=''manage'' AND card->>''scope''=''all'')','me.manages'),
   jsonb_build_array('app.authority(who,a.workspace_id)','app.sites(a.workspace_id)')),
  jsonb_build_array('app.configure_agent(uuid,uuid,uuid,jsonb,integer)',
   jsonb_build_array('''user:''||who','(SELECT h.ref FROM jobs.task_holder() h)')),
  -- A connection without an end holds its tasks for the time it named.
  jsonb_build_array('jobs.task_holder()',jsonb_build_array('floor(extract(epoch FROM g.expires_at)*1000)::bigint',
   'CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END'))
 )) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,part->>0; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION data.result_state(data.change_proposal),data.finding_shared(uuid,text,uuid,uuid,bigint),data.find_task(uuid,text),data.park_task(uuid,text),
 data.recall_task(uuid,text),data.keep_task(uuid,text),app.find_agent(uuid,text),app.park_agent(uuid,text),app.recall_agent(uuid,text),
 app.keep_agent(uuid,text),data.follow_dismissal(),app.agent_reader(uuid),app.agent_bound() FROM PUBLIC;

-- Tasks by what people and programs call them: their number, their ID or the ID of a run.
CREATE FUNCTION data.find_work(w uuid,names text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.module_site('agents',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('name',n.name,'packageId',p.id,'number',p.number)) FROM unnest(names) n(name)
  CROSS JOIN LATERAL (SELECT CASE WHEN n.name ~ '^\d{1,9}$' THEN n.name::integer END AS number,
   CASE WHEN n.name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN n.name::uuid END AS id) t
  JOIN data.work_package p ON p.workspace_id=w AND (p.number=t.number OR p.id=t.id
   OR p.id=(SELECT r.package_id FROM jobs.agent_run r WHERE r.workspace_id=w AND r.id=t.id))),'[]');
END $$;
REVOKE ALL ON FUNCTION data.find_work(uuid,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.find_work(uuid,text[]) TO cf_app;
