-- Purchased balance for Connect. Runs after payment_providers.sql.
-- A purchase at a checkout has no line in the Connect bank journal. It proves
-- itself through billing.purchase_proof, as in the rest of the wallet.
DO $$
BEGIN
 -- Built on this exact definition. Any other one needs a new review.
 IF (SELECT md5(p.prosrc) FROM pg_proc p
     WHERE p.oid='billing.connect_statement(billing.connect_grant,bigint,boolean)'::regprocedure)
   IS DISTINCT FROM 'b70a3075ed6f2a9d50b698d5800a7d2f'
 THEN RAISE EXCEPTION 'Unexpected definition of billing.connect_statement'; END IF;
END $$;

-- Three rules decide.
-- 1. Bank payments for Connect must match their journal exactly. A difference
--    means that the books disagree, so nothing is sold and nothing is settled.
-- 2. An open dispute, a hold that is no refund request and any debt stop new
--    orders. An order that was already sent is still settled, at most up to
--    its reserved amount.
-- 3. Any other unproven balance does not count and locks nothing else.
CREATE OR REPLACE FUNCTION billing.connect_statement(g billing.connect_grant,at_ms bigint,settling boolean) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH statement AS (SELECT billing.reconciliation(g.organization_id,at_ms) AS state),
 funds AS (SELECT f.*,p.event_id IS NOT NULL AS bank,p.epoch,p.agreement_id,p.account_hash
   FROM billing.funding(g.organization_id) f LEFT JOIN billing.connect_payment p ON p.event_id=f.grant_id)
 SELECT CASE WHEN NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
   AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND (state->>'matched')::boolean
   AND (settling OR (state->>'debtCents')::bigint=0) AND NOT EXISTS(SELECT FROM funds f WHERE
     f.kind NOT IN ('paid','gift')
     OR (f.kind='paid' AND NOT settling AND billing.tranche_frozen(g.organization_id,f.tranche,f.blocked))
     OR (f.bank AND (f.kind<>'paid' OR f.granted_at>at_ms
       OR f.reversed<>(SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0)
         FROM billing.bank_entry b WHERE b.payment_id=f.tranche AND b.channel='connect'
         AND b.organization_id=g.organization_id AND b.kind IN ('refund','chargeback','reinstate'))
       OR ((f.available<>0 OR f.reserved<>0 OR f.blocked<>0) AND (f.epoch NOT IN (
         SELECT billing.connect_epochs(g.organization_id,g.epoch,g.account_hash))
         OR f.agreement_id IS DISTINCT FROM g.agreement_id OR f.account_hash IS DISTINCT FROM g.account_hash))
       OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=f.tranche))))
   THEN (SELECT coalesce(sum(available),0)::bigint FROM funds
       WHERE kind='paid' AND (bank OR eligible) AND granted_at<=at_ms)
     +(SELECT coalesce(sum(least(x.cents,billing.gift_remaining(x.beneficiary,at_ms))),0)::bigint FROM (
       SELECT beneficiary,sum(available) AS cents FROM funds WHERE kind='gift' AND eligible AND granted_at<=at_ms
         AND coalesce(expires_at>at_ms,true) GROUP BY beneficiary) x) END FROM statement
$$;

-- The shown reason follows the same rule: a refund the customer asked for locks
-- nothing else, an open dispute does, even with nothing left to hold.
DO $$
DECLARE target constant regprocedure:='billing.connect_stop(uuid,bigint)';
 source text:=pg_get_functiondef(target);
 before constant text:='f.blocked<>0';
BEGIN
 IF cardinality(string_to_array(source,before))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,before,'billing.tranche_frozen(team,f.tranche,f.blocked)');
END $$;

-- A reservation draws on exactly the balance that was counted above. Until now
-- a former pairing took every paid tranche, because an unproven one stopped it
-- before.
DO $$
DECLARE target constant regprocedure:='billing.wallet_reserve(uuid,text,uuid,text,integer,integer,integer,bigint)';
 source text:=pg_get_functiondef(target);
 before constant text:=$a$(approved.agreement_id IS NOT NULL AND f.kind='paid')$a$;
BEGIN
 IF cardinality(string_to_array(source,before))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,before,$b$(approved.agreement_id IS NOT NULL AND f.kind='paid'
       AND EXISTS(SELECT FROM billing.connect_payment p WHERE p.event_id=f.grant_id))$b$);
END $$;
