-- Paid schedules of programs (docs/adr/0020-agent-access.md). One confirmed preview
-- covers every run until the end of the schedule: its own budget (kind purchase) holds
-- the total, and inside a budget of the connection each run counts there as well.
-- jobs.agent_order names the schedule with source 'schedule', so it runs on exactly one
-- purchase. A person who confirms or resumes it in the app takes it over.

-- What the schedules of a connection may still cost before they end. Only those of its
-- budget and only while they run. With a schedule: that one alone.
CREATE FUNCTION jobs.agent_plans_rest(key_id uuid,only_one uuid DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(greatest(0,least(o.maximum_cents,s.cap_total_cents)-u.charged-u.held)),0)::bigint
 FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
 LEFT JOIN jobs.automation_schedule s ON s.id=l.order_id
 CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
 WHERE o.grant_id=key_id AND o.mandate_id IS NOT NULL AND (only_one IS NULL OR l.order_id=only_one)
   AND ((s.state='active' AND s.deleted_at IS NULL
       AND coalesce(jobs.automation_ends_at(s.rhythm)>extract(epoch FROM statement_timestamp())*1000,true))
     OR EXISTS(SELECT FROM jobs.area_schedule c WHERE c.id=l.order_id AND c.state='active')) $$;
-- Counts the runs of a schedule for the purchase it runs on. The answer is the reason
-- why this run may not start: agent_access ends the schedule, agent_budget only skips it.
CREATE FUNCTION jobs.follow_agent_schedule(sid uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer;
BEGIN
 SELECT x.* INTO o FROM jobs.agent_order l JOIN jobs.agent_offer x ON x.id=l.offer_id WHERE l.source='schedule' AND l.order_id=sid;
 IF o.id IS NOT NULL THEN
   IF jobs.agent_may_send('schedule',sid) IS NOT TRUE THEN
     RETURN CASE jobs.agent_order_stop('schedule',sid) WHEN 'budget' THEN 'agent_budget' ELSE 'agent_access' END; END IF;
   -- A renewed budget carries on what the one before had allowed.
   IF o.mandate_id IS NOT NULL THEN
     UPDATE jobs.agent_offer SET mandate_id=(app.newest_mandate(o.grant_id)).id WHERE id=o.id RETURNING * INTO o; END IF;
 END IF;
 PERFORM jobs.use_agent_purchase(o);
 RETURN NULL;
END $$;
-- The schedule belongs to the calling connection, which may still pay for its runs.
CREATE FUNCTION jobs.own_agent_schedule(sid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.agent_order l JOIN jobs.agent_offer o ON o.id=l.offer_id JOIN app.identity() i ON i.binding='grant:'||o.grant_id::text
   WHERE l.source='schedule' AND l.order_id=sid) AND jobs.agent_order_stop('schedule',sid) IS NULL $$;

-- Dates per week. A single date comes before every rhythm that repeats.
CREATE FUNCTION jobs.automation_pace(rhythm jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE rhythm->>'frequency' WHEN 'daily' THEN 7 WHEN 'monthly' THEN 0.25 WHEN 'once' THEN 0
  WHEN 'weekly' THEN greatest(1,coalesce(jsonb_array_length(nullif(rhythm->'weekdays','null'::jsonb)),1)) END $$;
-- A run with the new scope reads nothing that the old one left out, today or later. A price of
-- today does not show that: a filter that matches the same keywords now can match more tomorrow.
CREATE FUNCTION jobs.automation_scope_fits(w uuid,kind text,before jsonb,after jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(after=before OR CASE kind
  WHEN 'metrics' THEN (after->>'olderThanDays')::integer>=(before->>'olderThanDays')::integer
   AND (before->>'market' IS NULL OR upper(after->>'market')=upper(before->>'market'))
  WHEN 'tracking' THEN coalesce((after->>'depth')::integer,10)<=coalesce((before->>'depth')::integer,10)
   AND NOT EXISTS(SELECT FROM unnest(ARRAY['protect','fresh']) f WHERE after->>f='true' AND before->>f IS DISTINCT FROM 'true')
   AND CASE WHEN after->>'filter'='selected' THEN NOT EXISTS(
     SELECT FROM jsonb_array_elements_text(coalesce(nullif(after->'keywordIds','null'::jsonb),'[]')) x WHERE NOT EXISTS(
      SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=x::uuid AND k.tracked AND jobs.tracking_reads(coalesce(before->>'filter','all'),before->>'tag',
       ARRAY(SELECT i::uuid FROM jsonb_array_elements_text(coalesce(nullif(before->'keywordIds','null'::jsonb),'[]')) i),before->>'device',before->>'market',k)))
    ELSE (coalesce(before->>'device','all')='all' OR after->>'device'=before->>'device')
     AND (coalesce(before->>'market','')='' OR upper(after->>'market')=upper(before->>'market'))
     AND (coalesce(before->>'filter','all')='all' OR (after->>'filter',after->>'tag') IS NOT DISTINCT FROM (before->>'filter',before->>'tag')) END
  END,false) $$;

-- Whoever changes a paid schedule: a program needs a confirmed preview for anything
-- that could cost more, and the schedule never exceeds that preview. Its next date comes no
-- sooner either. Otherwise moving the time after every run would buy one run after the other.
CREATE FUNCTION jobs.guard_agent_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.agent_purchase(); resumed boolean; more boolean; sooner boolean; ends bigint:=jobs.automation_ends_at(NEW.rhythm);
 most integer:=coalesce(NEW.cap_total_cents,(NEW.scope#>>'{agreed,totalCents}')::integer,0);
BEGIN
 IF session_user<>'cf_app' THEN RETURN NULL; END IF;
 IF TG_OP='INSERT' THEN resumed:=true; more:=true;
 ELSE
   resumed:=NEW.state='active' AND OLD.state<>'active';
   -- A limit that is missing on one side is never the smaller one.
   more:=(NEW.cap_per_run_cents IS DISTINCT FROM OLD.cap_per_run_cents AND (NEW.cap_per_run_cents<OLD.cap_per_run_cents) IS NOT TRUE)
     OR (NEW.cap_per_month_cents IS DISTINCT FROM OLD.cap_per_month_cents AND (NEW.cap_per_month_cents<OLD.cap_per_month_cents) IS NOT TRUE)
     OR (OLD.cap_total_cents IS NOT NULL AND (NEW.cap_total_cents IS NULL OR NEW.cap_total_cents>OLD.cap_total_cents))
     OR NEW.total_since IS DISTINCT FROM OLD.total_since OR coalesce(ends,9e15)>coalesce(jobs.automation_ends_at(OLD.rhythm),9e15)
     OR (NEW.tool_kind='visibility' AND NEW.scope IS DISTINCT FROM OLD.scope);
   IF app.channel()<>'app' THEN
     more:=more OR (jobs.automation_pace(NEW.rhythm)<=jobs.automation_pace(OLD.rhythm)) IS NOT TRUE
       OR jobs.automation_scope_fits(NEW.workspace_id,NEW.tool_kind,OLD.scope,NEW.scope) IS NOT TRUE;
     sooner:=OLD.state='active' AND coalesce(NEW.next_run_at<OLD.next_run_at,false);
   END IF;
 END IF;
 IF NOT resumed AND NOT more AND sooner IS NOT TRUE THEN RETURN NULL; END IF;
 IF o.id IS NOT NULL AND o.kind='automation.schedule' THEN
   IF (NEW.workspace_id=o.workspace_id AND NEW.cap_per_run_cents<=(o.plan->>'perRunCents')::integer
     AND NEW.cap_per_month_cents<=(o.plan->>'perMonthCents')::integer AND most<=o.maximum_cents AND ends<=(o.plan->>'endsAt')::bigint) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.assign_agent_schedule(o,NEW.id);
 ELSIF app.channel()='app' THEN DELETE FROM jobs.agent_order WHERE source='schedule' AND order_id=NEW.id;
 ELSIF more OR jobs.own_agent_schedule(NEW.id) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION jobs.assign_agent_schedule(o jobs.agent_offer,sid uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO jobs.agent_order(source,order_id,offer_id,created_at) VALUES('schedule',sid,o.id,floor(extract(epoch FROM clock_timestamp())*1000))
 ON CONFLICT(source,order_id) DO UPDATE SET offer_id=EXCLUDED.offer_id,created_at=EXCLUDED.created_at $$;
CREATE TRIGGER guard_agent_schedule AFTER INSERT OR UPDATE ON jobs.automation_schedule FOR EACH ROW
 WHEN (jobs.automation_paid(NEW.tool_kind)) EXECUTE FUNCTION jobs.guard_agent_schedule();
-- A free schedule costs no money, but it crawls, issues a report or evaluates index checks. A program
-- starts none of it through a date when its connection may not do it by hand.
CREATE FUNCTION jobs.may_start_free(w uuid,kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR kind='watch' OR app.grant_allows(w,CASE kind WHEN 'index' THEN 'search_console' ELSE kind END,
  CASE kind WHEN 'reports' THEN 'write' ELSE 'run' END) $$;
CREATE FUNCTION jobs.guard_free_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' THEN
   IF NEW.rhythm=OLD.rhythm AND NEW.scope IS NOT DISTINCT FROM OLD.scope AND (NEW.state<>'active' OR OLD.state='active') THEN RETURN NULL; END IF;
 END IF;
 IF jobs.may_start_free(NEW.workspace_id,NEW.tool_kind) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER guard_free_schedule AFTER INSERT OR UPDATE ON jobs.automation_schedule FOR EACH ROW
 WHEN (NOT jobs.automation_paid(NEW.tool_kind)) EXECUTE FUNCTION jobs.guard_free_schedule();
-- A local grid is confirmed with the prices of all its runs. Every confirmation gets a new hash.
CREATE FUNCTION jobs.guard_agent_grid() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.agent_purchase();
BEGIN
 IF o.id IS NOT NULL THEN
   IF NEW.workspace_id IS DISTINCT FROM o.workspace_id OR (NEW.quoted_total_cents<=o.maximum_cents) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.assign_agent_schedule(o,NEW.id);
 ELSIF app.channel()='app' THEN DELETE FROM jobs.agent_order WHERE source='schedule' AND order_id=NEW.id;
 ELSE RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER guard_agent_grid AFTER UPDATE ON jobs.area_schedule FOR EACH ROW
 WHEN (NEW.approval_hash IS NOT NULL AND NEW.approval_hash IS DISTINCT FROM OLD.approval_hash) EXECUTE FUNCTION jobs.guard_agent_grid();

-- An ended connection rests its schedules at once and says why in their history. A run
-- that starts at this moment is skipped here and finds out itself (follow_agent_schedule).
CREATE FUNCTION jobs.rest_agent_schedules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule; rid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 FOR s IN SELECT x.* FROM jobs.automation_schedule x JOIN jobs.agent_order l ON l.source='schedule' AND l.order_id=x.id
   JOIN jobs.agent_offer o ON o.id=l.offer_id AND o.grant_id=NEW.id
   WHERE x.state='active' AND x.deleted_at IS NULL ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
   INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,reason,cost_cents,created_at,finished_at)
   VALUES(s.id,at_ms,s.workspace_id,s.organization_id,'failed','agent_access',0,at_ms,at_ms) ON CONFLICT(schedule_id,slot_at) DO NOTHING RETURNING id INTO rid;
   UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms,
     last_result=CASE WHEN rid IS NULL THEN last_result ELSE jsonb_build_object('runId',rid,'status','failed','reason','agent_access') END WHERE id=s.id;
 END LOOP;
 UPDATE jobs.area_schedule c SET state='blocked',reason='permission',next_at=NULL,version=c.version+1,updated_at=at_ms
 WHERE c.id IN (SELECT x.id FROM jobs.area_schedule x JOIN jobs.agent_order l ON l.source='schedule' AND l.order_id=x.id
   JOIN jobs.agent_offer o ON o.id=l.offer_id AND o.grant_id=NEW.id WHERE x.state='active' FOR UPDATE OF x SKIP LOCKED);
 RETURN NULL;
END $$;
CREATE TRIGGER rest_agent_schedules AFTER UPDATE OF revoked ON app.access_grant FOR EACH ROW
 WHEN (NEW.revoked AND NOT OLD.revoked) EXECUTE FUNCTION jobs.rest_agent_schedules();

-- For a preview: what this connection may still spend and until when.
CREATE FUNCTION jobs.agent_budget(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.mandate_left(app.newest_mandate((jobs.agent_buyer(w)).id),floor(extract(epoch FROM statement_timestamp())*1000)::bigint) $$;
-- What the other running schedules of this connection take from its budget of one period. Null: no budget.
CREATE FUNCTION jobs.agent_plans_month(w uuid,except_one uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('perPeriodCents',m.per_period_cents,'plans',coalesce((
   SELECT jsonb_agg(jsonb_build_object('rhythm',s.rhythm,'perRunCents',s.estimated_run_cents,'perMonthCents',s.cap_per_month_cents) ORDER BY s.id)
   FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
   JOIN jobs.automation_schedule s ON s.id=l.order_id AND s.id IS DISTINCT FROM except_one AND s.state='active' AND s.deleted_at IS NULL
     AND coalesce(jobs.automation_ends_at(s.rhythm)>extract(epoch FROM statement_timestamp())*1000,true)
   WHERE o.grant_id=m.grant_id AND o.mandate_id IS NOT NULL),'[]'::jsonb))
 FROM app.newest_mandate((jobs.agent_buyer(w)).id) m WHERE m.id IS NOT NULL AND m.ended_at IS NULL $$;
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['jobs.agent_plans_rest(uuid,uuid)','jobs.follow_agent_schedule(uuid)','jobs.own_agent_schedule(uuid)','jobs.guard_agent_schedule()',
   'jobs.automation_pace(jsonb)','jobs.automation_scope_fits(uuid,text,jsonb,jsonb)','jobs.may_start_free(uuid,text)','jobs.guard_free_schedule()',
   'jobs.assign_agent_schedule(jobs.agent_offer,uuid)','jobs.guard_agent_grid()','jobs.rest_agent_schedules()','jobs.agent_budget(uuid)','jobs.agent_plans_month(uuid,uuid)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION jobs.agent_budget(uuid),jobs.agent_plans_month(uuid,uuid) TO cf_app;

DO $$
DECLARE source text; r record; browser constant text:='app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''';
BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- What running schedules still need is not free for anything else.
  ('app.mandate_left(app.grant_mandate,bigint)','greatest(0,m.total_cents-t.charged-t.held)',
   'greatest(0,m.total_cents-t.charged-t.held-jobs.agent_plans_rest(m.grant_id))'),
  ('app.connection_budget(uuid,uuid)','''total'',jsonb_build_object(''chargedCents'',t.charged,''reservedCents'',t.held)',
   '''total'',jsonb_build_object(''chargedCents'',t.charged,''reservedCents'',t.held+jobs.agent_plans_rest(key_id))'),
  -- A changed schedule replaces its older self.
  ('jobs.budget_refusal(jobs.agent_offer,app.grant_mandate,bigint)','(o.plan->>''perMonthCents'')::bigint>m.per_period_cents OR o.maximum_cents>(room->>''totalLeftCents'')::bigint',
   '(o.plan->>''perMonthCents'')::bigint>m.per_period_cents OR o.maximum_cents>(room->>''totalLeftCents'')::bigint
      +CASE WHEN o.terms#>>''{order,scheduleId}'' IS NULL THEN 0 ELSE jobs.agent_plans_rest(o.grant_id,(o.terms#>>''{order,scheduleId}'')::uuid) END'),
  ('jobs.agent_purchase_view(jobs.agent_offer,bigint)','WHERE x.offer_id=o.id ORDER BY',
   'WHERE x.offer_id=o.id AND x.source<>''schedule'' ORDER BY'),
  ('jobs.agent_purchase_view(jobs.agent_offer,bigint)','''budget'',app.mandate_left(',
   '''scheduleId'',(SELECT x.order_id FROM jobs.agent_order x WHERE x.offer_id=o.id AND x.source=''schedule''),''budget'',app.mandate_left('),
  -- A run that was announced is stopped, paused or counted like any other purchase.
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','  IF s.tool_kind=''audit'' THEN',
   '  SELECT jobs.follow_agent_schedule(s.id) AS why INTO q;
  IF q.why IS NOT NULL THEN
    RETURN jobs.reject_automation_run(s,rid,at_ms,CASE q.why WHEN ''agent_budget'' THEN ''blocked_budget'' ELSE ''failed'' END,q.why);
  END IF;

  IF s.tool_kind=''audit'' THEN'),
  -- An action that is not set is no start.
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','app.config(''action'')<>''start''','app.config(''action'') IS DISTINCT FROM ''start'''),
  -- "Run now" of a program only for a schedule it pays for itself.
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','    IF s.tool_kind NOT IN (''audit'',''index'') AND jobs.automation_buyer(',
   '    IF app.channel()<>''app'' AND (CASE WHEN jobs.automation_paid(s.tool_kind) THEN jobs.own_agent_schedule(s.id) ELSE jobs.may_start_free(s.workspace_id,s.tool_kind) END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF s.tool_kind NOT IN (''audit'',''index'') AND jobs.automation_buyer('),
  ('jobs.reject_automation_run(jobs.automation_schedule,uuid,bigint,text,text)','IF why=''creator_permission'' THEN',
   'IF why IN (''creator_permission'',''agent_access'') THEN'),
  ('jobs.area_denial(jobs.area_schedule,jsonb,bigint)',' IF jsonb_array_length(c.approved_points) IS DISTINCT FROM c.points_count',
   ' IF jobs.agent_order_stop(''schedule'',c.id) IS NOT NULL THEN
   RETURN CASE jobs.agent_order_stop(''schedule'',c.id) WHEN ''budget'' THEN ''budget'' ELSE ''permission'' END; END IF;
 IF jsonb_array_length(c.approved_points) IS DISTINCT FROM c.points_count'),
  -- What a program brings back from the trash goes on only with a new confirmed preview, or
  -- when a person resumes it.
  ('jobs.trash_restore_schedule(uuid,text)',' UPDATE jobs.automation_schedule SET deleted_at=NULL,',
   ' IF app.channel()<>''app'' THEN DELETE FROM jobs.agent_order WHERE source=''schedule'' AND order_id=s.id; END IF;
 UPDATE jobs.automation_schedule SET deleted_at=NULL,'),
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)','   r:=jobs.area_admit(c,at_ms);',
   '   PERFORM jobs.follow_agent_schedule(c.id);
   r:=jobs.area_admit(c,at_ms);'),
  -- Pausing only holds back the coming dates. A run that was admitted ends as usual. Deleting the
  -- schedule, closing the website or withdrawing the access still stops what was not sent yet.
  ('jobs.keyword_access_valid(jobs.keyword_order)','-- Pausing or deleting the schedule withdraws','-- Deleting the schedule withdraws'),
  ('jobs.keyword_access_valid(jobs.keyword_order)','(state=''active'' OR j.sent_at IS NOT NULL)','(deleted_at IS NULL OR j.sent_at IS NOT NULL)'),
  ('jobs.link_schedule_allows(jobs.market_order)','s.tool_kind=''links'' AND s.state=''active''','s.tool_kind=''links'' AND s.deleted_at IS NULL'),
  ('jobs.visibility_batch_stop(jobs.visibility_batch)','s.state=''active'' AND s.created_by=b.actor','s.deleted_at IS NULL AND s.created_by=b.actor'),
  ('app.report_schedule_valid(app.report_schedule)','a.state=''active'' AND a.tool_kind=''reports''','a.deleted_at IS NULL AND a.tool_kind=''reports'''),
  -- An installation without a crawler is no moment to wait for.
  ('data.start_link_check(uuid,text,text,jsonb)','RETURN ''{"error":"unavailable"}'';',
   'RETURN jsonb_build_object(''error'',coalesce(app.site_crawl_refusal(),''unavailable''));')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
 -- These asked for a session in the browser. A connection comes in through its rights.
 -- One that is open already stays as it is, because more than one step opens them.
 FOR r IN SELECT * FROM (VALUES
  ('billing.purchase_cover(uuid,bigint)','w'),
  ('jobs.audit_quota_snapshot(uuid,bigint,bigint)','w'),
  ('jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint)','w'),
  ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)','w'),
  ('jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint)','w'),
  ('jobs.automation_schedule_get(uuid,uuid,bigint,bigint)','w'),
  ('jobs.automation_schedules(uuid,bigint,bigint)','w'),
  ('jobs.automation_tracking_keywords(uuid,text,text,uuid[],text,text)','w'),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)','w'),
  ('jobs.lock_automation_payer(uuid,uuid)','w'),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','app.config(''site'')::uuid'),
  ('jobs.advance_automation_schedule(uuid,bigint,bigint,jsonb)','app.config(''site'')::uuid'),
  ('jobs.note_automation_run(uuid,bigint,jsonb)','app.config(''site'')::uuid'),
  ('jobs.set_automation_run_requester(uuid)','app.config(''site'')::uuid')
  ) v(routine,site) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF position(browser IN source)=0 AND (position('app.person_or_grant(' IN source)>0 OR position('app.acts_in(' IN source)>0) THEN CONTINUE; END IF;
   IF cardinality(string_to_array(source,browser))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,browser,format('app.person_or_grant(%s) IS NOT TRUE',r.site));
 END LOOP;
END $$;

-- Lists, tags and a priority change neither the price nor the scope of an order, and what a keyword
-- measures never changes. Only a keyword that is gone or no longer watched refuses the order, or
-- one that somebody else measured the same way in the meantime.
CREATE OR REPLACE FUNCTION jobs.keyword_selection_valid(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
  WHERE (j.sent_at IS NULL OR i->>'unit' IS NOT NULL) AND NOT EXISTS(
  SELECT FROM data.keyword k WHERE k.workspace_id=j.workspace_id AND k.id=(i->>'id')::uuid
   AND (k.location='' OR j.plan#>>'{quote,kind}'<>'metrics')
   AND (j.plan#>>'{quote,kind}'<>'tracking' OR k.tracked)
   AND (j.sent_at IS NOT NULL OR (k.removal IS NULL AND NOT EXISTS(
     SELECT FROM data.keyword_reading r JOIN jobs.keyword_order other ON other.id=r.order_id
     WHERE r.workspace_id=j.workspace_id AND r.keyword_id=k.id AND other.id<>j.id AND other.workspace_id=j.workspace_id
       AND other.organization_id=j.organization_id AND other.customer_id=j.customer_id AND other.epoch=j.epoch
       AND other.settled_at>=coalesce(j.accepted_at,j.created_at)
       AND (r.kind='metrics')=(j.plan#>>'{quote,kind}'='metrics') AND (other.verifies IS NULL OR j.accepted_at IS NULL))))))
$$;

-- The second measurement of an order whose positions vanished suddenly, for whoever may see the order.
CREATE FUNCTION jobs.second_run(w uuid,first uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'state',jobs.run_state(j.state),'maximumCents',coalesce(p.cost->'maximumCents',to_jsonb(j.price)),
   'chargedCents',coalesce(p.cost->'chargedCents',to_jsonb(j.charged)))
 FROM jobs.keyword_order j CROSS JOIN LATERAL (SELECT jobs.keyword_external_charges(j) AS cost) p
 WHERE session_user='cf_app' AND app.permits(w,false) AND j.verifies=first AND j.workspace_id=w AND j.accepted_at IS NOT NULL
   AND j.organization_id=app.config('org')::uuid AND (jobs.run_costs(w) OR app.preferences(w)->>'canBuy'='true')
   AND jobs.run_shown(w,CASE j.plan#>>'{quote,kind}' WHEN 'tracking' THEN 'rankings' ELSE 'keywords' END)
$$;
REVOKE ALL ON FUNCTION jobs.second_run(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.second_run(uuid,uuid) TO cf_app;

-- The questions of programs that wait on one website, for the list of everything that
-- waits. A program sees its own.
CREATE FUNCTION jobs.purchase_questions(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); key_id uuid; decides boolean;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.channel()='app' THEN
   IF NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=app.config('actor') AND m.organization_id::text=app.config('org') AND m.active
     AND (m.role<>'member' OR m.level<>'customer')) THEN RETURN '[]'; END IF;
   decides:=app.preferences(w)->>'canBuy' IS NOT DISTINCT FROM 'true';
 ELSE SELECT g.id INTO key_id FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text;
   IF key_id IS NULL THEN RETURN '[]'; END IF; decides:=false;
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'kind','purchase','workspaceId',w,
   'title',o.kind||(SELECT coalesce(': '||string_agg((l.value->>'quantity')||' x '||(l.value->>'item'),', ' ORDER BY l.ordinality),'')
     FROM jsonb_array_elements(o.shown->'items') WITH ORDINALITY l),'number',o.number,
   'amountCents',nullif(o.maximum_cents,0),'reason',coalesce(o.note,o.reason),'person',(SELECT u.name FROM auth."user" u WHERE u.id=g.user_id),
   'mine',g.user_id=app.config('actor'),'decides',decides,'since',o.asked_at,'expiresAt',o.open_until))
   FROM jobs.agent_offer o JOIN app.access_grant g ON g.id=o.grant_id AND app.live_grant(g)
   WHERE o.workspace_id=w AND o.state='waiting' AND o.open_until>at_ms AND (key_id IS NULL OR o.grant_id=key_id)),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.purchase_questions(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.purchase_questions(uuid) TO cf_app;

INSERT INTO app.grant_opening(area,need,feature) VALUES ('automation','buy',''),('automation','buy','keywords'),
 ('automation','buy','backlinks'),('automation','buy','visibility') ON CONFLICT DO NOTHING;
