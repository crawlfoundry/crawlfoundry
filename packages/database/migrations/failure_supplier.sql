-- Whose account refused a request. Every order asked about here buys from DataForSEO, and only the
-- signed-in operator can settle an account of the installation. Nobody else learns the name, and
-- an order paid from a balance or through Connect has no account of theirs behind it.
CREATE FUNCTION jobs.failure_supplier(order_key uuid,direct boolean,why text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN direct AND why IN ('account','balance','refused')
   AND app.mail_operator() IS NOT NULL
   AND billing.supplier_shown(order_key) THEN 'dataforseo' END
$$;
REVOKE ALL ON FUNCTION jobs.failure_supplier(uuid,boolean,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.failure_supplier(uuid,boolean,text) TO cf_app;

-- The stored terms already say who pays, so orders from before this change get the name as well.
CREATE FUNCTION jobs.order_failure_supplier(j jobs.keyword_order) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.failure_supplier(j.id,j.plan#>>'{quote,channel}'='selfhost' AND j.plan#>'{rates,direct}' IS NOT NULL,j.failure)
$$;
CREATE FUNCTION jobs.order_failure_supplier(j jobs.market_order) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.failure_supplier(j.id,j.plan->>'simulated'='false' AND j.plan#>>'{pricing,externalUsd}' IS NOT NULL
   AND NOT j.plan ? 'wallet',j.failure)
$$;
REVOKE ALL ON FUNCTION jobs.order_failure_supplier(jobs.keyword_order),jobs.order_failure_supplier(jobs.market_order)
 FROM PUBLIC,cf_app,cf_worker;

-- Stops if one of these functions looks different by now. The last two return one more column.
DO $change$
DECLARE r record; source text; step text[];
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.keyword_summary(jobs.keyword_order)',false,ARRAY[
     ['coalesce(jobs.keyword_external_charges(j)',$b$jsonb_strip_nulls(jsonb_build_object('supplier',jobs.order_failure_supplier(j)))
   || coalesce(jobs.keyword_external_charges(j)$b$]]),
   ('jobs.purchase_entries(uuid,uuid,boolean)',false,ARRAY[
     ['coalesce(jobs.keyword_external_charges(j)',$b$jsonb_strip_nulls(jsonb_build_object('supplier',jobs.order_failure_supplier(j)))
   || coalesce(jobs.keyword_external_charges(j)$b$],
     ['jobs.market_charges(j)',$b$jobs.market_charges(j)
   || jsonb_strip_nulls(jsonb_build_object('supplier',jobs.order_failure_supplier(j)))$b$]]),
   ('data.list_checks(uuid,integer,integer,uuid,text,integer)',false,ARRAY[
     [$a$'items',coalesce((SELECT jsonb_agg(jsonb_build_object($a$,
      $b$'items',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('supplier',
     (SELECT jobs.failure_supplier(o.id,o.channel='selfhost' AND NOT o.simulated,x.reason)
       FROM jobs.check_order o WHERE o.id=x.purchase_id AND o.organization_id=x.organization_id)))||jsonb_build_object($b$]]),
   ('data.domain_orders(uuid,text)',true,ARRAY[
     ['target_key text)','target_key text, supplier text)'],
     ['o.state,o.failure,o.created_at','o.state,o.failure,jobs.order_failure_supplier(o) AS supplier,o.created_at'],
     ['x.cancellable,x.part','x.cancellable,x.part,x.supplier']]),
   ('jobs.market_link_failures(uuid,text)',true,ARRAY[
     ['at bigint)','at bigint, supplier text)'],
     ['x.failure,x.created_at FROM','x.failure,x.created_at,x.supplier FROM'],
     ['o.state,o.failure,o.created_at','o.state,o.failure,jobs.order_failure_supplier(o) AS supplier,o.created_at']])
 ) edits(signature,wider,steps) LOOP
   source:=pg_get_functiondef(r.signature::regprocedure);
   FOREACH step SLICE 1 IN ARRAY r.steps LOOP
     IF cardinality(string_to_array(source,step[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.signature; END IF;
     source:=replace(source,step[1],step[2]);
   END LOOP;
   IF r.wider THEN EXECUTE 'DROP FUNCTION '||r.signature; END IF;
   EXECUTE source;
 END LOOP;
END $change$;
REVOKE ALL ON FUNCTION data.domain_orders(uuid,text),jobs.market_link_failures(uuid,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.domain_orders(uuid,text),jobs.market_link_failures(uuid,text) TO cf_app;
