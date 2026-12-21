-- Separate, append-only evidence for the two live channels. A manually
-- documented Cloud receipt cannot enable a checkout or fund a Connect grant.
ALTER TABLE billing.bank_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.bank_entry TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.bank_entry FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_bank_entry BEFORE UPDATE OR DELETE ON billing.bank_entry
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- Mirror only the authenticated Connect funding path, including pre-upgrade
-- payments. Share the uniqueness constraints for bank references and evidence.
CREATE FUNCTION billing.mirror_connect_payment(p billing.connect_payment) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO billing.bank_entry(id,organization_id,epoch,channel,account_hash,payment_id,kind,basis,ledger_id,
   bank_reference,evidence_hash,gross,net,tax,fee,tax_version,at,actor)
 SELECT e.tranche,p.organization_id,p.epoch,'connect',p.account_hash,e.tranche,'payment','payment',e.id,
   p.bank_reference,p.evidence_hash,e.gross,e.cents,e.tax,e.fee,e.tax_version,e.at,e.beneficiary
 FROM billing.ledger_event e WHERE e.id=p.event_id AND e.organization_id=p.organization_id AND e.kind='paid'
$$;
REVOKE ALL ON FUNCTION billing.mirror_connect_payment(billing.connect_payment) FROM PUBLIC,cf_app,cf_worker;
DO $$ DECLARE p billing.connect_payment;
BEGIN
 FOR p IN SELECT * FROM billing.connect_payment LOOP PERFORM billing.mirror_connect_payment(p); END LOOP;
END $$;
CREATE FUNCTION billing.mirror_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.mirror_connect_payment(NEW);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.mirror_payment() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER mirror_connect_payment AFTER INSERT ON billing.connect_payment
 FOR EACH ROW EXECUTE FUNCTION billing.mirror_payment();

-- Only documented, netted reversals may change the spendable original.
-- Debt and blocked tranches freeze new orders. An existing reservation
-- still settles against its original account, returning any unused debt first.
CREATE FUNCTION billing.connect_statement(g billing.connect_grant,at_ms bigint,settling boolean) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH statement AS (SELECT billing.reconciliation(g.organization_id,at_ms) AS state),
 funds AS (SELECT f.*,p.epoch,p.agreement_id,p.account_hash
   FROM billing.funding(g.organization_id) f LEFT JOIN billing.connect_payment p ON p.event_id=f.grant_id)
 SELECT CASE WHEN NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
   AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND (state->>'matched')::boolean
   AND (settling OR (state->>'debtCents')::bigint=0) AND NOT EXISTS(SELECT FROM funds f WHERE
     f.kind<>'paid' OR f.epoch IS NULL OR f.granted_at>at_ms OR (NOT settling AND f.blocked<>0)
     OR f.reversed<>(SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0)
       FROM billing.bank_entry b WHERE b.payment_id=f.tranche AND b.channel='connect'
       AND b.organization_id=g.organization_id AND b.kind IN ('refund','chargeback','reinstate'))
     OR ((f.available<>0 OR f.reserved<>0 OR f.blocked<>0) AND (f.epoch IS DISTINCT FROM g.epoch
       OR f.agreement_id IS DISTINCT FROM g.agreement_id OR f.account_hash IS DISTINCT FROM g.account_hash))
     OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=f.tranche))
   THEN (SELECT coalesce(sum(available),0)::bigint FROM funds) END FROM statement
$$;
REVOKE ALL ON FUNCTION billing.connect_statement(billing.connect_grant,bigint,boolean) FROM PUBLIC,cf_app,cf_worker;
CREATE OR REPLACE FUNCTION billing.connect_funds(g billing.connect_grant,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_statement(g,at_ms,false)
$$;
CREATE OR REPLACE FUNCTION billing.connect_settlement_valid(g billing.connect_grant,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_statement(g,at_ms,true) IS NOT NULL
$$;

-- Preserve the existing test-only lock_book, reverse and reinstate paths.
-- This narrower path can only operate on an authenticated paid Connect lot
-- with a bank document and the locked payer. No gift or opening balance.
CREATE FUNCTION billing.post_connect_return(b billing.bank_entry,p billing.bank_entry,linked billing.bank_entry)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE f record; locked integer:=0; liquid integer; debt_part integer; verb text;
BEGIN
 SELECT * INTO STRICT f FROM billing.funding(p.organization_id) x WHERE x.grant_id=p.ledger_id AND x.kind='paid';
 IF f.tranche<>p.id OR f.granted<>p.net OR NOT EXISTS(
   SELECT FROM billing.connect_payment WHERE event_id=p.ledger_id AND organization_id=p.organization_id
     AND account_hash=p.account_hash AND epoch=p.epoch)
 THEN RAISE check_violation; END IF;
 verb:=CASE WHEN b.kind IN ('refund','chargeback') THEN 'reverse' ELSE b.kind END;
 IF NOT billing.record_event(b.organization_id,b.ledger_id,verb,p.id,b.net,b.at,linked.ledger_id,
   b.actor,gross_value=>b.gross,tax_value=>b.tax,fee_value=>b.fee,tax_code=>p.tax_version,
   fx_code=>'EUR',compulsory=>b.basis IN ('mandatory','dispute')) THEN RAISE unique_violation; END IF;
 CASE verb
 WHEN 'hold' THEN
   IF b.net>f.available THEN RAISE check_violation; END IF;
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'available','blocked',b.net);
 WHEN 'release' THEN
   IF billing.held_cents(p.organization_id,linked.ledger_id)<>b.net THEN RAISE check_violation; END IF;
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'blocked','available',b.net);
 WHEN 'reverse' THEN
   IF linked.id IS NOT NULL THEN locked:=billing.held_cents(p.organization_id,linked.ledger_id); END IF;
   IF b.net>f.granted-f.reversed OR locked> b.net OR f.blocked<>locked OR (b.basis='voluntary' AND locked<>b.net)
     THEN RAISE check_violation; END IF;
   liquid:=least(b.net-locked,f.available);
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'blocked','reversed',locked);
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'available','reversed',liquid);
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'debt','reversed',b.net-locked-liquid);
   PERFORM billing.adjust_wallet(p.organization_id,-locked-liquid);
 WHEN 'reinstate' THEN
   SELECT least(f.debt,coalesce(sum(t.cents),0)) INTO debt_part FROM billing.ledger_transfer t
    WHERE t.event_id=linked.ledger_id AND t.debit='debt' AND t.grant_id=f.grant_id;
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'reversed','debt',debt_part);
   PERFORM billing.post(p.organization_id,b.id,f.grant_id,'reversed','available',b.net-debt_part);
   PERFORM billing.adjust_wallet(p.organization_id,b.net-debt_part);
 ELSE RAISE check_violation;
 END CASE;
END $$;
REVOKE ALL ON FUNCTION billing.post_connect_return(billing.bank_entry,billing.bank_entry,billing.bank_entry)
 FROM PUBLIC,cf_app,cf_worker;

-- A single request for the remaining refundable amount can be open at a
-- time. Once spent, voluntary refunds cannot create debt. Statutory returns
-- and confirmed losses can. The document states both its own amount and the
-- resulting cumulative gross refund, so a repeated total cannot debit twice.
CREATE FUNCTION billing.check_bank_return(b billing.bank_entry,p billing.bank_entry,linked billing.bank_entry,
 cumulative integer) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior_gross bigint; prior_net bigint; latest bigint; open_hold uuid;
BEGIN
 SELECT coalesce(sum(CASE WHEN kind='reinstate' THEN -gross ELSE gross END),0),
        coalesce(sum(CASE WHEN kind='reinstate' THEN -net ELSE net END),0),max(at)
 INTO prior_gross,prior_net,latest FROM billing.bank_entry
 WHERE payment_id=p.id AND kind IN ('refund','chargeback','reinstate');
 IF b.at<greatest(p.at,latest,linked.at) OR b.tax_version<>p.tax_version OR
    (b.linked IS NOT NULL AND (linked.payment_id IS DISTINCT FROM p.id OR linked.basis<>b.basis
       OR linked.gross<>b.gross OR linked.net<>b.net)) THEN RAISE check_violation; END IF;
 SELECT h.id INTO open_hold FROM billing.bank_entry h WHERE h.payment_id=p.id AND h.kind='hold'
    AND NOT EXISTS(SELECT FROM billing.bank_entry r WHERE r.linked=h.id);
 IF b.kind IN ('release','reinstate') THEN
   IF (b.kind='release' AND (b.fee<>0 OR linked.kind IS DISTINCT FROM 'hold' OR open_hold IS DISTINCT FROM linked.id))
     OR (b.kind='reinstate' AND (linked.kind IS DISTINCT FROM 'chargeback' OR open_hold IS NOT NULL))
     THEN RAISE check_violation; END IF;
   RETURN;
 END IF;
 IF b.linked IS DISTINCT FROM open_hold OR prior_gross+b.gross>p.gross
   OR round((prior_gross+b.gross)::numeric*p.net/p.gross)<>prior_net+b.net
   OR (b.kind IN ('refund','chargeback') AND cumulative IS DISTINCT FROM prior_gross+b.gross)
   OR (b.kind='hold' AND (b.linked IS NOT NULL OR b.fee<>0 OR b.basis NOT IN ('voluntary','dispute')))
   OR (b.kind='refund' AND (b.basis NOT IN ('mandatory','voluntary') OR (b.basis='voluntary' AND b.linked IS NULL)))
   OR (b.kind='chargeback' AND b.basis<>'dispute') THEN RAISE check_violation; END IF;
END $$;
REVOKE ALL ON FUNCTION billing.check_bank_return(billing.bank_entry,billing.bank_entry,billing.bank_entry,integer)
 FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.record_bank_entry(b billing.bank_entry,cumulative integer)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE original billing.bank_entry; linked billing.bank_entry; prior billing.bank_entry;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_migrate' OR billing.test_profile() OR b.at>now_ms OR NOT EXISTS(
   SELECT FROM app.installation i JOIN app.membership m ON i.operator_id=m.user_id
   WHERE i.epoch=b.epoch AND i.enabled AND NOT i.paused AND m.organization_id=b.organization_id
     AND m.user_id=b.actor AND m.active AND m.role='owner' AND m.scope='all')
 THEN RAISE insufficient_privilege; END IF;
 IF b.channel='connect' THEN
   IF b.kind='payment' OR b.ledger_id IS DISTINCT FROM b.id THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM billing.wallet WHERE organization_id=b.organization_id FOR UPDATE;
   IF NOT FOUND OR (billing.reconciliation(b.organization_id,now_ms)->>'matched')::boolean IS NOT TRUE
     THEN RAISE check_violation; END IF;
 END IF;
 IF b.kind<>'payment' THEN
   SELECT * INTO original FROM billing.bank_entry e WHERE e.id=b.payment_id AND e.kind='payment'
     AND e.organization_id=b.organization_id AND e.epoch=b.epoch AND e.account_hash=b.account_hash
     AND e.channel=b.channel FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 ELSIF b.basis<>'payment' OR b.linked IS NOT NULL OR b.fee>b.gross THEN RAISE check_violation;
 END IF;
 SELECT * INTO prior FROM billing.bank_entry WHERE id=b.id;
 IF FOUND THEN
   IF prior IS DISTINCT FROM b THEN RAISE unique_violation; END IF;
   RETURN 'same';
 END IF;
 IF b.kind<>'payment' THEN
   SELECT * INTO linked FROM billing.bank_entry WHERE id=b.linked AND payment_id=original.id;
   PERFORM billing.check_bank_return(b,original,linked,cumulative);
   IF b.channel='connect' THEN
     PERFORM billing.post_connect_return(b,original,linked);
     IF (billing.reconciliation(b.organization_id,now_ms)->>'matched')::boolean IS NOT TRUE
       THEN RAISE check_violation; END IF;
   END IF;
 END IF;
 INSERT INTO billing.bank_entry SELECT b.*;
 RETURN 'recorded';
END $$;
REVOKE ALL ON FUNCTION billing.record_bank_entry(billing.bank_entry,integer) FROM PUBLIC,cf_app,cf_worker;
