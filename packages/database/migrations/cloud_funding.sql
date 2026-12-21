-- Separate live business approval from a bank statement and from supplier
-- authorization. All actual amounts remain in the existing EUR ledger.
ALTER TABLE billing.cloud_approval FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.cloud_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.cloud_approval TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.cloud_entry TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.cloud_approval,billing.cloud_entry FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_cloud_entry BEFORE UPDATE OR DELETE ON billing.cloud_entry
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE FUNCTION billing.protect_cloud_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR to_jsonb(OLD)-'revoked_at' IS DISTINCT FROM to_jsonb(NEW)-'revoked_at' THEN RAISE check_violation; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.protect_cloud_approval() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_cloud_terms BEFORE UPDATE OR DELETE ON billing.cloud_approval
 FOR EACH ROW EXECUTE FUNCTION billing.protect_cloud_approval();

-- Dedicated Cloud only. Neither a test balance nor a historical import,
-- gift, Connect grant or payment from a different account may qualify.
CREATE FUNCTION billing.cloud_installation(team uuid,installation_epoch uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT billing.test_profile() AND EXISTS(SELECT FROM app.installation i
    WHERE i.enabled AND NOT i.paused AND i.service_mode='cloud' AND i.epoch=installation_epoch)
   AND NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo')
   AND NOT EXISTS(SELECT FROM billing.connect_grant g WHERE g.organization_id=team)
$$;
CREATE FUNCTION billing.cloud_funds(a billing.cloud_approval,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH funds AS MATERIALIZED(SELECT f.*,b.channel,b.epoch,b.account_hash,b.net,
    prior.account_id,prior.organization_id
   FROM billing.funding(a.organization_id) f
   LEFT JOIN billing.cloud_entry c ON c.ledger_id=f.grant_id AND c.organization_id=a.organization_id
   LEFT JOIN billing.cloud_approval prior ON prior.id=c.approval_id
   LEFT JOIN billing.bank_entry b ON b.id=c.bank_id AND b.kind='payment' AND b.id=f.tranche
     AND b.organization_id=a.organization_id AND b.at=f.granted_at AND b.at>=prior.issued_at
     AND b.at<prior.expires_at AND b.epoch=prior.epoch AND b.account_hash=prior.account_hash),
 state AS (SELECT billing.reconciliation(a.organization_id,at_ms) s)
 SELECT CASE WHEN billing.cloud_installation(a.organization_id,a.epoch)
   AND (s->>'matched')::boolean AND (s->>'debtCents')::bigint=0 AND NOT EXISTS(
    SELECT FROM funds f WHERE f.kind<>'paid' OR f.channel IS DISTINCT FROM 'cloud' OR f.blocked<>0
      OR f.granted_at>at_ms OR f.granted<>f.net OR f.epoch IS DISTINCT FROM a.epoch
      OR f.reversed<>(SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0)
        FROM billing.bank_entry b WHERE b.payment_id=f.tranche AND b.channel='cloud'
        AND b.organization_id=a.organization_id AND b.kind IN ('refund','chargeback','reinstate'))
      OR EXISTS(SELECT FROM billing.checkout WHERE id=f.tranche)
      OR f.account_hash IS DISTINCT FROM a.account_hash OR f.account_id IS DISTINCT FROM a.account_id
      OR f.organization_id IS DISTINCT FROM a.organization_id)
   THEN (SELECT coalesce(sum(f.available),0)::bigint FROM funds f) END FROM state
$$;
CREATE FUNCTION billing.cloud_active(a billing.cloud_approval,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id IS NOT NULL AND a.revoked_at IS NULL AND at_ms>=a.issued_at AND at_ms<a.expires_at
   AND billing.cloud_installation(a.organization_id,a.epoch)
   AND EXISTS(SELECT FROM app.membership m JOIN app.installation i ON i.operator_id=m.user_id AND i.epoch=a.epoch
     WHERE m.organization_id=a.organization_id AND m.user_id=a.approver AND m.active AND m.role='owner'
       AND m.scope='all' AND m.incarnation=a.incarnation)
$$;
REVOKE ALL ON FUNCTION billing.cloud_installation(uuid,uuid),billing.cloud_funds(billing.cloud_approval,bigint),
 billing.cloud_active(billing.cloud_approval,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.approve_cloud(a billing.cloud_approval) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.cloud_approval;
BEGIN
 IF session_user<>'cf_migrate' OR NOT billing.cloud_installation(a.organization_id,a.epoch)
   OR a.agreement_hash IN (a.legal_hash,a.tax_hash) OR a.legal_hash=a.tax_hash
   OR a.revoked_at IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT m.incarnation INTO STRICT a.incarnation FROM app.membership m JOIN app.installation i ON i.operator_id=m.user_id
  WHERE m.organization_id=a.organization_id AND m.user_id=a.approver AND m.active AND m.role='owner'
    AND m.scope='all' AND i.epoch=a.epoch FOR SHARE OF m,i;
 PERFORM FROM billing.wallet WHERE organization_id=a.organization_id FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM billing.cloud_approval WHERE id=a.id;
 IF FOUND THEN
   a.issued_at:=prior.issued_at;
   IF a IS DISTINCT FROM prior THEN RAISE unique_violation; END IF;
   RETURN 'same';
 END IF;
 a.issued_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT billing.cloud_active(a,a.issued_at) OR billing.cloud_funds(a,a.issued_at) IS NULL
   THEN RAISE check_violation; END IF;
 INSERT INTO billing.cloud_approval SELECT a.*;
 RETURN 'approved';
END $$;
REVOKE ALL ON FUNCTION billing.approve_cloud(billing.cloud_approval) FROM PUBLIC,cf_app,cf_worker;

-- Fresh, individually confirmed documents only. A receipt that was already
-- in the journal before this transaction can only replay an existing credit.
CREATE FUNCTION billing.credit_cloud(gid uuid,b billing.bank_entry) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a billing.cloud_approval; stamp bigint; before_balance bigint; result text; op uuid;
BEGIN
 IF session_user<>'cf_migrate' OR b.channel IS DISTINCT FROM 'cloud' OR b.kind IS DISTINCT FROM 'payment'
    OR b.ledger_id IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT a FROM billing.cloud_approval WHERE id=gid AND organization_id=b.organization_id
   AND epoch=b.epoch AND account_hash=b.account_hash AND approver=b.actor AND tax_version=b.tax_version FOR SHARE;
 PERFORM FROM billing.wallet WHERE organization_id=b.organization_id FOR UPDATE;
 stamp:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT billing.cloud_active(a,stamp) OR b.at<a.issued_at OR EXISTS(SELECT FROM billing.checkout WHERE id=b.id)
   THEN RAISE insufficient_privilege; END IF;
 before_balance:=billing.cloud_funds(a,stamp);
 IF before_balance IS NULL THEN RAISE check_violation; END IF;
 result:=billing.record_bank_entry(b,NULL);
 IF result='same' THEN
   IF NOT EXISTS(SELECT FROM billing.cloud_entry WHERE bank_id=b.id AND approval_id=gid)
     THEN RAISE unique_violation; END IF;
   RETURN result;
 END IF;
 op:=gen_random_uuid();
 PERFORM billing.record_event(b.organization_id,op,'paid',b.id,b.net,b.at,NULL,b.actor,NULL,a.price_version,
   b.gross,b.tax,b.fee,b.tax_version,'EUR');
 INSERT INTO billing.cloud_entry(bank_id,organization_id,approval_id,ledger_id) VALUES(b.id,b.organization_id,gid,op);
 PERFORM billing.post(b.organization_id,op,op,'source','available',b.net);
 PERFORM billing.adjust_wallet(b.organization_id,b.net);
 IF billing.cloud_funds(a,stamp) IS DISTINCT FROM before_balance+b.net THEN RAISE check_violation; END IF;
 RETURN 'credited';
END $$;
REVOKE ALL ON FUNCTION billing.credit_cloud(uuid,billing.bank_entry) FROM PUBLIC,cf_app,cf_worker;

-- The public app predicate needs an authorized workspace. Workers cannot
-- probe a customer by tariff card and only check their bound order below.
CREATE FUNCTION billing.cloud_enabled(team uuid,account_id uuid,version integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND $1=app.config('org')::uuid AND app.module_site('keywords',false) IS NOT NULL
   AND EXISTS(SELECT FROM billing.cloud_approval a,
     LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
     WHERE a.organization_id=$1 AND a.account_id=$2 AND a.price_version=$3 AND a.epoch::text=app.config('epoch')
       AND billing.cloud_active(a,t.stamp) AND billing.cloud_funds(a,t.stamp) IS NOT NULL),false)
$$;
REVOKE ALL ON FUNCTION billing.cloud_enabled(uuid,uuid,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.cloud_enabled(uuid,uuid,integer) TO cf_app;

CREATE FUNCTION billing.cloud_quote_valid(j jobs.keyword_order,a billing.cloud_approval,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.organization_id=a.organization_id AND j.epoch=a.epoch AND j.price_version=a.price_version
   AND j.created_at>=a.issued_at AND j.price>0 AND j.campaign_id IS NULL
   AND j.plan#>>'{rates,accountId}'=a.account_id::text AND j.plan#>>'{rates,priceVersion}'=a.price_version::text
   AND j.plan#>>'{quote,priceVersion}'=a.price_version::text AND j.plan#>>'{quote,maximumCents}'=j.price::text
   AND j.plan#>>'{quote,kind}'='metrics' AND j.plan#>>'{quote,channel}'='cloud' AND j.plan#>>'{rates,channel}'='cloud'
   AND j.plan#>'{rates,direct}' IS NULL AND j.plan#>'{rates,connectTest}' IS NULL
   AND j.plan#>'{rates,simulated}'='false'::jsonb AND j.plan#>'{quote,simulated}'='false'::jsonb
   AND (j.plan#>>'{rates,validUntil}')::bigint>at_ms AND billing.cloud_active(a,at_ms),false)
$$;

CREATE FUNCTION billing.cloud_order_enabled(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.cloud_approval a JOIN billing.ledger_event r ON r.organization_id=a.organization_id,
   LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
   WHERE a.organization_id=j.organization_id AND r.kind='reserve' AND r.source='keyword' AND r.source_id=j.id
     AND r.beneficiary=j.actor AND r.price_version=j.price_version AND r.cents=j.price AND r.at=j.accepted_at
     AND j.settled_at IS NULL AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id)
     AND billing.cloud_quote_valid(j,a,t.stamp) AND billing.cloud_funds(a,t.stamp) IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION billing.cloud_order_enabled(jobs.keyword_order),
 billing.cloud_quote_valid(jobs.keyword_order,billing.cloud_approval,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.keyword_reserve_direct(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a billing.cloud_approval; stamp bigint; prior billing.ledger_event;
 op uuid:=gen_random_uuid(); remaining integer:=j.price; lot record; used integer;
BEGIN
 IF j.price=0 THEN RETURN true; END IF;
 IF billing.test_profile() OR j.plan#>>'{quote,channel}' IS DISTINCT FROM 'cloud' THEN
   RETURN billing.wallet_reserve(j.organization_id,'keyword',j.id,j.actor,j.price,j.price,j.price_version,at_ms);
 END IF;
 IF session_user<>'cf_app' OR j.actor IS DISTINCT FROM app.config('actor')
   OR j.workspace_id IS DISTINCT FROM app.module_site('keywords',true)
   OR j.organization_id::text IS DISTINCT FROM app.config('org') OR j.epoch::text IS DISTINCT FROM app.config('epoch')
   THEN RETURN false; END IF;
 SELECT * INTO a FROM billing.cloud_approval WHERE organization_id=j.organization_id AND revoked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=j.organization_id FOR UPDATE;
 stamp:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR NOT billing.cloud_quote_valid(j,a,stamp) OR at_ms<j.created_at OR at_ms>=j.expires_at
   THEN RETURN false; END IF;
 SELECT * INTO prior FROM billing.ledger_event WHERE organization_id=j.organization_id AND kind='reserve'
   AND source='keyword' AND source_id=j.id;
 IF FOUND THEN
   IF (prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (j.price,at_ms,j.actor,j.price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 IF coalesce(billing.cloud_funds(a,stamp),0)<j.price THEN RETURN false; END IF;
 PERFORM billing.record_event(j.organization_id,op,'reserve',NULL,j.price,at_ms,
   person=>j.actor,version=>j.price_version,origin=>'keyword',ref=>j.id);
 FOR lot IN SELECT * FROM billing.funding(j.organization_id) f WHERE f.available>0 AND f.kind='paid'
   ORDER BY f.granted_at,f.grant_id LOOP
   used:=least(lot.available,remaining);
   PERFORM billing.post(j.organization_id,op,lot.grant_id,'available','reserved',used);
   remaining:=remaining-used;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(j.organization_id,0,j.price);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION billing.keyword_reserve_direct(jobs.keyword_order,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Extract the common allocation/debt algorithm from connect_funding.sql.
-- The old entry point keeps its original locks, including the test fence.
CREATE FUNCTION billing.post_settlement(team uuid,origin text,reference_id uuid,capture integer,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE reservation billing.ledger_event; recorded int; previous_at bigint; charge uuid:=gen_random_uuid();
 refund uuid:=gen_random_uuid(); g record; remaining integer:=capture; used integer; unused integer;
 retired integer:=0; repayment integer; expired boolean;
BEGIN
 SELECT * INTO reservation FROM billing.ledger_event e WHERE e.organization_id=team
   AND e.kind='reserve' AND e.source=origin AND e.source_id=reference_id;
 IF NOT FOUND OR capture IS NULL OR capture NOT BETWEEN 0 AND reservation.cents
   OR at_ms IS NULL OR at_ms<reservation.at THEN RAISE check_violation; END IF;
 SELECT coalesce(sum(e.cents) FILTER(WHERE e.kind='capture'),0),max(e.at)
   INTO recorded,previous_at FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.link=reservation.id AND e.kind IN ('capture','return');
 IF previous_at IS NOT NULL THEN
   IF recorded<>capture OR previous_at<>at_ms THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 IF capture>0 THEN
   PERFORM billing.record_event(team,charge,'capture',NULL,capture,at_ms,reservation.id,
     reservation.beneficiary,version=>reservation.price_version,origin=>origin,ref=>reference_id);
 END IF;
 IF capture<reservation.cents THEN
   PERFORM billing.record_event(team,refund,'return',NULL,reservation.cents-capture,at_ms,reservation.id,
     reservation.beneficiary,version=>reservation.price_version,origin=>origin,ref=>reference_id);
 END IF;
 -- Consume the same gift-first/FIFO allocation that was actually reserved.
 FOR g IN SELECT f.*,t.cents AS bound FROM billing.ledger_transfer t JOIN billing.funding(team) f ON t.grant_id=f.grant_id
     WHERE t.event_id=reservation.id
     ORDER BY (f.kind='gift') DESC,f.expires_at NULLS LAST,f.granted_at,f.grant_id LOOP
   IF g.reserved<g.bound THEN RAISE check_violation; END IF;
   used:=least(remaining,g.bound);
   remaining:=remaining-used;
   unused:=g.bound-used;
   PERFORM billing.post(team,charge,g.grant_id,'reserved','consumed',used);
   -- A chargeback during an open order cannot resurrect the refunded cents.
   -- If the dispute is still open, funding.eligible keeps returned amounts
   -- frozen on this very purchase until the outcome is known.
   repayment:=least(unused,g.debt);
   expired:=g.expires_at<=at_ms;
   PERFORM billing.post(team,refund,g.grant_id,'reserved','debt',repayment);
   PERFORM billing.post(team,refund,g.grant_id,'reserved',CASE WHEN expired THEN 'expired' ELSE 'available' END,unused-repayment);
   retired:=retired+CASE WHEN expired THEN unused ELSE repayment END;
 END LOOP;
 IF remaining<>0 THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(team,-capture-retired,-reservation.cents);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION billing.post_settlement(uuid,text,uuid,integer,bigint) FROM PUBLIC,cf_app,cf_worker;
CREATE OR REPLACE FUNCTION billing.wallet_settle(team uuid,origin text,reference_id uuid,capture integer,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF origin='connect' AND NOT billing.test_profile() THEN
   IF billing.connect_settlement_valid(billing.connect_lock(team,reference_id),floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
     IS NOT TRUE THEN RAISE check_violation; END IF;
 ELSE PERFORM billing.lock_book(team); END IF;
 RETURN billing.post_settlement(team,origin,reference_id,capture,at_ms);
END $$;

-- Settle only this exact reservation, including after revocation, dispute
-- or expiry. Those conditions must prevent a new purchase, never erase one.
CREATE OR REPLACE FUNCTION billing.keyword_settle_direct(j jobs.keyword_order,capture integer,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000); matched bigint;
BEGIN
 IF j.price=0 THEN RETURN capture=0; END IF;
 IF billing.test_profile() OR j.plan#>>'{quote,channel}' IS DISTINCT FROM 'cloud' THEN
   RETURN billing.wallet_settle(j.organization_id,'keyword',j.id,capture,at_ms);
 END IF;
 PERFORM FROM billing.wallet WHERE organization_id=j.organization_id FOR UPDATE;
 IF NOT FOUND OR NOT billing.cloud_installation(j.organization_id,j.epoch)
   OR (billing.reconciliation(j.organization_id,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
 SELECT sum(t.cents) INTO matched FROM billing.ledger_event r
   JOIN billing.ledger_transfer t ON t.event_id=r.id AND t.debit='available' AND t.credit='reserved'
   JOIN billing.cloud_entry c ON c.ledger_id=t.grant_id AND c.organization_id=r.organization_id
   JOIN billing.cloud_approval a ON a.id=c.approval_id AND a.organization_id=r.organization_id
   WHERE r.organization_id=j.organization_id AND r.kind='reserve' AND r.source='keyword' AND r.source_id=j.id
     AND r.beneficiary=j.actor AND r.price_version=j.price_version AND r.cents=j.price AND r.at=j.accepted_at
     AND a.epoch=j.epoch AND a.account_id::text=j.plan#>>'{rates,accountId}';
 IF matched IS DISTINCT FROM j.price THEN RAISE check_violation; END IF;
 RETURN billing.post_settlement(j.organization_id,'keyword',j.id,capture,at_ms);
END $$;
REVOKE ALL ON FUNCTION billing.keyword_settle_direct(jobs.keyword_order,integer,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Both channels use the same validated, immutable bank journal. The two
-- posting entry points authenticate the original purchase independently.
CREATE FUNCTION billing.post_paid_return(b billing.bank_entry,p billing.bank_entry,linked billing.bank_entry)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE f record; locked integer:=0; liquid integer; debt_part integer; verb text;
BEGIN
 SELECT * INTO STRICT f FROM billing.funding(p.organization_id) x WHERE x.grant_id=p.ledger_id AND x.kind='paid';
 IF f.tranche<>p.id OR f.granted<>p.net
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
REVOKE ALL ON FUNCTION billing.post_paid_return(billing.bank_entry,billing.bank_entry,billing.bank_entry) FROM PUBLIC,cf_app,cf_worker;
CREATE OR REPLACE FUNCTION billing.post_connect_return(b billing.bank_entry,p billing.bank_entry,linked billing.bank_entry)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(
   SELECT FROM billing.connect_payment WHERE event_id=p.ledger_id AND organization_id=p.organization_id
     AND account_hash=p.account_hash AND epoch=p.epoch)
 THEN RAISE check_violation; END IF;
 PERFORM billing.post_paid_return(b,p,linked);
END $$;

ALTER FUNCTION billing.record_bank_entry(billing.bank_entry,integer) RENAME TO journal_bank_entry;
CREATE FUNCTION billing.record_bank_entry(b billing.bank_entry,cumulative integer)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text; payment billing.bank_entry; linked billing.bank_entry; binding billing.cloud_entry;
 stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF b.channel<>'cloud' OR b.kind='payment' THEN RETURN billing.journal_bank_entry(b,cumulative); END IF;
 PERFORM FROM billing.wallet WHERE organization_id=b.organization_id FOR UPDATE;
 result:=billing.journal_bank_entry(b,cumulative);
 SELECT * INTO binding FROM billing.cloud_entry WHERE bank_id=b.payment_id AND organization_id=b.organization_id;
 IF NOT FOUND OR result='same' THEN RETURN result; END IF;
 IF NOT billing.cloud_installation(b.organization_id,b.epoch)
   OR (billing.reconciliation(b.organization_id,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
 SELECT * INTO STRICT payment FROM billing.bank_entry WHERE id=b.payment_id;
 payment.ledger_id:=binding.ledger_id;
 b.ledger_id:=b.id;
 IF b.linked IS NOT NULL THEN
   SELECT * INTO STRICT linked FROM billing.bank_entry WHERE id=b.linked;
   SELECT ledger_id INTO STRICT linked.ledger_id FROM billing.cloud_entry WHERE bank_id=b.linked
     AND approval_id=binding.approval_id AND organization_id=b.organization_id;
 END IF;
 PERFORM billing.post_paid_return(b,payment,linked);
 INSERT INTO billing.cloud_entry(bank_id,organization_id,approval_id,ledger_id)
   VALUES(b.id,b.organization_id,binding.approval_id,b.ledger_id);
 IF (billing.reconciliation(b.organization_id,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION billing.record_bank_entry(billing.bank_entry,integer) FROM PUBLIC,cf_app,cf_worker;
