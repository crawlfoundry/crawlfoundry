-- Alerts for pages that left the Google index. A date only reads what the monitor stored, is
-- finished in the same step and costs nothing.

-- Archived and closed websites need no rule here: app.authority refuses them before any branch.
CREATE FUNCTION jobs.admit_automation_index(s jobs.automation_schedule, rid uuid, at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE m data.index_monitor; since bigint; until bigint; n int; lost jsonb;
BEGIN
 -- finish_index_batch holds the same row, so no reading of this period is still on its way.
 SELECT * INTO m FROM data.index_monitor WHERE workspace_id=s.workspace_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','index_off'); END IF;
 until:=floor(extract(epoch FROM clock_timestamp())*1000);
 -- Periods follow each other without a gap, so every loss is reported exactly once, also after
 -- missed dates. The first period starts with the schedule and never reports older losses.
 SELECT (r.summary->>'until')::bigint INTO since FROM jobs.automation_run r
  WHERE r.schedule_id=s.id AND r.status='completed' AND r.summary ? 'until' ORDER BY r.finished_at DESC,r.slot_at DESC LIMIT 1;
 since:=coalesce(since,s.created_at);
 SELECT count(*) INTO n FROM data.index_page p WHERE p.monitor=m.id AND p.checked_at>since AND p.checked_at<=until;
 -- A page that is back in the index is no loss any more.
 WITH gone AS (
  SELECT p.path,p.state,p.clicks FROM data.index_page p WHERE p.monitor=m.id AND p.state>1 AND EXISTS(
   SELECT FROM data.index_change c WHERE c.page=p.id AND c.was=1 AND c.at>since AND c.at<=until)
 )
 SELECT jsonb_build_object('dropped',(SELECT count(*) FROM gone),'pages',coalesce((SELECT jsonb_agg(
   jsonb_build_object('path',g.path,'reason',g.state) ORDER BY g.clicks DESC,g.path)
   FROM (SELECT * FROM gone ORDER BY clicks DESC,path LIMIT 3) g),'[]')) INTO lost;
 UPDATE jobs.automation_run SET status='completed',cost_cents=0,finished_at=until,alert_state='pending',
  summary=lost||jsonb_build_object('since',since,'until',until,'checked',n) WHERE id=rid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jobs.automation_decision(s,rid,'admit_index');
END $$;
REVOKE ALL ON FUNCTION jobs.admit_automation_index(jobs.automation_schedule,uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Two schedules would report the same pages twice. The service refuses the second one, this
-- index decides when two requests arrive together.
CREATE UNIQUE INDEX automation_schedule_index ON jobs.automation_schedule(workspace_id) WHERE tool_kind='index';

-- All markers must match the installed predecessor exactly once or the migration rolls back.
DO $change$
DECLARE r record; definition text;
BEGIN
 definition:=pg_get_constraintdef((SELECT oid FROM pg_constraint
  WHERE conrelid='jobs.automation_schedule'::regclass AND conname='automation_schedule_tool_kind_check'));
 IF cardinality(string_to_array(definition,'''reports''::text'))<>2 THEN
  RAISE EXCEPTION 'Unexpected list of schedule tools';
 END IF;
 ALTER TABLE jobs.automation_schedule DROP CONSTRAINT automation_schedule_tool_kind_check;
 EXECUTE 'ALTER TABLE jobs.automation_schedule ADD CONSTRAINT automation_schedule_tool_kind_check '
  ||replace(definition,'''reports''::text','''reports''::text, ''index''::text');
 FOR r IN SELECT * FROM (VALUES
   ('jobs.valid_automation_scope(text,jsonb)','CASE kind',
    $new$CASE kind
      WHEN 'index' THEN scope='{"kind":"index"}'::jsonb$new$),
   -- Reads stored readings only. No price, no limits, and the right to start is enough.
   ('jobs.automation_paid(text)','(''audit'',''reports''','(''audit'',''reports'',''index'''),
   ('jobs.claim_automation_slot(uuid,bigint,jsonb)',
    'RETURN jobs.reject_automation_run(s,rid,at_ms,''skipped'',''not_supported'');',
    $new$IF s.tool_kind='index' THEN RETURN jobs.admit_automation_index(s,rid,at_ms); END IF;
  RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','not_supported');$new$),
   -- "Run now" of a tool that buys nothing and sends nothing stays with the edit level, like an audit.
   ('jobs.claim_automation_slot(uuid,bigint,jsonb)','IF s.tool_kind<>''audit'' AND jobs.automation_buyer(',
    'IF s.tool_kind NOT IN (''audit'',''index'') AND jobs.automation_buyer('),
   ('jobs.lock_automation_payer(uuid,uuid)','IF s.tool_kind<>''audit'' AND jobs.automation_buyer(',
    'IF s.tool_kind NOT IN (''audit'',''index'') AND jobs.automation_buyer('),
   -- The facts are the summary frozen by the run. Nothing checked means no measurement. Every
   -- run covers its own period, so a newer one never makes it stale.
   ('jobs.automation_alert_facts(uuid)','''rankings'',rankings,',
    $new$'rankings',rankings,'index',CASE WHEN s.tool_kind='index' AND r.status='completed'
     AND (r.summary->>'checked')::integer>0 THEN r.summary END,$new$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected index schedule marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
