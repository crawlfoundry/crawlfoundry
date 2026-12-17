-- Optional end date for every shared schedule. Rank campaigns become shared schedules (17 Dec 2026).
--
-- 1. The end date stays rhythm.endDate: the last calendar day with a run, in the schedule's
--    time zone. jobs.automation_ends_at derives the exclusive end in UTC milliseconds.
--    A schedule past its end reads as 'ended'. Its stored state stays 'active' or 'paused',
--    so a new end date or none reactivates it.
-- 2. A member can only set an end date that lies in the future.
-- 3. jobs.claim_automation_slot refuses every slot on or after the end, planned or started
--    by hand. Review findings of the same step: a ranking run measures every chosen keyword,
--    local ones included, in orders of at most 100 under one ceiling. "Run now" never moves
--    the planned date and a stale planned date moves on. Missed dates show as a gap. The
--    month of the warning follows the schedule's time zone and time zones are checked.
-- 4. The schedule read models carry the derived state and the end. The unified list
--    loses its rank campaign branch, because no campaign runs on its own any more.
-- 5. Every live rank campaign (active, paused, blocked) of the current installation becomes
--    a tracking schedule of the same keywords, depth and creator: same cadence and UTC time,
--    the campaign's next date, its price per check as the ceiling per run, the checks one
--    month can hold as the monthly ceiling and the date of its last remaining check as the
--    end date. The campaign ends with a new consent. A check that was admitted but not yet
--    sent is refused at dispatch and settles without charge, so its reservation is released
--    once. A check already sent settles as before. Orders keep campaign_id, so the measured
--    history stays linked. Running the step again changes nothing.
-- 6. The campaign timer and campaign commands are removed. jobs.rank_campaign stays as history.
--
-- AI visibility plans, market series and area schedules keep their own dispatchers.

-- 1. End of a schedule ---------------------------------------------------------------------
CREATE FUNCTION jobs.automation_ends_at(rhythm jsonb) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN rhythm->>'endDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
   floor(extract(epoch FROM (((rhythm->>'endDate')::date+1)::timestamp
     AT TIME ZONE coalesce(nullif(rhythm->>'timezone',''),'Europe/Berlin')))*1000)::bigint END
$$;
REVOKE ALL ON FUNCTION jobs.automation_ends_at(jsonb) FROM PUBLIC, cf_app, cf_worker;

-- The state a member sees. The stored state is only 'active' or 'paused'.
CREATE FUNCTION jobs.automation_status(s jobs.automation_schedule) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jobs.automation_ends_at(s.rhythm)<=floor(extract(epoch FROM now())*1000)
   THEN 'ended' ELSE s.state END
$$;
REVOKE ALL ON FUNCTION jobs.automation_status(jobs.automation_schedule) FROM PUBLIC, cf_app, cf_worker;

-- 2. A new end date lies in the future -----------------------------------------------------
-- An unchanged end date may lie in the past: renaming an ended schedule keeps it ended.
CREATE FUNCTION jobs.guard_automation_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_app' AND jobs.automation_ends_at(NEW.rhythm) IS NOT NULL
    AND (TG_OP='INSERT' OR NEW.rhythm->'endDate' IS DISTINCT FROM OLD.rhythm->'endDate'
      OR NEW.rhythm->'timezone' IS DISTINCT FROM OLD.rhythm->'timezone')
    AND jobs.automation_ends_at(NEW.rhythm)<=floor(extract(epoch FROM clock_timestamp())*1000)
 THEN RAISE check_violation USING MESSAGE='automation_end_past'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.guard_automation_end() FROM PUBLIC, cf_app, cf_worker;
CREATE TRIGGER automation_schedule_end BEFORE INSERT OR UPDATE OF rhythm ON jobs.automation_schedule
  FOR EACH ROW EXECUTE FUNCTION jobs.guard_automation_end();

-- 3. Claim one slot ----------------------------------------------------------------------------
-- automation_tools.sql text with these changes: no slot on or after the end date, a stale
-- planned date reports itself, a ranking run spans several orders of at most 100 keywords
-- under one ceiling, and the unused estimate and month parameters are gone.
DROP FUNCTION jobs.claim_automation_slot(uuid,bigint,bigint,bigint,integer,jsonb);
CREATE FUNCTION jobs.claim_automation_slot(sid uuid, slot_ms bigint, tracking_plans jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s jobs.automation_schedule; w app.workspace; auth_rec record; b billing.wallet; bud billing.budget;
  run_rec jobs.automation_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  q record; lim record; month_spent integer; m_start bigint; m_end bigint; tz text; local_month timestamp;
  op_id uuid; res_id uuid; crawl_mode text; page_lim integer; op_price integer; op_input jsonb;
  time_key text; unit_amt integer; oid uuid; kj jobs.keyword_order; k_decision text; k_quote jsonb;
  eff_cents integer; interactive boolean:=session_user='cf_app'; plan jsonb; deliveries jsonb:='[]'::jsonb;
  first_order uuid;
  approved jsonb; approval app.public_https_approval; op_row jobs.operation; crawl_reason text;
BEGIN
  PERFORM set_config('cf.automation_run','',true);
  IF session_user='cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
    PERFORM FROM jobs.automation_schedule WHERE id=sid;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF interactive THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action')<>'start' THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid AND organization_id=app.config('org')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF app.permits(s.workspace_id,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF jobs.automation_paid(s.tool_kind) AND jobs.automation_buyer(app.config('actor'),s.workspace_id) IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  SELECT a.* INTO w FROM app.workspace a JOIN jobs.automation_schedule x ON x.workspace_id=a.id WHERE x.id=sid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM billing.lock_parents(w.id,w.organization_id,w.customer_id,
    (SELECT created_by FROM jobs.automation_schedule WHERE id=sid));
  SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF s.organization_id<>w.organization_id OR s.customer_id<>w.customer_id
     OR s.epoch IS DISTINCT FROM app.config('epoch')::uuid THEN
    UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms WHERE id=s.id AND state='active';
    RETURN jsonb_build_object('decision','paused');
  END IF;
  IF s.state<>'active' THEN RETURN jsonb_build_object('decision','paused'); END IF;
  -- automation_end.sql: no run on or after the end date, planned or "Run now". The schedule
  -- keeps its state and history and has no next date until its end date moves.
  IF jobs.automation_ends_at(s.rhythm)<=slot_ms THEN
    UPDATE jobs.automation_schedule SET next_run_at=NULL,updated_at=at_ms WHERE id=s.id AND next_run_at IS NOT NULL;
    RETURN jsonb_build_object('decision','paused');
  END IF;
  IF NOT interactive AND s.next_run_at IS DISTINCT FROM slot_ms THEN
    RETURN jsonb_build_object('decision','duplicate');
  END IF;
  IF interactive AND EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=s.id AND r.status IN ('claimed','started'))
  THEN RETURN jsonb_build_object('decision','duplicate'); END IF;

  tz:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
  local_month:=date_trunc('month',to_timestamp(slot_ms/1000.0) AT TIME ZONE tz);
  m_start:=floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000);
  m_end:=floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000);

  INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,created_at)
  VALUES (s.id,slot_ms,s.workspace_id,s.organization_id,'claimed',0,at_ms)
  ON CONFLICT (schedule_id,slot_at) DO NOTHING
  RETURNING * INTO run_rec;
  -- A planned date that already has a run is stale: the caller moves the schedule on
  -- under this lock, so the planner never claims the same date forever.
  IF NOT FOUND THEN RETURN jsonb_build_object('decision','duplicate','stale',NOT interactive); END IF;

  IF EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=s.id AND r.id<>run_rec.id AND r.status IN ('claimed','started')) THEN
    UPDATE jobs.automation_run SET status='skipped',reason='previous_running',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','skipped','runId',run_rec.id,'reason','previous_running');
  END IF;

  -- The schedule acts for its creator. Without write access it pauses.
  SELECT * INTO auth_rec FROM app.authority(s.created_by,s.workspace_id);
  IF NOT FOUND OR NOT auth_rec.writable OR auth_rec.org<>s.organization_id OR auth_rec.customer<>s.customer_id
     OR (jobs.automation_paid(s.tool_kind) AND (auth_rec.stamp<>s.access_stamp
       OR app.module_stamp(s.organization_id)<>s.modules_stamp OR jobs.automation_buyer(s.created_by,s.workspace_id) IS NOT TRUE))
  THEN
    UPDATE jobs.automation_run SET status='failed',reason='creator_permission',finished_at=at_ms WHERE id=run_rec.id;
    UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms WHERE id=s.id;
    RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','creator_permission',
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
  END IF;

  IF s.tool_kind='audit' THEN
    SELECT * INTO lim FROM jobs.automation_limits();
    SELECT * INTO q FROM jobs._audit_quota_counts(s.workspace_id,s.organization_id,m_start,m_end,run_rec.id);
    IF q.site_used>=lim.site_limit OR q.account_used>=lim.account_limit THEN
      UPDATE jobs.automation_run SET status='blocked_quota',
        reason=CASE WHEN q.site_used>=lim.site_limit THEN 'site_quota_exceeded' ELSE 'account_quota_exceeded' END,finished_at=at_ms
      WHERE id=run_rec.id RETURNING * INTO run_rec;
      RETURN jsonb_build_object('decision','blocked_quota','runId',run_rec.id,'reason',run_rec.reason,
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;
    -- Websites stored by host name (ADR 0008). The crawl starts here in the same
    -- transaction, for the creator, with the admission parts of the manual start.
    -- A website that is being crawled skips the date: that crawl delivers current
    -- results, and starting again would double host load and quota.
    IF w.offline AND w.origin IS NULL THEN
      IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=s.workspace_id
          AND j.status IN ('queued','running','acceptance_unknown')) THEN
        UPDATE jobs.automation_run SET status='skipped',reason='site_busy',finished_at=at_ms WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','skipped','runId',run_rec.id,'reason','site_busy');
      END IF;
      approved:=app.site_crawl_approval(s.workspace_id,s.created_by);
      -- A crawler that does not report yet is retried on the next ticks for two hours.
      IF approved='"offline"'::jsonb AND NOT interactive AND slot_ms>at_ms-7200000 THEN
        DELETE FROM jobs.automation_run WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','deferred');
      END IF;
      IF approved='"busy"'::jsonb THEN
        UPDATE jobs.automation_run SET status='skipped',reason='site_busy',finished_at=at_ms WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','skipped','runId',run_rec.id,'reason','site_busy');
      END IF;
      IF jsonb_typeof(approved)='string' THEN
        crawl_reason:=CASE approved WHEN '"limit"'::jsonb THEN 'crawl_limit'
          WHEN '"offline"'::jsonb THEN 'crawler_offline' ELSE 'site_unavailable' END;
        UPDATE jobs.automation_run SET status='failed',reason=crawl_reason,finished_at=at_ms WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason',crawl_reason,
          'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
      END IF;
      SELECT * INTO approval FROM app.public_https_approval WHERE id=(approved->>'approval')::uuid;
      op_input:=jobs.automation_crawl_input(s);
      -- The budgets of the creator, website and organization, as for a public slot.
      IF NOT jobs.slot_budget(approval,(op_input->>'pageLimit')::integer,at_ms) THEN
        UPDATE jobs.automation_run SET status='blocked_budget',reason='budget_counter_exceeded',finished_at=at_ms
        WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','blocked_budget','runId',run_rec.id,'reason','budget_counter_exceeded',
          'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
      END IF;
      PERFORM set_config('cf.automation_run',run_rec.id::text,true);
      INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
        result_id,price,price_version,access_revision)
      VALUES (gen_random_uuid(),s.organization_id,s.workspace_id,s.customer_id,s.created_by,op_input,at_ms,'queued',
        gen_random_uuid(),0,1,auth_rec.stamp)
      RETURNING * INTO op_row;
      PERFORM set_config('cf.automation_run','',true);
      INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
      VALUES (s.organization_id,'user:'||s.created_by,'audit.start',op_row.id,
        encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,op_row.id,op_input)::text,'UTF8')),'hex'),op_row.id);
      PERFORM billing.reserve_audit_units(op_row);
      UPDATE jobs.automation_run SET status='started',operation_id=op_row.id,cost_cents=0 WHERE id=run_rec.id;
      UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id AND organization_id=s.organization_id;
      PERFORM pg_notify('cf_changes','');
      RETURN jsonb_build_object('decision','admit_site_crawl','runId',run_rec.id,'operationId',op_row.id,
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;
    -- Static exports need an uploaded file and cannot run on a schedule.
    IF w.offline THEN
      UPDATE jobs.automation_run SET status='failed',reason='site_crawl_unscheduled',finished_at=at_ms WHERE id=run_rec.id;
      RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','site_crawl_unscheduled',
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;

    SELECT * INTO b FROM billing.wallet WHERE organization_id=s.organization_id FOR UPDATE;
    crawl_mode:=CASE WHEN w.origin IS NULL THEN 'sample' ELSE 'http' END;
    page_lim:=least(100,greatest(1,coalesce((s.scope->>'maxPages')::integer,25)));
    op_price:=b.price;
    op_input:=jsonb_build_object('mode',crawl_mode,'pageLimit',page_lim);
    IF w.origin IS NOT NULL AND op_price<>0 THEN
      UPDATE jobs.automation_run SET status='failed',reason='price_changed',finished_at=at_ms WHERE id=run_rec.id;
      RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','price_changed',
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;
    IF b.balance-b.reserved<op_price THEN
      UPDATE jobs.automation_run SET status='blocked_budget',reason='insufficient_balance',finished_at=at_ms WHERE id=run_rec.id;
      RETURN jsonb_build_object('decision','blocked_budget','runId',run_rec.id,'reason','insufficient_balance',
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;

    op_id:=gen_random_uuid();
    res_id:=gen_random_uuid();
    PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
      set_config('cf.site',s.workspace_id::text,true);
    BEGIN
      INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
        result_id,price,price_version,access_revision,automation_schedule_id,scheduled_at)
      VALUES (op_id,s.organization_id,s.workspace_id,s.customer_id,s.created_by,op_input,at_ms,'queued',
        res_id,op_price,b.price_version,auth_rec.stamp,s.id,slot_ms);
      INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id,rejected)
      VALUES (s.organization_id,'user:'||s.created_by,'audit.start',op_id,
        encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,op_id)::text,'UTF8')),'hex'),op_id,false);
      FOR bud IN SELECT * FROM billing.applies(s.workspace_id,s.organization_id,s.customer_id,s.created_by) LOOP
        time_key:=CASE bud.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE bud.period END;
        unit_amt:=CASE bud.unit WHEN 'cents' THEN op_price WHEN 'pages' THEN page_lim ELSE 1 END;
        INSERT INTO billing.counter(budget,"window") VALUES (bud.id,time_key) ON CONFLICT DO NOTHING;
        UPDATE billing.counter SET reserved=reserved+unit_amt
        WHERE budget=bud.id AND "window"=time_key AND bud.maximum-consumed-reserved>=unit_amt;
        IF NOT FOUND THEN RAISE serialization_failure; END IF;
        INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
        VALUES (s.workspace_id,op_id,bud.id,time_key,unit_amt);
      END LOOP;
      IF op_price>0 AND NOT billing.wallet_reserve(s.organization_id,'audit',op_id,s.created_by,op_price,op_price,
        b.price_version,at_ms) THEN RAISE check_violation; END IF;
      INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
      VALUES (s.workspace_id,op_id,'reserve',op_price,at_ms);
    EXCEPTION
      WHEN serialization_failure THEN
        UPDATE jobs.automation_run SET status='blocked_quota',reason='budget_counter_exceeded',finished_at=at_ms WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','blocked_quota','runId',run_rec.id,'reason','budget_counter_exceeded',
          'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
      WHEN check_violation THEN
        UPDATE jobs.automation_run SET status='blocked_budget',reason='insufficient_balance',finished_at=at_ms WHERE id=run_rec.id;
        RETURN jsonb_build_object('decision','blocked_budget','runId',run_rec.id,'reason','insufficient_balance',
          'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END;
    UPDATE jobs.automation_run SET status='started',operation_id=op_id,cost_cents=op_price WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','admit_audit','runId',run_rec.id,'operationId',op_id,
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name,
      'accepted',jsonb_build_object('operationId',op_id,
        'statusPath','/api/v1/workspaces/'||s.workspace_id||'/operations/'||op_id));
  END IF;

  -- Scheduled report editions (automation_tools.sql). Free, no purchase, no quota.
  IF s.tool_kind='reports' THEN
    RETURN jobs.admit_automation_report(s,run_rec.id,slot_ms,at_ms);
  END IF;

  IF s.tool_kind<>'tracking' THEN
    UPDATE jobs.automation_run SET status='skipped',reason='not_supported',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','skipped','runId',run_rec.id,'reason','not_supported');
  END IF;

  -- One run measures every chosen keyword. Orders hold at most 100 keywords, so the run
  -- is split into several orders that are capped, reserved and settled together.
  IF jsonb_typeof(tracking_plans) IS DISTINCT FROM 'array' OR jsonb_array_length(tracking_plans)=0
     OR EXISTS(SELECT FROM jsonb_array_elements(tracking_plans) p(v)
       WHERE p.v#>>'{quote,kind}' IS DISTINCT FROM 'tracking'
         OR p.v#>>'{quote,workspaceId}' IS DISTINCT FROM s.workspace_id::text
         OR p.v#>>'{quote,organizationId}' IS DISTINCT FROM s.organization_id::text
         OR coalesce(jsonb_array_length(p.v#>'{quote,items}'),0)=0)
     OR (SELECT count(DISTINCT p.v#>>'{quote,id}') FROM jsonb_array_elements(tracking_plans) p(v))
       <>jsonb_array_length(tracking_plans) THEN
    UPDATE jobs.automation_run SET status='failed',reason='no_quote',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','no_quote',
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
  END IF;
  SELECT sum((p.v#>>'{quote,maximumCents}')::bigint) INTO eff_cents FROM jsonb_array_elements(tracking_plans) p(v);
  SELECT coalesce(sum(coalesce(r.cost_cents,0))::integer,0) INTO month_spent
  FROM jobs.automation_run r
  WHERE r.schedule_id=s.id AND r.id<>run_rec.id AND r.slot_at>=m_start AND r.slot_at<m_end
    AND r.status IN ('started','completed');
  IF s.cap_per_run_cents IS NULL OR eff_cents>s.cap_per_run_cents THEN
    UPDATE jobs.automation_run SET status='blocked_budget',reason='run_cap_exceeded',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','blocked_budget','runId',run_rec.id,'reason','run_cap_exceeded',
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
  END IF;
  IF s.cap_per_month_cents IS NULL OR month_spent+eff_cents>s.cap_per_month_cents THEN
    UPDATE jobs.automation_run SET status='blocked_budget',reason='month_cap_exceeded',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','blocked_budget','runId',run_rec.id,'reason','month_cap_exceeded',
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
  END IF;

  PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
    set_config('cf.site',s.workspace_id::text,true);
  -- All orders of the run are reserved or none: a refused order rolls the others back.
  BEGIN
    FOR plan IN SELECT p.v FROM jsonb_array_elements(tracking_plans) WITH ORDINALITY p(v,n) ORDER BY p.n LOOP
      k_quote:=plan->'quote';
      oid:=(k_quote->>'id')::uuid;
      INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
        scope_key,plan,state,price,price_version,exposure,created_at,expires_at,automation_schedule_id,scheduled_at)
      VALUES (oid,s.workspace_id,s.organization_id,s.customer_id,s.epoch,s.created_by,s.access_stamp,s.modules_stamp,
        plan->>'scope',plan,'quoted',(k_quote->>'maximumCents')::integer,(k_quote->>'priceVersion')::integer,
        (plan->>'exposureCents')::integer,at_ms,(k_quote->>'expiresAt')::bigint,s.id,slot_ms)
      RETURNING * INTO kj;
      INSERT INTO jobs.request(organization_id,actor,command,key,hash)
      VALUES (s.organization_id,'user:'||s.created_by,'keyword.order',oid,
        encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,oid)::text,'UTF8')),'hex'));
      k_decision:=jobs.reserve_keywords(kj,oid,true,at_ms);
      IF k_decision<>'queued' THEN RAISE SQLSTATE 'CF0RS'; END IF;
      first_order:=coalesce(first_order,oid);
      deliveries:=deliveries||jsonb_build_array(jsonb_build_object('v',1,'id',oid,
        'workspaceId',s.workspace_id,'organizationId',s.organization_id));
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'CF0RS' THEN
    UPDATE jobs.automation_run SET status=CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,
      reason=k_decision,finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision',CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,
      'runId',run_rec.id,'reason',k_decision,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
      'scheduleName',s.name);
  END;
  UPDATE jobs.automation_run SET status='started',keyword_order_id=first_order,cost_cents=eff_cents WHERE id=run_rec.id;
  RETURN jsonb_build_object('decision','admit_tracking','runId',run_rec.id,
    'delivery',deliveries->0,'deliveries',deliveries,
    'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
END $$;
REVOKE ALL ON FUNCTION jobs.claim_automation_slot(uuid,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.claim_automation_slot(uuid,bigint,jsonb) TO cf_worker, cf_app;

-- "Run now" records its result but never moves the planned date.
CREATE FUNCTION jobs.note_automation_run(sid uuid, last_run bigint, last_res jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); w uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action')<>'start' THEN RAISE insufficient_privilege; END IF;
 SELECT workspace_id INTO w FROM jobs.automation_schedule WHERE id=sid AND organization_id=app.config('org')::uuid;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.automation_schedule SET last_run_at=coalesce(last_run,last_run_at),
   last_result=coalesce(last_res,last_result),updated_at=at_ms WHERE id=sid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
END $$;
REVOKE ALL ON FUNCTION jobs.note_automation_run(uuid,bigint,jsonb) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.note_automation_run(uuid,bigint,jsonb) TO cf_app;

-- A planned date whose successor is already due was missed, for example while the
-- installation was down. It stays visible as a gap and the schedule moves to the latest
-- due date. Missed dates are never caught up one by one.
CREATE FUNCTION jobs.miss_automation_slot(sid uuid, slot_ms bigint, next_run bigint, missed integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); rid uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR missed<1 OR next_run<=slot_ms THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid FOR UPDATE;
 IF NOT FOUND OR s.next_run_at IS DISTINCT FROM slot_ms THEN RETURN false; END IF;
 INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,reason,summary,
   created_at,finished_at)
 VALUES (s.id,slot_ms,s.workspace_id,s.organization_id,'skipped',0,'missed',
   jsonb_build_object('missedSlots',missed,'resumedAt',next_run),at_ms,at_ms)
 ON CONFLICT (schedule_id,slot_at) DO NOTHING RETURNING id INTO rid;
 UPDATE jobs.automation_schedule SET next_run_at=next_run,updated_at=at_ms,
   last_result=CASE WHEN rid IS NULL THEN last_result
     ELSE jsonb_build_object('runId',rid,'status','skipped','reason','missed') END
 WHERE id=sid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.miss_automation_slot(uuid,bigint,bigint,integer) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION jobs.miss_automation_slot(uuid,bigint,bigint,integer) TO cf_worker;

-- One queued slot: the worker handles exactly this schedule and date.
CREATE FUNCTION jobs.due_automation_slot(sid uuid, slot_ms bigint, at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('id',s.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
     'toolKind',s.tool_kind,'name',s.name,'scope',s.scope,'rhythm',s.rhythm,'nextRunAt',s.next_run_at,
     'capPerRunCents',s.cap_per_run_cents,'capPerMonthCents',s.cap_per_month_cents,
     'estimatedRunCents',s.estimated_run_cents)
   FROM jobs.automation_schedule s
   WHERE s.id=sid AND s.state='active' AND s.next_run_at=slot_ms AND s.next_run_at<=at_ms);
END $$;
REVOKE ALL ON FUNCTION jobs.due_automation_slot(uuid,bigint,bigint) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION jobs.due_automation_slot(uuid,bigint,bigint) TO cf_worker;

-- Completion: automation_tools.sql text, settling all orders of a ranking run together and
-- counting the month in the schedule's time zone.
DROP FUNCTION jobs.complete_automation_runs(bigint,bigint,bigint);
CREATE FUNCTION jobs.complete_automation_runs(at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  r jobs.automation_run; s jobs.automation_schedule; o jobs.operation; e app.report_edition;
  next_status text; fin_at bigint; final_cost integer; fail_reason text; res_summary jsonb;
  month_spent integer; avail_cents integer; out_items jsonb:='[]'::jsonb; rules_json jsonb;
  tz text; local_month timestamp; month_start bigint; month_end bigint; orders record;
BEGIN
  IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  FOR r IN SELECT * FROM jobs.automation_run WHERE status='started' ORDER BY created_at ASC LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO s FROM jobs.automation_schedule WHERE id=r.schedule_id;
    IF NOT FOUND THEN CONTINUE; END IF;
    next_status:=NULL; fin_at:=at_ms; final_cost:=r.cost_cents; fail_reason:=NULL; res_summary:=NULL;
    IF r.operation_id IS NOT NULL THEN
      SELECT * INTO o FROM jobs.operation WHERE id=r.operation_id;
      IF FOUND AND o.status IN ('completed','failed','blocked','unresolved','cancelled') THEN
        next_status:=CASE WHEN o.status='completed' THEN 'completed' ELSE 'failed' END;
        fin_at:=coalesce((SELECT max(jnl.created_at) FROM billing.journal jnl
          WHERE jnl.operation_id=o.id AND jnl.entry IN ('capture','release')),at_ms);
        final_cost:=coalesce((SELECT c.amount FROM billing.journal c WHERE c.operation_id=o.id AND c.entry='capture' LIMIT 1),0);
        fail_reason:=o.reason;
        res_summary:=coalesce((SELECT jsonb_build_object('auditId',a.id,'pagesChecked',a.pages_checked,
            'findingCount',a.finding_count,'warningCount',a.warning_count)
          FROM data.audit a WHERE a.operation_id=o.id AND a.workspace_id=r.workspace_id LIMIT 1),'{}'::jsonb);
      END IF;
    ELSIF s.tool_kind='reports' THEN
      -- A removed report removes its edition. The run ends instead of blocking the schedule.
      SELECT * INTO e FROM app.report_edition WHERE delivery=r.report_delivery;
      IF NOT FOUND THEN
        next_status:='failed'; final_cost:=0; fail_reason:='report_removed';
      ELSIF e.state<>'pending' THEN
        next_status:=CASE WHEN e.state IN ('ready','empty') THEN 'completed' ELSE 'failed' END;
        fin_at:=coalesce(e.finished_at,at_ms);
        final_cost:=0;
        fail_reason:=CASE WHEN e.state='skipped' THEN 'report_skipped' END;
        res_summary:=jsonb_strip_nulls(jsonb_build_object('reportState',e.state,'documentId',e.document_id,
          'periodFrom',e.period_from::text,'periodTo',e.period_to::text));
      END IF;
    ELSIF r.keyword_order_id IS NOT NULL THEN
      -- automation_end.sql: a run may hold several orders of the same date. It ends when
      -- all of them settled and books what all of them charged.
      SELECT count(*) FILTER (WHERE x.state NOT IN ('completed','partial','blocked','failed','unresolved')) AS open,
        count(*) FILTER (WHERE x.state NOT IN ('completed','partial')) AS bad,
        (array_agg(x.state ORDER BY x.created_at,x.id) FILTER (WHERE x.state NOT IN ('completed','partial')))[1] AS reason,
        max(x.settled_at) AS settled,coalesce(sum(x.charged),0)::integer AS charged,
        coalesce(sum(x.delivered),0)::integer AS delivered,count(*)::integer AS parts
      INTO orders FROM jobs.keyword_order x
      WHERE x.id=r.keyword_order_id OR (x.automation_schedule_id=r.schedule_id AND x.scheduled_at=r.slot_at);
      IF orders.parts>0 AND orders.open=0 THEN
        next_status:=CASE WHEN orders.bad=0 THEN 'completed' ELSE 'failed' END;
        fin_at:=coalesce(orders.settled,at_ms);
        final_cost:=orders.charged;
        fail_reason:=orders.reason;
        res_summary:=jsonb_build_object('delivered',orders.delivered,'priceCents',final_cost,'orders',orders.parts);
      END IF;
    END IF;
    IF next_status IS NOT NULL THEN
      UPDATE jobs.automation_run SET status=next_status,cost_cents=final_cost,reason=fail_reason,
        summary=res_summary,finished_at=fin_at WHERE id=r.id;
      UPDATE jobs.automation_schedule SET last_run_at=greatest(coalesce(last_run_at,0),fin_at),
        last_result=jsonb_build_object('runId',r.id,'status',next_status,'operationId',r.operation_id,
          'keywordOrderId',r.keyword_order_id,'costCents',final_cost,'reason',fail_reason),
        updated_at=at_ms
      WHERE id=s.id;
      -- The month of the warning is the calendar month in the schedule's own time zone.
      tz:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
      local_month:=date_trunc('month',to_timestamp(r.slot_at/1000.0) AT TIME ZONE tz);
      month_start:=floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000);
      month_end:=floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000);
      SELECT coalesce(sum(coalesce(x.cost_cents,0))::integer,0) INTO month_spent FROM jobs.automation_run x
      WHERE x.schedule_id=s.id AND x.slot_at>=month_start AND x.slot_at<month_end AND x.status IN ('started','completed');
      SELECT greatest(0,w.balance-w.reserved)::integer INTO avail_cents FROM billing.wallet w WHERE w.organization_id=s.organization_id;
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',rl.id,'event',rl.event,'enabled',rl.enabled,
          'threshold',rl.threshold,'channels',to_jsonb(rl.channels),'recipients',to_jsonb(rl.recipients),
          'bundling',rl.bundling)),'[]'::jsonb) INTO rules_json
      FROM app.automation_rule rl WHERE rl.schedule_id=s.id AND rl.enabled;
      out_items:=out_items||jsonb_build_array(jsonb_build_object('runId',r.id,'scheduleId',s.id,
        'scheduleName',s.name,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
        'toolKind',s.tool_kind,'createdBy',s.created_by,'status',next_status,'costCents',final_cost,
        'reason',fail_reason,'summary',res_summary,'monthSpentCents',month_spent,
        'capPerMonthCents',s.cap_per_month_cents,'availableCents',avail_cents,'rules',rules_json));
      UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
      PERFORM pg_notify('cf_changes','');
    END IF;
  END LOOP;
  RETURN out_items;
END $$;
REVOKE ALL ON FUNCTION jobs.complete_automation_runs(bigint) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION jobs.complete_automation_runs(bigint) TO cf_worker;

-- Keywords of a ranking schedule: automation.sql text without the silent cut after 100
-- keywords, with local keywords and with the device and market of the scope.
DROP FUNCTION jobs.automation_tracking_keywords(uuid,text,text,uuid[]);
CREATE FUNCTION jobs.automation_tracking_keywords(w uuid, filter_kind text, tag_name text, keyword_ids uuid[],
  device_name text, market_code text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF session_user='cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  ELSIF session_user='cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
      OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id',k.id,'phrase',k.phrase,'market',k.market,'language',k.language,'device',k.device,
      'engine',k.engine,'location',nullif(k.location,''),'topic',k.topic,'targetPage',k.target_page,
      'priority',k.priority,'lists',coalesce(to_jsonb(k.lists),'[]'::jsonb),'source',k.source,
      'adoptedAt',k.adopted_at,'tracked',k.tracked,'createdAt',k.created_at,'updatedAt',k.updated_at,
      'version',k.version
    ) ORDER BY k.created_at ASC,k.id ASC)
    FROM data.keyword k
    WHERE k.workspace_id=w AND k.tracked
      AND (filter_kind<>'starred' OR k.priority='high' OR 'important'=ANY(k.lists))
      AND (filter_kind<>'tag' OR (coalesce(tag_name,'')<>'' AND (tag_name=ANY(k.lists) OR k.topic=tag_name)))
      AND (filter_kind<>'selected' OR k.id=ANY(coalesce(keyword_ids,ARRAY[]::uuid[])))
      AND (coalesce(device_name,'all')='all' OR k.device=device_name)
      AND (coalesce(market_code,'')='' OR upper(k.market)=upper(market_code))
  ),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_tracking_keywords(uuid,text,text,uuid[],text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.automation_tracking_keywords(uuid,text,text,uuid[],text,text) TO cf_worker, cf_app;

-- A rhythm names a time zone the database knows and ends no earlier than it starts.
-- Stored rows are not checked again: every write since automation.sql passed the contract.
CREATE OR REPLACE FUNCTION jobs.valid_automation_rhythm(rhythm jsonb) RETURNS boolean
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_typeof(rhythm)='object'
    AND octet_length(rhythm::text)<=4096
    AND (rhythm->>'frequency') IN ('once','daily','weekly','monthly')
    AND (rhythm->>'timeOfDay') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND length(coalesce(rhythm->>'timezone',''))BETWEEN 1 AND 64
    AND EXISTS(SELECT FROM pg_catalog.pg_timezone_names z WHERE z.name=rhythm->>'timezone')
    AND (rhythm->>'startDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND (NOT (rhythm ? 'endDate') OR rhythm->'endDate'='null'::jsonb
      OR ((rhythm->>'endDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND rhythm->>'endDate'>=rhythm->>'startDate'))
    AND (NOT (rhythm ? 'monthDay') OR rhythm->'monthDay'='null'::jsonb OR ((rhythm->>'monthDay') ~ '^[0-9]+$'
      AND (rhythm->>'monthDay')::integer BETWEEN 1 AND 31))
$$;

-- 4. Read models --------------------------------------------------------------------------------
-- automation_requested_by.sql text plus the derived state and the end in UTC milliseconds.
CREATE OR REPLACE FUNCTION jobs._automation_schedule_json(s jobs.automation_schedule, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'id',s.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
    'domain',w.domain,'siteLabel',w.display_name,'toolKind',s.tool_kind,'name',s.name,
    'scope',s.scope,'rhythm',s.rhythm,'state',jobs.automation_status(s),'endsAt',jobs.automation_ends_at(s.rhythm),'nextRunAt',s.next_run_at,'lastRunAt',s.last_run_at,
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

-- automation_legacy.sql text without the rank campaign branch and with the derived state.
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
        'state', jobs.automation_status(s),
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

-- 5. Rank campaigns become tracking schedules ---------------------------------------------------
DO $$
DECLARE c jobs.rank_campaign; sid uuid; q jsonb; first_ts timestamp; next_ms bigint; last_ms bigint;
  runs integer; per_check integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  current_epoch uuid:=(SELECT epoch FROM app.installation LIMIT 1);
BEGIN
 FOR c IN SELECT * FROM jobs.rank_campaign WHERE state IN ('active','paused','blocked')
   AND epoch=current_epoch ORDER BY created_at,id FOR UPDATE LOOP
   sid:=md5('rank_campaign:'||c.id::text)::uuid;
   q:=c.plan->'quote';
   first_ts:=to_timestamp(c.first_at/1000.0) AT TIME ZONE 'UTC';
   -- An active campaign keeps its next date unless the timer missed it by more than its
   -- five minutes of tolerance. Overdue dates are never caught up.
   next_ms:=CASE WHEN c.state='active' AND c.next_at>at_ms-300000 THEN c.next_at
     ELSE jobs.campaign_after(c.first_at,c.cadence,at_ms) END;
   runs:=greatest(1,c.maximum_runs-c.admitted);
   last_ms:=next_ms;
   FOR i IN 2..runs LOOP last_ms:=jobs.campaign_after(c.first_at,c.cadence,last_ms); END LOOP;
   per_check:=greatest(0,coalesce((q->>'maximumCents')::integer,0));
   INSERT INTO jobs.automation_schedule(id,workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
     modules_stamp,tool_kind,name,scope,rhythm,state,next_run_at,cap_per_run_cents,cap_per_month_cents,
     estimated_run_cents,created_at,updated_at)
   SELECT sid,c.workspace_id,c.organization_id,c.customer_id,c.epoch,c.actor,c.access_stamp,c.modules_stamp,
     'tracking',c.title,
     jsonb_build_object('kind','tracking','depth',CASE WHEN q->>'depth'='100' THEN 100 ELSE 10 END,
       'filter','selected','fresh',true,
       'keywordIds',(SELECT jsonb_agg(i->'id' ORDER BY ord) FROM jsonb_array_elements(q->'items') WITH ORDINALITY t(i,ord))),
     jsonb_build_object('frequency',c.cadence,'timeOfDay',to_char(first_ts,'HH24:MI'),'timezone','UTC',
       'startDate',to_char(first_ts,'YYYY-MM-DD'),
       'endDate',to_char(to_timestamp(last_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'))
     || CASE c.cadence WHEN 'weekly' THEN jsonb_build_object('weekdays',jsonb_build_array(extract(isodow FROM first_ts)::integer))
          WHEN 'monthly' THEN jsonb_build_object('monthDay',extract(day FROM first_ts)::integer)
          ELSE '{}'::jsonb END,
     CASE WHEN c.state='active' THEN 'active' ELSE 'paused' END,
     CASE WHEN c.state='active' THEN next_ms END,
     per_check,
     per_check*least(runs,CASE c.cadence WHEN 'daily' THEN 31 WHEN 'weekly' THEN 5 ELSE 1 END),
     per_check,c.created_at,at_ms
   FROM app.workspace w WHERE w.id=c.workspace_id AND w.organization_id=c.organization_id
     AND w.customer_id=c.customer_id AND jsonb_array_length(q->'items')>0
   ON CONFLICT (id) DO NOTHING;
   IF EXISTS(SELECT FROM jobs.automation_schedule WHERE id=sid) THEN
     INSERT INTO app.automation_rule(schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,
       created_at,updated_at)
     SELECT sid,c.workspace_id,e.event,true,NULL,ARRAY['in_app'],ARRAY[c.actor],'immediate',at_ms,at_ms
     FROM unnest(ARRAY['failed','budget_low']) e(event)
     WHERE NOT EXISTS(SELECT FROM app.automation_rule r WHERE r.schedule_id=sid AND r.event=e.event);
   END IF;
   -- The new consent refuses every admitted check that was not sent yet.
   UPDATE jobs.rank_campaign SET state='ended',reason=NULL,next_at=NULL,consent=gen_random_uuid(),version=version+1
   WHERE id=c.id;
 END LOOP;
END $$;

COMMENT ON TABLE jobs.rank_campaign IS
  'History of former rank campaigns. Superseded by tracking schedules in jobs.automation_schedule (automation_end.sql).';

-- 6. The campaign timer and commands -----------------------------------------------------------
DROP FUNCTION jobs.next_campaign(jsonb);
DROP FUNCTION jobs.queue_campaign(jobs.rank_campaign,bigint);
DROP FUNCTION jobs.campaign_budget(jobs.keyword_order,bigint);
DROP FUNCTION jobs.change_campaign(uuid,jsonb,jsonb);
DROP FUNCTION jobs.edit_campaign(uuid,jsonb,jsonb);
DROP FUNCTION jobs.schedule_rankings(uuid,jsonb,jsonb,uuid);
DROP FUNCTION jobs.rank_campaigns(uuid,integer,jsonb);
DROP FUNCTION jobs.rank_history(uuid,uuid);
DROP FUNCTION jobs.campaign_selection(uuid,uuid,uuid[]);
DROP FUNCTION jobs.rank_summary(jobs.rank_campaign,jsonb);
DROP FUNCTION jobs.campaign_resume(jobs.rank_campaign,jsonb);
DROP FUNCTION jobs.campaign_confirmed(jsonb,jsonb,integer);
DROP FUNCTION jobs.campaign_keywords(jobs.rank_campaign);
DROP FUNCTION jobs.campaign_idle(jobs.rank_campaign);
