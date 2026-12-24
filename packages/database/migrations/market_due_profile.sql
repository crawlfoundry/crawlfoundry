-- Poll the installation account and overdue orders independently. An absent
-- profile may only find expired holds. The existing claim still takes all
-- parent locks and decides whether and how to settle each order.
CREATE FUNCTION jobs.market_deadline(sent bigint,expires bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sent+86400000,expires)
$$;
REVOKE ALL ON FUNCTION jobs.market_deadline(bigint,bigint) FROM PUBLIC;

-- Keep the same deadline at selection and under the claim lock.
DO $deadline$
DECLARE definition text:=pg_get_functiondef('jobs.market_claim(uuid,text)'::regprocedure);
 prior text:='deadline:=coalesce(j.sent_at+86400000,j.expires_at);';
BEGIN
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected market claim'; END IF;
 EXECUTE replace(definition,prior,'deadline:=jobs.market_deadline(j.sent_at,j.expires_at);');
END $deadline$;

CREATE FUNCTION jobs.market_due(profile text) RETURNS TABLE(id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH due AS NOT MATERIALIZED (
   SELECT o.id,o.next_check_at,o.scope_key,jobs.market_deadline(o.sent_at,o.expires_at) AS deadline
   FROM jobs.market_order o WHERE o.epoch=app.config('epoch')::uuid
     AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL AND o.next_check_at<=at_ms
     AND coalesce(o.lease_until,0)<=at_ms
 )
 (SELECT d.id FROM due d WHERE d.deadline<=at_ms ORDER BY d.next_check_at,d.id LIMIT 16)
 UNION ALL
 (SELECT d.id FROM due d WHERE d.scope_key=profile AND d.deadline>at_ms ORDER BY d.next_check_at,d.id LIMIT 16);
END $$;
REVOKE ALL ON FUNCTION jobs.market_due(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.market_due(text) TO cf_worker;
