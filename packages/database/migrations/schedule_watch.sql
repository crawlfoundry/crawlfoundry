-- A free schedule that looks at what a website already stores and only reports: fewer clicks or
-- visits, a source that went silent, worse local rankings, tasks that wait for a person. It measures
-- and buys nothing. What it reports are ordinary rules of a schedule (core/src/watch-alerts.ts).
DO $$
DECLARE source text; r record;
BEGIN
 SELECT pg_get_constraintdef(c.oid) INTO STRICT source FROM pg_constraint c
  WHERE c.conrelid='jobs.automation_schedule'::regclass AND c.conname='automation_schedule_tool_kind_check';
 IF cardinality(string_to_array(source,'''audit''::text'))<>2 THEN RAISE EXCEPTION 'Unexpected kinds of schedules'; END IF;
 EXECUTE 'ALTER TABLE jobs.automation_schedule DROP CONSTRAINT automation_schedule_tool_kind_check,
  ADD CONSTRAINT automation_schedule_tool_kind_check '||replace(source,'''audit''::text','''audit''::text, ''watch''::text');
 -- Every function keeps its body, only the named line changes.
 FOR r IN SELECT * FROM (VALUES
  ('jobs.valid_automation_scope(text,jsonb)','WHEN ''index'' THEN','WHEN ''watch'' THEN scope=''{"kind":"watch"}''::jsonb
      WHEN ''index'' THEN'),
  ('jobs.automation_paid(text)','''reports'',''index''','''reports'',''index'',''watch'''),
  ('jobs.lock_automation_payer(uuid,uuid)','NOT IN (''audit'',''index'')','NOT IN (''audit'',''index'',''watch'')'),
  -- agent_plans.sql finds its place by the list of free kinds in front of this, so that stays.
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','AND jobs.automation_buyer(app.config(''actor''),s.workspace_id) IS NOT TRUE',
   'AND jobs.automation_buyer(app.config(''actor''),s.workspace_id) IS NOT TRUE AND s.tool_kind<>''watch'''),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','IF s.tool_kind=''index'' THEN RETURN jobs.admit_automation_index(s,rid,at_ms); END IF;',
   'IF s.tool_kind=''index'' THEN RETURN jobs.admit_automation_index(s,rid,at_ms); END IF;
  IF s.tool_kind=''watch'' THEN RETURN jobs.admit_automation_watch(s,rid); END IF;'),
  -- When it finished, and whether a newer run already reported the present state.
  ('jobs.automation_alert_facts(uuid)','''status'',r.status,','''status'',r.status,''finishedAt'',r.finished_at,''stale'',stale,')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- The run is over at once, its messages follow like those of every other run.
CREATE FUNCTION jobs.admit_automation_watch(s jobs.automation_schedule,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE since bigint; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 -- Periods follow each other without a gap, so every event is reported exactly once. The first one
 -- starts with the schedule. What was written in the last ten seconds may not be visible yet.
 SELECT (r.summary->>'until')::bigint INTO since FROM jobs.automation_run r
  WHERE r.schedule_id=s.id AND r.status='completed' AND r.summary ? 'until' ORDER BY r.finished_at DESC,r.slot_at DESC LIMIT 1;
 since:=coalesce(since,s.created_at);
 UPDATE jobs.automation_run SET status='completed',cost_cents=0,finished_at=at_ms,alert_state='pending',
  summary=jsonb_build_object('since',since,'until',greatest(since,at_ms-10000)) WHERE id=rid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jobs.automation_decision(s,rid,'admit_watch');
END $$;

-- The stored days of a source, the list data.measured_days reads for people. Null: none is connected.
CREATE FUNCTION jobs.watch_days(w uuid,org uuid,f text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('source',data.measured_head(s),'reports',data.measured_series(s))
 FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
 WHERE s.workspace_id=w AND s.feature=f AND s.organization_id=org AND s.customer_id=a.customer_id
$$;
-- Only what the rules of the schedule ask for. A module that is switched off has nothing to report.
CREATE FUNCTION jobs.watch_facts(rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; off text[]; wanted text[]; since bigint; until bigint;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM jobs.automation_run WHERE id=rid AND status='completed';
 IF NOT FOUND THEN RETURN NULL; END IF;
 since:=(r.summary->>'since')::bigint; until:=(r.summary->>'until')::bigint;
 SELECT i.disabled_modules||o.disabled_modules INTO STRICT off FROM app.organization o CROSS JOIN app.installation i WHERE o.id=r.organization_id;
 SELECT coalesce(array_agg(l.threshold->>'metric'),'{}') INTO wanted FROM app.automation_rule l
  WHERE l.schedule_id=r.schedule_id AND l.enabled AND l.event='threshold_reached';
 RETURN jsonb_build_object(
  'googleSearch',CASE WHEN wanted&&ARRAY['clicks_drop','measurement_stopped'] AND NOT 'googleSearch'=ANY(off)
    THEN jobs.watch_days(r.workspace_id,r.organization_id,'googleSearch') END,
  'monitoring',CASE WHEN wanted&&ARRAY['visits_drop','measurement_stopped'] AND NOT 'monitoring'=ANY(off)
    THEN jobs.watch_days(r.workspace_id,r.organization_id,'monitoring') END,
  'local',CASE WHEN wanted&&ARRAY['local_found_drop','local_top3_drop'] AND NOT 'keywords'=ANY(off) THEN
    (SELECT coalesce(jsonb_agg(a.id ORDER BY a.settled_at,a.id),'[]') FROM (SELECT g.id,g.settled_at FROM jobs.area_run g
      WHERE g.workspace_id=r.workspace_id AND g.organization_id=r.organization_id AND g.state IN ('ready','partial')
       AND g.settled_at>since AND g.settled_at<=until ORDER BY g.settled_at DESC,g.id LIMIT 50) a) ELSE '[]' END,
  'tasks',CASE WHEN 'tasks_waiting'=ANY(wanted) AND NOT 'agents'=ANY(off) THEN
    (SELECT coalesce(jsonb_agg(e.v ORDER BY e.n),'[]') FROM jsonb_array_elements(data.action_events(r.workspace_id,since,200)) WITH ORDINALITY e(v,n)
      WHERE (e.v->>'at')::bigint<=until) ELSE '[]' END,
  -- What was still going on at the date before. It is reported again only after it was over.
  'raised',coalesce((SELECT p.summary->'raised' FROM jobs.automation_run p WHERE p.schedule_id=r.schedule_id AND p.id<>r.id
    AND p.status='completed' AND p.summary ? 'raised' ORDER BY p.finished_at DESC,p.slot_at DESC LIMIT 1),'[]'));
END $$;
CREATE FUNCTION jobs.note_watch(rid uuid,raised jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.automation_run SET summary=summary||jsonb_build_object('raised',raised) WHERE id=rid AND alert_state='pending';
END $$;
REVOKE ALL ON FUNCTION jobs.admit_automation_watch(jobs.automation_schedule,uuid),jobs.watch_days(uuid,uuid,text),
 jobs.watch_facts(uuid),jobs.note_watch(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.watch_facts(uuid),jobs.note_watch(uuid,jsonb) TO cf_worker;
