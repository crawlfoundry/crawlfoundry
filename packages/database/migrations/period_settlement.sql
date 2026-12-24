-- Market orders already roll the month under the budget lock. Any other
-- reservation or settlement can also be the first event before the worker.
-- Keep open holds, close only prior consumption and use the budget's own zone.
DO $change$
DECLARE fn regprocedure; copies integer; source text; marker text; replacement text;
 settle text:='UPDATE billing.counter SET reserved=reserved-h.amount,';
 tick text:=$sql$IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   $sql$;
 admit text:=$sql$IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   $sql$;
BEGIN
 FOR fn,marker,replacement,copies IN VALUES
 ('billing.settle(jobs.operation,integer,integer,bigint)'::regprocedure,settle,tick||settle,1),
 ('billing.settle_keyword_usage(jobs.keyword_order,integer,bigint,boolean)'::regprocedure,settle,tick||settle,1),
 ('billing.visibility_settle_budget(uuid,boolean,uuid,integer,integer,boolean,bigint)'::regprocedure,settle,tick||settle,2),
 ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,settle,tick||settle,1),
 ('data.settle_discovery_hold(uuid,integer,boolean,boolean)'::regprocedure,settle,
   replace(tick,'at_ms','floor(extract(epoch FROM statement_timestamp())*1000)::bigint')||settle,1),
 ('jobs.area_close(jobs.area_schedule,jobs.area_run,text)'::regprocedure,
   'UPDATE billing.counter x SET reserved=reserved-r.maximum_cents,',
   $sql$PERFORM billing.roll_period(b.id,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
 FROM (SELECT id FROM billing.budget WHERE period='monthly'
       AND id IN (SELECT (h->>'id')::uuid FROM jsonb_array_elements(r.holds) h)
       ORDER BY id FOR UPDATE) b;
 UPDATE billing.counter x SET reserved=reserved-r.maximum_cents,$sql$,1),
 ('billing.budget_state(uuid,uuid,uuid,bigint)'::regprocedure,
   'time_key:=CASE b.period',admit||'time_key:=CASE b.period',1),
 ('jobs.slot_budget(app.public_https_approval,integer,bigint)'::regprocedure,
   'bucket:=CASE b.period',admit||'bucket:=CASE b.period',1),
 ('billing.reserve_audit_units(jobs.operation)'::regprocedure,
   'FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) ORDER BY id LOOP',
   $sql$FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) k ON k.id=x.id
   ORDER BY x.id FOR UPDATE OF x LOOP
   $sql$||replace(rtrim(admit,E' \n'),'at_ms','j.created_at'),1),
 ('billing.visibility_reserve_budget(uuid,uuid,uuid,text,uuid,boolean,integer,integer,bigint)'::regprocedure,
   $sql$FOR b IN SELECT * FROM billing.applies(w,team,customer,actor_id) WHERE unit<>'pages' ORDER BY id LOOP$sql$,
   $sql$FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,customer,actor_id) k ON k.id=x.id
     WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
     $sql$||rtrim(admit,E' \n'),1)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>copies+1 THEN
     RAISE EXCEPTION 'Unexpected hold step in %',fn;
   END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $change$;

-- Direct keyword orders have no wallet price. The daily and monthly
-- organization limits both reserve exposure. Keep the existing denial and
-- idempotency path and never reserve twice for a rejected or overlapping buy.
CREATE OR REPLACE FUNCTION jobs.reserve_keyword_limits(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cap billing.budget; caps billing.budget[]:='{}'; bucket text; decision text;
BEGIN
 IF j.plan#>>'{quote,channel}'='selfhost' AND j.price=0 THEN
   FOR cap IN SELECT * FROM billing.budget WHERE kind='organization' AND subject=j.organization_id::text
       AND unit='cents' AND period IN ('daily','monthly') ORDER BY id FOR UPDATE LOOP
     IF billing.used(cap,at_ms)+j.exposure>cap.maximum THEN admit:=false; EXIT; END IF;
     caps:=array_append(caps,cap);
   END LOOP;
 END IF;
 decision:=jobs.reserve_keyword_wallet(j,idem,admit,at_ms);
 IF decision='queued' THEN
   FOREACH cap IN ARRAY caps LOOP
     UPDATE billing.keyword_hold SET amount=j.exposure WHERE order_id=j.id AND budget=cap.id AND amount=0
       RETURNING "window" INTO bucket;
     IF NOT FOUND OR NOT billing.hold_counter(cap,bucket,j.exposure) THEN RAISE serialization_failure; END IF;
   END LOOP;
 END IF;
 RETURN decision;
END $$;

-- A zero-price order admitted on an older installation can carry a zero
-- monthly hold. Restore only proven, still open commitments, even if the
-- owner has since lowered the ceiling. Do not book a charge or close a month.
DO $open$
DECLARE r record;
BEGIN
 FOR r IN
   SELECT h.order_id,h.budget,j.exposure,
     b.subject=j.organization_id::text AND h."window"='monthly' AND b.period='monthly'
     AND j.accepted_at IS NOT NULL AND j.settled_at IS NULL
     AND j.plan#>>'{quote,id}'=j.id::text AND j.plan#>>'{quote,organizationId}'=j.organization_id::text
     AND j.plan#>>'{quote,workspaceId}'=j.workspace_id::text AND j.plan->>'scope'=j.scope_key
     AND j.plan->>'exposureCents'=j.exposure::text AND j.exposure>0 AS valid
   FROM billing.keyword_hold h JOIN jobs.keyword_order j ON j.id=h.order_id
     JOIN billing.budget b ON b.id=h.budget
   WHERE h.amount=0 AND NOT h.settled AND j.price=0 AND j.plan#>>'{quote,channel}'='selfhost'
     AND b.kind='organization' AND b.unit='cents' AND (b.period='monthly' OR h."window"='monthly')
   ORDER BY b.id,j.id FOR UPDATE OF b,h,j
 LOOP
   IF r.valid IS NOT TRUE THEN RAISE check_violation; END IF;
   UPDATE billing.counter SET reserved=reserved+r.exposure
     WHERE budget=r.budget AND "window"='monthly' AND reserved BETWEEN 0 AND 2147483647-r.exposure
       AND EXISTS(SELECT FROM billing.period_state s WHERE s.budget=r.budget);
   IF NOT FOUND THEN RAISE check_violation; END IF;
   UPDATE billing.keyword_hold SET amount=r.exposure WHERE order_id=r.order_id AND budget=r.budget;
 END LOOP;
END $open$;

-- Direct receipts reduce a previously recorded maximum. The caller has
-- verified the evidence and locked the original hold and its budget.
-- Match the original settlement to exactly one window. A gap or overlap
-- after a zone change cannot justify reducing any other month's spend.
CREATE FUNCTION billing.correct_spend(target uuid,bucket text,settled_ms bigint,held integer,credit integer)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE closed bigint; matches integer;
BEGIN
 IF settled_ms IS NULL OR (credit BETWEEN 0 AND held) IS NOT TRUE THEN RAISE check_violation; END IF;
 IF bucket='monthly' THEN
   SELECT min(previous),count(*) INTO closed,matches FROM (
     SELECT NULL::bigint AS previous FROM billing.period_state WHERE budget=target AND started_at<=settled_ms
     UNION ALL
     SELECT started_at FROM billing.period_close WHERE budget=target AND started_at<=settled_ms AND ended_at>settled_ms
   ) periods;
   IF matches<>1 THEN RAISE check_violation; END IF;
 END IF;
 IF closed IS NULL THEN
   UPDATE billing.counter SET consumed=consumed-credit
     WHERE budget=target AND "window"=bucket AND consumed>=held;
 ELSE
   UPDATE billing.period_close SET consumed=consumed-credit
     WHERE budget=target AND started_at=closed AND consumed>=held;
 END IF;
 IF NOT FOUND THEN RAISE check_violation; END IF;
END $$;
REVOKE ALL ON FUNCTION billing.correct_spend(uuid,text,bigint,integer,integer) FROM PUBLIC;

-- Retain price, evidence, disclosure and wallet checks in the existing owners.
DO $change$
DECLARE source text:=replace(pg_get_functiondef('jobs.keyword_base_availability(uuid,uuid[])'::regprocedure),E'\r\n',E'\n');
 marker text; replacement text; copies integer;
BEGIN
 FOR marker,replacement,copies IN VALUES
 (
   $old$SELECT b.kind,b.period,b.unit,b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0) AS leftover
   FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
    AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END$old$,
   $new$SELECT b.kind,b.period,b.unit,b.maximum::bigint-billing.used(b,at_ms) AS leftover
   FROM billing.applies(w,team,customer,who) b$new$,1),
 ($old$kind='organization' AND period='daily'$old$,
   $new$kind='organization' AND period IN ('daily','monthly')$new$,1),
 ('daily bigint','org_cap bigint',1),
 ('INTO slots,spending,daily','INTO slots,spending,org_cap',1),
 ('least(daily,t.shared_remaining)','least(org_cap,t.shared_remaining)',3)
 LOOP
   IF cardinality(string_to_array(source,marker))<>copies+1 THEN
     RAISE EXCEPTION 'Unexpected keyword availability';
   END IF;
   source:=replace(source,marker,replacement);
 END LOOP;
 EXECUTE source;
END $change$;

DO $change$
DECLARE fn regprocedure; source text; marker text; replacement text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.market_reconcile(uuid,text,jsonb,uuid,text,jsonb)'::regprocedure,
   $old$UPDATE billing.counter SET consumed=consumed-difference
       WHERE budget=h.budget AND "window"=h."window" AND consumed>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;$old$,
   $new$PERFORM billing.correct_spend(h.budget,h."window",j.settled_at,h.amount,difference);$new$),
 ('jobs.reconcile_keywords(uuid,integer,text,jsonb,jsonb)'::regprocedure,
   $old$-- Correct that original day once. Never alter wallet entries, reads or settlement time.
 IF cents<j.exposure THEN
   FOR h IN SELECT l.* FROM billing.keyword_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.kind='organization' AND b.subject=j.organization_id::text
         AND b.period='daily' AND b.unit='cents' ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR h.amount<>j.exposure THEN RAISE check_violation; END IF;
     UPDATE billing.counter SET consumed=consumed-h.amount+cents::integer
       WHERE budget=h.budget AND "window"=h."window" AND consumed>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;$old$,
   $new$-- Older monthly holds reserved zero. direct_consumption still recorded the full exposure.
 IF cents<j.exposure THEN
   FOR h IN SELECT l.*,b.period FROM billing.keyword_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.kind='organization' AND b.subject=j.organization_id::text
         AND b.period IN ('daily','monthly') AND b.unit='cents' ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR (h.period='monthly')<>(h."window"='monthly')
        OR (h.amount<>j.exposure AND NOT (h.period='monthly' AND h.amount=0))
       THEN RAISE check_violation; END IF;
     -- For a legacy zero hold spanning a boundary we cannot tell whether
     -- the old worker rolled before or after it recorded the debit.
     IF h.amount=0 AND (
       EXISTS(SELECT FROM billing.period_close p WHERE p.budget=h.budget
              AND p.ended_at>j.accepted_at AND p.ended_at<=j.settled_at)
       OR EXISTS(SELECT FROM billing.period_state s WHERE s.budget=h.budget
                 AND s.started_at<billing.month_start(j.settled_at,s.zone))
     ) THEN RAISE check_violation; END IF;
     PERFORM billing.correct_spend(h.budget,h."window",j.settled_at,j.exposure,j.exposure-cents::integer);$new$)
 LOOP
   source:=replace(pg_get_functiondef(fn),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected direct spend step in %',fn;
   END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $change$;
