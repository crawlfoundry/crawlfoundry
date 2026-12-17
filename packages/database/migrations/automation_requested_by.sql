-- Who pressed "Run now" (17 Dec 2026). A run started by the planner has no requester.
-- The claim (jobs.claim_automation_slot) is unchanged. The requester is recorded right after
-- it, in the same transaction, by the member whose session started the run.

ALTER TABLE jobs.automation_run ADD COLUMN requested_by text;

-- Only the session that claimed the run in this transaction may name itself, once. Runs of
-- other transactions, other organizations or websites without write access stay untouched.
CREATE FUNCTION jobs.set_automation_run_requester(rid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action')<>'start' OR coalesce(app.config('actor'),'')=''
 THEN RAISE insufficient_privilege; END IF;
 SELECT r.workspace_id INTO w FROM jobs.automation_run r
 WHERE r.id=rid AND r.organization_id=app.config('org')::uuid AND r.requested_by IS NULL
   AND r.xmin=pg_current_xact_id()::xid
 FOR UPDATE;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.automation_run SET requested_by=app.config('actor') WHERE id=rid;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.set_automation_run_requester(uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.set_automation_run_requester(uuid) TO cf_app;

-- automation_audit.sql text plus requester and report document of each run.
CREATE OR REPLACE FUNCTION jobs._automation_schedule_json(s jobs.automation_schedule, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'id',s.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
    'domain',w.domain,'siteLabel',w.display_name,'toolKind',s.tool_kind,'name',s.name,
    'scope',s.scope,'rhythm',s.rhythm,'state',s.state,'nextRunAt',s.next_run_at,'lastRunAt',s.last_run_at,
    'lastResult',CASE WHEN lr.id IS NULL THEN s.last_result ELSE jsonb_strip_nulls(jsonb_build_object(
        'runId',lr.id,'status',lr.status,'operationId',lr.operation_id,'keywordOrderId',lr.keyword_order_id,
        'costCents',lr.cost_cents,'reason',lr.reason,'summary',lr.summary,'finishedAt',lr.finished_at,
        'reportDocumentId',lr.report_delivery,'requestedBy',lr.requested_by,
        'requestedByName',(SELECT q.name FROM auth."user" q WHERE q.id=lr.requested_by),
        'runNumber',(SELECT count(*)::integer FROM jobs.automation_run z WHERE z.schedule_id=s.id AND z.slot_at<=lr.slot_at)))
        || jsonb_build_object('runId',lr.id,'status',lr.status) END,
    'capPerRunCents',s.cap_per_run_cents,'capPerMonthCents',s.cap_per_month_cents,
    'monthSpentCents',coalesce((
      SELECT sum(coalesce(r.cost_cents,0))::integer FROM jobs.automation_run r
      WHERE r.schedule_id=s.id AND r.slot_at>=month_start AND r.slot_at<month_end
        AND r.status IN ('started','completed')),0),
    'quotaRef',s.quota_ref,'estimatedRunCents',s.estimated_run_cents,
    'runCount',(SELECT count(*)::integer FROM jobs.automation_run r WHERE r.schedule_id=s.id),
    'recentRuns',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',r.id,'scheduleId',r.schedule_id,'slotAt',r.slot_at,'workspaceId',r.workspace_id,
        'status',r.status,'operationId',r.operation_id,'keywordOrderId',r.keyword_order_id,
        'costCents',r.cost_cents,'reason',r.reason,'summary',r.summary,
        'createdAt',r.created_at,'finishedAt',r.finished_at,'runNumber',r.n,
        'reportDocumentId',r.report_delivery,'requestedBy',r.requested_by,'requestedByName',q.name) ORDER BY r.slot_at DESC)
      FROM (SELECT x.*,row_number() OVER (ORDER BY x.slot_at,x.id)::integer AS n
        FROM jobs.automation_run x WHERE x.schedule_id=s.id ORDER BY x.slot_at DESC LIMIT 15) r
      LEFT JOIN auth."user" q ON q.id=r.requested_by),'[]'::jsonb),
    'rules',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',rl.id,'scheduleId',rl.schedule_id,'workspaceId',rl.workspace_id,'event',rl.event,
        'enabled',rl.enabled,'threshold',rl.threshold,'channels',to_jsonb(rl.channels),
        'recipients',to_jsonb(rl.recipients),'bundling',rl.bundling,
        'createdAt',rl.created_at,'updatedAt',rl.updated_at) ORDER BY rl.created_at ASC,rl.id ASC)
      FROM app.automation_rule rl WHERE rl.schedule_id=s.id),'[]'::jsonb),
    'createdBy',s.created_by,'createdByName',u.name,'createdAt',s.created_at,'updatedAt',s.updated_at)
  FROM app.workspace w
  LEFT JOIN auth."user" u ON u.id=s.created_by
  LEFT JOIN jobs.automation_run lr ON lr.schedule_id=s.id
    AND lr.id=CASE WHEN s.last_result->>'runId' ~ '^[0-9a-f-]{36}$' THEN (s.last_result->>'runId')::uuid END
  WHERE w.id=s.workspace_id
$$;
REVOKE ALL ON FUNCTION jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint) FROM PUBLIC, cf_app, cf_worker;

-- automation.sql text plus report editions and the requester of the run.
CREATE OR REPLACE FUNCTION jobs.automation_job_backref(w uuid, jid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  sid uuid; jkind text; slot bigint; srow jobs.automation_schedule;
  run_num integer; total_runs integer; this_run jobs.automation_run;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;

  SELECT o.automation_schedule_id, 'audit', coalesce(o.scheduled_at, o.created_at)
  INTO sid, jkind, slot
  FROM jobs.operation o
  WHERE o.id = jid AND o.workspace_id = w AND o.organization_id = app.config('org')::uuid;

  IF sid IS NULL THEN
    SELECT k.automation_schedule_id, 'keyword', coalesce(k.scheduled_at, k.created_at)
    INTO sid, jkind, slot
    FROM jobs.keyword_order k
    WHERE k.id = jid AND k.workspace_id = w AND k.organization_id = app.config('org')::uuid;
  END IF;

  IF sid IS NULL THEN
    SELECT r.schedule_id, 'report', r.slot_at
    INTO sid, jkind, slot
    FROM jobs.automation_run r
    WHERE r.report_delivery = jid AND r.workspace_id = w AND r.organization_id = app.config('org')::uuid;
  END IF;

  IF sid IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO this_run FROM jobs.automation_run r
  WHERE r.schedule_id = sid AND (r.operation_id = jid OR r.keyword_order_id = jid OR r.report_delivery = jid)
  ORDER BY r.slot_at DESC LIMIT 1;

  SELECT * INTO srow FROM jobs.automation_schedule s
  WHERE s.id = sid AND s.workspace_id = w AND s.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT count(*)::integer,
    coalesce(count(*) FILTER (WHERE r.slot_at <= slot)::integer, 1)
  INTO total_runs, run_num
  FROM jobs.automation_run r WHERE r.schedule_id = sid;

  IF total_runs = 0 THEN
    total_runs := 1;
    run_num := 1;
  END IF;

  RETURN jsonb_build_object(
    'jobId', jid,
    'jobKind', jkind,
    'scheduleId', srow.id,
    'scheduleName', srow.name,
    'toolKind', srow.tool_kind,
    'rhythm', srow.rhythm,
    'state', srow.state,
    'runNumber', run_num,
    'totalScheduledRuns', total_runs,
    'nextRunAt', srow.next_run_at,
    'requestedBy', this_run.requested_by,
    'requestedByName', (SELECT q.name FROM auth."user" q WHERE q.id = this_run.requested_by),
    'recentRuns', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'runId', r.id,
        'slotAt', r.slot_at,
        'status', r.status,
        'costCents', r.cost_cents,
        'finishedAt', r.finished_at,
        'requestedBy', r.requested_by
      ) ORDER BY r.slot_at ASC)
      FROM (
        SELECT x.* FROM jobs.automation_run x WHERE x.schedule_id = sid
        ORDER BY x.slot_at DESC LIMIT 10
      ) r
    ), '[]'::jsonb)
  );
END $$;
REVOKE ALL ON FUNCTION jobs.automation_job_backref(uuid,uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_job_backref(uuid,uuid) TO cf_app;

