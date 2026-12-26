-- Schedules, runs, files and the trash for connections (docs/adr/0020-agent-access.md).
-- They reach into every area, so each checks the right in the area of the thing it touches:
-- a connection that may only see schedules never sees what a run measured.
INSERT INTO app.grant_opening(area,need,feature)
 SELECT 'automation',n,f FROM unnest(ARRAY['read','write','run','delete']) n,
  unnest(ARRAY['','keywords','competition','backlinks','visibility','reports','googleSearch']) f
ON CONFLICT DO NOTHING;
-- Stopping a run is the right to run in the area of that run.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('keywords','run',''),('keywords','run','keywords'),('research','run',''),('research','run','keywords'),
 ('domains','run',''),('domains','run','keywords'),('backlinks','run',''),('backlinks','run','backlinks'),
 ('rankings','run',''),('rankings','run','keywords'),('local','run',''),('local','run','keywords'),
 ('ai_visibility','run',''),('ai_visibility','run','visibility'),('audit','run',''),
 ('actions','run',''),('actions','run','agents')
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------ reading across the areas

-- What the areas of a connection open for reading, taken together. A call that names no single
-- area says 'any' and reaches exactly this. It never changes anything.
CREATE FUNCTION app.grant_reads(w uuid,team uuid,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text AND i.granted_site=app.grant_marker()
   JOIN app.grant_right r ON r.grant_id=g.id AND r.need='read'
   JOIN app.grant_opening o ON o.area=r.area AND o.need='read' AND (module IS NULL OR o.feature=module)
   WHERE CASE WHEN w IS NULL THEN i.granted_org=team ELSE EXISTS(SELECT FROM app.grant_site t CROSS JOIN LATERAL app.authority(g.user_id,w) a
     WHERE t.grant_id=g.id AND t.workspace_id=w AND a.org=g.organization_id AND a.customer=g.customer_id) END) $$;
-- The areas in which a connection has this right. NULL for people in the app, who have them all.
CREATE FUNCTION app.granted_areas(w uuid,wanted text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel() IS DISTINCT FROM 'app' THEN ARRAY(SELECT r.area FROM app.identity() i
   JOIN app.access_grant g ON i.binding='grant:'||g.id::text AND i.granted_site=app.grant_marker()
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=w JOIN app.grant_right r ON r.grant_id=g.id AND r.need=wanted
   CROSS JOIN LATERAL app.authority(g.user_id,w) a
   WHERE a.org=g.organization_id AND a.customer=g.customer_id AND (wanted='read' OR a.writable) ORDER BY r.area) END $$;

-- The area of a run and of what a schedule measures. Without an area nobody outside the app sees it.
CREATE FUNCTION jobs.run_area(kind text,step text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'audit' THEN 'audit' WHEN 'metrics' THEN 'keywords' WHEN 'serp' THEN 'keywords'
  WHEN 'localVolume' THEN 'keywords' WHEN 'tracking' THEN 'rankings' WHEN 'visibility' THEN 'ai_visibility'
  WHEN 'companyBrief' THEN 'knowledge' WHEN 'domainSnapshot' THEN 'domains' WHEN 'marketLinks' THEN 'backlinks'
  WHEN 'linkCheck' THEN 'backlinks' WHEN 'area' THEN 'local' WHEN 'discovery' THEN 'research' WHEN 'agent' THEN 'actions'
  WHEN 'domainCheck' THEN CASE step WHEN 'links' THEN 'backlinks' ELSE 'ai_visibility' END END $$;
CREATE FUNCTION jobs.tool_area(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'audit' THEN 'audit' WHEN 'tracking' THEN 'rankings' WHEN 'metrics' THEN 'keywords'
  WHEN 'links' THEN 'backlinks' WHEN 'visibility' THEN 'ai_visibility' WHEN 'reports' THEN 'reports'
  WHEN 'index' THEN 'search_console' WHEN 'watch' THEN 'automation' WHEN 'local' THEN 'local' WHEN 'market' THEN 'domains' WHEN 'competitors' THEN 'domains' END $$;
CREATE FUNCTION jobs.results_shown(w uuid,kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.channel()='app' OR app.grant_allows(w,jobs.tool_area(kind),'read')
  -- "Run now" answers with the run it started.
  OR app.config('credential')::jsonb->>'right'='run',false) $$;

-- Whoever manages the schedules here: as in jobs.automation_buyer, or a connection of such a person.
CREATE FUNCTION jobs.manages_schedules(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND app.permits(w,false) AND app.person_or_grant(w) AND jobs.automation_buyer(app.config('actor'),w),false) $$;

-- A connection reads in the area a list or file is named after.
CREATE FUNCTION app.grant_reads_kind(kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.identity() i JOIN app.grant_right r ON i.binding='grant:'||r.grant_id::text AND r.need='read'
   AND r.area=CASE split_part(kind,'.',1) WHEN 'behavior' THEN 'visitors' ELSE split_part(kind,'.',1) END) $$;

REVOKE ALL ON FUNCTION app.grant_reads_kind(text),app.grant_reads(uuid,uuid,text),app.granted_areas(uuid,text),jobs.run_area(text,text),jobs.tool_area(text),
 jobs.results_shown(uuid,text),jobs.manages_schedules(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.granted_areas(uuid,text),jobs.run_area(text,text),jobs.tool_area(text),jobs.manages_schedules(uuid) TO cf_app;

-- ------------------------------------------------------------ existing functions

DO $$
DECLARE source text; r record; edit text[];
 session constant text:='app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''';
 known constant text:='coalesce(app.config(''credential'')::jsonb->>''kind'','''') NOT IN (''session'',''api'',''mcp'')';
 opened constant text:='app.person_or_grant(w) IS NOT TRUE';
BEGIN
 FOR r IN SELECT v.routine,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  ('app.grant_opens(uuid,text)',' SELECT EXISTS(',' SELECT CASE WHEN app.config(''credential'')::jsonb->>''area''=''any''
   THEN app.config(''credential'')::jsonb->>''right''=''read'' AND app.grant_reads(w,NULL,module) ELSE EXISTS('),
  ('app.grant_opens(uuid,text)','AND app.grant_allows(w,c.v->>''area'',c.v->>''right''))','AND app.grant_allows(w,c.v->>''area'',c.v->>''right'')) END'),
  ('app.grant_opens_team(uuid,text)',' SELECT EXISTS(',' SELECT CASE WHEN app.config(''credential'')::jsonb->>''area''=''any''
   THEN app.config(''credential'')::jsonb->>''right''=''read'' AND app.grant_reads(NULL,team,module) ELSE EXISTS('),
  ('app.grant_opens_team(uuid,text)','WHERE c.v->>''kind'' IN (''api'',''mcp''))','WHERE c.v->>''kind'' IN (''api'',''mcp'')) END'),
  -- Runs: a connection with the right to run in an area stops what runs there.
  ('app.cancel_manager(uuid)','AND (m.role IN (''owner'',''admin'') OR m.level=''manage''))','AND (m.role IN (''owner'',''admin'') OR m.level=''manage''))
   OR (session_user=''cf_app'' AND app.channel()<>''app'' AND app.config(''credential'')::jsonb->>''right''=''run'' AND app.grant_opens_team(team,NULL))'),
  -- Schedules.
  ('app.automation_members(uuid)',session,opened),
  ('app.save_automation_rules(uuid,uuid,jsonb)',session,opened),
  ('app.record_automation_notification(uuid,uuid,uuid,uuid,text,text,text,text,jsonb,boolean,boolean,text,bigint)',session,opened),
  ('jobs.audit_org_plans(uuid,bigint,bigint)',session,opened),
  ('jobs.audit_quota_snapshot(uuid,bigint,bigint)',session,opened),
  ('jobs.automation_runs_in_window(uuid,bigint,bigint)',session,opened),
  ('jobs.automation_schedule_get(uuid,uuid,bigint,bigint)',session,opened),
  ('jobs.automation_schedules(uuid,bigint,bigint)',session,opened),
  ('jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint)',session,opened),
  ('jobs.lock_automation_payer(uuid,uuid)',session,opened),
  ('jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint)',session,opened),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',session,opened),
  ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)',session,opened),
  -- Here the website is known only after the row is read. Without a sign-in nothing is looked up.
  ('app.schedule_notification_context(uuid)',session,known),
  ('app.schedule_notification_context(uuid)','app.permits(w,false) IS NOT TRUE','app.permits(w,false) IS NOT TRUE OR '||opened),
  ('jobs.advance_automation_schedule(uuid,bigint,bigint,jsonb)',session,known),
  ('jobs.advance_automation_schedule(uuid,bigint,bigint,jsonb)','app.permits(w, true) IS NOT TRUE','app.permits(w, true) IS NOT TRUE OR '||opened),
  ('jobs.note_automation_run(uuid,bigint,jsonb)',session,known),
  ('jobs.note_automation_run(uuid,bigint,jsonb)','app.permits(w,true) IS NOT TRUE','app.permits(w,true) IS NOT TRUE OR '||opened),
  ('jobs.set_automation_run_requester(uuid)',session,known),
  ('jobs.set_automation_run_requester(uuid)','app.permits(w,true) IS NOT TRUE','app.permits(w,true) IS NOT TRUE OR '||opened),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)',session,known),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','app.permits(s.workspace_id,true) IS NOT TRUE',
   'app.permits(s.workspace_id,true) IS NOT TRUE OR app.person_or_grant(s.workspace_id) IS NOT TRUE
      OR (app.channel()<>''app'' AND app.config(''credential'')::jsonb->>''right'' IS DISTINCT FROM ''run'')'),
  -- Who renames, lowers or pauses a paid schedule through a connection does not answer for it from
  -- then on. What costs more needs a confirmed preview (jobs.guard_agent_schedule in agent_plans.sql).
  ('jobs.guard_automation_schedule()','AND jobs.automation_buyer(subject,NEW.workspace_id) IS NOT TRUE
   THEN NEW.access_stamp',
   'AND (jobs.automation_buyer(subject,NEW.workspace_id) IS NOT TRUE OR (app.channel()<>''app''
     AND app.config(''credential'')::jsonb->>''right''=''write'' AND (NEW.state<>''active'' OR OLD.state=''active'')))
   THEN NEW.access_stamp'),
  -- Its prices are part of the advice for schedules. A connection has no settings of a person.
  ('jobs.visibility_overview(uuid,text)','''canManage'',app.preferences(w)->''canManage'',''canBuy'',app.preferences(w)->''canBuy''',
   '''canManage'',coalesce(app.preferences(w)->''canManage'',''false''),''canBuy'',coalesce(app.preferences(w)->''canBuy'',''false'')'),
  -- A price of its figures needs the keywords that have some.
  ('jobs.automation_metric_keywords(uuid,jsonb,boolean)','app.config(''credential'')::jsonb->>''kind''=''session'' AND','app.person_or_grant(w) AND'),
  -- What it measured belongs to its area.
  ('jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint)','''createdAt'',s.created_at,''updatedAt'',s.updated_at)
  FROM','''createdAt'',s.created_at,''updatedAt'',s.updated_at)
  ||CASE WHEN jobs.results_shown(s.workspace_id,s.tool_kind) THEN ''{}''::jsonb ELSE ''{"lastResult":null,"recentRuns":[]}'' END
  FROM'),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)','''lastStatus'', s.last_result->>''status''',
   '''lastStatus'', CASE WHEN jobs.results_shown(s.workspace_id,s.tool_kind) THEN s.last_result->>''status'' END'),
  ('jobs.automation_run_page(uuid,uuid,text[],bigint,uuid,integer)',' THEN RETURN NULL; END IF;',' THEN RETURN NULL; END IF;
 IF NOT jobs.results_shown(w,(SELECT s.tool_kind FROM jobs.automation_schedule s WHERE s.id=sid)) THEN RAISE insufficient_privilege; END IF;'),
  ('jobs.automation_runs_in_window(uuid,bigint,bigint)','AND r.slot_at >= from_ms AND r.slot_at <= to_ms','AND r.slot_at >= from_ms AND r.slot_at <= to_ms
      AND (app.channel()=''app'' OR jobs.results_shown(w,(SELECT s.tool_kind FROM jobs.automation_schedule s WHERE s.id=r.schedule_id)))'),
  -- A crawl and a round of AI answers name the schedule behind them, as every other run does.
  ('jobs.run_entries(uuid)','''channel'',''audit'',''auditId'',','''channel'',''audit'',''scheduleId'',j.automation_schedule_id,''auditId'','),
  ('jobs.run_entries(uuid)','''channel'',''visibilityRun'',''lines'',','''channel'',''visibilityRun'',''scheduleId'',
     (SELECT c.schedule_id FROM jobs.automation_run c WHERE c.id=b.automation_run_id),''lines'','),
  ('jobs.purchase_entries(uuid,uuid,boolean)','CASE WHEN planned THEN ''schedule'' ELSE ''manual'' END','CASE WHEN planned OR dated.id IS NOT NULL THEN ''schedule'' ELSE ''manual'' END'),
  ('jobs.purchase_entries(uuid,uuid,boolean)','CASE WHEN planned THEN jsonb_build_object(''seriesId''',
   'CASE WHEN dated.id IS NOT NULL THEN jsonb_build_object(''scheduleId'',dated.schedule_id,''scheduledAt'',dated.slot_at)
        WHEN planned THEN jsonb_build_object(''seriesId'''),
  ('jobs.purchase_entries(uuid,uuid,boolean)','j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal',
   'j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal
 LEFT JOIN jobs.automation_run dated ON dated.market_order_id=j.id'),
  -- Local grids and domain data. A connection pauses and ends them, going on is a purchase of their area.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)','action_name IS DISTINCT FROM ''save''','coalesce(action_name,'''') NOT IN (''save'',''pause'',''end'')'),
  ('jobs.market_series_page(uuid,integer,text)','app.config(''credential'')::jsonb->>''kind''=''session''','app.person_or_grant(w)'),
  ('jobs.market_series_page(uuid,integer,text)','app.preferences(w)->>''canManage''=''true''','jobs.manages_schedules(w)'),
  ('jobs.change_market_series(uuid,jsonb,text)',' PERFORM app.lock_management(w,false);',' IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false);
 ELSIF app.person_or_grant(w) IS NOT TRUE OR op IS NULL OR op NOT IN (''pause'',''end'') THEN RAISE insufficient_privilege; END IF;'),
  -- Files of the whole organization.
  ('app.export_open(uuid,uuid,text,text,text)','app.org_info(team) IS NOT NULL','(app.org_info(team) IS NOT NULL
   OR (app.grant_opens_team(team,NULL) AND app.grant_reads_kind(kind_name)))'),
  ('app.export_find(uuid,uuid,uuid)','app.org_info(team) IS NOT NULL','(app.org_info(team) IS NOT NULL
   OR (app.grant_opens_team(team,NULL) AND app.grant_reads_kind(f.kind)))'),
  -- A right that was taken away closes the files that are already written.
  ('app.export_find(uuid,uuid,uuid)','ELSE app.permits(w,false) END','ELSE app.permits(w,false) AND (app.channel()=''app'' OR app.grant_reads_kind(f.kind)) END'),
  -- The trash. Putting something there is the right to delete, bringing it back a change like any
  -- other, whatever right a capability names. app.trash_allows looks for it in the area of the thing.
  ('app.trash_view(app.trash_entry)','SELECT g.client FROM','SELECT coalesce(nullif(g.label,''''),g.client) FROM'),
  ('app.trash_put(uuid,uuid,text,text)','IF app.trash_allows(w,team,k,true) IS NOT TRUE THEN',
   'IF app.trash_allows(w,team,k,true) IS NOT TRUE OR (app.channel()<>''app'' AND app.config(''credential'')::jsonb->>''right'' IS DISTINCT FROM ''delete'') THEN'),
  ('app.trash_restore(uuid,uuid,uuid)','IF app.trash_allows(w,team,k,true) IS NOT TRUE THEN',
   'IF app.trash_allows(w,team,k,true) IS NOT TRUE OR (app.channel()<>''app'' AND app.config(''credential'')::jsonb->>''right'' IS DISTINCT FROM ''write'') THEN')
  ) v(routine,old_text,new_text) GROUP BY v.routine LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY r.edits LOOP
    IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(edit[1],60); END IF;
    source:=replace(source,edit[1],edit[2]);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;
