-- A transfer receipt authenticates a specific paid tranche on the existing
-- double-entry wallet. No web role can create, edit or remove one.
ALTER TABLE billing.connect_payment FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_payment TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.connect_payment FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_connect_payment BEFORE UPDATE OR DELETE ON billing.connect_payment
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- Bind approval to the operator's mounted written agreement. The account hash
-- is a private server-side field and never part of a customer-supplied request.
-- Persist the original five-minute challenge across processes. An unredeemed
-- row grants no access. Its upper limit is replaced by the signed consent.
CREATE FUNCTION billing.connect_issue(team uuid,stamp text,revision integer,terms jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; g billing.connect_grant; at_ms bigint; permit jsonb:=terms->'permit';
BEGIN
 m:=app.lock_org(team,stamp,revision);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF billing.test_profile() OR m.role IS DISTINCT FROM 'owner'
    OR NOT EXISTS(SELECT FROM app.installation WHERE operator_id=m.user_id AND enabled)
    OR (terms->>'service'='keyword-metrics' AND (terms->>'priceVersion')::int>=2
       AND (permit->>'validUntil')::bigint>at_ms AND pg_input_is_valid(permit->>'reference','uuid')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_grant AS p(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
   price_version,daily_limit,issued_at,expires_at,agreement_id,agreement_until)
 VALUES((terms->>'id')::uuid,'local',team,m.user_id,m.incarnation,app.config('epoch')::uuid,
   (terms->>'installation')::uuid,terms->>'keyHash',(terms->>'priceVersion')::int,500,at_ms,at_ms+86400000,
   (permit->>'reference')::uuid,(permit->>'validUntil')::bigint)
 ON CONFLICT(id) DO UPDATE SET
   issued_at=CASE WHEN at_ms>=p.issued_at+300000 THEN at_ms ELSE p.issued_at END,
   expires_at=CASE WHEN at_ms>=p.issued_at+300000 THEN at_ms+86400000 ELSE p.expires_at END
 WHERE p.side='local' AND p.revoked_at IS NULL AND p.redeemed_at IS NULL
   AND (p.organization_id,p.approver,p.incarnation,p.epoch,p.installation,p.key_hash,p.price_version,p.agreement_id,p.agreement_until)
     =(excluded.organization_id,excluded.approver,excluded.incarnation,excluded.epoch,excluded.installation,
       excluded.key_hash,excluded.price_version,excluded.agreement_id,excluded.agreement_until)
 RETURNING * INTO g;
 RETURN g.issued_at;
END $$;
REVOKE ALL ON FUNCTION billing.connect_issue(uuid,text,integer,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_issue(uuid,text,integer,jsonb) TO cf_app;

ALTER FUNCTION billing.connect_manage(uuid,text,integer,text,text,jsonb) RENAME TO connect_manage_grant;
REVOKE ALL ON FUNCTION billing.connect_manage_grant(uuid,text,integer,text,text,jsonb) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION billing.connect_manage(team uuid,stamp text,revision integer,role_name text,action text,terms jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ok boolean; permit jsonb:=terms->'permit'; m app.membership; g billing.connect_grant; at_ms bigint;
BEGIN
 IF role_name='local' AND action IN ('verify','activate') AND NOT billing.test_profile() THEN
   m:=app.lock_org(team,stamp,revision);
   SELECT * INTO g FROM billing.connect_grant WHERE id=(terms->>'id')::uuid AND side='local'
     AND organization_id=team AND approver=m.user_id AND incarnation=m.incarnation FOR UPDATE;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   IF NOT FOUND OR (m.role='owner' AND billing.connect_valid(g) AND at_ms<g.issued_at+300000
      AND terms->>'service'='keyword-metrics' AND (terms->>'priceVersion')::int=g.price_version
      AND terms->>'keyHash'=g.key_hash AND (terms->>'installation')::uuid=g.installation
      AND (terms->>'issuedAt')::bigint=g.issued_at AND (terms->>'expiresAt')::bigint=g.expires_at
      AND (permit->>'reference')::uuid=g.agreement_id AND (permit->>'validUntil')::bigint=g.agreement_until
      AND (terms->>'dailyLimit')::integer BETWEEN 1 AND 500
      AND (g.redeemed_at IS NULL OR g.daily_limit=(terms->>'dailyLimit')::integer)) IS NOT TRUE
   THEN RETURN false; END IF;
   IF action='activate' AND g.redeemed_at IS NULL THEN
     UPDATE billing.connect_grant SET redeemed_at=at_ms,daily_limit=(terms->>'dailyLimit')::integer WHERE id=g.id;
   END IF;
   RETURN true;
 END IF;
 ok:=billing.connect_manage_grant(team,stamp,revision,role_name,action,terms-'permit');
 IF ok AND action IN ('approve','activate') AND NOT billing.test_profile() THEN
   IF (pg_input_is_valid(permit->>'reference','uuid') AND
       (permit->>'validUntil')::bigint>floor(extract(epoch FROM clock_timestamp())*1000)
       AND (role_name='local' OR permit->>'accountHash'~'^[0-9a-f]{64}$')) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
   UPDATE billing.connect_grant SET agreement_id=(permit->>'reference')::uuid,
     agreement_until=(permit->>'validUntil')::bigint,account_hash=permit->>'accountHash'
     WHERE id=(terms->>'id')::uuid AND side=role_name AND organization_id=team
       AND (agreement_id IS NULL OR (agreement_id=(permit->>'reference')::uuid
         AND agreement_until=(permit->>'validUntil')::bigint AND account_hash=permit->>'accountHash'));
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN ok;
END $$;
REVOKE ALL ON FUNCTION billing.connect_manage(uuid,text,integer,text,text,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_manage(uuid,text,integer,text,text,jsonb) TO cf_app;

ALTER FUNCTION billing.connect_valid(billing.connect_grant) RENAME TO connect_grant_current;
CREATE FUNCTION billing.connect_valid(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_grant_current(g) AND (g.price_version=1 OR (
   g.agreement_id IS NOT NULL AND g.agreement_until>floor(extract(epoch FROM statement_timestamp())*1000)
   AND (g.side='local' OR g.account_hash IS NOT NULL)))
$$;
REVOKE ALL ON FUNCTION billing.connect_valid(billing.connect_grant) FROM PUBLIC,cf_app,cf_worker;

-- NULL means the payer must be reconciled before further funding or spending.
-- No mix of unproven, restored, simulated, gift or opening balances is eligible,
-- even when the projected wallet would have covered the requested charge.
CREATE FUNCTION billing.connect_funds(g billing.connect_grant,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH statement AS (SELECT billing.reconciliation(g.organization_id,at_ms) AS state),
 funds AS (SELECT f.*,p.epoch,p.agreement_id,p.account_hash
   FROM billing.funding(g.organization_id) f LEFT JOIN billing.connect_payment p ON p.event_id=f.grant_id)
 SELECT CASE WHEN NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
   AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND (state->>'matched')::boolean
   AND (state->>'debtCents')::bigint=0 AND NOT EXISTS(SELECT FROM funds f WHERE
     f.kind<>'paid' OR f.epoch IS NULL OR f.granted_at>at_ms OR f.blocked<>0 OR f.reversed<>0
     OR ((f.available<>0 OR f.reserved<>0) AND (f.epoch IS DISTINCT FROM g.epoch
       OR f.agreement_id IS DISTINCT FROM g.agreement_id OR f.account_hash IS DISTINCT FROM g.account_hash))
     OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=f.tranche))
   THEN (SELECT coalesce(sum(available),0)::bigint FROM funds) END FROM statement
$$;
REVOKE ALL ON FUNCTION billing.connect_funds(billing.connect_grant,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.connect_settlement_valid(g billing.connect_grant,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_funds(g,at_ms) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION billing.connect_settlement_valid(billing.connect_grant,bigint) FROM PUBLIC,cf_app,cf_worker;

-- An operator records the bank's settled EUR transaction after comparing
-- it with the original statement. No opening balance or projected total is imported.
CREATE FUNCTION billing.connect_credit(team uuid,installation_epoch uuid,gid uuid,agreement uuid,
  payment uuid,reference_hash text,evidence text,currency text,net_cents integer,gross_cents integer,
  tax_cents integer,fee_cents integer,tax_code text,received_at bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; op uuid; at_ms bigint; before_balance bigint;
BEGIN
 IF session_user<>'cf_migrate' OR billing.test_profile() OR currency IS DISTINCT FROM 'EUR'
    OR payment IS NULL OR (net_cents>0 AND gross_cents::bigint=net_cents::bigint+tax_cents
      AND tax_cents>=0 AND fee_cents BETWEEN 0 AND gross_cents AND length(trim(tax_code)) BETWEEN 1 AND 100
      AND reference_hash~'^[0-9a-f]{64}$' AND evidence~'^[0-9a-f]{64}$' AND evidence<>reference_hash) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND organization_id=team AND epoch=installation_epoch
   AND agreement_id=agreement AND side='cloud' AND price_version>1 AND redeemed_at IS NOT NULL
   AND revoked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation WHERE epoch=installation_epoch AND enabled AND NOT paused FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=g.approver
    AND active AND role='owner' AND incarnation=g.incarnation FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF (at_ms<least(g.agreement_until,g.expires_at) AND received_at BETWEEN g.redeemed_at AND at_ms) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 before_balance:=billing.connect_funds(g,at_ms);
 IF before_balance IS NULL OR EXISTS(SELECT FROM billing.checkout WHERE id=payment) THEN RAISE check_violation; END IF;
 op:=left(encode(sha256(convert_to(jsonb_build_array('connect.eur/v1',payment)::text,'UTF8')),'hex'),32)::uuid;
 IF billing.record_event(team,op,'paid',payment,net_cents,received_at,NULL,g.approver,NULL,g.price_version,
     gross_cents,tax_cents,fee_cents,tax_code,'EUR') THEN
   INSERT INTO billing.connect_payment(event_id,organization_id,epoch,agreement_id,account_hash,bank_reference,evidence_hash)
     VALUES(op,team,installation_epoch,agreement,g.account_hash,reference_hash,evidence);
   PERFORM billing.post(team,op,op,'source','available',net_cents);
   PERFORM billing.adjust_wallet(team,net_cents);
   IF billing.connect_funds(g,at_ms) IS DISTINCT FROM before_balance+net_cents THEN RAISE check_violation; END IF;
 ELSIF NOT EXISTS(SELECT FROM billing.connect_payment p WHERE p.event_id=op AND p.organization_id=team
       AND p.bank_reference=reference_hash AND p.evidence_hash=evidence AND p.epoch=installation_epoch
       AND p.agreement_id=agreement AND p.account_hash=g.account_hash)
   THEN RAISE unique_violation;
 END IF;
 RETURN op;
END $$;
REVOKE ALL ON FUNCTION billing.connect_credit(uuid,uuid,uuid,uuid,uuid,text,text,text,integer,integer,integer,integer,text,bigint)
 FROM PUBLIC,cf_app,cf_worker;

-- The caller has already selected a signed Cloud grant. Check the actual
-- account binding again before creating a sale, including after a key change.
REVOKE ALL ON FUNCTION billing.connect_purchase(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION billing.connect_remote(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,exposure_cents integer,version integer,payer uuid,risk_limit integer,account text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF billing.test_profile() OR NOT EXISTS(SELECT FROM billing.connect_grant g
    WHERE g.id=gid AND g.organization_id=payer AND g.price_version=version AND g.account_hash=account)
   THEN RAISE insufficient_privilege; END IF;
 RETURN billing.connect_purchase(gid,installation_id,key_hash,op,body_hash,price,exposure_cents,version,payer,risk_limit);
END $$;
REVOKE ALL ON FUNCTION billing.connect_remote(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text)
 FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_remote(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text) TO cf_app;

ALTER FUNCTION billing.connect_control(uuid,uuid,text,jsonb) RENAME TO connect_grant_control;
REVOKE ALL ON FUNCTION billing.connect_grant_control(uuid,uuid,text,jsonb) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 IF billing.test_profile() OR cmd->>'action' IS DISTINCT FROM 'balance' THEN
   RETURN billing.connect_grant_control(gid,installation_id,fingerprint,cmd);
 END IF;
 g:=billing.connect_key(gid,installation_id,fingerprint);
 IF g.redeemed_at IS NULL OR NOT billing.connect_valid(g) THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('kind','balance','availableCents',
   coalesce(billing.connect_funds(g,floor(extract(epoch FROM clock_timestamp())*1000)::bigint),0));
END $$;
REVOKE ALL ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;

-- This lock is private to the Connect branch and can never unlock a general
-- ledger call. An expired or revoked grant may still release its own hold.
CREATE FUNCTION billing.connect_lock(team uuid,sale uuid) RETURNS billing.connect_grant
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT a.* INTO g FROM billing.connect_grant a JOIN billing.connect_sale s ON s.grant_id=a.id
   WHERE a.organization_id=team AND a.side='cloud' AND a.price_version>1 AND a.epoch=app.config('epoch')::uuid
     AND a.redeemed_at IS NOT NULL AND s.id=sale AND s.state='sent';
 IF NOT FOUND OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;
REVOKE ALL ON FUNCTION billing.connect_lock(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.wallet_reserve(
  team uuid,origin text,reference_id uuid,actor_id text,
  cents integer,paid_ceiling integer,price_version integer,at_ms bigint
) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE approved billing.connect_grant; prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect','market','visibility','agent') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 IF origin='connect' AND NOT billing.test_profile() THEN
   approved:=billing.connect_lock(team,reference_id);
   IF NOT billing.connect_valid(approved) OR approved.approver<>actor_id OR approved.price_version<>price_version
     OR paid_ceiling<>cents OR NOT EXISTS(SELECT FROM billing.connect_sale s WHERE s.id=reference_id
       AND s.maximum=cents AND s.sent_at=at_ms) THEN RETURN false; END IF;
 ELSE PERFORM billing.lock_book(team); END IF;
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 IF approved.id IS NULL THEN
   state:=billing.reconciliation(team,at_ms);
   payable:=(state->>'availableCents')::bigint;
 ELSE payable:=billing.connect_funds(approved,at_ms); END IF;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND (f.eligible OR (approved.id IS NOT NULL AND f.kind='paid')) AND (f.kind='opening' OR f.granted_at<=at_ms)
     AND (f.expires_at IS NULL OR f.expires_at>at_ms)
   ORDER BY (f.kind='gift') DESC,f.expires_at NULLS LAST,f.granted_at,f.grant_id LOOP
   share:=least(g.available,remaining);
   IF g.kind='gift' THEN share:=least(share,billing.gift_remaining(g.beneficiary,at_ms));
   ELSE cash:=cash+share; END IF;
   PERFORM billing.post(team,op,g.grant_id,'available','reserved',share);
   remaining:=remaining-share;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 OR cash>paid_ceiling THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(team,0,cents);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION billing.wallet_settle(team uuid,origin text,reference_id uuid,capture integer,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE reservation billing.ledger_event; recorded int; previous_at bigint; charge uuid:=gen_random_uuid();
 refund uuid:=gen_random_uuid(); g record; remaining integer:=capture; used integer; unused integer;
 retired integer:=0; repayment integer; expired boolean;
BEGIN
 IF origin='connect' AND NOT billing.test_profile() THEN
   IF billing.connect_settlement_valid(billing.connect_lock(team,reference_id),floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
     IS NOT TRUE THEN RAISE check_violation; END IF;
 ELSE PERFORM billing.lock_book(team); END IF;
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
