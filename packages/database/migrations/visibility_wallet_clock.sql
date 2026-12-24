-- The callers round their time to full seconds. A payment of the last half second
-- was missing from the preview. The balance is read at the exact time instead.
DO $$
DECLARE
 target regprocedure:='billing.visibility_wallet_info(uuid,text,bigint)';
 source text:=pg_get_functiondef(target);
 rounded text:='billing.reconciliation(a.organization_id,at_ms)';
BEGIN
 IF cardinality(string_to_array(source,rounded)) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected definition of %',target;
 END IF;
 EXECUTE replace(source,rounded,'billing.reconciliation(a.organization_id,
     greatest(at_ms,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))');
END $$;
