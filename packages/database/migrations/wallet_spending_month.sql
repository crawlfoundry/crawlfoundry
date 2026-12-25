-- The month in the spending report stays away unless its days add up to the counter of the monthly limit.
-- That counter always held local checks and research. The report did not know local checks at all, counted
-- research before its reservation was released and lost it when the research was removed. One such purchase
-- hid the month until its end. Only the report changes here: no limit, reservation, charge or counter does.

-- When a run ended and when a reservation became a charge, in the period the counter booked it to.
ALTER TABLE jobs.area_run ADD COLUMN settled_at bigint;
ALTER TABLE billing.discovery_hold ADD COLUMN captured integer,ADD COLUMN settled_at bigint;

-- Earlier rows take the closest time on record: the ledger for the balance, the approval of a run and the
-- end of a research otherwise. If that names the wrong month, the report leaves the month out as before.
UPDATE jobs.area_run r SET settled_at=coalesce((SELECT max(e.at) FROM billing.ledger_event e
   WHERE e.organization_id=r.organization_id AND e.source='area' AND e.source_id=r.id AND e.kind<>'reserve'),r.accepted_at)
 WHERE r.state<>'running';
UPDATE billing.discovery_hold h SET captured=least(t.charged_cents,h.amount),settled_at=t.finished_at
 FROM data.discovery_task t,billing.budget b WHERE t.id=h.task_id AND b.id=h.budget AND b.unit='cents' AND h.settled;

DO $change$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
  -- The same clock rolls the month over a few lines above.
  ('jobs.area_close(jobs.area_schedule,jobs.area_run,text)',
   $old$UPDATE jobs.area_run SET state=outcome,cost_cents=charged,$old$,
   $new$UPDATE jobs.area_run SET state=outcome,cost_cents=charged,
   settled_at=floor(extract(epoch FROM statement_timestamp())*1000),$new$),
  ('data.settle_discovery_hold(uuid,integer,boolean,boolean)',
   $old$UPDATE billing.discovery_hold SET settled=true WHERE$old$,
   $new$UPDATE billing.discovery_hold SET settled=true,
     captured=CASE WHEN h.unit='cents' THEN least(capture,h.amount) END,
     settled_at=floor(extract(epoch FROM statement_timestamp())*1000) WHERE$new$),
  -- A removed research keeps its invoice but not its reservations. Every purchase of the organization
  -- counts against its monthly limit, so the invoice names the same amount.
  ('billing.spending_month(uuid,bigint)',
   $old$SELECT t.finished_at,least(t.charged_cents,h.amount) FROM cap JOIN billing.discovery_hold h ON h.budget=cap.id
     JOIN data.discovery_task t ON t.id=h.task_id AND t.finished_at>=cap.from_ms$old$,
   $new$SELECT h.settled_at,h.captured FROM cap JOIN billing.discovery_hold h ON h.budget=cap.id AND h.settled_at>=cap.from_ms
   UNION ALL
   SELECT d.finished_at,d.charged_cents FROM cap JOIN billing.discovery_archive d ON d.organization_id=team
     AND d.finished_at>=cap.from_ms
   UNION ALL
   -- A receipt that stays unknown counts in full, as it does in the limit.
   SELECT r.settled_at,coalesce(r.cost_cents,r.maximum_cents) FROM cap JOIN jobs.area_run r ON r.organization_id=team
     AND r.settled_at>=cap.from_ms AND r.holds @> jsonb_build_array(jsonb_build_object('id',cap.id))$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,replace(step.prior,E'\r\n',E'\n')))<>2
   THEN RAISE EXCEPTION 'Unexpected definition of %',step.target; END IF;
   EXECUTE replace(source,replace(step.prior,E'\r\n',E'\n'),replace(step.replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
