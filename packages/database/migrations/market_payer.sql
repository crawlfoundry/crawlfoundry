-- Read the original account even after the installation changes its supplier.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.market_charges(jobs.market_order)',$a$SELECT jsonb_build_object('maximumCents',j.price$a$,
    $b$SELECT CASE WHEN j.plan->>'simulated'='true' THEN '{}'::jsonb ELSE jsonb_build_object('payer',
      CASE WHEN c.bought OR j.plan#>>'{wallet,channel}'='connect' THEN 'connect'
        WHEN j.plan ? 'wallet' THEN 'wallet' ELSE 'supplier' END) END
    || jsonb_build_object('maximumCents',j.price$b$),
   ('jobs.series_summary(jobs.market_series,text)',$a$|| jobs.series_ceiling(c)$a$,
    $b$|| jobs.series_ceiling(c)
    || CASE WHEN c.plan->>'simulated'='true' THEN '{}'::jsonb ELSE jsonb_build_object('payer',
      CASE WHEN billing.connect_series(c) OR c.plan#>>'{wallet,channel}'='connect' THEN 'connect'
        WHEN c.plan ? 'wallet' THEN 'wallet' ELSE 'supplier' END) END$b$),
   ('jobs.local_volume_charges(jobs.local_volume_order)',$a$SELECT jsonb_build_object('maximumCents',o.price$a$,
    $b$SELECT CASE WHEN o.plan->>'simulated'='true' THEN '{}'::jsonb ELSE jsonb_build_object('payer',
      CASE WHEN o.plan ? 'linked' OR o.plan#>>'{wallet,channel}'='connect' THEN 'connect'
        WHEN o.plan ? 'wallet' THEN 'wallet' ELSE 'supplier' END) END
    || jsonb_build_object('maximumCents',o.price$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
