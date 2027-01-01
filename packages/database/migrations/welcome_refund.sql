-- A failed provider refund can restore the original qualifying payment.
-- Keep the unspent bonus covered until its original expiry.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('billing.welcome_budget(bigint)',
    $a$loss.cents>=1000 AS reversible$a$,
    $b$(loss.cents>=1000 OR (c.provider IN ('polar','stripe') AND c.refunded_gross>0)) AS reversible$b$),
   ('billing.sync_welcome_bonus(billing.welcome_claim,billing.checkout,bigint,boolean)',
    $a$IF c.dispute='won' AND c.loss IS NOT NULL THEN$a$,
    $b$IF c.dispute IN ('none','won') AND (c.loss IS NOT NULL OR c.provider IN ('polar','stripe')) THEN$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
