-- Scheduled reports join the shared schedule system (17 Dec 2026). automation.sql,
-- automation_fix.sql and automation_audit.sql are applied, so every change lives here.
--
-- 1. A run of a reports schedule issues one frozen edition of its report. The edition
--    keeps using app.report_edition and the report edition worker (report_schedule.sql).
--    Its series row in app.report_schedule names the schedule in automation_schedule_id
--    and never runs on the old dispatcher (state 'ended', no next_at).
-- 2. jobs.claim_automation_slot is the automation_audit.sql text with one added branch
--    for reports in front of the former not_supported exit. Every other branch, check and
--    their order are unchanged.
-- 3. jobs.complete_automation_runs is the automation_fix.sql text with one added branch
--    that closes report runs from their edition.
-- 4. The installation operator reads and changes the automation quota in app.automation_policy.

-- 1. Run and series links -------------------------------------------------------------------
ALTER TABLE jobs.automation_run
  ADD COLUMN report_delivery uuid REFERENCES app.report_edition(delivery) ON DELETE SET NULL;
ALTER TABLE app.report_schedule
  ADD COLUMN automation_schedule_id uuid REFERENCES jobs.automation_schedule(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX report_schedule_automation ON app.report_schedule(automation_schedule_id)
  WHERE automation_schedule_id IS NOT NULL;

-- report_schedule.sql text for rows of the old dispatcher. A series of a shared schedule is
-- valid while that schedule is active, belongs to the same website, organization and
-- customer and its creator may still write reports. The creator is checked fresh.
CREATE OR REPLACE FUNCTION app.report_schedule_valid(r app.report_schedule) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.automation_schedule_id IS NULL THEN
   r.state='active' AND r.epoch=app.config('epoch')::uuid
   AND app.report_schedule_authority(r.actor,r.workspace_id) IS NOT DISTINCT FROM r.authority
   AND EXISTS(SELECT FROM app.workspace s WHERE s.id=r.workspace_id
     AND s.organization_id=r.organization_id AND s.customer_id=r.customer_id)
 ELSE
   r.epoch=app.config('epoch')::uuid
   AND app.report_schedule_authority(r.actor,r.workspace_id) IS NOT NULL
   AND EXISTS(SELECT FROM jobs.automation_schedule a JOIN app.workspace s ON s.id=a.workspace_id
     WHERE a.id=r.automation_schedule_id AND a.state='active' AND a.tool_kind='reports'
       AND a.workspace_id=r.workspace_id AND a.organization_id=r.organization_id
       AND a.customer_id=r.customer_id AND a.created_by=r.actor AND a.epoch=r.epoch
       AND a.scope->>'reportId'=r.document_id::text
       AND s.organization_id=r.organization_id AND s.customer_id=r.customer_id)
 END
$$;

-- The edition period follows the report cadence: weekly or monthly, at 06:00 UTC.
CREATE FUNCTION jobs.automation_report_cadence(rhythm jsonb, OUT cadence text, OUT day integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE rhythm->>'frequency' WHEN 'weekly' THEN 'weekly' WHEN 'monthly' THEN 'monthly' END,
   CASE rhythm->>'frequency'
     WHEN 'weekly' THEN CASE WHEN rhythm#>>'{weekdays,0}' ~ '^[1-7]$' THEN (rhythm#>>'{weekdays,0}')::integer ELSE 1 END
     WHEN 'monthly' THEN CASE WHEN rhythm->>'monthDay' ~ '^[0-9]{1,2}$'
       THEN least(28,greatest(1,(rhythm->>'monthDay')::integer)) ELSE 1 END END
$$;
REVOKE ALL ON FUNCTION jobs.automation_report_cadence(jsonb) FROM PUBLIC, cf_app, cf_worker;

-- Called only by jobs.claim_automation_slot after the shared checks (active schedule,
-- claimed slot, no running run, creator with write access in the same organization and
-- customer). It runs with the claim's rights and has no grant of its own.
CREATE FUNCTION jobs.admit_automation_report(s jobs.automation_schedule, rid uuid, slot_ms bigint, at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; doc uuid; series app.report_schedule; stamp text; span daterange; issued uuid; why text;
BEGIN
 SELECT * INTO c FROM jobs.automation_report_cadence(s.rhythm);
 doc:=CASE WHEN s.scope->>'reportId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN (s.scope->>'reportId')::uuid END;
 stamp:=app.report_schedule_authority(s.created_by,s.workspace_id);
 IF stamp IS NULL THEN
   -- The creator may no longer write reports here (role, module or membership).
   UPDATE jobs.automation_run SET status='failed',reason='creator_permission',finished_at=at_ms WHERE id=rid;
   UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms WHERE id=s.id;
   RETURN jsonb_build_object('decision','failed','runId',rid,'reason','creator_permission',
     'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
 END IF;
 IF c.cadence IS NULL THEN why:='report_rhythm';
 ELSIF doc IS NULL OR NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=s.workspace_id
   AND d.id=doc AND d.kind='report') THEN why:='report_missing';
 END IF;
 IF why IS NULL THEN
   SELECT * INTO series FROM app.report_schedule WHERE workspace_id=s.workspace_id AND document_id=doc FOR UPDATE;
   -- The old dispatcher or another active schedule still issues this report.
   IF FOUND AND series.automation_schedule_id IS DISTINCT FROM s.id AND (series.state='active'
       OR EXISTS(SELECT FROM jobs.automation_schedule o WHERE o.id=series.automation_schedule_id AND o.state='active'))
   THEN why:='report_busy'; END IF;
 END IF;
 IF why IS NOT NULL THEN
   UPDATE jobs.automation_run SET status='failed',reason=why,finished_at=at_ms WHERE id=rid;
   RETURN jsonb_build_object('decision','failed','runId',rid,'reason',why,
     'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
 END IF;
 IF series.id IS NULL THEN
   INSERT INTO app.report_schedule(workspace_id,document_id,organization_id,customer_id,cadence,day,state,
     actor,authority,next_at,created_at,epoch,automation_schedule_id)
   VALUES(s.workspace_id,doc,s.organization_id,s.customer_id,c.cadence,c.day,'ended',
     s.created_by,stamp,NULL,at_ms,s.epoch,s.id)
   RETURNING * INTO series;
 ELSE
   UPDATE app.report_schedule SET automation_schedule_id=s.id,state='ended',next_at=NULL,cadence=c.cadence,
     day=c.day,actor=s.created_by,authority=stamp,organization_id=s.organization_id,customer_id=s.customer_id,
     epoch=s.epoch
   WHERE id=series.id RETURNING * INTO series;
 END IF;
 span:=app.report_period(c.cadence,slot_ms);
 INSERT INTO app.report_edition(schedule_id,due_at,workspace_id,delivery,period_from,period_to,created_at)
 VALUES(series.id,slot_ms,s.workspace_id,gen_random_uuid(),lower(span),upper(span)-1,at_ms)
 ON CONFLICT DO NOTHING RETURNING delivery INTO issued;
 IF issued IS NULL THEN
   UPDATE jobs.automation_run SET status='skipped',reason='edition_exists',finished_at=at_ms WHERE id=rid;
   RETURN jsonb_build_object('decision','skipped','runId',rid,'reason','edition_exists');
 END IF;
 UPDATE jobs.automation_run SET status='started',report_delivery=issued,cost_cents=0 WHERE id=rid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('decision','admit_report','runId',rid,'delivery',issued,
   'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
END $$;
REVOKE ALL ON FUNCTION jobs.admit_automation_report(jobs.automation_schedule,uuid,bigint,bigint) FROM PUBLIC, cf_app, cf_worker;

-- 4. Automation quota of the installation ---------------------------------------------------
-- Every member sees the limits. Only the installation operator changes them.
CREATE FUNCTION app.automation_policy_view() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.automation_policy;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM app.automation_policy;
 RETURN jsonb_build_object('siteRuns',coalesce(p.site_runs,5),'accountRuns',coalesce(p.account_runs,30),
   'version',coalesce(p.updated_at,0),'canChange',app.mail_operator() IS NOT NULL);
END $$;

CREATE FUNCTION app.save_automation_policy(expected bigint, site integer, account integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 IF site IS NULL OR account IS NULL OR site NOT BETWEEN 1 AND 1000 OR account NOT BETWEEN 1 AND 100000
   OR account<site THEN RETURN 'invalid_request'; END IF;
 INSERT INTO app.automation_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
 UPDATE app.automation_policy SET site_runs=site,account_runs=account,updated_at=greatest(at_ms,updated_at+1)
 WHERE updated_at=expected;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION app.automation_policy_view(),app.save_automation_policy(bigint,integer,integer) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION app.automation_policy_view(),app.save_automation_policy(bigint,integer,integer) TO cf_app;

-- 2. Claim one slot -----------------------------------------------------------------------------
-- automation_audit.sql text. The only change is the reports branch in front of the
-- not_supported exit, so audit and tracking keep every check in the same order.
CREATE OR REPLACE FUNCTION jobs.claim_automation_slot(
  sid uuid, slot_ms bigint, month_start bigint, month_end bigint, est_cents integer, tracking_plan jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s jobs.automation_schedule; w app.workspace; auth_rec record; b billing.wallet; bud billing.budget;
  run_rec jobs.automation_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  q record; lim record; month_spent integer; m_start bigint; m_end bigint; tz text; local_month timestamp;
  op_id uuid; res_id uuid; crawl_mode text; page_lim integer; op_price integer; op_input jsonb;
  time_key text; unit_amt integer; oid uuid; kj jobs.keyword_order; k_decision text; k_quote jsonb;
  eff_cents integer; interactive boolean:=session_user='cf_app';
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
  IF NOT FOUND THEN RETURN jsonb_build_object('decision','duplicate'); END IF;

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

  k_quote:=tracking_plan->'quote';
  IF tracking_plan IS NULL OR k_quote->>'kind' IS DISTINCT FROM 'tracking'
     OR k_quote->>'workspaceId' IS DISTINCT FROM s.workspace_id::text
     OR k_quote->>'organizationId' IS DISTINCT FROM s.organization_id::text
     OR coalesce(jsonb_array_length(k_quote->'items'),0)=0 THEN
    UPDATE jobs.automation_run SET status='failed',reason='no_quote',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','no_quote',
      'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
  END IF;
  oid:=(k_quote->>'id')::uuid;
  eff_cents:=(k_quote->>'maximumCents')::integer;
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
  INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
    scope_key,plan,state,price,price_version,exposure,created_at,expires_at,automation_schedule_id,scheduled_at)
  VALUES (oid,s.workspace_id,s.organization_id,s.customer_id,s.epoch,s.created_by,s.access_stamp,s.modules_stamp,
    tracking_plan->>'scope',tracking_plan,'quoted',eff_cents,(k_quote->>'priceVersion')::integer,
    (tracking_plan->>'exposureCents')::integer,at_ms,(k_quote->>'expiresAt')::bigint,s.id,slot_ms)
  RETURNING * INTO kj;
  INSERT INTO jobs.request(organization_id,actor,command,key,hash)
  VALUES (s.organization_id,'user:'||s.created_by,'keyword.order',oid,
    encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,oid)::text,'UTF8')),'hex'));
  k_decision:=jobs.reserve_keywords(kj,oid,true,at_ms);
  IF k_decision<>'queued' THEN
    DELETE FROM jobs.request WHERE organization_id=s.organization_id AND actor='user:'||s.created_by
      AND command='keyword.order' AND key=oid AND operation_id IS NULL;
    DELETE FROM jobs.keyword_order WHERE id=oid AND state='quoted';
    UPDATE jobs.automation_run SET status=CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,
      reason=k_decision,finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision',CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,
      'runId',run_rec.id,'reason',k_decision,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
      'scheduleName',s.name);
  END IF;
  UPDATE jobs.automation_run SET status='started',keyword_order_id=oid,cost_cents=eff_cents WHERE id=run_rec.id;
  RETURN jsonb_build_object('decision','admit_tracking','runId',run_rec.id,
    'delivery',jsonb_build_object('v',1,'id',oid,'workspaceId',s.workspace_id,'organizationId',s.organization_id),
    'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
END $$;

-- 3. Close finished runs -------------------------------------------------------------------
-- automation_fix.sql text plus the reports branch.
CREATE OR REPLACE FUNCTION jobs.complete_automation_runs(at_ms bigint, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  r jobs.automation_run; s jobs.automation_schedule; o jobs.operation; k jobs.keyword_order; e app.report_edition;
  next_status text; fin_at bigint; final_cost integer; fail_reason text; res_summary jsonb;
  month_spent integer; avail_cents integer; out_items jsonb:='[]'::jsonb; rules_json jsonb;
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
      SELECT * INTO k FROM jobs.keyword_order WHERE id=r.keyword_order_id;
      IF FOUND AND k.state IN ('completed','partial','blocked','failed','unresolved') THEN
        next_status:=CASE WHEN k.state IN ('completed','partial') THEN 'completed' ELSE 'failed' END;
        fin_at:=coalesce(k.settled_at,at_ms);
        final_cost:=coalesce(k.charged,0);
        fail_reason:=CASE WHEN k.state NOT IN ('completed','partial') THEN k.state END;
        res_summary:=jsonb_build_object('delivered',k.delivered,'priceCents',final_cost);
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
