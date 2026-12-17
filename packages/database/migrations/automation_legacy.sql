-- Report schedules move into the shared schedule system (17 Dec 2026).
--
-- 1. Every active or paused report schedule of the current installation becomes a shared
--    schedule of the tool "reports" with the same weekday or day of month at 06:00 UTC, the
--    same next date, the same author and a failure notice for the author. Its row in
--    app.report_schedule stays as the series that owns the editions, names the shared
--    schedule and leaves the old dispatcher (state 'ended', no next_at). The step only
--    touches rows without a shared schedule, so running it again changes nothing.
-- 2. The report schedule API keeps its contract and writes the shared schedule:
--    app.change_report_schedule and app.report_schedule_view read and change it.
-- 3. The old dispatcher takes no new or resumed schedule from the app or the worker.
--    app.report_schedule is not dropped yet.
-- 4. The unified read model loses its report_schedule branch.
--
-- Rank campaigns, area schedules, market series, public HTTPS schedules and visibility
-- plans keep their own dispatchers in this step and are not touched.

-- 1. Backfill --------------------------------------------------------------------------------
CREATE FUNCTION jobs.automation_report_rhythm(cadence text, day integer, start_ms bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('frequency',cadence,'timeOfDay','06:00','timezone','UTC',
   'startDate',to_char(to_timestamp(start_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),'endDate',NULL)
   || CASE WHEN cadence='weekly' THEN jsonb_build_object('weekdays',jsonb_build_array(day))
      ELSE jsonb_build_object('monthDay',day) END
$$;
REVOKE ALL ON FUNCTION jobs.automation_report_rhythm(text,integer,bigint) FROM PUBLIC, cf_app, cf_worker;

CREATE FUNCTION jobs.automation_report_name(w uuid, doc uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(nullif(btrim(left(btrim(regexp_replace(d.title,'[[:cntrl:]]+',' ','g')),120)),''),'Bericht')
 FROM (SELECT (SELECT title FROM data.document WHERE workspace_id=w AND id=doc) AS title) d
$$;
REVOKE ALL ON FUNCTION jobs.automation_report_name(uuid,uuid) FROM PUBLIC, cf_app, cf_worker;

DO $$
DECLARE r app.report_schedule; sid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  current_epoch uuid:=(SELECT epoch FROM app.installation LIMIT 1);
BEGIN
 FOR r IN SELECT * FROM app.report_schedule WHERE automation_schedule_id IS NULL AND state IN ('active','paused')
   AND epoch=current_epoch ORDER BY created_at,id FOR UPDATE LOOP
   sid:=md5('report_schedule:'||r.id::text)::uuid;
   INSERT INTO jobs.automation_schedule(id,workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
     modules_stamp,tool_kind,name,scope,rhythm,state,next_run_at,created_at,updated_at)
   SELECT sid,r.workspace_id,r.organization_id,r.customer_id,r.epoch,r.actor,r.authority,
     coalesce(app.module_stamp(r.organization_id),r.authority),'reports',jobs.automation_report_name(r.workspace_id,r.document_id),
     jsonb_build_object('kind','reports','reportId',r.document_id),
     jobs.automation_report_rhythm(r.cadence,r.day,least(r.created_at,coalesce(r.next_at,r.created_at))),
     r.state,CASE WHEN r.state='active' THEN r.next_at END,r.created_at,at_ms
   FROM app.workspace w WHERE w.id=r.workspace_id AND w.organization_id=r.organization_id
   ON CONFLICT (id) DO NOTHING;
   IF NOT EXISTS(SELECT FROM jobs.automation_schedule WHERE id=sid) THEN CONTINUE; END IF;
   INSERT INTO app.automation_rule(schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,
     created_at,updated_at)
   SELECT sid,r.workspace_id,'failed',true,NULL,ARRAY['in_app'],ARRAY[r.actor],'immediate',at_ms,at_ms
   WHERE NOT EXISTS(SELECT FROM app.automation_rule WHERE schedule_id=sid);
   UPDATE app.report_schedule SET automation_schedule_id=sid,state='ended',next_at=NULL,version=version+1
   WHERE id=r.id;
 END LOOP;
END $$;

COMMENT ON TABLE app.report_schedule IS
  'Series of report editions. Superseded as a schedule by jobs.automation_schedule (automation_legacy.sql).';

-- 3. The old dispatcher takes nothing new ----------------------------------------------------
CREATE FUNCTION app.retire_report_schedule() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user IN ('cf_app','cf_worker') AND NEW.state='active'
    AND (TG_OP='INSERT' OR OLD.state<>'active' OR NEW.automation_schedule_id IS NOT NULL)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.retire_report_schedule() FROM PUBLIC, cf_app, cf_worker;
CREATE TRIGGER retire_report_schedule BEFORE INSERT OR UPDATE ON app.report_schedule
  FOR EACH ROW EXECUTE FUNCTION app.retire_report_schedule();

-- 2. The report schedule API on the shared schedule ------------------------------------------
-- The shared schedule of one report: the active one first.
CREATE FUNCTION jobs.report_automation(w uuid, doc uuid) RETURNS jobs.automation_schedule
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.* FROM jobs.automation_schedule a JOIN app.workspace s ON s.id=a.workspace_id
 WHERE a.workspace_id=w AND a.organization_id=s.organization_id AND a.tool_kind='reports'
   AND a.scope->>'reportId'=doc::text
 ORDER BY a.state='active' DESC,a.updated_at DESC,a.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION jobs.report_automation(uuid,uuid) FROM PUBLIC, cf_app, cf_worker;

-- report_schedule.sql text. The schedule now comes from the shared schedule.
CREATE OR REPLACE FUNCTION app.report_schedule_view(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan app.report_schedule; a jobs.automation_schedule; c record;
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report') THEN RETURN NULL; END IF;
 SELECT r.* INTO plan FROM app.report_schedule r JOIN app.workspace s ON s.id=r.workspace_id
 WHERE r.workspace_id=w AND r.document_id=doc AND r.organization_id=s.organization_id;
 a:=jobs.report_automation(w,doc);
 SELECT * INTO c FROM jobs.automation_report_cadence(a.rhythm);
 RETURN jsonb_build_object('id',doc,
   'canChange',app.module_site('reports',true) IS NOT DISTINCT FROM w,
   'schedule',CASE
     WHEN a.id IS NOT NULL THEN jsonb_build_object('version',coalesce(plan.version,0),
       'cadence',coalesce(c.cadence,'weekly'),'day',coalesce(c.day,1),'state',a.state,
       'nextAt',CASE WHEN a.state='active' AND a.next_run_at>0 THEN a.next_run_at END)
     WHEN plan.id IS NOT NULL THEN jsonb_build_object('version',plan.version,'cadence',plan.cadence,
       'day',plan.day,'state',plan.state,'nextAt',plan.next_at) END,
   'editions',coalesce((SELECT jsonb_agg(jsonb_build_object('dueAt',e.due_at,
       'period',jsonb_build_object('from',e.period_from::text,'to',e.period_to::text),
       'state',e.state,'documentId',e.document_id) ORDER BY e.due_at DESC)
     FROM (SELECT * FROM app.report_edition x WHERE x.schedule_id=plan.id AND x.workspace_id=w
       ORDER BY x.due_at DESC LIMIT 50) e),'[]'::jsonb));
END $$;

-- report_schedule.sql text for guards, versions and results. Saving, pausing, resuming and
-- ending change the shared schedule. The member who saves or resumes becomes its author,
-- as before. Ending removes the shared schedule and keeps the editions.
CREATE OR REPLACE FUNCTION app.change_report_schedule(w uuid,doc uuid,expected int,action_name text,cadence_name text,day_no int)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan app.report_schedule; a jobs.automation_schedule; who text:=app.config('actor'); stamp text;
 site app.workspace; c record; next_ms bigint; current_version int; access text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'reports');
 IF action_name IS NULL OR action_name NOT IN ('save','pause','resume','end')
    OR (action_name='save' AND ((cadence_name='weekly' AND day_no BETWEEN 1 AND 7)
      OR (cadence_name='monthly' AND day_no BETWEEN 1 AND 28)) IS NOT TRUE)
 THEN RETURN 'invalid_request'; END IF;
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 PERFORM FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report' FOR SHARE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 SELECT * INTO plan FROM app.report_schedule WHERE workspace_id=w AND document_id=doc FOR UPDATE;
 a:=jobs.report_automation(w,doc);
 IF a.id IS NOT NULL THEN
   PERFORM FROM jobs.automation_schedule WHERE id=a.id FOR UPDATE;
   current_version:=coalesce(plan.version,0);
 ELSE
   current_version:=plan.version;
 END IF;
 IF current_version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF action_name IN ('save','resume') THEN
   stamp:=app.report_schedule_authority(who,w);
   IF stamp IS NULL THEN RAISE insufficient_privilege; END IF;
   SELECT p.stamp INTO access FROM app.authority(who,w) p WHERE p.site=w;
 END IF;
 IF action_name='save' THEN
   next_ms:=app.report_slot(cadence_name,day_no,at_ms);
   IF a.id IS NULL THEN
     INSERT INTO jobs.automation_schedule(workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
       modules_stamp,tool_kind,name,scope,rhythm,state,next_run_at,created_at,updated_at)
     VALUES(w,site.organization_id,site.customer_id,app.config('epoch')::uuid,who,access,
       app.module_stamp(site.organization_id),'reports',jobs.automation_report_name(w,doc),
       jsonb_build_object('kind','reports','reportId',doc),jobs.automation_report_rhythm(cadence_name,day_no,at_ms),
       'active',next_ms,at_ms,at_ms)
     RETURNING * INTO a;
     INSERT INTO app.automation_rule(schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,
       created_at,updated_at)
     VALUES(a.id,w,'failed',true,NULL,ARRAY['in_app'],ARRAY[who],'immediate',at_ms,at_ms);
   ELSE
     UPDATE jobs.automation_schedule SET rhythm=jobs.automation_report_rhythm(cadence_name,day_no,at_ms),
       state='active',next_run_at=next_ms,created_by=who,access_stamp=access,
       modules_stamp=app.module_stamp(site.organization_id),consent=consent+1,updated_at=at_ms
     WHERE id=a.id RETURNING * INTO a;
   END IF;
 ELSIF a.id IS NULL OR (action_name='pause' AND a.state<>'active') OR (action_name='resume' AND a.state<>'paused') THEN
   RETURN 'conflict';
 ELSIF action_name='resume' THEN
   SELECT * INTO c FROM jobs.automation_report_cadence(a.rhythm);
   UPDATE jobs.automation_schedule SET state='active',created_by=who,access_stamp=access,
     modules_stamp=app.module_stamp(site.organization_id),consent=consent+1,updated_at=at_ms,
     next_run_at=app.report_slot(coalesce(c.cadence,'weekly'),coalesce(c.day,1),at_ms)
   WHERE id=a.id;
 ELSIF action_name='pause' THEN
   UPDATE jobs.automation_schedule SET state='paused',consent=consent+1,updated_at=at_ms WHERE id=a.id;
 ELSE
   DELETE FROM jobs.automation_schedule WHERE id=a.id;
 END IF;
 IF plan.id IS NULL THEN
   INSERT INTO app.report_schedule(workspace_id,document_id,organization_id,customer_id,cadence,day,state,
     actor,authority,next_at,created_at,epoch,automation_schedule_id,version)
   VALUES(w,doc,site.organization_id,site.customer_id,coalesce(cadence_name,'weekly'),coalesce(day_no,1),'ended',
     who,stamp,NULL,at_ms,app.config('epoch')::uuid,a.id,1);
 ELSE
   UPDATE app.report_schedule SET version=current_version+1,state='ended',next_at=NULL,
     automation_schedule_id=CASE WHEN action_name='end' THEN NULL ELSE a.id END,
     cadence=coalesce(cadence_name,cadence),day=coalesce(day_no,day),
     actor=CASE WHEN action_name IN ('save','resume') THEN who ELSE actor END,
     authority=coalesce(stamp,authority),organization_id=site.organization_id,customer_id=site.customer_id,
     epoch=app.config('epoch')::uuid
   WHERE id=plan.id;
 END IF;
 IF action_name IN ('pause','end') THEN
   -- A queued slot of a stopped schedule never becomes a report.
   UPDATE app.report_edition SET state='skipped',finished_at=at_ms
   WHERE schedule_id=plan.id AND state='pending';
 END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- 4. Unified read model -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION jobs.unified_schedules(w uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE team uuid;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  SELECT a.organization_id INTO team FROM app.workspace a
  WHERE a.id = w AND a.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  RETURN coalesce((
    SELECT jsonb_agg(item ORDER BY (item->>'isLegacy')::boolean ASC, (item->>'nextRunAt')::bigint ASC NULLS LAST, item->>'name' ASC)
    FROM (
      -- 1. New unified automation schedules
      SELECT jsonb_build_object(
        'id', s.id::text,
        'source', 'automation',
        'isLegacy', false,
        'workspaceId', s.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', s.tool_kind,
        'name', s.name,
        'scopeSummary', coalesce(s.scope->>'mode', s.scope->>'filter', s.scope->>'label', s.tool_kind),
        'rhythmSummary', coalesce(s.rhythm->>'frequency', 'daily'),
        'timeOfDay', s.rhythm->>'timeOfDay',
        'timezone', s.rhythm->>'timezone',
        'state', s.state,
        'nextRunAt', s.next_run_at,
        'lastRunAt', s.last_run_at,
        'lastStatus', s.last_result->>'status',
        'estimatedRunCents', s.estimated_run_cents,
        'capPerMonthCents', s.cap_per_month_cents,
        'monthSpentCents', coalesce((
          SELECT sum(coalesce(r.cost_cents, 0))::integer FROM jobs.automation_run r
          WHERE r.schedule_id = s.id AND r.slot_at >= month_start AND r.slot_at < month_end
            AND r.status IN ('started','completed')
        ), 0),
        'runCount', (SELECT count(*)::integer FROM jobs.automation_run r WHERE r.schedule_id = s.id),
        'automationSchedule', jobs._automation_schedule_json(s, month_start, month_end)
      ) AS item
      FROM jobs.automation_schedule s
      JOIN app.workspace aw ON aw.id = s.workspace_id
      WHERE s.workspace_id = w AND s.organization_id = team

      UNION ALL
      -- 2. Legacy rank_campaign
      SELECT jsonb_build_object(
        'id', rc.id::text,
        'source', 'legacy_rank_campaign',
        'isLegacy', true,
        'workspaceId', rc.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'tracking',
        'name', rc.title,
        'scopeSummary', concat(coalesce(jsonb_array_length(rc.plan#>'{quote,items}'), 0), ' Keywords'),
        'rhythmSummary', rc.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN rc.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', rc.next_at,
        'lastRunAt', (SELECT max(ko.accepted_at) FROM jobs.keyword_order ko WHERE ko.campaign_id = rc.id),
        'lastStatus', rc.state,
        'estimatedRunCents', coalesce((rc.plan#>>'{quote,maximumCents}')::integer, 0),
        'capPerMonthCents', NULL,
        'monthSpentCents', coalesce((
          SELECT sum(coalesce(ko.charged, ko.price, 0))::integer FROM jobs.keyword_order ko
          WHERE ko.campaign_id = rc.id AND ko.accepted_at >= month_start AND ko.accepted_at < month_end
        ), 0),
        'runCount', rc.admitted,
        'automationSchedule', NULL
      ) AS item
      FROM jobs.rank_campaign rc
      JOIN app.workspace aw ON aw.id = rc.workspace_id
      WHERE rc.workspace_id = w AND rc.organization_id = team AND rc.epoch = app.config('epoch')::uuid
        AND rc.state IN ('active','paused')

      UNION ALL
      -- 3. Legacy area_schedule
      SELECT jsonb_build_object(
        'id', ar.id::text,
        'source', 'legacy_area_schedule',
        'isLegacy', true,
        'workspaceId', ar.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'competitors',
        'name', 'Wettbewerbsraster (' || coalesce(ar.config->>'phrase', ar.cadence) || ')',
        'scopeSummary', concat(ar.points_count, ' Rasterpunkte'),
        'rhythmSummary', ar.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN ar.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', ar.next_at,
        'lastRunAt', NULL,
        'lastStatus', ar.state,
        'estimatedRunCents', coalesce(ar.quoted_per_run_cents, 0),
        'capPerMonthCents', ar.cap_total_cents,
        'monthSpentCents', 0,
        'runCount', ar.admitted,
        'automationSchedule', NULL
      ) AS item
      FROM jobs.area_schedule ar
      JOIN app.workspace aw ON aw.id = ar.workspace_id
      WHERE ar.workspace_id = w AND ar.organization_id = team AND ar.epoch = app.config('epoch')::uuid
        AND ar.state IN ('active','paused')

      UNION ALL
      -- 4. Legacy market_series
      SELECT jsonb_build_object(
        'id', ms.id::text,
        'source', 'legacy_market_series',
        'isLegacy', true,
        'workspaceId', ms.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', CASE WHEN ms.plan#>>'{selection,kind}' = 'marketLinks' THEN 'links' ELSE 'market' END,
        'name', coalesce(ms.plan#>>'{selection,domain}', aw.domain),
        'scopeSummary', coalesce(ms.plan#>>'{report,type}', ms.plan#>>'{selection,kind}', 'market'),
        'rhythmSummary', ms.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN ms.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', ms.next_at,
        'lastRunAt', NULL,
        'lastStatus', ms.state,
        'estimatedRunCents', coalesce((ms.plan->>'maximumCents')::integer, 0),
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', coalesce(array_length(ms.slots, 1), 0),
        'automationSchedule', NULL
      ) AS item
      FROM jobs.market_series ms
      JOIN app.workspace aw ON aw.id = ms.workspace_id
      WHERE ms.workspace_id = w AND ms.organization_id = team AND ms.epoch = app.config('epoch')::uuid
        AND ms.state IN ('active','paused')

      UNION ALL
      -- 6. Legacy public_https_schedule
      SELECT jsonb_build_object(
        'id', ps.approval_id::text,
        'source', 'legacy_public_https',
        'isLegacy', true,
        'workspaceId', g.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'audit',
        'name', 'HTTPS-Crawl (' || aw.domain || ')',
        'scopeSummary', concat(ps.page_limit, ' Seiten · HTTPS'),
        'rhythmSummary', 'weekly',
        'timeOfDay', NULL,
        'timezone', ps.zone,
        'state', CASE WHEN g.revoked_at IS NULL THEN 'active' ELSE 'paused' END,
        'nextRunAt', (SELECT min(sl.planned_at) FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state = 'planned'),
        'lastRunAt', (SELECT max(sl.planned_at) FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state <> 'planned'),
        'lastStatus', NULL,
        'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', (SELECT count(*)::integer FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state <> 'planned'),
        'automationSchedule', NULL
      ) AS item
      FROM app.public_https_schedule ps
      JOIN app.public_https_approval g ON g.id = ps.approval_id
      JOIN app.workspace aw ON aw.id = g.workspace_id
      WHERE g.workspace_id = w AND g.organization_id = team

      UNION ALL
      -- 7. Legacy visibility_plan
      SELECT jsonb_build_object(
        'id', md5(vp.workspace_id::text || ':' || vp.prompt::text),
        'source', 'legacy_visibility_plan',
        'isLegacy', true,
        'workspaceId', vp.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'visibility',
        'name', coalesce(d.title, vp.model),
        'scopeSummary', vp.model,
        'rhythmSummary', CASE WHEN vp.interval_days = 1 THEN 'daily' ELSE 'weekly' END,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN vp.remaining > 0 AND vp.next_at IS NOT NULL THEN 'active' ELSE 'paused' END,
        'nextRunAt', vp.next_at,
        'lastRunAt', NULL,
        'lastStatus', NULL,
        'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', 0,
        'automationSchedule', NULL
      ) AS item
      FROM data.visibility_plan vp
      JOIN app.workspace aw ON aw.id = vp.workspace_id
      LEFT JOIN data.document d ON d.workspace_id = vp.workspace_id AND d.id = vp.prompt
      WHERE vp.workspace_id = w AND aw.organization_id = team AND vp.remaining > 0
    ) combined
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint) TO cf_app;
