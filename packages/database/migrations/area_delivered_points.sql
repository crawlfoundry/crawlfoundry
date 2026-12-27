-- Freeze the customer share before a retry, redelivery or deletion can change the grid.
-- The invoice and its individual proofs still include every supplier charge.
ALTER TABLE jobs.area_batch ADD COLUMN delivered_usd numeric
 CHECK (delivered_usd>=0 AND delivered_usd<=cost_usd);

DO $points$
DECLARE source text:=pg_get_functiondef(
 'jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)'::regprocedure);
 marker text:='UPDATE jobs.area_batch SET cost_usd=invoice,confirmed_usd=CASE';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected area step'; END IF;
 EXECUTE replace(source,marker,$new$UPDATE jobs.area_batch SET cost_usd=invoice,
   delivered_usd=CASE WHEN action_name='advance' THEN (
     SELECT coalesce(sum((payload->'costs'->>(i::int-1))::numeric),0)
     FROM jsonb_array_elements(vals) WITH ORDINALITY AS answers(point,i)
     WHERE point<>'null'::jsonb) ELSE 0 END,
   confirmed_usd=CASE$new$);
END $points$;

-- Only completed groups with receipts count. Older batches retain their recorded amount.
CREATE OR REPLACE FUNCTION jobs.area_delivered_usd(r jobs.area_run,points integer) RETURNS numeric
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(b.delivered_usd,b.cost_usd)),0) FROM jobs.area_batch b
 WHERE b.run_id=r.id AND b.tickets IS NOT NULL
   AND b.first_unit<cardinality(r.documents)*points+(r.found IS NOT NULL)::int
$$;
