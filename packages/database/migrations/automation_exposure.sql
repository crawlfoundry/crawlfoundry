-- Scheduled tracking measures the buyer's commitment, independently of wallet accounting.
-- An unresolved direct order keeps its full exposure until invoice reconciliation.
CREATE FUNCTION jobs.automation_month_spent(s jobs.automation_schedule, from_ms bigint, until_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(r.cost_cents),0) FROM jobs.automation_run r
 WHERE r.schedule_id=s.id AND r.workspace_id=s.workspace_id AND r.organization_id=s.organization_id
   AND r.slot_at>=from_ms AND r.slot_at<until_ms
   AND (r.status IN ('started','completed') OR (s.tool_kind='tracking' AND r.status='failed'))
$$;
REVOKE ALL ON FUNCTION jobs.automation_month_spent(jobs.automation_schedule,bigint,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Older runs stored the wallet price (zero). Restore the reserved or settled commitment
-- from the original accepted orders. Never change a wallet entry, price, limit or consent.
WITH costs AS (
 SELECT r.id,CASE WHEN r.status='started' THEN sum(k.exposure)
   ELSE sum(billing.keyword_commitment(k)) END AS amount
 FROM jobs.automation_run r JOIN jobs.keyword_order k
   ON (k.automation_schedule_id,k.scheduled_at,k.workspace_id,k.organization_id)=
      (r.schedule_id,r.slot_at,r.workspace_id,r.organization_id)
 WHERE r.status IN ('started','completed','failed') AND k.accepted_at IS NOT NULL
   AND k.plan#>>'{quote,channel}'='selfhost'
 GROUP BY r.id,r.status
)
UPDATE jobs.automation_run r SET cost_cents=c.amount,
 summary=CASE WHEN r.summary ? 'priceCents' THEN jsonb_set(r.summary,'{priceCents}',to_jsonb(c.amount)) ELSE r.summary END
FROM costs c WHERE r.id=c.id AND r.cost_cents IS DISTINCT FROM c.amount;

-- A review may release part of the original commitment after the run finished.
-- The order remains settled on its original day. Its schedule keeps the original slot.
CREATE FUNCTION jobs.review_tracking_cost() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; delta bigint:=billing.keyword_commitment(NEW)-billing.keyword_commitment(OLD);
BEGIN
 IF delta=0 THEN RETURN NEW; END IF;
 SELECT * INTO r FROM jobs.automation_run
 WHERE (schedule_id,slot_at,workspace_id,organization_id)=
   (NEW.automation_schedule_id,NEW.scheduled_at,NEW.workspace_id,NEW.organization_id) FOR UPDATE;
 IF r.status='failed' THEN
   UPDATE jobs.automation_run SET cost_cents=r.cost_cents+delta,
     summary=jsonb_set(r.summary,'{priceCents}',to_jsonb(r.cost_cents+delta))
   WHERE id=r.id;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.review_tracking_cost() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER review_tracking_cost AFTER UPDATE OF state,receipt ON jobs.keyword_order
 FOR EACH ROW WHEN (OLD.automation_schedule_id IS NOT NULL AND OLD.state='unresolved'
   AND OLD.plan#>>'{quote,channel}'='selfhost') EXECUTE FUNCTION jobs.review_tracking_cost();

CREATE OR REPLACE FUNCTION jobs.admit_automation_tracking(s jobs.automation_schedule, rid uuid, slot_ms bigint,
 at_ms bigint, m_start bigint, m_end bigint, tracking_plans jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE month_spent bigint; eff_cents bigint; plan jsonb; k_quote jsonb; kj jobs.keyword_order;
 oid uuid; first_order uuid; k_decision text; deliveries jsonb:='[]';
BEGIN
 -- One run measures every chosen keyword. Orders hold at most 100 keywords, so the run
 -- is split into several orders that are capped, reserved and settled together.
 IF jsonb_typeof(tracking_plans) IS DISTINCT FROM 'array' OR jsonb_array_length(tracking_plans)=0
    OR EXISTS(SELECT FROM jsonb_array_elements(tracking_plans) p(v)
      WHERE p.v#>>'{quote,kind}' IS DISTINCT FROM 'tracking'
        OR p.v#>>'{quote,workspaceId}' IS DISTINCT FROM s.workspace_id::text
        OR p.v#>>'{quote,organizationId}' IS DISTINCT FROM s.organization_id::text
        OR p.v#>>'{quote,channel}' IS DISTINCT FROM p.v#>>'{rates,channel}'
        OR coalesce(p.v#>>'{quote,channel}','') NOT IN ('selfhost','cloud','connect')
        OR (p.v#>>'{quote,channel}'='selfhost' AND (
          (p.v#>>'{quote,maximumCents}')::integer=0 AND (p.v->>'exposureCents')::integer>0
          AND (p.v->>'exposureCents')::integer=ceil(100*(p.v#>>'{quote,externalUsd}')::numeric*
            (p.v#>>'{rates,eurPerUsd}')::numeric)) IS NOT TRUE)
        OR coalesce(jsonb_array_length(p.v#>'{quote,items}'),0)=0)
    OR (SELECT count(DISTINCT p.v#>>'{quote,id}') FROM jsonb_array_elements(tracking_plans) p(v))
      <>jsonb_array_length(tracking_plans) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','no_quote');
 END IF;
 SELECT sum(CASE WHEN p.v#>>'{quote,channel}'='selfhost' THEN (p.v->>'exposureCents')::integer
   ELSE (p.v#>>'{quote,maximumCents}')::integer END)
 INTO eff_cents FROM jsonb_array_elements(tracking_plans) p(v);
 month_spent:=jobs.automation_month_spent(s,m_start,m_end);
 -- Refresh stale estimates on the first new quote, including a refused run.
 IF eff_cents<=2147483647 AND s.estimated_run_cents<>eff_cents THEN
   UPDATE jobs.automation_schedule SET estimated_run_cents=eff_cents WHERE id=s.id;
 END IF;
 IF s.cap_per_run_cents IS NULL OR eff_cents>s.cap_per_run_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded');
 END IF;
 IF s.cap_per_month_cents IS NULL OR month_spent+eff_cents>s.cap_per_month_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','month_cap_exceeded');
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
   RETURN jobs.reject_automation_run(s,rid,at_ms,
     CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,k_decision);
 END;
 UPDATE jobs.automation_run SET status='started',keyword_order_id=first_order,cost_cents=eff_cents WHERE id=rid;
 RETURN jobs.automation_decision(s,rid,'admit_tracking')||
   jsonb_build_object('delivery',deliveries->0,'deliveries',deliveries);
END $$;

-- Keep the existing authority, paid cancellation, report and legacy schedule branches intact.
-- All markers must match the installed predecessor exactly once or the migration rolls back.
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.keyword_access_valid(jobs.keyword_order)',
    'a jobs.automation_schedule;',
    'a jobs.automation_schedule; tz text; local_month timestamp;'),
   ('jobs.keyword_access_valid(jobs.keyword_order)',
    $old$AND (state='active' OR j.sent_at IS NOT NULL)
     FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;$old$,
    $new$AND (state='active' OR j.sent_at IS NOT NULL)
     FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;
   -- Check unsent direct orders again, including jobs queued before this upgrade.
   -- Already sent work may still need polling or a receipt after the limit changed.
   IF j.sent_at IS NULL AND j.plan#>>'{quote,channel}'='selfhost' THEN
     tz:=coalesce(nullif(a.rhythm->>'timezone',''),'Europe/Berlin');
     local_month:=date_trunc('month',to_timestamp(j.scheduled_at/1000.0) AT TIME ZONE tz);
     IF NOT EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=a.id AND r.slot_at=j.scheduled_at
       AND r.workspace_id=j.workspace_id AND r.organization_id=j.organization_id AND r.status='started'
       AND r.cost_cents BETWEEN j.exposure AND a.cap_per_run_cents
       AND jobs.automation_month_spent(a,floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000)::bigint,
         floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000)::bigint)<=a.cap_per_month_cents)
     THEN RETURN false; END IF;
   END IF;$new$),

   ('jobs.complete_automation_runs(bigint)','month_spent integer;', 'month_spent bigint;'),
   ('jobs.complete_automation_runs(bigint)',
    'coalesce(sum(x.charged),0)::integer AS charged',
    $new$coalesce(sum(CASE WHEN x.plan#>>'{quote,channel}'='selfhost' THEN billing.keyword_commitment(x)
          ELSE x.charged END),0)::integer AS charged$new$),
   ('jobs.complete_automation_runs(bigint)',
    $old$WHERE x.id=r.keyword_order_id OR (x.automation_schedule_id=r.schedule_id AND x.scheduled_at=r.slot_at);$old$,
    $new$WHERE x.workspace_id=r.workspace_id AND x.organization_id=r.organization_id
        AND (x.id=r.keyword_order_id OR (x.automation_schedule_id=r.schedule_id AND x.scheduled_at=r.slot_at));$new$),
   ('jobs.complete_automation_runs(bigint)',
    $old$SELECT coalesce(sum(coalesce(x.cost_cents,0))::integer,0) INTO month_spent FROM jobs.automation_run x
      WHERE x.schedule_id=s.id AND x.slot_at>=month_start AND x.slot_at<month_end AND x.status IN ('started','completed');$old$,
    'month_spent:=jobs.automation_month_spent(s,month_start,month_end);'),
   ('jobs.complete_automation_runs(bigint)',
    'INTO avail_cents FROM billing.wallet w WHERE w.organization_id=s.organization_id;',
    $new$INTO avail_cents FROM billing.wallet w WHERE w.organization_id=s.organization_id
        AND NOT EXISTS(SELECT FROM jobs.keyword_order x WHERE x.id=r.keyword_order_id
          AND x.plan#>>'{quote,channel}'='selfhost');$new$),

   ('jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint)',
    $old$coalesce((
      SELECT sum(coalesce(r.cost_cents,0))::integer FROM jobs.automation_run r
      WHERE r.schedule_id=s.id AND r.slot_at>=month_start AND r.slot_at<month_end
        AND r.status IN ('started','completed')),0)$old$,
    'jobs.automation_month_spent(s,month_start,month_end)'),
   ('jobs.unified_schedules(uuid,bigint,bigint)',
    $old$coalesce((
          SELECT sum(coalesce(r.cost_cents, 0))::integer FROM jobs.automation_run r
          WHERE r.schedule_id = s.id AND r.slot_at >= month_start AND r.slot_at < month_end
            AND r.status IN ('started','completed')
        ), 0)$old$,
    'jobs.automation_month_spent(s,month_start,month_end)')
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected schedule guard in %',r.signature;
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
