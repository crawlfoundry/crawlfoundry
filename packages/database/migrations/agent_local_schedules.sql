-- The grid owns its dates, including the original day of a short month.
CREATE FUNCTION jobs.area_program_window(w uuid,sid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.area_schedule; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 first_ms bigint; anchor_ms bigint; last_ms bigint; dates bigint[]; peak integer;
BEGIN
 IF session_user<>'cf_app' OR jobs.area_buyer(w) IS NOT TRUE OR
   (app.channel()<>'app' AND (app.config('credential')::jsonb->>'area'='local'
     AND app.grant_allows(w,'local','buy')) IS NOT TRUE) THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO c FROM jobs.area_schedule x JOIN app.workspace a ON a.id=w
 WHERE w=app.module_site('keywords',false) AND x.id=sid AND x.workspace_id=w AND x.source IS NULL
   AND x.config->>'grid'<>'point' AND x.organization_id=a.organization_id AND x.customer_id=a.customer_id
   AND a.organization_id=app.config('org')::uuid AND x.epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 first_ms:=CASE WHEN c.state IN ('paused','blocked') THEN jobs.campaign_after(c.first_at,c.cadence,at_ms)
                ELSE coalesce(c.resume_at,c.first_at) END;
 anchor_ms:=coalesce(c.first_at,at_ms);
 last_ms:=coalesce(first_ms,at_ms);
 dates:=ARRAY[last_ms];
 FOR i IN 2..(c.maximum_runs-c.admitted) LOOP
   last_ms:=jobs.campaign_after(anchor_ms,c.cadence,last_ms);
   dates:=array_append(dates,last_ms);
 END LOOP;
 SELECT max(n) INTO peak FROM (SELECT count(*) OVER (ORDER BY d RANGE BETWEEN 2591999999 PRECEDING AND CURRENT ROW) n
   FROM unnest(dates) d) x;
 RETURN jsonb_build_object('item',jobs.area_schedule_summary(c,at_ms),'firstAt',first_ms,
   'endsAt',(last_ms/86400000+1)*86400000,'perPeriod',peak);
END $$;
REVOKE ALL ON FUNCTION jobs.area_program_window(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.area_program_window(uuid,uuid) TO cf_app;

-- A new approval pays only for dates that have not been admitted yet.
CREATE OR REPLACE FUNCTION jobs.guard_agent_grid() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.agent_purchase(); wanted jsonb:=o.terms->'order';
BEGIN
 IF o.id IS NOT NULL THEN
   IF (NEW.workspace_id=o.workspace_id AND NEW.organization_id=o.organization_id
       AND NEW.customer_id=o.customer_id AND NEW.epoch=o.epoch) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   IF o.kind='local.schedule' THEN
     IF (NEW.source IS NULL AND NEW.config->>'grid'<>'point' AND NEW.maximum_runs>1
         AND NEW.id=(wanted->>'scheduleId')::uuid AND OLD.version=(wanted->>'version')::integer
         AND NEW.maximum_runs-NEW.admitted=(wanted->>'runs')::integer
         AND (OLD.state IN ('paused','blocked'))=(wanted->>'resume')::boolean
         AND NEW.next_at=coalesce((wanted->>'firstAt')::bigint,NEW.confirmed_at)
         AND NEW.next_at<(o.plan->>'endsAt')::bigint
         AND (wanted->>'endsAt')::bigint=(o.plan->>'endsAt')::bigint
         AND (wanted->>'perPeriod')::integer*(o.plan->>'perRunCents')::bigint=(o.plan->>'perMonthCents')::bigint
         AND NEW.quoted_per_run_cents::bigint*(NEW.maximum_runs-NEW.admitted)<=o.maximum_cents
         AND (o.plan->>'totalCents')::bigint=o.maximum_cents) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   ELSIF (o.kind IN ('local.grid','local.search') AND OLD.state='draft' AND NEW.maximum_runs=1 AND NEW.quoted_total_cents<=o.maximum_cents)
     IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.assign_agent_schedule(o,NEW.id);
 ELSIF app.channel()='app' THEN DELETE FROM jobs.agent_order WHERE source='schedule' AND order_id=NEW.id;
 ELSE RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

-- True for every other order. A program's series must match the quote it was approved with.
CREATE FUNCTION jobs.approved_area_price(w uuid,team uuid,client uuid,ep uuid,pricing jsonb,per_run integer,runs integer)
RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT (jobs.agent_purchase()).kind IS DISTINCT FROM 'local.schedule' OR EXISTS(
   SELECT FROM jobs.agent_purchase() o WHERE o.terms#>>'{order,stamp}'=pricing->>'offerStamp'
     AND (pricing->>'channel'<>'selfhost' OR (o.payer='connect')=(app.supply_source('data')='connect'))
     AND per_run=(o.plan->>'perRunCents')::integer AND per_run::bigint*runs=o.maximum_cents
     AND o.workspace_id=w AND o.organization_id=team AND o.customer_id=client AND o.epoch=ep
     AND jobs.area_buyer(w) AND (jobs.connection_buys(o)).id IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION jobs.approved_area_price(uuid,uuid,uuid,uuid,jsonb,integer,integer) FROM PUBLIC,cf_app,cf_worker;

DO $changes$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)', $a$action_name IS DISTINCT FROM 'activate'$a$,
    $b$coalesce(action_name,'') NOT IN ('activate','resume')$b$),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)', $a$OR action_name='activate' THEN PERFORM jobs.lock_area_buyer(w);$a$,
    $b$OR action_name IN ('activate','resume') THEN PERFORM jobs.lock_area_buyer(w);$b$),
  -- Bind the exact quote, including the supplier account and the euro exposure of direct purchases.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)', $a$effective_tot:=effective_per::bigint*c.maximum_runs;$a$,
    $b$effective_tot:=effective_per::bigint*c.maximum_runs;
   IF NOT jobs.approved_area_price(w,team,client,ep,pricing,effective_per,c.maximum_runs-c.admitted)
   THEN RETURN '"conflict"'::jsonb; END IF;$b$),
  -- The counters already include admitted runs. Only future dates need a reservation.
  ('jobs.agent_plans_rest(uuid,uuid)', $a$least(o.maximum_cents,s.cap_total_cents)-u.charged-u.held$a$,
    $b$least(least(o.maximum_cents,s.cap_total_cents)-u.charged-u.held,
      (SELECT (c.maximum_runs-c.admitted)*(o.plan->>'perRunCents')::bigint
       FROM jobs.area_schedule c WHERE o.kind='local.schedule' AND c.id=l.order_id
         AND c.workspace_id=o.workspace_id AND c.organization_id=o.organization_id))$b$),
  -- An approval carries the full price. Keep it with people who may buy.
  ('jobs.agent_approvals(uuid,integer)', $a$x.workspace_id=w AND x.number IS NOT NULL$a$,
    $b$x.workspace_id=w AND x.number IS NOT NULL
      AND (x.kind<>'local.schedule' OR app.preferences(w)->>'canBuy'='true')$b$),
  -- The local mandate covers the data. The schedules group authorizes repeated spending.
  ('jobs.budget_refusal(jobs.agent_offer,app.grant_mandate,bigint)', $a$WHEN o.fresh THEN$a$,
    $b$WHEN o.kind='local.schedule' AND NOT 'automation'=ANY(m.groups) THEN 'not_included'
  WHEN o.fresh THEN$b$),
  ('jobs.agent_order_stop(text,uuid)', $a$IF m.paused_at IS NOT NULL OR m.payer<>o.payer$a$,
    $b$IF o.kind='local.schedule' AND (NOT 'automation'=ANY(m.groups) OR (o.plan->>'endsAt')::bigint>m.ends_at
       OR (o.plan->>'perMonthCents')::bigint>m.per_period_cents) THEN RETURN 'budget'; END IF;
   IF m.paused_at IS NOT NULL OR m.payer<>o.payer$b$),
  -- Do not admit if the locked second check sees a withdrawal.
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)', $a$   PERFORM jobs.follow_agent_schedule(c.id);
   r:=jobs.area_admit(c,at_ms);
   IF r.id IS NULL THEN denial:='budget'; END IF;$a$,
    $b$   denial:=jobs.follow_agent_schedule(c.id);
   -- Late starts can put two monthly purchases less than 30 days apart.
   IF denial IS NULL AND EXISTS(
     SELECT FROM jobs.agent_purchase() o WHERE o.kind='local.schedule'
       AND (o.plan->>'perRunCents')::bigint + (
         SELECT coalesce(sum(coalesce(a.cost_cents,a.maximum_cents)),0)
         FROM jobs.area_run a JOIN jobs.agent_order l ON l.source='area' AND l.order_id=a.id
         WHERE l.offer_id=o.id AND a.schedule_id=c.id AND a.workspace_id=c.workspace_id
           AND a.organization_id=c.organization_id AND a.accepted_at>at_ms-2592000000
       ) > (o.plan->>'perMonthCents')::bigint
   ) THEN denial:='agent_budget'; END IF;
   IF denial IS NULL THEN
     r:=jobs.area_admit(c,at_ms);
     IF r.id IS NULL THEN denial:='budget'; END IF;
   ELSE denial:=CASE denial WHEN 'agent_budget' THEN 'budget' ELSE 'permission' END; END IF;$b$),
  ('jobs.area_denial(jobs.area_schedule,jsonb,bigint)', $a$IF jobs.agent_order_stop('schedule',c.id) IS NOT NULL THEN$a$,
    $b$IF EXISTS(SELECT FROM jobs.agent_order l JOIN jobs.agent_offer o ON o.id=l.offer_id
     WHERE l.source='schedule' AND l.order_id=c.id AND o.kind='local.schedule'
       AND (o.workspace_id<>c.workspace_id OR o.organization_id<>c.organization_id OR o.customer_id<>c.customer_id
         OR (c.channel='selfhost' AND (o.payer='connect') IS DISTINCT FROM (app.supply_source('data')='connect'))
         OR o.epoch<>c.epoch OR ((o.plan->>'endsAt')::bigint>at_ms) IS NOT TRUE)) THEN RETURN 'permission'; END IF;
 IF jobs.agent_order_stop('schedule',c.id) IS NOT NULL THEN$b$)
 ) changes(target,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(r.target::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.target; END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $changes$;
