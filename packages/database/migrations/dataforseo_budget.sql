-- One direct-account allowance per customer and workspace, across both kinds
-- of order. Use the existing orders as the ledger. Changing keys or restoring
-- under a new epoch must not reset spend. Uncertain invoices stay committed.
-- One amount for both the workspace allowance and the organization counter.
-- A stale worker can add evidence to an unresolved order. Only final review
-- releases the difference between the original hold and a smaller invoice.
CREATE FUNCTION billing.keyword_commitment(j jobs.keyword_order) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.settled_at IS NULL OR j.state='unresolved'
       THEN greatest(j.exposure,(j.receipt->>'costCents')::bigint)
     WHEN j.sent_at IS NOT NULL THEN coalesce((j.receipt->>'costCents')::bigint,j.exposure)
     ELSE 0 END
$$;
REVOKE ALL ON FUNCTION billing.keyword_commitment(jobs.keyword_order) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.direct_consumption() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE billing.counter c SET consumed=least(2147483647,c.consumed::bigint+
     CASE WHEN NEW.plan#>'{rates,direct}' IS NOT NULL THEN billing.keyword_commitment(NEW)
          ELSE coalesce((NEW.receipt->>'costCents')::bigint,h.amount) END)
   FROM billing.keyword_hold h JOIN billing.budget b ON h.budget=b.id
   WHERE h.order_id=NEW.id AND h.settled AND c.budget=b.id AND c."window"=h."window"
     AND b.kind='organization' AND b.subject=NEW.organization_id::text AND b.unit='cents' AND b.period='daily';
 RETURN NEW;
END $$;

CREATE FUNCTION billing.direct_remaining(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH commitments AS (
   SELECT billing.keyword_commitment(k) AS amount
   FROM jobs.keyword_order k
   WHERE k.workspace_id=w AND k.organization_id=team AND k.customer_id=customer
     AND k.plan#>>'{quote,channel}'='selfhost' AND k.plan#>'{rates,direct}' IS NOT NULL
     AND k.accepted_at IS NOT NULL
     AND (k.accepted_at/86400000=at_ms/86400000 OR k.settled_at IS NULL OR k.state='unresolved')
   UNION ALL
   SELECT CASE WHEN m.settled_at IS NULL OR m.state='unresolved'
       THEN greatest(m.price,(m.receipt->>'chargedCents')::bigint)
     ELSE billing.market_cost(m) END
   FROM jobs.market_order m
   WHERE m.workspace_id=w AND m.organization_id=team AND m.customer_id=customer
     AND m.plan#>>'{pricing,externalUsd}' IS NOT NULL AND m.accepted_at IS NOT NULL
     AND (m.accepted_at/86400000=at_ms/86400000 OR m.settled_at IS NULL OR m.state='unresolved')
 )
 SELECT greatest(0,cap-coalesce(sum(amount),0))::bigint FROM commitments
$$;

-- Each admission path already holds billing.lock_parents (wallet and workspace
-- FOR UPDATE) until the order and queue row commit. Preview never locks or posts.
CREATE FUNCTION jobs.keyword_direct_allowed(w uuid,team uuid,customer uuid,terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN terms#>'{rates,simulated}'='true'::jsonb AND terms#>'{quote,simulated}'='true'::jsonb
   THEN true
   ELSE (terms#>'{rates,simulated}'='false'::jsonb AND terms#>'{quote,simulated}'='false'::jsonb
    AND terms#>>'{rates,channel}'='selfhost' AND terms#>>'{quote,channel}'='selfhost'
    AND terms#>>'{rates,direct,organizationId}'=team::text
    AND terms#>>'{rates,direct,workspaceId}'=w::text
    AND terms#>>'{rates,direct,customerId}'=customer::text
    AND pg_input_is_valid(terms#>>'{rates,direct,grantId}','uuid')
    AND EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.organization_id=team AND a.customer_id=customer)) IS TRUE
   END
$$;

ALTER FUNCTION jobs.market_available(uuid,uuid,uuid,text,jsonb,bigint) RENAME TO market_available_standard;
CREATE FUNCTION jobs.market_available(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN terms#>>'{pricing,externalUsd}' IS NULL
   THEN jobs.market_available_standard(w,team,customer,who,terms,at_ms)
   ELSE greatest(0,least(
     billing.direct_remaining(w,team,customer,(terms->>'dailyBudgetCents')::bigint,at_ms),
     (SELECT min(CASE WHEN b.unit='cents' THEN b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0)
        WHEN coalesce(c.reserved,0)::bigint+coalesce(c.consumed,0)>=b.maximum THEN 0 END)
      FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
        AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END WHERE b.unit<>'pages')
   )) END
$$;

ALTER FUNCTION jobs.reserve_keywords(jobs.keyword_order,uuid,boolean,bigint) RENAME TO reserve_keyword_limits;
CREATE FUNCTION jobs.reserve_keywords(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT jobs.keyword_direct_allowed(j.workspace_id,j.organization_id,j.customer_id,j.plan) THEN
   RETURN 'conflict';
 END IF;
 IF admit AND j.plan#>>'{quote,channel}'='selfhost' AND j.plan#>'{rates,direct}' IS NOT NULL THEN
   admit:=billing.direct_remaining(j.workspace_id,j.organization_id,j.customer_id,
     (j.plan#>>'{rates,riskLimitCents}')::bigint,at_ms)>=j.exposure;
 END IF;
 -- Retain the rolling risk cap, all budget counters and idempotent denial.
 RETURN jobs.reserve_keyword_limits(j,idem,admit,at_ms);
END $$;
REVOKE ALL ON FUNCTION billing.direct_remaining(uuid,uuid,uuid,bigint,bigint),
 jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb),
 jobs.market_available(uuid,uuid,uuid,text,jsonb,bigint),jobs.reserve_keywords(jobs.keyword_order,uuid,boolean,bigint)
 FROM PUBLIC,cf_app,cf_worker;
