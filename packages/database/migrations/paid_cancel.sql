-- Stopping a paid fetch (docs/adr/0013-errors.md, server-needs of the empty
-- states). A person may stop a running market purchase, keyword order or keyword
-- discovery task at any time. Only what was already delivered and stored is
-- charged, the rest of the reservation is released. The person who started it
-- or a manager of the organization may stop it. The worker's fenced functions
-- see the settled order and write nothing afterwards.
--
-- Also here: the reason provider of keyword discovery becomes busy (stored
-- values are rewritten before the check list is tightened), a manager may stop
-- a site audit crawl, the domain overview reads its order IDs and charges, and
-- the blocked state names the installation operator.

-- 1. Discovery tasks: cancelled state, provider -> busy.
ALTER TABLE data.discovery_task ADD COLUMN cancelled_at bigint, ADD COLUMN cancelled_by text;
-- Widen first: both spellings are valid while the stored values change.
ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound CHECK (
  kind IN ('collect','metrics','related','competitor','fanout')
  AND state IN ('quoted','queued','running','completed','partial','failed','unresolved','expired','cancelled')
  AND jsonb_typeof(plan)='object' AND octet_length(plan::text)<=262144
  AND jsonb_typeof(progress)='object' AND octet_length(progress::text)<=65536
  AND maximum_cents BETWEEN 0 AND 100000000 AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND 100000000)
  AND found BETWEEN 0 AND 5000 AND attempts BETWEEN 0 AND 1000 AND generation BETWEEN 0 AND 1000
  AND (kind='collect')=(maximum_cents=0 AND expires_at IS NULL)
  AND (state<>'quoted' OR (kind<>'collect' AND accepted_at IS NULL AND idempotency IS NULL AND expires_at IS NOT NULL))
  AND (kind='collect' OR state IN ('quoted','expired') OR (accepted_at IS NOT NULL AND idempotency IS NOT NULL))
  AND (lease IS NULL)=(lease_until IS NULL)
  AND (issue IS NULL OR issue IN ('unavailable','provider','busy','limit','not_exposed'))
  AND (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$')
  AND held_cents BETWEEN 0 AND 100000000 AND (held_cents=0 OR (state='unresolved' AND held_until IS NOT NULL))
);
UPDATE data.discovery_task SET issue='busy' WHERE issue='provider';
-- The progress of each source in a run names the same reason.
UPDATE data.discovery_run r SET sources=(
  SELECT jsonb_object_agg(e.key,CASE WHEN jsonb_typeof(e.value)='object' AND e.value->>'issue'='provider'
    THEN jsonb_set(e.value,'{issue}','"busy"') ELSE e.value END)
  FROM jsonb_each(r.sources) e)
WHERE EXISTS(SELECT FROM jsonb_each(r.sources) e
  WHERE jsonb_typeof(e.value)='object' AND e.value->>'issue'='provider');
ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound CHECK (
  kind IN ('collect','metrics','related','competitor','fanout')
  AND state IN ('quoted','queued','running','completed','partial','failed','unresolved','expired','cancelled')
  AND jsonb_typeof(plan)='object' AND octet_length(plan::text)<=262144
  AND jsonb_typeof(progress)='object' AND octet_length(progress::text)<=65536
  AND maximum_cents BETWEEN 0 AND 100000000 AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND 100000000)
  AND found BETWEEN 0 AND 5000 AND attempts BETWEEN 0 AND 1000 AND generation BETWEEN 0 AND 1000
  AND (kind='collect')=(maximum_cents=0 AND expires_at IS NULL)
  AND (state<>'quoted' OR (kind<>'collect' AND accepted_at IS NULL AND idempotency IS NULL AND expires_at IS NOT NULL))
  AND (kind='collect' OR state IN ('quoted','expired') OR (accepted_at IS NOT NULL AND idempotency IS NOT NULL))
  AND (lease IS NULL)=(lease_until IS NULL)
  AND (issue IS NULL OR issue IN ('unavailable','busy','limit','not_exposed'))
  AND (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$')
  AND held_cents BETWEEN 0 AND 100000000 AND (held_cents=0 OR (state='unresolved' AND held_until IS NOT NULL))
  AND (cancelled_at IS NULL)=(state<>'cancelled') AND (cancelled_at IS NULL)=(cancelled_by IS NULL)
);

-- keyword_discovery_dispatch.sql text with busy for an unanswered send.
CREATE OR REPLACE FUNCTION data.close_discovery(task uuid,outcome text,found_count integer,problem text,extra jsonb,now_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 first_open bigint; charged integer; held integer; final text;
BEGIN
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
   count(*) FILTER (WHERE state='sent'),count(*),min(sent_at) FILTER (WHERE state='sent')
 INTO confirmed,unknown,open_sends,total_sends,first_open FROM data.discovery_send WHERE task_id=task;
 IF t.kind='collect' THEN charged:=NULL; held:=0;
 ELSE
   charged:=least(t.maximum_cents,ceil(confirmed*100))::integer;
   held:=least(t.maximum_cents-charged,ceil(unknown*100))::integer;
 END IF;
 final:=CASE WHEN open_sends>0 THEN 'unresolved' ELSE outcome END;
 UPDATE data.discovery_task SET state=final,charged_cents=charged,held_cents=held,
   held_until=CASE WHEN held>0 THEN first_open+86400000 END,
   found=least(5000,greatest(0,found_count)),
   issue=CASE WHEN open_sends>0 THEN 'busy' WHEN problem='provider' THEN 'busy' ELSE problem END,
   progress=progress||coalesce(extra,'{}'::jsonb)||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
   finished_at=now_ms,lease=NULL,lease_until=NULL
 WHERE id=task;
 IF t.kind<>'collect' THEN
   IF t.plan->>'meter'='dataforseo' THEN PERFORM app.settle_provider_usage(t.id,charged+held); END IF;
   PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,held>0);
 END IF;
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN jsonb_build_object('state',final,'chargedCents',charged,'heldCents',held);
END $$;

CREATE OR REPLACE FUNCTION data.claim_discovery_task(new_lease uuid,wanted uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); off boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR new_lease IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.claim'));
 SELECT c.* INTO t FROM data.discovery_task c
 WHERE (wanted IS NULL OR c.id=wanted)
   AND (c.state='queued' OR (c.state='running' AND c.lease_until<=now_ms))
   AND data.discovery_room(c,now_ms)
 ORDER BY (SELECT max(r.started_at) FROM data.discovery_task r WHERE r.organization_id=c.organization_id) ASC NULLS FIRST,
   c.created_at,c.id
 LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT 'keywords'=ANY(i.disabled_modules||o.disabled_modules) INTO off
 FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id;
 IF off IS DISTINCT FROM false OR t.attempts>=5 OR t.started_at<now_ms-1800000 THEN
   PERFORM data.close_discovery(t.id,'failed',t.found,CASE WHEN off IS DISTINCT FROM false THEN 'unavailable' ELSE 'busy' END,
     NULL,now_ms);
   RETURN jsonb_build_object('skipped',t.id);
 END IF;
 UPDATE data.discovery_task SET state='running',lease=new_lease,lease_until=now_ms+120000,attempts=t.attempts+1,
   generation=t.generation+1,started_at=coalesce(t.started_at,now_ms)
 WHERE id=t.id;
 RETURN jsonb_build_object('id',t.id,'workspaceId',t.workspace_id,'organizationId',t.organization_id,
   'customerId',t.customer_id,'runId',t.run_id,'kind',t.kind,'plan',t.plan,'progress',t.progress,
   'attempts',t.attempts+1,'generation',t.generation+1,'maximumCents',t.maximum_cents,'found',t.found,
   'sends',(SELECT coalesce(jsonb_agg(jsonb_build_object('step',s.step,'part',s.part,'state',s.state) ORDER BY s.step,s.part),'[]'::jsonb)
     FROM data.discovery_send s WHERE s.task_id=t.id));
END $$;

-- An older worker may still name provider: it is stored as busy.
CREATE OR REPLACE FUNCTION data.finish_discovery(task uuid,held_lease uuid,outcome text,found_count integer,problem text,extra jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR outcome NOT IN ('completed','partial','failed')
   OR (problem IS NOT NULL AND problem NOT IN ('unavailable','busy','provider','limit','not_exposed')) THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' AND lease_until>now_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN data.close_discovery(task,outcome,found_count,problem,extra,now_ms);
END $$;

-- The worker binds its lease once per transaction and holds the task row until
-- the commit. A cancellation waits for the rows and receipt in flight, which it
-- then charges, and every later transaction of the worker finds the task closed.
CREATE FUNCTION data.hold_discovery_lease() RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.workspace_id FROM data.discovery_task t
 WHERE session_user='cf_worker'
   AND t.id=app.config('discovery_task')::uuid AND t.lease=app.config('discovery_lease')::uuid
   AND t.state='running' AND t.lease_until>floor(extract(epoch FROM clock_timestamp())*1000)
 FOR SHARE
$$;
REVOKE ALL ON FUNCTION data.hold_discovery_lease() FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.hold_discovery_lease() TO cf_worker;

-- 2. Who may stop a fetch: the person who started it or a manager of the
-- organization in an interactive session. Both need write access to the website.
CREATE FUNCTION app.cancel_manager(team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND EXISTS(
   SELECT FROM app.membership m JOIN auth.session u ON u."userId"=m.user_id
     AND u.id=app.config('credential')::jsonb->>'sessionId' AND u."expiresAt">clock_timestamp()
   WHERE m.user_id=app.config('actor') AND m.organization_id=team AND m.active
     AND (m.role IN ('owner','admin') OR m.level='manage'))
$$;
REVOKE ALL ON FUNCTION app.cancel_manager(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_manager(uuid) TO cf_app;

-- The answer of every cancellation. cancelled tells whether this order was
-- stopped by a person. Settled amounts: charged, released and still held.
CREATE FUNCTION app.cancellation(kind text,id uuid,state text,cancelled boolean,charged integer,released integer,held integer)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind',kind,'id',id,'state',state,'cancelled',cancelled,
   'chargedCents',charged,'releasedCents',released,'heldCents',held)
$$;
REVOKE ALL ON FUNCTION app.cancellation(text,uuid,text,boolean,integer,integer,integer) FROM PUBLIC;

-- A market purchase delivers one document at once. Until it is stored nothing
-- was delivered, so a cancellation charges nothing and releases the maximum.
CREATE FUNCTION jobs.cancel_market(w uuid,oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; team uuid:=app.config('org')::uuid; who text:=app.config('actor'); at_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF j.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- The lock order of jobs.lock_market_order: the worker and the cancellation never cross.
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(j.workspace_id,team,j.customer_id,j.actor);
 SELECT * INTO STRICT j FROM jobs.market_order WHERE id=oid FOR UPDATE;
 IF j.state='quoted' THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF j.settled_at IS NULL THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   j.state:='cancelled';
   PERFORM billing.market_settle(j,0,at_ms);
   UPDATE jobs.market_order SET state='cancelled',charged=0,settled_at=at_ms,lease_until=NULL,next_check_at=NULL,
     cancelled_at=at_ms,cancelled_by=who WHERE id=oid AND settled_at IS NULL
   RETURNING * INTO STRICT j;
   UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=team;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.cancellation('market',j.id,j.state,j.cancelled_at IS NOT NULL,j.charged,
   CASE WHEN j.state='unresolved' THEN 0 ELSE j.price-j.charged END,0);
END $$;

-- A keyword order publishes its readings only when it settles. A cancellation
-- publishes nothing, so it charges nothing. A Connect test order keeps the
-- amount the remote side already confirmed.
CREATE FUNCTION jobs.cancel_keyword_order(w uuid,oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 at_ms bigint; amount integer:=0;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF j.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- The lock order of jobs.lock_keyword_order.
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,j.actor);
 SELECT * INTO STRICT j FROM jobs.keyword_order WHERE id=oid FOR UPDATE;
 IF j.accepted_at IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF j.settled_at IS NULL THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   IF j.plan#>>'{rates,connectTest}'='true' THEN
     SELECT coalesce(charged,0) INTO amount FROM billing.connect_receipt WHERE order_id=j.id;
     amount:=least(coalesce(amount,0),j.price);
   END IF;
   PERFORM billing.settle_keyword(j,amount,at_ms,amount>0);
   UPDATE jobs.keyword_order SET state='cancelled',charged=amount,result=NULL,settled_at=at_ms,lease_until=NULL,
     next_check_at=NULL,cancelled_at=at_ms,cancelled_by=who WHERE id=oid AND settled_at IS NULL
   RETURNING * INTO STRICT j;
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.cancellation('keywords',j.id,j.state,j.cancelled_at IS NOT NULL,j.charged,
   CASE WHEN j.state='unresolved' THEN 0 ELSE j.price-j.charged END,0);
END $$;

-- A discovery task stores the rows of each answered request together with its
-- receipt. Those are charged, rounded up once. A request still without receipt
-- delivered nothing: the customer pays nothing for it and nothing stays on
-- hold. The operator meter keeps its maximum, since the provider may bill it.
CREATE FUNCTION data.cancel_discovery(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 now_ms bigint; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 charged integer; exposure integer:=0;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF t.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- Waits for a worker transaction that holds the lease (data.hold_discovery_lease).
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.state IN ('quoted','expired') THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF t.state IN ('queued','running') THEN
   now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
     count(*) FILTER (WHERE state='sent'),count(*)
   INTO confirmed,unknown,open_sends,total_sends FROM data.discovery_send WHERE task_id=task;
   IF t.kind='collect' THEN charged:=NULL;
   ELSE
     charged:=least(t.maximum_cents,ceil(confirmed*100))::integer;
     exposure:=least(t.maximum_cents-charged,ceil(unknown*100))::integer;
   END IF;
   UPDATE data.discovery_task SET state='cancelled',charged_cents=charged,held_cents=0,held_until=NULL,issue=NULL,
     progress=progress||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
     finished_at=now_ms,lease=NULL,lease_until=NULL,cancelled_at=now_ms,cancelled_by=who
   WHERE id=task RETURNING * INTO STRICT t;
   IF t.kind<>'collect' THEN
     IF t.plan->>'meter'='dataforseo' THEN PERFORM app.settle_provider_usage(t.id,charged+exposure); END IF;
     PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,false);
   END IF;
   UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=w AND id=t.run_id;
 END IF;
 RETURN app.cancellation('discovery',t.id,t.state,t.cancelled_at IS NOT NULL,t.charged_cents,
   CASE WHEN t.kind='collect' THEN 0 ELSE t.maximum_cents-coalesce(t.charged_cents,0)-t.held_cents END,t.held_cents);
END $$;

REVOKE ALL ON FUNCTION jobs.cancel_market(uuid,uuid),jobs.cancel_keyword_order(uuid,uuid),
 data.cancel_discovery(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.cancel_market(uuid,uuid),jobs.cancel_keyword_order(uuid,uuid),
 data.cancel_discovery(uuid,uuid) TO cf_app;

-- 3. A manager may stop a site audit crawl too (cancel_audit.sql text with the
-- manager path). The initiator keeps the check of the original session stamp.
CREATE OR REPLACE FUNCTION jobs.cancel_audit(w uuid,op uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; at_ms bigint; team uuid:=app.config('org')::uuid; manager boolean;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 manager:=app.cancel_manager(team) IS TRUE;
 SELECT * INTO j FROM jobs.operation
   WHERE id=op AND workspace_id=w AND organization_id=team
     AND (manager OR (actor=app.config('actor') AND access_revision=app.config('stamp')))
   FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_parents(w,j.organization_id,j.customer_id,j.actor);
 IF app.permits(w,true) IS NOT TRUE OR NOT (app.cancel_manager(j.organization_id) IS TRUE OR EXISTS(
   SELECT FROM app.sites(w) s JOIN auth.session u ON u."userId"=s.actor
     AND u.id=app.config('credential')::jsonb->>'sessionId' AND u."expiresAt">clock_timestamp()
   WHERE s.customer=j.customer_id AND s.org=j.organization_id
     AND s.actor=j.actor AND s.stamp=j.access_revision AND s.writable))
 THEN RAISE insufficient_privilege; END IF;
 IF j.cancel_requested_at IS NOT NULL THEN RETURN true; END IF;
 IF j.status NOT IN ('queued','running','acceptance_unknown') THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.status='queued' THEN
   -- The row lock excludes claim. Late pg-boss deliveries find a closed job.
   IF EXISTS(SELECT FROM jobs.intent WHERE operation_id=op) THEN RAISE insufficient_privilege; END IF;
   PERFORM billing.settle(j,0,NULL,at_ms);
   UPDATE jobs.operation SET status='cancelled',cancel_requested_at=at_ms WHERE id=op;
 ELSE
   -- The current lease holder or its fenced successor still owns settlement.
   UPDATE jobs.operation SET cancel_requested_at=at_ms WHERE id=op;
 END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- 4. Automation runs end when their keyword orders were cancelled.
CREATE OR REPLACE FUNCTION jobs.complete_automation_runs(at_ms bigint) RETURNS jsonb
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
      -- paid_cancel.sql: a cancelled order is settled too and ends the run as failed.
      SELECT count(*) FILTER (WHERE x.state NOT IN ('completed','partial','blocked','failed','unresolved','cancelled')) AS open,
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

-- 5. The domain overview: domain_states.sql text with the order ID (own website
-- only), its charge and the maximum it reserved.
DROP FUNCTION data.domain_orders(uuid,text);
CREATE FUNCTION data.domain_orders(w uuid,target text)
RETURNS TABLE(module text,market_key text,rival text,state text,failure text,created_at bigint,accepted_at bigint,
 expires_at bigint,sent_at bigint,settled_at bigint,own boolean,id uuid,charged integer,price integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 x AS (
   SELECT coalesce(o.plan#>>'{report,type}',CASE o.kind WHEN 'marketLinks' THEN 'links' ELSE 'ranked' END) AS module,
     CASE WHEN o.kind='marketLinks' THEN 'global'
       ELSE data.domain_market('domainSnapshot',jsonb_build_object('market',o.plan#>'{selection,market}')) END AS market_key,
     o.plan#>>'{report,rival}' AS rival,o.plan#>'{report,domains}' AS pool,o.state,o.failure,o.created_at,
     o.accepted_at,o.expires_at,o.sent_at,o.settled_at,o.workspace_id,o.id,o.charged,o.price
   FROM v JOIN jobs.market_order o ON o.organization_id=v.organization_id AND o.customer_id=v.customer_id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=v.organization_id AND s.customer_id=v.customer_id
   WHERE o.accepted_at IS NOT NULL AND lower(o.plan#>>'{selection,domain}')=lower(target)
     AND o.created_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
 )
 SELECT DISTINCT ON (x.module,x.market_key,x.rival) x.module,x.market_key,x.rival,x.state,x.failure,x.created_at,
   x.accepted_at,x.expires_at,x.sent_at,x.settled_at,x.workspace_id=w,
   CASE WHEN x.workspace_id=w THEN x.id END,CASE WHEN x.workspace_id=w THEN x.charged END,
   CASE WHEN x.workspace_id=w THEN x.price END
 FROM x CROSS JOIN v
 WHERE x.pool IS NULL AND CASE WHEN data.domain_feature(x.module)='backlinks' THEN v.links ELSE v.words END
 ORDER BY x.module,x.market_key,x.rival,x.created_at DESC
$$;
REVOKE ALL ON FUNCTION data.domain_orders(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.domain_orders(uuid,text) TO cf_app;

-- 6. The person who can set up a missing data provider: the operator of the
-- installation. Its name only when it is an active member of the organization.
CREATE FUNCTION app.provider_contact(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'operator',coalesce(i.operator_id=app.config('actor'),false)
     AND app.config('credential')::jsonb->>'kind'='session',
   'name',(SELECT u.name FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
     WHERE m.user_id=i.operator_id AND m.organization_id=s.organization_id AND m.active))
 FROM app.workspace s CROSS JOIN app.installation i
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND session_user='cf_app' AND app.permits(w,false)
$$;
REVOKE ALL ON FUNCTION app.provider_contact(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provider_contact(uuid) TO cf_app;
