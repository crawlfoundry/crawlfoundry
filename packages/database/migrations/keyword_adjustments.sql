-- Append-only evidence for a lower final SERP cost. The original receipt,
-- wallet and risk budget stay as settled. Erasure follows the parent order.
ALTER TABLE jobs.keyword_adjustment FORCE ROW LEVEL SECURITY;
CREATE POLICY inspect ON jobs.keyword_adjustment FOR SELECT TO cf_migrate USING (true);
CREATE POLICY append ON jobs.keyword_adjustment FOR INSERT TO cf_migrate WITH CHECK (true);
REVOKE ALL ON jobs.keyword_adjustment FROM PUBLIC,cf_app,cf_worker;

-- save_redelivery holds the order lock and verifies the current authorization.
CREATE FUNCTION jobs.record_keyword_adjustments(j jobs.keyword_order,proof jsonb,at_ms bigint)
RETURNS int LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE item jsonb; ticket jsonb; term uuid; usd numeric; added int:=0;
BEGIN
 IF proof='[]'::jsonb THEN RETURN 0; END IF;
 IF jsonb_typeof(proof) IS DISTINCT FROM 'array' THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(proof)<=100
   AND jsonb_array_length(proof)=(SELECT count(DISTINCT value#>>'{ticket,id}') FROM jsonb_array_elements(proof))
   AND j.state IN ('completed','partial','failed') AND j.settled_at<=at_ms AND j.price=0 AND j.charged=0
   AND j.session_hash IS NOT NULL AND j.grant_id IS NULL AND j.accepted_at IS NOT NULL
   AND j.plan#>>'{quote,kind}' IN ('tracking','serp') AND j.plan#>>'{rates,channel}'='selfhost'
   AND j.plan#>'{rates,simulated}'='false'::jsonb
   AND jobs.keyword_direct_allowed(j.workspace_id,j.organization_id,j.customer_id,j.plan)
   AND (j.receipt->>'costCents')::int BETWEEN 1 AND j.exposure
   AND jobs.keyword_evidence(j,j.receipt,'[]')
   AND jsonb_array_length(j.receipt->'tickets')=(
     SELECT count(DISTINCT value->>'taskId') FROM jsonb_array_elements(j.receipt->'tickets'))
   AND EXISTS(SELECT FROM jobs.keyword_order original WHERE original.id=j.id AND original IS NOT DISTINCT FROM j)
 ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(proof) LOOP
   ticket:=item->'ticket';
   IF (item=jsonb_build_object('ticket',ticket,'finalUsd',item->>'finalUsd')
     AND item->>'finalUsd' ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
     AND EXISTS(SELECT FROM jsonb_array_elements(j.receipt->'tickets') t WHERE t=ticket)
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   term:=(ticket->>'id')::uuid;
   usd:=(item->>'finalUsd')::numeric;
   IF (usd>0 AND usd<(ticket->>'costUsd')::numeric
     AND EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
       WHERE i->>'id'=term::text AND i->>'unit'=term::text)
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   INSERT INTO jobs.keyword_adjustment(order_id,keyword_id,cost_usd,checked_at)
     VALUES(j.id,term,usd,at_ms) ON CONFLICT DO NOTHING;
   IF FOUND THEN added:=added+1;
   ELSIF NOT EXISTS(SELECT FROM jobs.keyword_adjustment
     WHERE order_id=j.id AND keyword_id=term AND cost_usd=usd) THEN RAISE insufficient_privilege;
   END IF;
 END LOOP;
 RETURN added;
END $$;
REVOKE ALL ON FUNCTION jobs.record_keyword_adjustments(jobs.keyword_order,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Count a shared metrics task only once. Without a verified adjustment keep
-- the original totals, including unknown costs on incomplete receipts.
CREATE FUNCTION jobs.keyword_effective_invoice(j jobs.keyword_order)
RETURNS TABLE(tickets jsonb,total_usd numeric,exposure_cents int)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH tasks AS (
   SELECT t->>'taskId' AS id,coalesce(max(a.cost_usd)::text,max(t->>'costUsd')) AS usd,
     bool_or(a.order_id IS NOT NULL) AS adjusted
   FROM jsonb_array_elements(j.receipt->'tickets') t
   LEFT JOIN jobs.keyword_adjustment a ON a.order_id=j.id AND a.keyword_id::text=t->>'id'
   GROUP BY t->>'taskId'
 )
 SELECT jsonb_agg(jsonb_build_object('taskId',id,'costUsd',usd) ORDER BY id),
   CASE WHEN bool_or(adjusted) THEN sum(usd::numeric) ELSE (j.receipt->>'costUsd')::numeric END,
   CASE WHEN bool_or(adjusted) THEN ceil(sum(usd::numeric)*(j.plan#>>'{rates,eurPerUsd}')::numeric*100)::int
     ELSE (j.receipt->>'costCents')::int END
 FROM tasks
$$;
REVOKE ALL ON FUNCTION jobs.keyword_effective_invoice(jobs.keyword_order) FROM PUBLIC,cf_app,cf_worker;
