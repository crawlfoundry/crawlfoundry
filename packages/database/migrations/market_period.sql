-- Money limits belong to the payer's calendar month, independently of
-- the provider's daily cap and the last background rollover. Previews never
-- mutate counters. billing.used keeps outstanding holds in the next month.
CREATE FUNCTION billing.market_remaining(w uuid,team uuid,customer uuid,who text,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(b.maximum::bigint-billing.used(b,at_ms))
 FROM billing.applies(w,team,customer,who) b WHERE b.unit='cents'
$$;
REVOKE ALL ON FUNCTION billing.market_remaining(uuid,uuid,uuid,text,bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.market_available_standard(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,least(
   (terms->>'dailyBudgetCents')::bigint-coalesce((
     SELECT sum(CASE WHEN o.settled_at IS NULL THEN o.price ELSE billing.market_cost(o) END)
     FROM jobs.market_order o WHERE o.workspace_id=w AND o.organization_id=team AND o.accepted_at IS NOT NULL
       AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)),0),
   CASE WHEN (terms->>'simulated')::boolean THEN (billing.reconciliation(team,at_ms)->>'availableCents')::bigint END,
   billing.market_remaining(w,team,customer,who,at_ms)
 ))
$$;

CREATE OR REPLACE FUNCTION jobs.market_available(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN terms#>>'{pricing,externalUsd}' IS NULL
   THEN jobs.market_available_standard(w,team,customer,who,terms,at_ms)
   ELSE greatest(0,least(
     billing.direct_remaining(w,team,customer,(terms->>'dailyBudgetCents')::bigint,at_ms),
     billing.market_remaining(w,team,customer,who,at_ms)
   )) END
$$;

-- The caller has verified the quote or series and locked the parents.
-- Keep wallet -> sorted budget rows -> period -> counter order. Rejecting
-- any scope rolls back the complete reservation, including the wallet.
CREATE OR REPLACE FUNCTION billing.market_reserve(j jobs.market_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; bucket text; check_ms bigint;
BEGIN
 IF j.state IS DISTINCT FROM 'quoted' OR j.accepted_at IS NOT NULL
   OR jsonb_typeof(j.plan->'simulated') IS DISTINCT FROM 'boolean' THEN RAISE check_violation; END IF;
 IF (j.plan->>'simulated')::boolean THEN
   IF NOT billing.wallet_reserve(j.organization_id,'market',j.id,j.actor,j.price,j.price,j.price_version,at_ms)
     THEN RETURN false; END IF;
 END IF;
 FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) k ON k.id=x.id
   WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   IF NOT billing.hold_counter(b,bucket,j.price) THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.market_hold(order_id,budget,"window",amount) VALUES(j.id,b.id,bucket,j.price);
 END LOOP;
 -- Waiting for a budget lock must not extend an expired approval.
 check_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.expires_at<=check_ms OR (j.plan ? 'pricing' AND j.created_at/86400000<>check_ms/86400000)
   THEN RAISE SQLSTATE 'CF001'; END IF;
 RETURN true;
EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN false;
END $$;

-- Settlement may be the first event of the month. Keep the reservation
-- through the roll and convert it once using the actual receipt cost.
CREATE OR REPLACE FUNCTION billing.market_settle(j jobs.market_order,capture integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; cost integer;
BEGIN
 IF j.accepted_at IS NULL OR capture IS NULL OR capture NOT BETWEEN 0 AND j.price
   OR (capture>0 AND j.sent_at IS NULL) THEN RAISE check_violation; END IF;
 IF (j.plan->>'simulated')::boolean THEN
   IF NOT billing.wallet_settle(j.organization_id,'market',j.id,capture,at_ms) THEN RAISE check_violation; END IF;
 END IF;
 j.charged:=capture;
 cost:=billing.market_cost(j);
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.market_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0
       WHEN h.unit='jobs' AND j.sent_at IS NOT NULL THEN 1 WHEN h.unit='cents' THEN cost ELSE 0 END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.market_hold SET settled=true WHERE order_id=j.id AND NOT settled;
END $$;
