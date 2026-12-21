-- Access guards and limits get their own SQLSTATE (docs/adr/0013-errors.md).
--
-- Until now these triggers raised 23514 (check_violation), the same state as a
-- violated CHECK constraint, and the connection turned both into forbidden. A
-- violated CHECK is a programming error, so it now becomes internal_error and is
-- logged. The guards below refuse a write that bypasses the permitted path and
-- raise CF403, which stays forbidden. The limit backstops behind the
-- service's own count raise CF409, which becomes limit_reached. Every body is the
-- current definition with only the error code changed. Signatures, grants and
-- triggers stay as they are.

-- CF403: no right to this write.

CREATE OR REPLACE FUNCTION app.cap_session()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND NEW."expiresAt">OLD."expiresAt" AND OLD."expiresAt"<=clock_timestamp() THEN
   RAISE EXCEPTION 'session ended' USING ERRCODE='CF403';
 END IF;
 NEW."expiresAt" := least(NEW."expiresAt", NEW."createdAt" + interval '30 days');
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.lock_grant()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (to_jsonb(OLD)-'revoked'-'expires_at')<>(to_jsonb(NEW)-'revoked'-'expires_at')
    OR (OLD.revoked AND NOT NEW.revoked) OR NEW.expires_at>OLD.expires_at
 THEN RAISE EXCEPTION 'A new grant is required' USING ERRCODE='CF403'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.membership_identity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.user_id,OLD.organization_id,OLD.incarnation)
    IS DISTINCT FROM (NEW.user_id,NEW.organization_id,NEW.incarnation)
 THEN RAISE EXCEPTION 'Replace membership explicitly' USING ERRCODE='CF403'; END IF;
 IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NOT OLD.active AND NEW.active) THEN
   NEW.incarnation=gen_random_uuid();
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN coalesce(NEW,OLD);
END $function$;

CREATE OR REPLACE FUNCTION app.protect_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NEW.organization_id<>OLD.organization_id THEN
   IF NEW.id=OLD.id AND NEW.domain=OLD.domain AND NEW.customer_id<>OLD.customer_id
     AND app.accepting_site(OLD.id,OLD.organization_id,NEW.organization_id) THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='CF403';
 END IF;
 IF (NEW.customer_id<>OLD.customer_id OR NEW.domain<>OLD.domain) AND app.transfer_pending(OLD.id)
 THEN RAISE insufficient_privilege; END IF;
 IF (NEW.domain<>OLD.domain OR (
   NEW.customer_id<>OLD.customer_id AND NOT (
    session_user='cf_app' AND app.config('moving_site') IS NOT DISTINCT FROM OLD.id::text
    AND coalesce(app.org_info(OLD.organization_id)->>'role','') IN ('owner','admin')
   ))) AND (
    EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.document WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=OLD.id)
 ) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='CF403'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.protect_https_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (to_jsonb(OLD)-'seen'-'revoked_at')<>(to_jsonb(NEW)-'seen'-'revoked_at')
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'A new HTTPS approval is required' USING ERRCODE='CF403'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.protect_public_https()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE mutable text[]:=ARRAY['seen','revoked_at','lease','lease_until','request','file_session','file_state','file_attempted_at'];
BEGIN
 IF (to_jsonb(OLD)-mutable)<>(to_jsonb(NEW)-mutable)
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'A new public HTTPS approval is required' USING ERRCODE='CF403'; END IF;
 IF NEW.file_digest IS NOT NULL AND NEW.lease IS DISTINCT FROM OLD.lease THEN
   IF NEW.lease IS NULL THEN NEW.file_session:=NULL; NEW.file_state:=NULL;
   ELSE
     IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
       OR NEW.actor IS DISTINCT FROM app.config('actor') OR app.permits(NEW.workspace_id,true) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
     IF OLD.file_attempted_at>extract(epoch FROM clock_timestamp())*1000-10000 THEN RETURN NULL; END IF;
     NEW.file_session:=app.session_digest();
     NEW.file_state:='pending';
   END IF;
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.revise_membership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF TG_TABLE_NAME='assignment' THEN
   IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Replace assignments explicitly'; END IF;
   UPDATE app.membership SET revision=revision+1
     WHERE user_id=coalesce(NEW.user_id,OLD.user_id) AND organization_id=coalesce(NEW.organization_id,OLD.organization_id);
 ELSIF TG_TABLE_NAME='membership' THEN
   NEW.revision=OLD.revision+1;
 ELSIF TG_TABLE_NAME='workspace' THEN
   IF OLD.organization_id<>NEW.organization_id AND EXISTS(
     SELECT FROM jobs.operation j WHERE j.workspace_id=OLD.id AND j.status IN ('queued','running','acceptance_unknown'))
   THEN RAISE EXCEPTION 'Pending operation' USING ERRCODE='CF403'; END IF;
   NEW.access_revision=OLD.access_revision+1;
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN coalesce(NEW,OLD);
END $function$;

CREATE OR REPLACE FUNCTION data.check_published()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.result_id=NEW.id
   AND j.workspace_id=NEW.workspace_id AND j.status='completed')
 THEN RAISE EXCEPTION 'Unpublished audit' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.check_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.request r JOIN billing.journal b ON b.operation_id=r.operation_id
   WHERE r.operation_id=NEW.id AND r.actor='user:'||NEW.actor AND r.organization_id=NEW.organization_id
   AND r.command='audit.start' AND NOT r.rejected AND b.entry='reserve'
   AND b.amount=NEW.price+coalesce(NEW.compute_maximum,0) AND b.workspace_id=NEW.workspace_id)
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='audit-v1' AND q.id=NEW.id AND q.data->>'operationId'=NEW.id::text)
 THEN RAISE EXCEPTION 'Unreserved operation' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.check_keyword_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.request r JOIN billing.keyword_journal b ON b.order_id=r.operation_id
   WHERE r.operation_id=NEW.id AND r.actor='user:'||NEW.actor AND r.organization_id=NEW.organization_id
   AND r.command='keyword.order' AND NOT r.rejected AND b.entry='reserve' AND b.amount=NEW.price)
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='keyword-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved keyword order' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.check_market_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (CASE NEW.plan->'simulated'
   WHEN 'true'::jsonb THEN billing.test_profile() AND EXISTS(SELECT FROM billing.ledger_event e
     WHERE e.organization_id=NEW.organization_id AND e.source='market' AND e.source_id=NEW.id
       AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version
       AND e.beneficiary=NEW.actor)
   WHEN 'false'::jsonb THEN NEW.price BETWEEN 1 AND (NEW.plan->>'dailyBudgetCents')::integer
     AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=NEW.organization_id
       AND e.source='market' AND e.source_id=NEW.id AND e.kind='reserve')
 END) IS NOT TRUE
 OR EXISTS(SELECT FROM billing.applies(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.actor) b
   WHERE b.unit='cents' AND NOT EXISTS(SELECT FROM billing.market_hold h
     WHERE h.order_id=NEW.id AND h.budget=b.id AND NOT h.settled
       AND h.amount=CASE b.unit WHEN 'cents' THEN NEW.price ELSE 1 END
       AND h."window"=CASE b.period WHEN 'daily' THEN (NEW.accepted_at/86400000)::text ELSE b.period END))
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='market-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved market order' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION data.check_discovery_queue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='keyword-discovery-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Undelivered discovery task' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION data.require_export()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT FROM data.local_import WHERE operation_id=NEW.id AND workspace_id=NEW.workspace_id)
 THEN RAISE EXCEPTION 'Missing local analysis' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

-- CF409: a limit of the workspace is reached.

CREATE OR REPLACE FUNCTION data.competitor_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF NEW.state='confirmed' AND (TG_OP='INSERT' OR OLD.state<>'confirmed') THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.competitor'),hashtext(NEW.workspace_id::text));
   IF (SELECT count(*) FROM data.competitor WHERE workspace_id=NEW.workspace_id AND state='confirmed'
       AND host<>NEW.host)>=10 THEN
     RAISE EXCEPTION 'competitor limit' USING ERRCODE='CF409';
   END IF;
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION data.rank_competitor_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (SELECT count(*) FROM data.rank_competitor WHERE workspace_id=NEW.workspace_id)>=10 THEN
   RAISE EXCEPTION 'Rank competitor limit' USING ERRCODE='CF409';
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION data.enforce_tracked_prompt_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE used integer;
BEGIN
 IF NEW.kind='prompt' AND NEW.body->>'tracked'='true'
    AND (TG_OP='INSERT' OR OLD.body->>'tracked' IS DISTINCT FROM 'true') THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.visibility.prompts'),hashtext(NEW.workspace_id::text));
   SELECT count(*)::integer INTO used FROM data.document
     WHERE workspace_id=NEW.workspace_id AND kind='prompt' AND body->>'tracked'='true' AND id<>NEW.id;
   IF used>=200 THEN RAISE EXCEPTION 'Tracked prompt limit reached' USING ERRCODE='CF409'; END IF;
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.saved_view_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (SELECT count(*) FROM app.saved_view WHERE workspace_id=NEW.workspace_id AND user_id=NEW.user_id
     AND area=NEW.area)>=50 THEN RAISE EXCEPTION 'Saved view limit' USING ERRCODE='CF409'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION billing.welcome_reservation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE campaign billing.welcome_campaign; day_key date; today bigint; month_total bigint;
BEGIN
 IF NOT EXISTS(SELECT FROM billing.welcome_claim WHERE NEW.grant_id IN (first_grant,second_grant))
   THEN RETURN NEW; END IF;
 UPDATE billing.welcome_campaign SET active=active RETURNING * INTO STRICT campaign;
 SELECT (to_timestamp(at/1000) AT TIME ZONE 'Europe/Berlin')::date INTO STRICT day_key
 FROM billing.ledger_event WHERE id=NEW.event_id;
 SELECT coalesce(sum(t.cents) FILTER(WHERE local_day=day_key),0),coalesce(sum(t.cents),0)
 INTO today,month_total FROM billing.ledger_transfer t JOIN billing.ledger_event e ON e.id=t.event_id
 JOIN billing.welcome_claim w ON t.grant_id IN (w.first_grant,w.second_grant)
 CROSS JOIN LATERAL (SELECT (to_timestamp(e.at/1000) AT TIME ZONE 'Europe/Berlin')::date AS local_day) d
 WHERE t.credit='reserved' AND date_trunc('month',local_day)=date_trunc('month',day_key);
 IF today>campaign.daily OR month_total>campaign.monthly OR
   EXISTS(SELECT FROM billing.welcome_orders() o JOIN billing.ledger_event e ON e.id=o.reservation
          WHERE e.id=NEW.event_id AND o.ceiling>e.cents) OR
   (billing.welcome_budget(floor(extract(epoch FROM clock_timestamp())*1000)::bigint)->>'committedCents')::bigint>campaign.total
 THEN RAISE EXCEPTION 'Welcome budget reached' USING ERRCODE='CF409'; END IF;
 RETURN NEW;
END $function$;

-- A reservation inside these blocks may meet the welcome budget, which raised
-- check_violation before. CF409 keeps the outcome it had.

CREATE OR REPLACE FUNCTION jobs.admit_agent_run(run uuid, agent_key uuid, w uuid, task uuid, wake uuid, request_key uuid, provider_name text, model_name text, chosen text, connection uuid, playbook text, knowledge text, brief integer, digest text, cap integer, price_ver integer, at_ms bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE a app.agent; s app.workspace; k jobs.task_wake; prior jobs.agent_run; site_cap integer; used bigint; who text;
 env text; b billing.budget; bucket text; amount integer;
BEGIN
 PERFORM data.worker_only();
 IF run IS NULL OR agent_key IS NULL OR w IS NULL OR request_key IS NULL OR at_ms IS NULL OR cap IS NULL OR cap NOT BETWEEN 0 AND 1000000
    OR (cap>0 AND (price_ver IS NULL OR price_ver<=0)) THEN RETURN 'invalid'; END IF;
 SELECT * INTO a FROM app.agent WHERE id=agent_key FOR UPDATE;
 SELECT * INTO s FROM app.workspace WHERE id=w;
 IF a.id IS NULL OR s.id IS NULL OR s.organization_id<>a.organization_id OR (a.workspace_id IS NOT NULL AND a.workspace_id<>w)
 THEN RETURN 'not_found'; END IF;
 SELECT * INTO prior FROM jobs.agent_run x WHERE x.workspace_id=w AND x.request=request_key;
 IF FOUND THEN
   RETURN CASE WHEN prior.id=run AND prior.agent_id=agent_key AND prior.package_id IS NOT DISTINCT FROM task
     AND prior.maximum_cents=cap THEN 'same' ELSE 'conflict' END;
 END IF;
 IF NOT app.agents_enabled(a.organization_id) THEN RETURN 'disabled'; END IF;
 IF a.state<>'active' THEN RETURN 'paused'; END IF;
 IF task IS NOT NULL AND NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL)
 THEN RETURN 'not_found'; END IF;
 IF wake IS NOT NULL THEN
   SELECT * INTO k FROM jobs.task_wake WHERE id=wake FOR UPDATE;
   IF NOT FOUND OR k.state<>'open' OR k.target_agent<>agent_key OR k.workspace_id<>w OR k.package_id IS DISTINCT FROM task
      OR cap>coalesce(k.maximum_cents,cap) THEN RETURN 'conflict'; END IF;
 END IF;
 used:=jobs.agent_used(agent_key,at_ms);
 IF used+cap>a.budget_cents THEN
   IF used>=a.budget_cents AND used>0 THEN
     UPDATE app.agent SET state='paused',paused_by='budget',revision=revision+1 WHERE id=agent_key;
   END IF;
   RETURN 'agent_budget';
 END IF;
 SELECT monthly_cents INTO site_cap FROM app.agent_site_cap WHERE workspace_id=w;
 IF site_cap IS NOT NULL AND jobs.site_used(w,at_ms)+cap>site_cap THEN RETURN 'site_cap'; END IF;
 who:=CASE WHEN k.by_actor LIKE 'user:%' THEN substr(k.by_actor,6) ELSE substr(a.created_by,6) END;
 SELECT coalesce((SELECT e.kind FROM app.agent_environment e WHERE e.organization_id=a.organization_id AND e.workspace_id IS NULL),
   'crawlfoundry') INTO env;
 PERFORM billing.lock_parents(w,a.organization_id,s.customer_id,who);
 BEGIN
   INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,package_id,wake_id,environment,runner,provider,model,
     chosen_by,connection_id,state,actor,request,playbook_version,knowledge_version,brief_version,input_digest,maximum_cents,
     price_version,created_at)
   VALUES(run,a.organization_id,w,s.customer_id,agent_key,task,wake,env,'platform',provider_name,model_name,chosen,connection,'queued',
     'agent:'||agent_key,request_key,playbook,knowledge,brief,digest,cap,price_ver,at_ms);
   IF cap>0 THEN
     PERFORM FROM billing.wallet WHERE organization_id=a.organization_id AND price_version=price_ver FOR UPDATE;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF003'; END IF;
     IF NOT billing.wallet_reserve(a.organization_id,'agent',run,who,cap,cap,price_ver,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;
     FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,a.organization_id,s.customer_id,who) y ON y.id=x.id
       WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
       IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
       bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
       amount:=CASE b.unit WHEN 'cents' THEN cap ELSE 1 END;
       IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
       INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
         ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
         WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
       IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
       INSERT INTO billing.agent_hold(run_id,budget,"window",amount) VALUES(run,b.id,bucket,amount);
     END LOOP;
   END IF;
 EXCEPTION
   WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   WHEN SQLSTATE 'CF002' THEN RETURN 'balance';
   WHEN SQLSTATE 'CF003' THEN RETURN 'conflict';
   WHEN check_violation OR SQLSTATE 'CF409' THEN RETURN 'invalid';
 END;
 IF wake IS NOT NULL THEN
   UPDATE jobs.task_wake SET state='taken',taken_at=at_ms,run_id=run WHERE id=wake;
 END IF;
 RETURN 'admitted';
END $function$;

CREATE OR REPLACE FUNCTION jobs.claim_automation_slot(sid uuid, slot_ms bigint, tracking_plans jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
      WHEN check_violation OR SQLSTATE 'CF409' THEN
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
END $function$;

CREATE OR REPLACE FUNCTION billing.expire_due_gifts()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE team uuid; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.test_profile() THEN RETURN; END IF;
 FOR team IN
   WITH due AS (
     SELECT g.organization_id FROM billing.ledger_event g
     JOIN billing.ledger_transfer t ON t.organization_id=g.organization_id AND t.grant_id=g.id
     WHERE g.kind='gift' AND g.expires_at<=stamp AND (t.credit='available' OR t.debit='available')
     GROUP BY g.id HAVING sum(CASE WHEN t.credit='available' THEN t.cents ELSE -t.cents END)>0
   )
   SELECT organization_id FROM due GROUP BY organization_id
     ORDER BY (row_number() OVER(ORDER BY organization_id)+stamp/60000)%count(*) OVER() LIMIT 2
 LOOP
   BEGIN
     PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE SKIP LOCKED;
     IF NOT FOUND THEN CONTINUE; END IF;
     IF (billing.reconciliation(team,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
     IF billing.expire_gifts(team,stamp)>0 THEN PERFORM pg_notify('cf_changes',''); END IF;
     RETURN;
   EXCEPTION WHEN check_violation OR SQLSTATE 'CF409' OR unique_violation OR numeric_value_out_of_range THEN
     RAISE WARNING 'Gift expiration deferred for organization % (%)',team,SQLSTATE;
   END;
 END LOOP;
END $function$;
