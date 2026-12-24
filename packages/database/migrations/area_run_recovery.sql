-- What the supplier already has is paid. A local check therefore collects a
-- sent batch whatever happened to its schedule since, and never sends another.
-- Belongs after purchase_guard.sql and before area_maps.sql.

-- A run buys only on the UTC day whose allowance it reserved. Batches go out
-- one after the other and the supplier answers each within 45 minutes. The
-- last one must leave before midnight, with five minutes for a lost lease.
-- A run too long for any day starts within the first hour, never not at all.
CREATE FUNCTION jobs.area_fits_day(c jobs.area_schedule,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT at_ms%86400000<=greatest(3600000,
   86100000-2700000*(c.units_per_run/c.points_count*((c.points_count+99)/100)-1))
$$;

-- The customer pays for phrase and device groups with a stored measurement.
-- The operator carries batches of a group that never became one.
CREATE FUNCTION jobs.area_delivered_usd(r jobs.area_run,points integer) RETURNS numeric
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(b.cost_usd),0) FROM jobs.area_batch b
 WHERE b.run_id=r.id AND b.first_unit<cardinality(r.documents)*points
$$;

-- A group whose points all failed is stored too, but nothing was delivered. A
-- measurement somebody deleted since was delivered, or deleting would be free.
CREATE FUNCTION jobs.area_delivered(r jobs.area_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM unnest(r.documents) stored(id)
   LEFT JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=stored.id
   WHERE d.id IS NULL OR EXISTS(SELECT FROM jsonb_array_elements(d.body->'points') p
     WHERE jsonb_typeof(p->'urls')='array'))
$$;
REVOKE ALL ON FUNCTION jobs.area_fits_day(jobs.area_schedule,bigint),
 jobs.area_delivered_usd(jobs.area_run,integer),jobs.area_delivered(jobs.area_run) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Every replacement must match the installed definition once.
DO $change$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   -- A receipt that stays unknown counts in full on the day and in the month
   -- of its admission. Only a running check can still cost something later.
   -- domain_checks_purchase.sql renames both functions if it came first.
   (1,coalesce(to_regprocedure('billing.remaining_before_checks(uuid,uuid,uuid,bigint,bigint)'),
      'billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint)'::regprocedure),
    $old$OR cost_cents IS NULL)$old$,$new$OR state='running')$new$),
   (2,coalesce(to_regprocedure('billing.spent_before_checks(bigint)'),
      'billing.installation_direct_spent(bigint)'::regprocedure),
    $old$accepted_at>=from_ms OR cost_cents IS NULL$old$,$new$accepted_at>=from_ms OR state='running'$new$),

   -- Waiting schedules must not take one of the twenty places.
   (3,'jobs.area_due(uuid,uuid)',
    $old$AND (r.id IS NOT NULL OR c.state='active')$old$,
    $new$AND (r.id IS NOT NULL OR c.state='active'
     AND jobs.area_fits_day(c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))$new$),
   (4,'jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',
    $old$OR c.admitted>=c.maximum_runs THEN RETURN NULL; END IF;$old$,
    $new$OR c.admitted>=c.maximum_runs
     OR NOT jobs.area_fits_day(c,at_ms) THEN RETURN NULL; END IF;$new$),

   (5,'jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',
    $old$   -- The daily allowance was reserved for one UTC day. Existing tickets
   -- can be read later, but no new purchase may use yesterday's budget.
   IF b.run_id IS NULL AND at_ms/86400000<>r.accepted_at/86400000 THEN denial:='budget'; END IF;
   IF r.approval_hash IS DISTINCT FROM c.approval_hash THEN denial:='permission'; END IF;
$old$,
    $new$   IF r.approval_hash<>c.approval_hash THEN denial:='permission';
   ELSIF b.run_id IS NULL THEN
     IF denial IS NULL AND jobs.area_closed(c) THEN denial:='rates'; END IF;
     -- The daily allowance was reserved for one UTC day. The run ends with
     -- what it has, the schedule keeps its next date.
     IF denial IS NULL AND at_ms/86400000<>r.accepted_at/86400000 THEN
       PERFORM jobs.area_close(c,r,CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
       RETURN NULL;
     END IF;
   -- A sent batch is collected without the approval, but only through the
   -- account that bought it. Without that account it waits for one day.
   ELSIF card->>'accountId'=c.approved_rates->>'accountId' THEN denial:=NULL;
   ELSIF at_ms-b.sent_at<86400000 THEN
     UPDATE jobs.area_run SET next_check=at_ms+60000 WHERE id=r.id;
     RETURN NULL;
   END IF;
$new$),
   (6,'jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',
    $old$THEN 'unresolved' ELSE 'failed' END);$old$,
    $new$THEN 'unresolved'
       WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);$new$),

   -- check and advance only read and store what this batch already bought.
   -- Before a purchase, check and intent still need the full approval.
   (7,'jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',
    $old$ IF r.approval_hash IS DISTINCT FROM c.approval_hash OR jobs.area_denial(c,c.approved_rates,at_ms) IS NOT NULL
    THEN RETURN false; END IF;$old$,
    $new$ IF r.approval_hash<>c.approval_hash THEN RETURN false; END IF;
 IF (b.run_id IS NOT NULL AND action_name IN ('check','advance')) IS NOT TRUE
    AND jobs.area_denial(c,c.approved_rates,at_ms) IS NOT NULL THEN RETURN false; END IF;$new$),

   -- Every way out of a run passes here, so the rule holds for all of them.
   (8,'jobs.area_close(jobs.area_schedule,jobs.area_run,text)',
    $old$BEGIN
 IF c.channel='cloud' THEN$old$,
    $new$BEGIN
 IF outcome='partial' AND NOT jobs.area_delivered(r) THEN outcome:='failed'; END IF;
 IF c.channel='cloud' THEN$new$),
   (9,'jobs.area_close(jobs.area_schedule,jobs.area_run,text)',
    $old$(outcome='unresolved' AND cardinality(r.documents)>0)$old$,
    $new$(outcome='unresolved' AND jobs.area_delivered(r))$new$),
   (10,'jobs.area_close(jobs.area_schedule,jobs.area_run,text)',
    $old$jobs.area_cents(c,r.usd)$old$,$new$jobs.area_cents(c,jobs.area_delivered_usd(r,c.points_count))$new$),

   -- A closed sale or balance raises the bare condition. Postgres names the
   -- object when a privilege is really missing, and that error stays loud.
   (11,'jobs.area_admit(jobs.area_schedule,bigint)',
    $old$bucket text; reservations jsonb:='[]';$old$,$new$bucket text; reservations jsonb:='[]'; refusal text;$new$),
   (12,'jobs.area_admit(jobs.area_schedule,bigint)',
    $old$EXCEPTION WHEN check_violation THEN RETURN NULL;$old$,
    $new$EXCEPTION WHEN check_violation THEN RETURN NULL;
 WHEN insufficient_privilege THEN
   GET STACKED DIAGNOSTICS refusal=MESSAGE_TEXT;
   IF refusal<>'insufficient_privilege' THEN RAISE; END IF;
   UPDATE jobs.area_schedule SET state='blocked',reason='rates',next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=c.id AND state='active';
   RETURN NULL;$new$)
 ) edits(step,target,needle,replacement) ORDER BY step
 LOOP
   definition:=pg_get_functiondef(change.target);
   IF cardinality(string_to_array(definition,change.needle)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'unexpected definition of %, step %',change.target,change.step;
   END IF;
   EXECUTE replace(definition,change.needle,change.replacement);
 END LOOP;
END $change$;
