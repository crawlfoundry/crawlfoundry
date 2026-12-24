-- A sent batch without a receipt is asked for first. Through Connect the request
-- may never have arrived. It then goes out again only while the purchase is still
-- allowed, and ends its run without a charge once nobody can carry it out anymore.
DO $change$
DECLARE
 target constant regprocedure:='jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)';
 source text:=pg_get_functiondef(target);
 step record;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   -- The same conditions as for the first request: approval, tariff and UTC day.
   ($old$ IF action_name='check' THEN RETURN true; END IF;$old$,
    $new$ IF action_name='check' THEN RETURN true; END IF;
 IF action_name='resend' THEN
   RETURN b.run_id IS NOT NULL AND b.tickets IS NULL AND NOT jobs.area_closed(c)
     AND at_ms/86400000=r.accepted_at/86400000;
 END IF;$new$),
   -- Crawl Foundry closed the order and does not know this batch, so it was never
   -- bought. Only what earlier batches cost stays. This needs no approval.
   ($old$ IF action_name='wait' THEN$old$,
    $new$ IF action_name='unbought' THEN
   IF b.run_id IS NULL OR b.tickets IS NOT NULL OR NOT EXISTS(SELECT FROM billing.connect_order o
     WHERE o.id=rid AND o.source='area' AND o.state='open') THEN RETURN false; END IF;
   DELETE FROM jobs.area_batch WHERE run_id=rid AND first_unit=r.position_index;
   PERFORM jobs.area_close(c,r,CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
   RETURN true;
 END IF;
 IF action_name='wait' THEN$new$)
 ) steps(needle,replacement) LOOP
   IF cardinality(string_to_array(source,step.needle)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %: %',target,step.needle;
   END IF;
   source:=replace(source,step.needle,step.replacement);
 END LOOP;
 EXECUTE source;
END $change$;
