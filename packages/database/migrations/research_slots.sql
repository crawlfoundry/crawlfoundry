-- Purchased research (related keywords, result pages, listings and reviews) never reaches the
-- crawled host. Like market data and ranking checks (purchase_slots.sql) it no longer takes or
-- waits for a job slot, so one click can buy two parts and a running audit blocks no purchase.
-- Money budgets, daily job counts and the wallet still apply unchanged.
DO $$
DECLARE source text:=pg_get_functiondef('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)'::regprocedure);
 marker constant text:=$a$WHERE x.unit<>'pages' ORDER BY$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of data.admit_discovery_budget'; END IF;
 EXECUTE replace(source,marker,$b$WHERE x.unit<>'pages' AND x.period<>'parallel' ORDER BY$b$);
END $$;

-- Release the slots that open purchases still hold. Settlement skips settled holds.
WITH freed AS (
  UPDATE billing.discovery_hold h SET settled=true FROM billing.budget b
  WHERE h.budget=b.id AND b.period='parallel' AND NOT h.settled
  RETURNING h.budget,h."window",h.amount
), total AS (
  SELECT budget,"window",sum(amount) AS amount FROM freed GROUP BY budget,"window"
)
UPDATE billing.counter c SET reserved=greatest(0,c.reserved-t.amount)
FROM total t WHERE c.budget=t.budget AND c."window"=t."window";
