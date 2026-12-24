-- Alerts of shared schedules. A finished run waits as "pending" until its messages are
-- written, so every event is reported exactly once, also after a restart in between.
-- Runs stored before this migration keep NULL. They are never reported again and only
-- serve as the earlier run of a comparison.
ALTER TABLE jobs.automation_run
 ADD COLUMN alert_state text CHECK (alert_state IN ('pending','done')),
 -- What was already low after this run: {"month":"2026-12","balance":true,...}.
 ADD COLUMN alert_low jsonb CHECK (alert_low IS NULL OR jsonb_typeof(alert_low)='object');
ALTER TABLE jobs.automation_run ALTER COLUMN alert_state SET DEFAULT 'done';
CREATE INDEX automation_run_alert ON jobs.automation_run(slot_at,id) WHERE alert_state='pending';

-- All markers must match the installed predecessor exactly once or the migration rolls back.
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.complete_automation_runs(bigint)',
    'UPDATE jobs.automation_run SET status=next_status,cost_cents=final_cost,reason=fail_reason,',
    $new$UPDATE jobs.automation_run SET status=next_status,cost_cents=final_cost,reason=fail_reason,alert_state='pending',$new$),
   -- A run that could not start is a failure the member asked to hear about.
   ('jobs.fail_automation_slot(uuid,bigint,bigint,text)',
    'status,cost_cents,reason,created_at,finished_at)','status,cost_cents,reason,created_at,finished_at,alert_state)'),
   ('jobs.fail_automation_slot(uuid,bigint,bigint,text)',
    $old$'failed',0,why,at_ms,at_ms)$old$,
    $new$'failed',0,why,at_ms,at_ms,CASE why WHEN 'start_error' THEN 'pending' ELSE 'done' END)$new$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected alert marker in %',r.signature;
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;

CREATE FUNCTION jobs.pending_automation_alerts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(p.id ORDER BY p.slot_at,p.id),'[]') FROM (
   SELECT id,slot_at FROM jobs.automation_run WHERE alert_state='pending' ORDER BY slot_at,id LIMIT 200) p);
END $$;

-- The facts of one finished run and of the earlier run it may be compared with. The
-- row stays locked until the messages are committed. Everything comes from the schedule's
-- own website and organization. Without a comparable measurement the part stays null.
CREATE FUNCTION jobs.automation_alert_facts(rid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r jobs.automation_run; s jobs.automation_schedule; stale boolean; audit jsonb; rankings jsonb; budget jsonb;
 full_slot bigint; whole boolean; depth_asked integer; prepaid boolean; q record; lim record;
 tz text; local_month timestamp; month_start bigint; month_end bigint;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM jobs.automation_run WHERE id=rid AND alert_state='pending' FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT s FROM jobs.automation_schedule WHERE id=r.schedule_id;
 -- A newer run already reported the present state. A late finisher must not repeat it.
 stale:=EXISTS(SELECT FROM jobs.automation_run n WHERE n.schedule_id=r.schedule_id AND n.slot_at>r.slot_at
   AND n.status='completed' AND n.alert_state='done');

 IF r.status='completed' AND s.tool_kind='audit' AND NOT stale THEN
   SELECT jsonb_build_object('ruleVersion',a.rule_version,'stats',a.stats,'before',(
     -- Same start settings, address and page limit, and both reached equally far.
     SELECT jsonb_build_object('at',p.checked_at,'ruleVersion',p.rule_version,'stats',p.stats)
     FROM jobs.automation_run e JOIN jobs.operation x ON x.id=e.operation_id
     JOIN data.audit p ON p.operation_id=e.operation_id AND p.workspace_id=r.workspace_id
     WHERE e.schedule_id=r.schedule_id AND e.workspace_id=r.workspace_id AND e.organization_id=r.organization_id
       AND e.slot_at<r.slot_at AND e.status='completed' AND NOT p.interrupted
       AND p.stats IS NOT NULL AND p.rule_version IS NOT NULL
       AND (p.domain,p.source,p.page_limit,x.input)=(a.domain,a.source,a.page_limit,o.input)
       AND ((p.coverage='complete' AND a.coverage='complete') OR (p.crawl_stop='limit' AND a.crawl_stop='limit'))
     ORDER BY e.slot_at DESC LIMIT 1))
   INTO audit FROM jobs.operation o JOIN data.audit a ON a.operation_id=o.id AND a.workspace_id=r.workspace_id
   WHERE o.id=r.operation_id AND NOT a.interrupted AND a.stats IS NOT NULL AND a.rule_version IS NOT NULL;
 ELSIF r.status='completed' AND s.tool_kind='tracking' AND NOT stale THEN
   SELECT bool_and(o.state='completed'),max((o.plan#>>'{quote,depth}')::integer) INTO whole,depth_asked
   FROM jobs.keyword_order o WHERE o.automation_schedule_id=r.schedule_id AND o.scheduled_at=r.slot_at
     AND o.workspace_id=r.workspace_id AND o.organization_id=r.organization_id;
   -- Visibility is one number for all keywords, so both runs must be complete.
   IF whole THEN
     SELECT e.slot_at INTO full_slot FROM jobs.automation_run e WHERE e.schedule_id=r.schedule_id
       AND e.workspace_id=r.workspace_id AND e.organization_id=r.organization_id
       AND e.slot_at<r.slot_at AND e.status='completed'
       AND (SELECT bool_and(o.state='completed' AND (o.plan#>>'{quote,depth}')::integer=depth_asked)
         FROM jobs.keyword_order o WHERE o.automation_schedule_id=e.schedule_id AND o.scheduled_at=e.slot_at
           AND o.workspace_id=r.workspace_id AND o.organization_id=r.organization_id)
     ORDER BY e.slot_at DESC LIMIT 1;
   END IF;
   WITH runs AS (
     SELECT e.slot_at FROM jobs.automation_run e WHERE e.schedule_id=r.schedule_id
       AND e.workspace_id=r.workspace_id AND e.organization_id=r.organization_id
       AND e.slot_at<=r.slot_at AND e.status='completed' ORDER BY e.slot_at DESC LIMIT 31
   ), measured AS MATERIALIZED (
     -- A keyword stands for one phrase, market, language, place and device.
     SELECT o.scheduled_at AS slot,m.keyword_id,m.profile,m."position" AS pos
     FROM runs e JOIN jobs.keyword_order o ON o.automation_schedule_id=r.schedule_id
       AND o.scheduled_at=e.slot_at AND o.workspace_id=r.workspace_id AND o.organization_id=r.organization_id
     JOIN data.keyword_reading m ON m.order_id=o.id AND m.workspace_id=o.workspace_id AND m.kind='serp'
       AND m.depth=depth_asked
   ), earlier AS (
     SELECT DISTINCT ON (m.keyword_id,m.profile) * FROM measured m WHERE m.slot<r.slot_at
     ORDER BY m.keyword_id,m.profile,m.slot DESC
   ), pairs AS (
     SELECT n.keyword_id,n.profile,n.pos AS now,b.pos AS before,b.slot AS before_slot,f.pos AS full_before,
       f.slot IS NOT NULL AS in_full
     FROM measured n JOIN earlier b USING (keyword_id,profile)
     LEFT JOIN measured f ON f.keyword_id=n.keyword_id AND f.profile=n.profile AND f.slot=full_slot
     WHERE n.slot=r.slot_at
   )
   SELECT jsonb_build_object('depth',depth_asked,'keywords',jsonb_agg(jsonb_build_object('phrase',k.phrase,
     'now',p.now,'before',p.before,'at',p.before_slot,
     'whole',CASE WHEN p.in_full THEN jsonb_build_object('before',p.full_before,
       'volume',data.rank_known_volume(r.workspace_id,p.keyword_id,p.profile)) END) ORDER BY k.phrase,p.keyword_id))
   INTO rankings FROM pairs p JOIN data.keyword k ON k.workspace_id=r.workspace_id AND k.id=p.keyword_id
   HAVING count(*)>0;
 END IF;

 -- The month is the calendar month of the run in the schedule's own time zone.
 tz:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
 local_month:=date_trunc('month',to_timestamp(r.slot_at/1000.0) AT TIME ZONE tz);
 month_start:=floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000);
 month_end:=floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000);
 IF s.tool_kind='audit' THEN
   SELECT * INTO q FROM jobs._audit_quota_counts(s.workspace_id,s.organization_id,month_start,month_end);
   SELECT * INTO lim FROM jobs.automation_limits();
   budget:=jsonb_build_object('siteUsed',q.site_used,'siteLimit',lim.site_limit,
     'accountUsed',q.account_used,'accountLimit',lim.account_limit);
 ELSIF s.tool_kind='tracking' THEN
   -- Direct accounts pay the supplier, never the wallet.
   prepaid:=EXISTS(SELECT FROM jobs.keyword_order o WHERE o.automation_schedule_id=r.schedule_id
     AND o.scheduled_at=r.slot_at AND o.workspace_id=r.workspace_id AND o.plan#>>'{quote,channel}'<>'selfhost');
   budget:=jsonb_build_object('spentCents',jobs.automation_month_spent(s,month_start,month_end),
     'capCents',s.cap_per_month_cents,'availableCents',CASE WHEN prepaid THEN
       (SELECT greatest(0,w.balance-w.reserved) FROM billing.wallet w WHERE w.organization_id=s.organization_id) END);
 END IF;
 RETURN jsonb_build_object('runId',r.id,'scheduleId',s.id,'scheduleName',s.name,'toolKind',s.tool_kind,
   'status',r.status,'costCents',r.cost_cents,'reason',r.reason,'summary',r.summary,'audit',audit,
   'rankings',rankings,'budget',budget,'month',to_char(local_month,'YYYY-MM'),
   'low',(SELECT e.alert_low FROM jobs.automation_run e WHERE e.schedule_id=r.schedule_id AND e.id<>r.id
     AND e.alert_low IS NOT NULL ORDER BY e.slot_at DESC LIMIT 1),
   -- Finished runs without a stored state date from before this migration.
   'untracked',EXISTS(SELECT FROM jobs.automation_run e WHERE e.schedule_id=r.schedule_id AND e.id<>r.id
     AND e.status IN ('completed','failed') AND e.alert_state IS NULL),
   'rules',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'event',l.event,'threshold',l.threshold)
     ORDER BY l.created_at,l.id),'[]') FROM app.automation_rule l WHERE l.schedule_id=s.id AND l.enabled));
END $$;

CREATE FUNCTION jobs.close_automation_alerts(rid uuid,low jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.automation_run SET alert_state='done',alert_low=low WHERE id=rid AND alert_state='pending';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.pending_automation_alerts(),jobs.automation_alert_facts(uuid),
 jobs.close_automation_alerts(uuid,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.pending_automation_alerts(),jobs.automation_alert_facts(uuid),
 jobs.close_automation_alerts(uuid,jsonb) TO cf_worker;

-- Notices of the Site Audit (audit_preferences.sql) know only the retired HTTPS plan. Runs of
-- shared schedules count as scheduled too, and a date that never started is reported.
-- Only runs since this migration, so no old state appears at once.
DO $change$
DECLARE r record; definition text;
BEGIN
 definition:=pg_get_functiondef('app.read_audit_preferences(uuid)'::regprocedure);
 FOR r IN SELECT * FROM (VALUES
   ('SELECT j.id,j.status,j.created_at,s.planned_at,r.rule',
    'SELECT j.id,j.status,j.created_at,coalesce(s.planned_at,n.slot_at) AS planned_at,r.rule'),
   ('JOIN rules r ON r.scheduled=(s.id IS NOT NULL)',
    $new$LEFT JOIN jobs.automation_run n ON n.operation_id=j.id AND n.workspace_id=w AND n.alert_state IS NOT NULL
   JOIN rules r ON r.scheduled=(s.id IS NOT NULL OR n.id IS NOT NULL)$new$),
   ($old$AND s.state IN ('missed','failed','blocked')$old$,
    $new$AND s.state IN ('missed','failed','blocked')
   UNION ALL
   SELECT n.id,n.finished_at,n.slot_at,
     CASE n.status WHEN 'skipped' THEN 'missed' WHEN 'failed' THEN 'failed' ELSE 'blocked' END,NULL,NULL,'schedule',NULL,NULL
   FROM jobs.automation_run n JOIN jobs.automation_schedule p ON p.id=n.schedule_id AND p.tool_kind='audit'
   JOIN rules r ON r.scheduled AND r.rule->'triggers' ? 'schedule'
   WHERE n.workspace_id=w AND n.organization_id=site.org AND n.operation_id IS NULL AND n.finished_at IS NOT NULL
     AND n.alert_state IS NOT NULL AND n.status IN ('skipped','failed','blocked_quota','blocked_budget')$new$)
 ) changes(prior,replacement) LOOP
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected audit notice marker';
   END IF;
   definition:=replace(definition,r.prior,r.replacement);
 END LOOP;
 EXECUTE definition;
END $change$;
