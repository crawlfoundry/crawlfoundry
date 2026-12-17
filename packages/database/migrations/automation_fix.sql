-- Review fixes for automation.sql (17 Dec 2026). automation.sql is already applied to
-- development databases, so every correction lives here.
--
-- 1. jobs.keyword_allowed is again the connect wrapper from connect_orders.sql. The
--    automation branch moves into jobs.keyword_access_valid, requires the manage level
--    like campaigns, the schedule creator as actor and an active schedule until sent.
-- 2. Paid schedules need both ceilings and a member who may buy. Capless rows are paused.
-- 3. jobs.claim_automation_slot derives the month window and the estimate itself, only
--    claims the due slot of an active schedule, never overlaps a running run, skips tools
--    without a start path instead of booking invented costs and rechecks the creator.
-- 4. Notification recipients, member lists and member e-mails stay inside the workspace.
-- 5. Completed keyword runs record the charged amount, not the reserved maximum.
-- 6. The planner can close a slot that failed to start, so one broken schedule never
--    blocks the others.

-- 1. Keyword dispatch -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION jobs.keyword_access_valid(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.rank_campaign; a jobs.automation_schedule;
BEGIN
 IF session_user<>'cf_worker' OR j.id IS NULL OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid
   THEN RETURN false; END IF;
 IF j.campaign_id IS NOT NULL THEN
   SELECT * INTO c FROM jobs.rank_campaign WHERE id=j.campaign_id
     AND ((consent=j.campaign_consent AND state IN ('active','complete'))
       OR (j.sent_at IS NOT NULL AND reason IS DISTINCT FROM 'selection'))
     AND workspace_id=j.workspace_id AND actor=j.actor
     AND organization_id=j.organization_id AND customer_id=j.customer_id AND epoch=j.epoch
     AND access_stamp=j.access_stamp AND modules_stamp=j.modules_stamp
     AND plan->'rates'=j.plan->'rates' AND plan->>'scope'=j.scope_key AND plan->'purchases'=j.plan->'purchases'
     FOR SHARE;
   RETURN FOUND AND jobs.campaign_valid(c) AND jobs.trackable(c.workspace_id,c.plan)
     AND jobs.keyword_selection_valid(j);
 END IF;
 IF j.automation_schedule_id IS NOT NULL THEN
   -- Pausing or deleting the schedule withdraws consent for orders not yet sent.
   SELECT * INTO a FROM jobs.automation_schedule WHERE id=j.automation_schedule_id
     AND tool_kind='tracking' AND created_by=j.actor
     AND workspace_id=j.workspace_id AND organization_id=j.organization_id
     AND customer_id=j.customer_id AND epoch=j.epoch
     AND access_stamp=j.access_stamp AND modules_stamp=j.modules_stamp
     AND (state='active' OR j.sent_at IS NOT NULL)
     FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;
   RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
     JOIN app.membership m ON m.user_id=j.actor AND m.organization_id=p.org CROSS JOIN app.installation i
     WHERE p.site=j.workspace_id AND p.org=j.organization_id AND p.customer=j.customer_id
       AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
       AND p.writable AND p.stamp=j.access_stamp AND i.enabled
       AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
     AND jobs.keyword_selection_valid(j);
 END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
   WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash
    AND s."expiresAt">clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF s,m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
    AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
    AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
   AND jobs.keyword_selection_valid(j);
END $$;

CREATE OR REPLACE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.keyword_access_valid(j) AND (j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
   OR billing.connect_local(j))
$$;

-- 2. Who may configure paid schedules ---------------------------------------------------
CREATE FUNCTION jobs.automation_paid(kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT kind NOT IN ('audit','reports')
$$;

-- Buying needs the manage level, exactly as interactive keyword orders and campaigns.
CREATE FUNCTION jobs.automation_buyer(subject text, w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.authority(subject,w) p
   JOIN app.membership m ON m.user_id=subject AND m.organization_id=p.org
   WHERE p.site=w AND p.writable AND m.active AND (m.role IN ('owner','admin') OR m.level='manage'))
$$;
REVOKE ALL ON FUNCTION jobs.automation_buyer(text,uuid) FROM PUBLIC,cf_app,cf_worker;

-- Existing paid schedules without both ceilings stop until a buyer confirms ceilings.
UPDATE jobs.automation_schedule
SET state='paused',
  cap_per_run_cents=coalesce(cap_per_run_cents,estimated_run_cents),
  cap_per_month_cents=greatest(coalesce(cap_per_month_cents,estimated_run_cents),
    coalesce(cap_per_run_cents,estimated_run_cents)),
  updated_at=floor(extract(epoch FROM clock_timestamp())*1000)
WHERE jobs.automation_paid(tool_kind) AND (cap_per_run_cents IS NULL OR cap_per_month_cents IS NULL);
ALTER TABLE jobs.automation_schedule ADD CONSTRAINT automation_schedule_paid_caps CHECK (
  NOT jobs.automation_paid(tool_kind) OR (cap_per_run_cents IS NOT NULL AND cap_per_month_cents IS NOT NULL));

-- Every interactive save of a paid schedule needs a buyer. The member who saves the
-- scope, rhythm or ceilings becomes the actor whose authority and budgets apply.
-- Pausing stays open to every writer because it only reduces spending.
CREATE FUNCTION jobs.guard_automation_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.access_stamp IS DISTINCT FROM OLD.access_stamp THEN
   NEW.created_by:=subject;
 END IF;
 IF jobs.automation_paid(NEW.tool_kind) AND NEW.state='active' AND (TG_OP='INSERT'
     OR OLD.state<>'active' OR NEW.scope IS DISTINCT FROM OLD.scope OR NEW.rhythm IS DISTINCT FROM OLD.rhythm
     OR NEW.cap_per_run_cents IS DISTINCT FROM OLD.cap_per_run_cents
     OR NEW.cap_per_month_cents IS DISTINCT FROM OLD.cap_per_month_cents)
    AND jobs.automation_buyer(subject,NEW.workspace_id) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.guard_automation_schedule() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER automation_schedule_guard BEFORE INSERT OR UPDATE ON jobs.automation_schedule
  FOR EACH ROW EXECUTE FUNCTION jobs.guard_automation_schedule();

-- 4. Recipients and members stay inside the workspace -----------------------------------
CREATE OR REPLACE FUNCTION jobs._upsert_automation_rules(sid uuid, w uuid, rules jsonb, at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jsonb; who text;
BEGIN
 DELETE FROM app.automation_rule WHERE schedule_id=sid AND workspace_id=w;
 IF rules IS NULL OR jsonb_typeof(rules)<>'array' THEN RETURN; END IF;
 IF jsonb_array_length(rules)>8 THEN RAISE insufficient_privilege; END IF;
 FOR r IN SELECT * FROM jsonb_array_elements(rules) LOOP
   IF jsonb_typeof(r->'recipients') IS DISTINCT FROM 'array' OR jsonb_array_length(r->'recipients')>50
   THEN RAISE insufficient_privilege; END IF;
   FOR who IN SELECT jsonb_array_elements_text(r->'recipients') LOOP
     IF NOT EXISTS(SELECT FROM app.authority(who,w) p WHERE p.site=w) THEN RAISE insufficient_privilege; END IF;
   END LOOP;
   INSERT INTO app.automation_rule(
     id,schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,created_at,updated_at
   ) VALUES (
     gen_random_uuid(),sid,w,r->>'event',coalesce((r->>'enabled')::boolean,true),
     nullif(r->'threshold','null'::jsonb),
     coalesce(ARRAY(SELECT jsonb_array_elements_text(r->'channels')),ARRAY[]::text[]),
     coalesce(ARRAY(SELECT jsonb_array_elements_text(r->'recipients')),ARRAY[]::text[]),
     coalesce(r->>'bundling','immediate'),at_ms,at_ms
   );
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION jobs._upsert_automation_rules(uuid,uuid,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION app.automation_members(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT a.organization_id INTO team FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((
   SELECT jsonb_agg(jsonb_build_object('userId',u.id,'name',u.name,'email',u.email,'role',m.role)
     ORDER BY m.role='owner' DESC,u.name ASC,u.id ASC)
   FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
   WHERE m.organization_id=team AND m.active
     AND EXISTS(SELECT FROM app.authority(m.user_id,w) p WHERE p.site=w)
 ),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION app.schedule_notification_context(sid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid;
BEGIN
 IF session_user='cf_worker' THEN
   IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 ELSIF session_user='cf_app' THEN
   IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action') NOT IN ('read','start')
   THEN RAISE insufficient_privilege; END IF;
   SELECT workspace_id INTO w FROM jobs.automation_schedule WHERE id=sid AND organization_id=app.config('org')::uuid;
   IF NOT FOUND OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 ELSE
   RAISE insufficient_privilege;
 END IF;
 RETURN (
   SELECT jsonb_build_object(
     'scheduleId',s.id,'scheduleName',s.name,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
     'domain',aw.domain,'toolKind',s.tool_kind,'createdBy',s.created_by,
     'rules',coalesce((
       SELECT jsonb_agg(jsonb_build_object(
         'id',rl.id,'event',rl.event,'enabled',rl.enabled,'threshold',rl.threshold,
         'channels',to_jsonb(rl.channels),'recipients',to_jsonb(rl.recipients),'bundling',rl.bundling
       )) FROM app.automation_rule rl WHERE rl.schedule_id=s.id AND rl.enabled
     ),'[]'::jsonb),
     -- Only members who may still read this website are notified.
     'memberEmails',coalesce((
       SELECT jsonb_object_agg(u.id,u.email)
       FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
       WHERE m.organization_id=s.organization_id AND m.active
         AND EXISTS(SELECT FROM app.authority(m.user_id,s.workspace_id) p WHERE p.site=s.workspace_id)
     ),'{}'::jsonb)
   )
   FROM jobs.automation_schedule s JOIN app.workspace aw ON aw.id=s.workspace_id
   WHERE s.id=sid
 );
END $$;

CREATE OR REPLACE FUNCTION app.record_automation_notification(
  w uuid, org uuid, sid uuid, rid uuid, recipient text, ev text, title_text text, msg_text text,
  detail_json jsonb, in_app boolean, email_sent boolean, digest_status text, digest_due bigint
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE nid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user='cf_worker' THEN
   IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 ELSIF session_user='cf_app' THEN
   IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
     OR app.config('action')<>'start' OR app.permits(w,true) IS NOT TRUE
     OR org::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 ELSE
   RAISE insufficient_privilege;
 END IF;
 -- The schedule, the rule and the recipient all belong to this workspace.
 IF NOT EXISTS(SELECT FROM jobs.automation_schedule s WHERE s.id=sid AND s.workspace_id=w AND s.organization_id=record_automation_notification.org)
   OR (rid IS NOT NULL AND NOT EXISTS(SELECT FROM app.automation_rule r WHERE r.id=rid AND r.schedule_id=sid))
   OR NOT EXISTS(SELECT FROM app.authority(recipient,w) p WHERE p.site=w AND p.org=record_automation_notification.org)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.automation_notification(
   workspace_id,organization_id,schedule_id,rule_id,recipient_user_id,event,
   title,message,detail,delivered_in_app,delivered_email,email_digest_status,email_digest_due_at,created_at
 ) VALUES (
   w,org,sid,rid,recipient,ev,left(title_text,200),left(msg_text,2000),detail_json,in_app,email_sent,
   digest_status,digest_due,at_ms
 ) RETURNING id INTO nid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN nid;
END $$;

-- 3. Claim one slot -----------------------------------------------------------------------
-- The month window follows the schedule time zone and is computed here, the estimate for
-- tools without a plan comes from the schedule row. Caller values for both are ignored.
CREATE OR REPLACE FUNCTION jobs.claim_automation_slot(
  sid uuid, slot_ms bigint, month_start bigint, month_end bigint, est_cents integer, tracking_plan jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s jobs.automation_schedule; w app.workspace; auth_rec record; b billing.wallet; bud billing.budget;
  run_rec jobs.automation_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  q record; month_spent integer; m_start bigint; m_end bigint; tz text; local_month timestamp;
  op_id uuid; res_id uuid; crawl_mode text; page_lim integer; op_price integer; op_input jsonb;
  time_key text; unit_amt integer; oid uuid; kj jobs.keyword_order; k_decision text; k_quote jsonb;
  eff_cents integer; interactive boolean:=session_user='cf_app';
BEGIN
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
    -- Starting a paid run by hand needs the same buyer level as saving it.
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
  -- Paused schedules never run. The planner only claims the slot that is due now.
  IF s.state<>'active' THEN RETURN jsonb_build_object('decision','paused'); END IF;
  IF NOT interactive AND s.next_run_at IS DISTINCT FROM slot_ms THEN
    RETURN jsonb_build_object('decision','duplicate');
  END IF;
  -- A run that is still open blocks a manual start. A due slot is skipped instead.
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

  SELECT * INTO auth_rec FROM app.authority(s.created_by,s.workspace_id);
  IF NOT FOUND OR NOT auth_rec.writable OR auth_rec.org<>s.organization_id OR auth_rec.customer<>s.customer_id
     OR (jobs.automation_paid(s.tool_kind) AND (auth_rec.stamp<>s.access_stamp
       OR app.module_stamp(s.organization_id)<>s.modules_stamp OR jobs.automation_buyer(s.created_by,s.workspace_id) IS NOT TRUE))
  THEN
    UPDATE jobs.automation_run SET status='failed',reason='permission',finished_at=at_ms WHERE id=run_rec.id;
    RETURN jsonb_build_object('decision','failed','runId',run_rec.id,'reason','permission');
  END IF;

  IF s.tool_kind='audit' THEN
    SELECT * INTO q FROM jobs._audit_quota_counts(s.workspace_id,s.organization_id,m_start,m_end,run_rec.id);
    IF q.site_used>=5 OR q.account_used>=30 THEN
      UPDATE jobs.automation_run SET status='blocked_quota',
        reason=CASE WHEN q.site_used>=5 THEN 'site_quota_exceeded' ELSE 'account_quota_exceeded' END,finished_at=at_ms
      WHERE id=run_rec.id RETURNING * INTO run_rec;
      RETURN jsonb_build_object('decision','blocked_quota','runId',run_rec.id,'reason',run_rec.reason,
        'workspaceId',s.workspace_id,'organizationId',s.organization_id,'scheduleName',s.name);
    END IF;
    -- Websites stored by host name crawl through the member's site approval (ADR 0008).
    -- That admission needs a live session and has no scheduled form yet.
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
    -- Like an interactive start, a verified origin only crawls while the price is zero.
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

  IF s.tool_kind<>'tracking' THEN
    -- These tools keep their own schedulers. Nothing starts and nothing is booked.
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
  -- The same wallet reservation, budget holds and keyword journal as an interactive order.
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

-- 6. A slot that could not start is closed and the schedule moves on -------------------
CREATE FUNCTION jobs.fail_automation_slot(sid uuid, slot_ms bigint, next_run bigint, why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); rid uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR why !~ '^[a-z_]{1,40}$' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid FOR UPDATE;
 IF NOT FOUND OR s.next_run_at IS DISTINCT FROM slot_ms THEN RETURN false; END IF;
 INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,reason,created_at,finished_at)
 VALUES (s.id,slot_ms,s.workspace_id,s.organization_id,'failed',0,why,at_ms,at_ms)
 ON CONFLICT (schedule_id,slot_at) DO NOTHING RETURNING id INTO rid;
 UPDATE jobs.automation_schedule SET next_run_at=next_run,updated_at=at_ms,
   last_run_at=CASE WHEN rid IS NULL THEN last_run_at ELSE at_ms END,
   last_result=CASE WHEN rid IS NULL THEN last_result
     ELSE jsonb_build_object('runId',rid,'status','failed','reason',why) END
 WHERE id=sid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN rid IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.fail_automation_slot(uuid,bigint,bigint,text) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.fail_automation_slot(uuid,bigint,bigint,text) TO cf_worker;

-- 5. Settled keyword runs book what was charged -----------------------------------------
CREATE OR REPLACE FUNCTION jobs.complete_automation_runs(at_ms bigint, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  r jobs.automation_run; s jobs.automation_schedule; o jobs.operation; k jobs.keyword_order;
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
