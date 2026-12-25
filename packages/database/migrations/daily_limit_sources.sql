-- The first daily limit of an organization starts in the middle of a day. It counts what was bought before it
-- since 0:00 UTC, but knew only audits, keyword data, domain data and local search volume. Research, local checks,
-- AI visibility, agents, domain checks and texts about the company were left out, so a limit could be set below
-- what was already used and allowed as much again. Now every purchase of the day counts. A later limit relies on
-- the counter and was complete. Existing limits, counters and running purchases stay as they are.

-- Every purchase of one organization on one UTC day, once. An open one counts with its highest price, a closed one
-- with its charge, or in full while nobody knows it. ref is the order of the reservation, part its second key.
CREATE FUNCTION billing.day_purchases(team uuid,day_start bigint)
RETURNS TABLE(source text,ref uuid,part uuid,amount bigint,charge bigint,open boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH day AS (SELECT day_start AS lo,day_start+86400000 AS hi)
 SELECT 'audit',j.id,j.workspace_id,r.amount,coalesce(c.amount,0),c.operation_id IS NULL AND l.operation_id IS NULL
 FROM day JOIN billing.journal r ON r.entry='reserve' AND r.created_at>=lo AND r.created_at<hi
 JOIN jobs.operation j ON j.id=r.operation_id AND j.organization_id=team
 LEFT JOIN billing.journal c ON c.operation_id=j.id AND c.entry='capture'
 LEFT JOIN billing.journal l ON l.operation_id=j.id AND l.entry='release'
 UNION ALL
 SELECT 'keywords',j.id,NULL,CASE WHEN j.plan#>>'{quote,channel}'='selfhost' THEN j.exposure ELSE j.price END,
   coalesce(CASE WHEN j.plan#>>'{quote,channel}'='selfhost' AND j.sent_at IS NOT NULL
     THEN coalesce((j.receipt->>'costCents')::integer,j.exposure) ELSE j.charged END,0),j.settled_at IS NULL
 FROM day JOIN jobs.keyword_order j ON j.organization_id=team AND j.accepted_at>=lo AND j.accepted_at<hi
 UNION ALL
 SELECT 'market',j.id,NULL,j.price,coalesce(billing.market_cost(j),0),j.settled_at IS NULL
 FROM day JOIN jobs.market_order j ON j.organization_id=team AND j.accepted_at>=lo AND j.accepted_at<hi
 UNION ALL
 SELECT 'localVolume',j.id,NULL,j.price,coalesce(billing.local_volume_cost(j),0),j.settled_at IS NULL
 FROM day JOIN jobs.local_volume_order j ON j.organization_id=team AND j.accepted_at>=lo AND j.accepted_at<hi
 UNION ALL
 -- A finished research can wait for a late receipt. Until then its reservation stays.
 SELECT 'discovery',t.id,NULL,t.maximum_cents,coalesce(t.charged_cents,t.maximum_cents),
   EXISTS(SELECT FROM billing.discovery_hold h WHERE h.task_id=t.id AND NOT h.settled)
 FROM day JOIN billing.discovery_live t ON t.organization_id=team AND t.accepted_at>=lo AND t.accepted_at<hi
 UNION ALL
 SELECT 'discovery',t.id,NULL,t.maximum_cents,coalesce(t.charged_cents,t.maximum_cents),false
 FROM day JOIN billing.discovery_archive t ON t.organization_id=team AND t.accepted_at>=lo AND t.accepted_at<hi
 UNION ALL
 SELECT 'area',r.id,NULL,r.maximum_cents,coalesce(r.cost_cents,r.maximum_cents),r.state='running'
 FROM day JOIN jobs.area_run r ON r.organization_id=team AND r.accepted_at>=lo AND r.accepted_at<hi
 UNION ALL
 -- The answers of a run over several questions have no price of their own. The run holds it. A website can move
 -- to another organization, so the reservation names the one that paid.
 SELECT 'visibility',r.id,NULL,r.maximum_cents,coalesce(r.charged_cents,r.maximum_cents),
   EXISTS(SELECT FROM billing.visibility_hold h WHERE h.run_id=r.id AND NOT h.settled)
 FROM day JOIN data.visibility_run r ON r.maximum_cents>0 AND r.started_at>=lo AND r.started_at<hi
 WHERE EXISTS(SELECT FROM billing.visibility_hold h JOIN billing.budget b ON b.id=h.budget
   WHERE h.run_id=r.id AND b.kind='organization' AND b.subject=team::text)
 UNION ALL
 SELECT 'exploration',e.id,NULL,e.maximum_cents,coalesce(e.charged_cents,e.maximum_cents),
   EXISTS(SELECT FROM billing.visibility_exploration_hold h WHERE h.exploration_id=e.id AND NOT h.settled)
 FROM day JOIN data.visibility_exploration e ON e.organization_id=team AND e.maximum_cents>0
   AND e.created_at>=lo AND e.created_at<hi
 UNION ALL
 SELECT 'visibilityBatch',b.id,b.id,b.maximum_cents,
   coalesce(b.cost_cents,b.maximum_cents)-coalesce(late.captured,0),b.state='running'
 FROM day JOIN jobs.visibility_batch b ON b.organization_id=team AND b.measured_at>=lo AND b.measured_at<hi
 LEFT JOIN LATERAL (SELECT max(h.captured) AS captured FROM billing.visibility_batch_hold h
   WHERE h.batch_id=b.id AND h.ref=b.rest_id AND h.settled) late ON true
 UNION ALL
 -- What a run waits for after its end is a second reservation, on the day it ended.
 SELECT 'visibilityBatch',b.id,b.rest_id,late.amount,coalesce(late.captured,late.amount),NOT late.settled
 FROM day JOIN jobs.visibility_batch b ON b.organization_id=team AND b.finished_at>=lo AND b.finished_at<hi
 CROSS JOIN LATERAL (SELECT max(h.amount) AS amount,max(h.captured) AS captured,bool_and(h.settled) AS settled
   FROM billing.visibility_batch_hold h WHERE h.batch_id=b.id AND h.ref=b.rest_id HAVING count(*)>0) late
 UNION ALL
 SELECT 'agent',r.id,NULL,r.maximum_cents,coalesce(r.charged_cents,r.maximum_cents),r.settled_at IS NULL
 FROM day JOIN jobs.agent_run r ON r.organization_id=team AND r.maximum_cents>0 AND r.created_at>=lo AND r.created_at<hi
 UNION ALL
 SELECT 'check',o.id,NULL,billing.check_limit(o),coalesce(billing.check_cost(o),billing.check_limit(o)),o.state='accepted'
 FROM day JOIN jobs.check_order o ON o.organization_id=team AND o.accepted_at>=lo AND o.accepted_at<hi
 UNION ALL
 SELECT 'brief',b.id,NULL,b.maximum_cents,coalesce(b.charged_cents,b.maximum_cents),b.settled_at IS NULL
 FROM day JOIN jobs.company_brief b ON b.organization_id=team AND b.created_at>=lo AND b.created_at<hi
$$;
REVOKE ALL ON FUNCTION billing.day_purchases(uuid,bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.daily_limit_direct(team uuid,expected text,version integer,ceiling_cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 m app.membership; prior billing.budget; ending uuid[]; bucket text; day_start bigint; committed bigint; spent bigint;
 result jsonb:=jsonb_build_object('organizationId',team);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team)->>'role' IS DISTINCT FROM 'owner' OR ceiling_cents IS NULL OR ceiling_cents<0
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role<>'owner' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM billing.budget WHERE kind='organization' AND subject=team::text
    AND unit='cents' AND period='daily' FOR UPDATE;
 IF prior.maximum=ceiling_cents THEN RETURN result; END IF;
 bucket:=floor(extract(epoch FROM clock_timestamp())/86400)::bigint::text;
 day_start:=bucket::bigint*86400000;
 IF prior.id IS NULL THEN
   -- Initial setup must include the whole current window. Attach existing
   -- open holds so that a later release or partial capture still reconciles.
   -- New purchases wait for the wallet. These five can end without it, and their settlement holds the order
   -- first. Waiting for it here would block both, so a moment in which one ends is a conflict to try again.
   SELECT array_agg(ref) INTO ending FROM billing.day_purchases(team,day_start) WHERE open;
   BEGIN
     PERFORM FROM data.discovery_task WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM data.visibility_run WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM data.visibility_exploration WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.agent_run WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
   EXCEPTION WHEN lock_not_available THEN RETURN jsonb_build_object('error','conflict'); END;
   SELECT coalesce(sum(amount) FILTER(WHERE open),0),coalesce(sum(charge) FILTER(WHERE NOT open),0)
     INTO committed,spent FROM billing.day_purchases(team,day_start);
   IF committed+spent>ceiling_cents THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'organization',team::text,'cents','daily',ceiling_cents) RETURNING id INTO prior.id;
   INSERT INTO billing.counter(budget,"window",reserved,consumed) VALUES(prior.id,bucket,committed,spent);
   WITH held AS MATERIALIZED (
     SELECT * FROM billing.day_purchases(team,day_start) WHERE open
   ),audits AS (
     INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     SELECT part,ref,prior.id,bucket,amount FROM held WHERE source='audit'
   ),keywords AS (
     INSERT INTO billing.keyword_hold(order_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='keywords'
   ),markets AS (
     INSERT INTO billing.market_hold(order_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='market'
   ),volumes AS (
     INSERT INTO billing.local_volume_hold(order_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='localVolume'
   ),research AS (
     INSERT INTO billing.discovery_hold(task_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='discovery'
   ),answers AS (
     INSERT INTO billing.visibility_hold(run_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='visibility'
   ),explorations AS (
     INSERT INTO billing.visibility_exploration_hold(exploration_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='exploration'
   ),batches AS (
     INSERT INTO billing.visibility_batch_hold(batch_id,ref,budget,"window",amount)
     SELECT ref,part,prior.id,bucket,amount FROM held WHERE source='visibilityBatch'
   ),agents AS (
     INSERT INTO billing.agent_hold(run_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='agent'
   ),checks AS (
     INSERT INTO billing.check_hold(order_id,budget,"window",amount)
     SELECT ref,prior.id,bucket,amount FROM held WHERE source='check'
   -- Local checks and texts keep their reservations in the order itself.
   ),areas AS (
     UPDATE jobs.area_run r SET holds=r.holds||jsonb_build_object('id',prior.id,'bucket',bucket)
     FROM held WHERE held.source='area' AND r.id=held.ref
   )
   UPDATE jobs.company_brief b SET holds=b.holds||jsonb_build_object('budget',prior.id,'window',bucket)
     FROM held WHERE held.source='brief' AND b.id=held.ref;
 ELSE
   IF EXISTS(SELECT FROM billing.counter WHERE budget=prior.id AND "window"=bucket
       AND reserved::bigint+consumed>ceiling_cents) THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
   UPDATE billing.budget SET maximum=ceiling_cents WHERE id=prior.id;
 END IF;
 PERFORM app.org_event(team,'dailyLimit',m.user_id,team::text,NULL,prior.maximum::text,ceiling_cents::text);
 RETURN result;
END $$;
