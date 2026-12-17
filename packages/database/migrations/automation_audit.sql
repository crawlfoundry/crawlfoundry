-- Scheduled Site Audits crawl the real website (17 Dec 2026). automation.sql and
-- automation_fix.sql are applied, so every change lives here.
--
-- 1. A due audit schedule of a website stored by host name no longer fails with
--    site_crawl_unscheduled. The worker starts the crawl inside the claim, in one
--    transaction, for the schedule creator with the creator's current rights. It
--    uses the same admission parts as the "New crawl" button: the approval and host
--    limits of app.site_crawl_approval (shared with app.claim_site_crawl), the budget
--    check of jobs.slot_budget and the reservation of billing.reserve_audit_units.
--    There is no schedule identity. Only this SECURITY DEFINER claim can insert the
--    operation, and its input is bound to the schedule (jobs.automation_crawl_input).
-- 2. A website that is already being crawled skips the slot (site_busy).
-- 3. A creator without write access pauses the schedule (creator_permission).
-- 4. The quota counts scheduled Site Audit runs only. The limits are an installation
--    setting with the default of 5 per website and 30 per organization and month.
-- 5. In-app notifications belong to their recipient. Every member reads and marks
--    only their own, readers included.
-- 6. Keyword purchases report the schedule in scheduleId instead of campaignId.
-- 7. Schedules show the live last result with its run number and summary.

-- 4. Installation setting ----------------------------------------------------------------
CREATE TABLE app.automation_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  site_runs integer NOT NULL DEFAULT 5 CHECK (site_runs BETWEEN 1 AND 1000),
  account_runs integer NOT NULL DEFAULT 30 CHECK (account_runs BETWEEN 1 AND 100000),
  updated_at bigint NOT NULL DEFAULT 0
);
ALTER TABLE app.automation_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.automation_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.automation_policy TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE app.automation_policy FROM PUBLIC, cf_app, cf_worker;
INSERT INTO app.automation_policy DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE FUNCTION jobs.automation_limits(OUT site_limit integer, OUT account_limit integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT site_runs FROM app.automation_policy),5),
   coalesce((SELECT account_runs FROM app.automation_policy),30)
$$;
REVOKE ALL ON FUNCTION jobs.automation_limits() FROM PUBLIC, cf_app, cf_worker;

-- Scheduled runs only. A started crawl keeps counting through its operation even
-- when the schedule is deleted later. Manual crawls never count.
CREATE INDEX operation_scheduled_month ON jobs.operation(organization_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL;
CREATE OR REPLACE FUNCTION jobs._audit_quota_counts(w uuid, org uuid, month_start bigint, month_end bigint,
  exclude_run_id uuid DEFAULT NULL, OUT site_used integer, OUT account_used integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH used AS (
   SELECT j.workspace_id FROM jobs.operation j
   WHERE j.organization_id=org AND j.scheduled_at>=month_start AND j.scheduled_at<month_end
     AND j.status IN ('queued','running','completed','acceptance_unknown')
   UNION ALL
   SELECT r.workspace_id FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
   WHERE r.organization_id=org AND s.tool_kind='audit' AND r.operation_id IS NULL
     AND r.status IN ('claimed','started') AND r.slot_at>=month_start AND r.slot_at<month_end
     AND (exclude_run_id IS NULL OR r.id<>exclude_run_id)
 )
 SELECT (count(*) FILTER (WHERE workspace_id=w))::integer, count(*)::integer FROM used
$$;
REVOKE ALL ON FUNCTION jobs._audit_quota_counts(uuid,uuid,bigint,bigint,uuid) FROM PUBLIC, cf_app, cf_worker;

CREATE OR REPLACE FUNCTION jobs.audit_quota_snapshot(w uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE org uuid; payer text; q record; lim record;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT a.organization_id,o.name INTO org,payer
 FROM app.workspace a JOIN app.organization o ON o.id=a.organization_id
 WHERE a.id=w AND a.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO q FROM jobs._audit_quota_counts(w,org,month_start,month_end);
 SELECT * INTO lim FROM jobs.automation_limits();
 RETURN jsonb_build_object('siteUsedThisMonth',q.site_used,'accountUsedThisMonth',q.account_used,
   'siteLimit',lim.site_limit,'accountLimit',lim.account_limit,'payerName',payer);
END $$;

-- 1. Shared site crawl admission ------------------------------------------------------------
-- The approval part of app.claim_site_crawl (site_crawl.sql), now with the member as
-- a parameter. The manual entry and the scheduled start both call it, so the origin
-- rules, crawler check, host limits and approval rules cannot drift apart. No grant.
CREATE FUNCTION app.site_crawl_approval(w uuid, member text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  site app.workspace; g app.public_https_approval; target text; approval uuid; stamp text;
BEGIN
 SELECT * INTO site FROM app.workspace s WHERE s.id=w FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 target:='https://'||site.domain;
 IF NOT site.offline OR site.origin IS NOT NULL OR target !~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$'
    OR site.domain ~ '(^|[.])(example|test|localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$'
 THEN RETURN '"unavailable"'::jsonb; END IF;
 IF NOT app.site_crawl_online() THEN RETURN '"offline"'::jsonb; END IF;
 IF NOT jobs.public_capacity(target) THEN
   RETURN CASE WHEN EXISTS(SELECT FROM app.public_https_approval a
       JOIN jobs.operation j ON j.workspace_id=a.workspace_id AND j.public_https_approval_id=a.id
       WHERE a.origin=target AND j.status IN ('queued','running','acceptance_unknown'))
     THEN '"busy"'::jsonb ELSE '"limit"'::jsonb END;
 END IF;
 SELECT * INTO g FROM app.public_https_approval a WHERE a.workspace_id=w AND a.actor=member
   AND a.revoked_at IS NULL AND a.source_id IS NULL AND a.file_digest IS NULL FOR UPDATE;
 -- No run of this origin is active, so an outdated approval has no job left.
 IF g.id IS NOT NULL AND (g.origin<>target OR g.organization_id<>site.organization_id
     OR g.customer_id<>site.customer_id OR g.expires_at<at_ms+10800000
     OR app.public_https_ready(g) IS NOT TRUE) THEN
   UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
   WHERE id=g.id;
   g:=NULL;
 END IF;
 IF g.id IS NULL THEN
   approval:=gen_random_uuid();
   stamp:=app.site_crawl_authority(member,w,approval);
   IF stamp IS NULL THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,version,
     origin,authority,approved_at,expires_at)
   VALUES(approval,w,site.organization_id,site.customer_id,app.config('epoch')::uuid,member,
     (SELECT coalesce(max(version),0)+1 FROM app.public_https_approval WHERE workspace_id=w),
     target,stamp,at_ms,at_ms+86400000)
   RETURNING * INTO g;
 END IF;
 IF app.public_https_ready(g) IS NOT TRUE THEN RETURN '"offline"'::jsonb; END IF;
 RETURN jsonb_build_object('approval',g.id);
END $$;
REVOKE ALL ON FUNCTION app.site_crawl_approval(uuid,text) FROM PUBLIC, cf_app, cf_worker;

-- site_crawl.sql text. Guard and lease are unchanged, the approval part moved above.
CREATE OR REPLACE FUNCTION app.claim_site_crawl(w uuid,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); claimed jsonb; receipt jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 claimed:=app.site_crawl_approval(w,app.config('actor'));
 IF jsonb_typeof(claimed)='string' THEN RETURN claimed; END IF;
 -- Only this member holds the approval. A newer request replaces an unused lease,
 -- so a failed start never blocks the next one. The pin trigger admits one of them.
 UPDATE app.public_https_approval g SET lease=gen_random_uuid(),lease_until=at_ms+60000,request=idem
 WHERE g.id=(claimed->>'approval')::uuid AND app.public_https_ready(g)
 RETURNING jsonb_build_object('lease',g.lease) INTO receipt;
 RETURN coalesce(receipt,'"offline"'::jsonb);
END $$;

-- The crawl a schedule may start: "Crawl website" with its page limit, as the
-- manual entry builds it (startSiteCrawl adds the sitemap above one page).
CREATE FUNCTION jobs.automation_crawl_input(s jobs.automation_schedule) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('mode','http','pageLimit',p)
   || CASE WHEN p>1 THEN '{"sitemap":true}'::jsonb ELSE '{}'::jsonb END
 FROM (SELECT CASE WHEN s.scope->>'maxPages' ~ '^[0-9]{1,4}$'
   THEN least(5000,greatest(1,(s.scope->>'maxPages')::integer)) ELSE 5000 END AS p) x
$$;
REVOKE ALL ON FUNCTION jobs.automation_crawl_input(jobs.automation_schedule) FROM PUBLIC, cf_app, cf_worker;

-- Pins the approval of a scheduled website crawl. Only the claim below sets
-- cf.automation_run, and only its SECURITY DEFINER owner passes, never cf_app or
-- cf_worker themselves. Requests and the worker can neither link an operation to a
-- schedule nor choose a scheduled month. Runs after pin_public_https and
-- pin_scheduled_https and before target_guard.
CREATE FUNCTION jobs.pin_scheduled_site_crawl() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE run_id uuid:=app.config('automation_run')::uuid; r jobs.automation_run; s jobs.automation_schedule;
  g app.public_https_approval;
BEGIN
 IF current_user IN ('cf_app','cf_worker') THEN
   IF run_id IS NOT NULL OR NEW.automation_schedule_id IS NOT NULL OR NEW.scheduled_at IS NOT NULL
   THEN RAISE insufficient_privilege; END IF;
   RETURN NEW;
 END IF;
 IF run_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO r FROM jobs.automation_run WHERE id=run_id AND status='claimed' AND operation_id IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=r.schedule_id AND state='active' AND tool_kind='audit';
 IF NOT FOUND OR NEW.public_https_approval_id IS NOT NULL OR NEW.https_approval_id IS NOT NULL
    OR NEW.workspace_id<>s.workspace_id OR NEW.organization_id<>s.organization_id
    OR NEW.customer_id<>s.customer_id OR NEW.actor<>s.created_by OR NEW.status<>'queued'
    OR NEW.price<>0 OR NEW.price_version<>1 OR NEW.input<>jobs.automation_crawl_input(s)
 THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO g FROM app.public_https_approval a
 JOIN LATERAL app.authority(a.actor,a.workspace_id) au ON au.stamp=NEW.access_revision AND au.writable
 WHERE a.workspace_id=s.workspace_id AND a.actor=s.created_by AND a.revoked_at IS NULL
   AND a.source_id IS NULL AND a.file_digest IS NULL AND app.public_https_ready(a) AND jobs.public_capacity(a.origin);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 NEW.public_https_approval_id:=g.id;
 NEW.owner_verified_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 NEW.automation_schedule_id:=s.id;
 NEW.scheduled_at:=r.slot_at;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.pin_scheduled_site_crawl() FROM PUBLIC, cf_app, cf_worker;
CREATE TRIGGER pin_scheduled_site_crawl BEFORE INSERT ON jobs.operation
  FOR EACH ROW EXECUTE FUNCTION jobs.pin_scheduled_site_crawl();

-- audit_crawl_log.sql text plus one narrow branch: the scheduled website crawl that
-- jobs.pin_scheduled_site_crawl pinned may read the sitemap like the manual crawl.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 IF jobs.valid_crawl(NEW.input) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope','assets','crawl','urls']='{}'::jsonb
   AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
   AND NEW.input->>'pageLimit' ~ '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$'
   AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
        AND (CASE WHEN NEW.input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (NEW.input->>'pageLimit')::int<=10 ELSE false END)))
   AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
   AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
        (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   AND (NOT NEW.input ? 'assets' OR (NEW.input->'assets'='true'::jsonb
        AND NOT NEW.input ?| ARRAY['render','packageId']));
 IF app.config('automation_run') IS NOT NULL THEN
   IF current_user IN ('cf_app','cf_worker') OR NEW.automation_schedule_id IS NULL
      OR NEW.public_https_approval_id IS NULL OR NEW.owner_verified_at IS NULL OR NEW.https_approval_id IS NOT NULL
      OR NEW.price<>0 OR NOT options OR NEW.input-ARRAY['mode','pageLimit','sitemap']<>'{}'::jsonb
      OR NOT EXISTS(SELECT FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
        WHERE r.id=app.config('automation_run')::uuid AND s.id=NEW.automation_schedule_id
          AND NEW.input=jobs.automation_crawl_input(s))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF app.config('scheduled_lease') IS NOT NULL THEN
   IF NEW.input ?| ARRAY['render','packageId','assets','crawl','urls'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope','assets','crawl','urls'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

-- 1.-4. Claim one slot -----------------------------------------------------------------------
-- automation_fix.sql text with three changes: quota limits come from the installation
-- setting, a website stored by host name starts its crawl here (or skips the date
-- while it is being crawled) and a creator without write access pauses the schedule.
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

-- 7. Live last result with run number and summary ------------------------------------------
CREATE OR REPLACE FUNCTION jobs._automation_schedule_json(s jobs.automation_schedule, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'id',s.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id,
    'domain',w.domain,'siteLabel',w.display_name,'toolKind',s.tool_kind,'name',s.name,
    'scope',s.scope,'rhythm',s.rhythm,'state',s.state,'nextRunAt',s.next_run_at,'lastRunAt',s.last_run_at,
    'lastResult',CASE WHEN lr.id IS NULL THEN s.last_result ELSE jsonb_strip_nulls(jsonb_build_object(
        'runId',lr.id,'status',lr.status,'operationId',lr.operation_id,'keywordOrderId',lr.keyword_order_id,
        'costCents',lr.cost_cents,'reason',lr.reason,'summary',lr.summary,'finishedAt',lr.finished_at,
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
        'createdAt',r.created_at,'finishedAt',r.finished_at,'runNumber',r.n) ORDER BY r.slot_at DESC)
      FROM (SELECT x.*,row_number() OVER (ORDER BY x.slot_at,x.id)::integer AS n
        FROM jobs.automation_run x WHERE x.schedule_id=s.id ORDER BY x.slot_at DESC LIMIT 15) r),'[]'::jsonb),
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

-- 5. Notifications per recipient -------------------------------------------------------------
CREATE INDEX automation_notification_recipient
  ON app.automation_notification(workspace_id, recipient_user_id, created_at DESC);

CREATE OR REPLACE FUNCTION app.automation_notifications(w uuid, include_read boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE unread_cnt integer; items_json jsonb; me text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
   OR NOT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid)
 THEN RAISE insufficient_privilege; END IF;
 SELECT count(*)::integer INTO unread_cnt FROM app.automation_notification n
 WHERE n.workspace_id=w AND n.organization_id=app.config('org')::uuid AND n.recipient_user_id=me
   AND n.read_at IS NULL;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',n.id,'workspaceId',n.workspace_id,'organizationId',n.organization_id,'domain',aw.domain,
   'scheduleId',n.schedule_id,'scheduleName',s.name,'toolKind',s.tool_kind,'ruleId',n.rule_id,
   'event',n.event,'title',n.title,'message',n.message,'detail',n.detail,
   'deliveredInApp',n.delivered_in_app,'deliveredEmail',n.delivered_email,
   'readAt',n.read_at,'createdAt',n.created_at) ORDER BY n.created_at DESC,n.id DESC),'[]'::jsonb) INTO items_json
 FROM (
   SELECT x.* FROM app.automation_notification x
   WHERE x.workspace_id=w AND x.organization_id=app.config('org')::uuid AND x.recipient_user_id=me
     AND (include_read OR x.read_at IS NULL)
   ORDER BY x.created_at DESC,x.id DESC LIMIT 100
 ) n
 JOIN jobs.automation_schedule s ON s.id=n.schedule_id
 JOIN app.workspace aw ON aw.id=n.workspace_id;
 RETURN jsonb_build_object('items',items_json,'unreadCount',unread_cnt);
END $$;

-- Marking read changes only the caller's own entries, so readers may do it too.
CREATE OR REPLACE FUNCTION app.mark_automation_notifications_read(w uuid, ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); cnt integer;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
   OR coalesce(array_length(ids,1),0)>200
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.automation_notification SET read_at=at_ms
 WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND recipient_user_id=app.config('actor')
   AND read_at IS NULL AND (coalesce(array_length(ids,1),0)=0 OR id=ANY(ids));
 GET DIAGNOSTICS cnt=ROW_COUNT;
 RETURN cnt;
END $$;

-- 6. Keyword purchases name the schedule in its own field --------------------------------------
CREATE OR REPLACE FUNCTION jobs.purchase_entries(w uuid,selected uuid,lookup boolean)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (
   SELECT a.id,a.organization_id,a.customer_id,app.config('actor') AS actor,app.config('epoch')::uuid AS epoch,
     app.module_site('keywords',false)=w AS keywords,
     app.module_site(data.document_module('domainSnapshot'),false)=w AS domains,
     app.module_site(data.document_module('marketLinks'),false)=w AS links
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canManage'='true'
 )
 SELECT j.id,q->>'kind',j.state,j.accepted_at,j.actor=s.actor,
   CASE WHEN j.campaign_id IS NULL AND j.automation_schedule_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Keywords',CASE q->>'kind'
     WHEN 'metrics' THEN 'Keyword-Kenndaten Keyword metrics Keyword-Daten'
     WHEN 'serp' THEN 'Suchergebnisse Search results SERP'
     WHEN 'tracking' THEN 'Ranking messen Rankings Tracking' END,
     CASE WHEN j.campaign_id IS NOT NULL OR j.automation_schedule_id IS NOT NULL THEN 'Zeitplan Schedule' END,
     coalesce(j.campaign_id,j.automation_schedule_id),targets.phrases,j.grant_client),
   jsonb_build_object(
     'targets',CASE WHEN j.id=selected THEN coalesce(targets.items,'[]'::jsonb) END,
     'channel',q->'channel','simulated',q->'simulated','priceVersion',j.price_version,
     'maximumCents',j.price,'chargedCents',j.charged,'sentAt',j.sent_at,
     'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'depth',q->'depth','requested',jsonb_array_length(q->'items'),
     'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') i WHERE i->>'unit' IS NULL),
     'delivered',j.delivered,'campaignId',j.campaign_id,'scheduleId',j.automation_schedule_id,
     'scheduledAt',j.scheduled_at)
   || coalesce(jobs.keyword_external_charges(j),'{"externalUsd":null,"actualUsd":null}'::jsonb),
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.keyword_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'quote' AS q) proposal
 LEFT JOIN LATERAL (
   SELECT string_agg(k.phrase,' ') AS phrases,
     jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,
        'language',k.language,'device',k.device) ORDER BY i.n) FILTER (WHERE j.id=selected) AS items
   FROM jsonb_array_elements(q->'items') WITH ORDINALITY i(item,n)
   JOIN data.keyword k ON k.workspace_id=s.id AND k.id=(i.item->>'id')::uuid
   WHERE lookup OR j.id=selected
 ) targets ON true
 WHERE s.keywords AND (selected IS NULL OR selected=j.id) AND j.accepted_at IS NOT NULL AND j.state<>'quoted' AND q->>'kind' IN ('metrics','serp','tracking')
 UNION ALL
 SELECT j.id,j.kind,CASE WHEN j.state='complete' THEN 'completed' ELSE j.state END,j.accepted_at,j.actor=s.actor,
   CASE WHEN planned THEN 'schedule' ELSE 'manual' END,
   concat_ws(' ',target->>'domain',CASE j.kind
     WHEN 'domainSnapshot' THEN 'Domain-Daten Domain data Domain-Übersicht Domain overview Wettbewerb Competition'
     WHEN 'marketLinks' THEN 'Linkdaten Link data Backlinks' END,
     CASE j.plan#>>'{report,type}'
       WHEN 'totals' THEN 'Kennzahlen Totals' WHEN 'history' THEN 'Verlauf History'
       WHEN 'pages' THEN 'Top-Seiten Top pages' WHEN 'rivals' THEN 'Wettbewerber Competitors'
       WHEN 'gap' THEN 'Keyword-Lücke Keyword gap' WHEN 'paid' THEN 'Bezahlte Keywords Paid keywords'
       WHEN 'linkTotals' THEN 'Linkübersicht Link overview' WHEN 'anchors' THEN 'Ankertexte Anchors'
       WHEN 'referrers' THEN 'Verweisende Domains Referring domains'
       WHEN 'linkPages' THEN 'Verlinkte Seiten Linked pages' WHEN 'linkHistory' THEN 'Linkverlauf Link history' END,
     j.plan#>>'{report,rival}',
     CASE WHEN planned THEN 'Zeitplan Planung Geplant Schedule Scheduled Planning' END,j.series_id,j.grant_client),
   jsonb_build_object(
     'channel','market','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'sentAt',j.sent_at,'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'domain',target->'domain','market',target->'market','from',target->'from','to',target->'to',
     'rows',j.plan->'rows','refresh',j.plan->'refresh','documentId',d.id)
   || jobs.market_charges(j)
   || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
   || CASE WHEN planned THEN jsonb_build_object('seriesId',j.series_id,'scheduledAt',j.scheduled_at)
        ELSE '{}'::jsonb END,
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.market_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'selection' AS target,
   j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal
 LEFT JOIN data.document d ON d.workspace_id=s.id AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.accepted_at IS NOT NULL AND ((s.domains AND j.kind='domainSnapshot') OR (s.links AND j.kind='marketLinks'))
$$;
