-- One due AI plan that cannot start must never hold back the plans of other
-- customers. It keeps its approved runs and moves to its next regular date.
-- Nothing is bought or reserved. A manual run answers exactly as before.
--
-- Every replacement must match the installed definition once.
DO $$
DECLARE change record; definition text:=pg_get_functiondef(
  'data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid)'::regprocedure);
BEGIN
 FOR change IN SELECT * FROM (VALUES
   (1,$old$reserve_result text; offer_row jsonb; wallet_ver integer;$old$,
    $new$reserve_result text; offer_row jsonb; wallet_ver integer;
 resume_at bigint; refusal text;$new$),
   -- The scheduler passes one offer per due price version. Only the version
   -- of this wallet may be picked, the others end in the price check below.
   (2,$old$AND (o->>'maximumCents')::integer=v.maximum_cents$old$,
    $new$AND (o->>'maximumCents')::integer=v.maximum_cents
     AND coalesce((o->>'priceVersion')::integer,wl.price_version)=wl.price_version$new$),
   (3,$old$ IF (SELECT count(*) FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true')>200 THEN
$old$,
    $new$ IF scheduled THEN
   SELECT next_at+((at_ms-next_at)/(interval_days*86400000)+1)*(interval_days*86400000) INTO resume_at
   FROM data.visibility_plan WHERE workspace_id=w AND prompt=p AND provider=provider_name
     AND version=consent AND next_at<=at_ms;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 IF (SELECT count(*) FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true')>200 THEN
   IF scheduled THEN
     UPDATE data.visibility_plan SET next_at=resume_at
       WHERE workspace_id=w AND prompt=p AND provider=provider_name AND version=consent;
   END IF;
$new$),
   -- A closed sale or balance raises the bare condition. Postgres names the
   -- object when a privilege is really missing, and that error stays loud.
   (4,$old$ reserve_result:=billing.visibility_reserve_budget(w,team,customer,subject,new_run_id,false,max_cents,ver,at_ms);
$old$,
    $new$ BEGIN
   reserve_result:=billing.visibility_reserve_budget(w,team,customer,subject,new_run_id,false,max_cents,ver,at_ms);
 EXCEPTION WHEN insufficient_privilege THEN
   GET STACKED DIAGNOSTICS refusal=MESSAGE_TEXT;
   IF NOT scheduled OR refusal<>'insufficient_privilege' THEN RAISE; END IF;
   reserve_result:='conflict';
 END;
$new$),
   (5,$old$   IF scheduled AND reserve_result IN ('balance','limit') THEN
     UPDATE data.visibility_plan SET next_at=NULL, remaining=remaining+1
$old$,
    $new$   IF scheduled THEN
     UPDATE data.visibility_plan SET next_at=resume_at, remaining=remaining+1
$new$)
 ) edits(step,needle,replacement) ORDER BY step
 LOOP
   IF cardinality(string_to_array(definition,change.needle)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'unexpected definition of data.take_visibility, step %',change.step;
   END IF;
   definition:=replace(definition,change.needle,change.replacement);
 END LOOP;
 EXECUTE definition;
END $$;
