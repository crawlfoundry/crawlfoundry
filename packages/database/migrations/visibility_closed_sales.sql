-- A supplier whose sale is closed is left out before money is reserved. A run started by hand is
-- refused, a scheduled run measures the others. The schedule itself stays as it was approved and
-- measures everything again as soon as the sale is open. A closing during a run is handled by
-- jobs.take_visibility_ask as before.

-- Suppliers that sell nothing for the balance. A self-hosted installation pays its supplier itself, a
-- paired one asks its hub (billing.guard_purchase_reservation). With locking, a closing at the same time
-- waits for the end of the purchase. The order of the locks is the one of billing.product_open.
CREATE FUNCTION jobs.visibility_closed(locking boolean) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE sup text; result text[]:='{}';
BEGIN
 IF (SELECT i.service_mode FROM app.installation i) IN ('selfhost','connect-local') THEN RETURN result; END IF;
 FOREACH sup IN ARRAY ARRAY['dataforseo','openrouter'] LOOP
   IF NOT jobs.visibility_sale_open(sup,locking) THEN result:=result||sup; END IF;
 END LOOP;
 RETURN result;
END $$;

-- The lines of agreed terms that cannot be bought now. Free answers have no supplier.
CREATE FUNCTION jobs.visibility_closed_lines(agreed jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE names text[];
BEGIN
 IF agreed->>'payer' IS DISTINCT FROM 'wallet' THEN RETURN '[]'; END IF;
 names:=jobs.visibility_closed(true);
 RETURN (SELECT coalesce(jsonb_agg(x.line ORDER BY x.pos),'[]')
   FROM jsonb_array_elements(agreed->'lines') WITH ORDINALITY x(line,pos)
   WHERE x.line->>'provider'<>'local' AND billing.visibility_supplier(x.line->>'provider')=ANY(names));
END $$;

-- For offers and single purchases. purchase is the request of the approval: it takes the locks, and a
-- purchase that was accepted before is answered as usual instead of being refused afterwards.
CREATE FUNCTION jobs.visibility_closed_suppliers(w uuid,purchase uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR w IS NULL OR w IS DISTINCT FROM app.module_site('visibility',purchase IS NOT NULL)
   THEN RAISE insufficient_privilege; END IF;
 IF purchase IS NOT NULL AND (EXISTS(SELECT FROM data.visibility_run r WHERE r.workspace_id=w AND r.request=purchase)
   OR EXISTS(SELECT FROM data.visibility_exploration e WHERE e.workspace_id=w AND e.request=purchase)) THEN RETURN '[]'; END IF;
 RETURN to_jsonb(jobs.visibility_closed(purchase IS NOT NULL));
END $$;

REVOKE ALL ON FUNCTION jobs.visibility_closed(boolean),jobs.visibility_closed_lines(jsonb),
 jobs.visibility_closed_suppliers(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.visibility_closed_suppliers(uuid,uuid) TO cf_app;

-- ---------- Existing functions ----------
-- Each marker must match the installed definition exactly once.
DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer)',$old$ decision:=jobs.open_visibility_batch('manual',$old$,
   $new$ IF jobs.visibility_closed_lines(agreed)<>'[]' THEN RETURN 'closed'; END IF;
 decision:=jobs.open_visibility_batch('manual',$new$),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',$old$DECLARE agreed jsonb:=s.scope->'agreed';$old$,
   $new$DECLARE agreed jsonb:=s.scope->'agreed'; shut jsonb;$new$),
  -- The expected cost of the schedule still counts every provider. From here on only the open ones do.
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',
   $old$ IF s.cap_per_run_cents IS NULL OR s.cap_per_month_cents IS NULL THEN$old$,
   $new$ shut:=jobs.visibility_closed_lines(agreed);
 IF shut<>'[]' THEN
   agreed:=jsonb_set(agreed,'{lines}',(SELECT coalesce(jsonb_agg(x.line ORDER BY x.pos),'[]')
     FROM jsonb_array_elements(agreed->'lines') WITH ORDINALITY x(line,pos) WHERE NOT shut @> jsonb_build_array(x.line)));
   IF agreed->'lines'='[]' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','sale_closed'); END IF;
   SELECT sum((l->>'estimatedMicros')::bigint),max((l->>'maximumMicros')::bigint),sum((l->>'maximumMicros')::bigint)
     INTO each_micros,top_micros,whole_micros FROM jsonb_array_elements(agreed->'lines') l;
 END IF;
 IF s.cap_per_run_cents IS NULL OR s.cap_per_month_cents IS NULL THEN$new$),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',
   $old$ IF decision<>'ok' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','denied'); END IF;$old$,
   $new$ IF decision='closed' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','sale_closed'); END IF;
 IF decision<>'ok' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','denied'); END IF;
 -- Visible at once as not asked, so nobody waits for them.
 INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,maximum_micros,state,reason,touched_at)
 SELECT b.id,p.id,l->>'provider',l->>'model',(l->>'maximumMicros')::bigint,'not_asked','sale_closed',at_ms+p.pos
 FROM jobs.visibility_batch b CROSS JOIN unnest(prompts) WITH ORDINALITY p(id,pos) CROSS JOIN jsonb_array_elements(shut) l
 WHERE b.automation_run_id=rid;$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
