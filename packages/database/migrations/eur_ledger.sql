-- One ledger per organization, in EUR cents. Only the migration owner and
-- narrowly authorized SECURITY DEFINER callers can execute these functions.
ALTER TABLE billing.ledger_event FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.ledger_transfer FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.ledger_event TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.ledger_transfer TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.ledger_event,billing.ledger_transfer FROM PUBLIC,cf_app,cf_worker;

-- Simulation funds must never buy anything on a hosted or personal installation.
-- The local test harness creates an isolated loopback database per run.
CREATE FUNCTION billing.test_profile() RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(current_database()~'^cf_test_[0-9a-f]{24}$'
   AND inet_server_addr()='127.0.0.1'::inet AND inet_client_addr()='127.0.0.1'::inet,false)
$$;

CREATE FUNCTION billing.immutable_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RAISE EXCEPTION 'Immutable ledger' USING ERRCODE='55000';
END $$;
CREATE TRIGGER immutable_event BEFORE UPDATE OR DELETE ON billing.ledger_event
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER immutable_transfer BEFORE UPDATE OR DELETE ON billing.ledger_transfer
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- A transfer carries both sides of one posting. A deferred constraint also
-- prevents partial events, orphan grants and later additions to a closed event.
CREATE FUNCTION billing.check_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
DECLARE event_key uuid;
BEGIN
 IF TG_TABLE_NAME='ledger_event' THEN event_key:=NEW.id; ELSE event_key:=NEW.event_id; END IF;
 IF NOT EXISTS(
   SELECT FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id
   JOIN billing.ledger_event g ON g.id=t.grant_id
   WHERE e.id=event_key GROUP BY e.id
   HAVING sum(t.cents)=e.cents AND bool_and(g.kind IN ('opening','paid','gift') AND
     CASE e.kind
       WHEN 'reserve' THEN t.debit='available' AND t.credit='reserved'
       WHEN 'capture' THEN t.debit='reserved' AND t.credit='consumed'
       WHEN 'return' THEN t.debit='reserved' AND t.credit IN ('available','expired','debt')
       WHEN 'hold' THEN t.debit='available' AND t.credit='blocked'
       WHEN 'release' THEN t.debit='blocked' AND t.credit IN ('available','expired')
       WHEN 'reverse' THEN t.debit IN ('blocked','available','debt') AND t.credit='reversed'
       WHEN 'reinstate' THEN t.debit='reversed' AND t.credit IN ('available','expired','debt')
       WHEN 'expire' THEN t.debit='available' AND t.credit='expired'
       ELSE e.id=g.id AND t.debit='source' AND t.credit='available'
     END)
 ) THEN RAISE check_violation; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_posting AFTER INSERT ON billing.ledger_event
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.check_posting();
CREATE CONSTRAINT TRIGGER balanced_posting AFTER INSERT ON billing.ledger_transfer
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.check_posting();

-- The checkout adapter can freeze the whole purchase on dispute, including
-- amounts that return from a pending job after the initial hold was placed.
CREATE FUNCTION billing.payment_eligible(tranche uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT billing.test_profile() $$;

-- A read-only fold of the immutable posting pairs. No mutable tranche totals.
CREATE FUNCTION billing.funding(team uuid)
RETURNS TABLE(grant_id uuid,tranche uuid,kind text,beneficiary text,granted_at bigint,
  expires_at bigint,granted integer,available bigint,reserved bigint,blocked bigint,debt bigint,reversed bigint,eligible boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.tranche,g.kind,g.beneficiary,g.at,g.expires_at,g.cents,
   coalesce(sum(x.amount) FILTER(WHERE x.account='available'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='reserved'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='blocked'),0),
   -coalesce(sum(x.amount) FILTER(WHERE x.account='debt'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='reversed'),0),
   g.kind<>'paid' OR billing.payment_eligible(g.tranche) IS TRUE
 FROM billing.ledger_event g JOIN billing.ledger_transfer t ON t.grant_id=g.id AND t.organization_id=team
 CROSS JOIN LATERAL (VALUES(t.debit,-t.cents),(t.credit,t.cents)) x(account,amount)
 WHERE g.organization_id=team AND g.kind IN ('opening','paid','gift') GROUP BY g.id
$$;

CREATE FUNCTION billing.tranche_state(team uuid,tranche uuid,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind',g.kind,'beneficiary',g.beneficiary,'expiresAt',g.expires_at,
   'grantedCents',g.granted,'reversedCents',g.reversed,
   'availableCents',CASE WHEN NOT g.eligible OR (g.kind<>'opening' AND g.granted_at>$3)
      OR g.expires_at<=$3 OR NOT billing.test_profile() THEN 0 ELSE g.available END,
   'reservedCents',g.reserved,'blockedCents',g.blocked+CASE WHEN g.eligible THEN 0 ELSE g.available END,'debtCents',g.debt)
 FROM billing.funding($1) g WHERE g.tranche=$2
$$;

-- Spending does not change the payment tier. A dispute and a refund affect
-- only the unreleased part of the same original cash payment.
CREATE FUNCTION billing.qualified_paid_cents(team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(g.granted-g.blocked-g.reversed),0)::bigint FROM billing.funding(team) g
 WHERE billing.test_profile() AND g.kind='paid' AND g.eligible AND g.granted_at<=at_ms
$$;
CREATE FUNCTION billing.has_qualified_payment(beneficiary text,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() AND EXISTS(
   SELECT FROM billing.ledger_event g JOIN billing.ledger_transfer t ON t.grant_id=g.id
   WHERE g.kind='paid' AND g.beneficiary=$1 AND g.at<=$2 AND g.cents>=1000 AND billing.payment_eligible(g.tranche)
   GROUP BY g.id HAVING g.cents+
     sum(CASE WHEN t.debit IN ('blocked','reversed') THEN t.cents ELSE 0 END)-
     sum(CASE WHEN t.credit IN ('blocked','reversed') THEN t.cents ELSE 0 END)>=1000)
$$;
CREATE FUNCTION billing.gift_remaining(beneficiary text,at_ms bigint) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- Charge the original beneficiary and the original Berlin day, even for
 -- jobs another person runs or a release posted after midnight.
 SELECT CASE WHEN billing.has_qualified_payment($1,$2) THEN 2147483647 ELSE
   greatest(0,200-coalesce(sum(CASE WHEN e.kind='reserve' THEN t.cents ELSE -t.cents END),0))::integer END
 FROM billing.ledger_event g JOIN billing.ledger_transfer t ON t.grant_id=g.id
 JOIN billing.ledger_event e ON e.id=t.event_id
 JOIN billing.ledger_event r ON r.id=CASE WHEN e.kind='reserve' THEN e.id ELSE e.link END
 WHERE g.beneficiary=$1 AND g.kind='gift' AND e.kind IN ('reserve','return')
   AND (to_timestamp(r.at/1000) AT TIME ZONE 'Europe/Berlin')::date=
       (to_timestamp($2/1000) AT TIME ZONE 'Europe/Berlin')::date
$$;

CREATE FUNCTION billing.reconciliation(team uuid,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH funds AS MATERIALIZED (
   SELECT g.*,g.eligible AND (g.kind='opening' OR g.granted_at<=at_ms) AND coalesce(g.expires_at>at_ms,true) AS valid
   FROM billing.funding(team) g
 ),
 totals AS (
   SELECT coalesce(sum(available+reserved+blocked),0) AS balance,coalesce(sum(reserved),0) AS reserved,
     coalesce(sum(blocked+CASE WHEN eligible THEN 0 ELSE available END),0) AS blocked,coalesce(sum(debt),0) AS debt,
     coalesce(sum(available+reserved+blocked) FILTER (WHERE kind='opening'),0) AS opening,
     coalesce(sum(available+reserved+blocked) FILTER (WHERE kind='paid'),0) AS paid,
     coalesce(sum(reserved+CASE WHEN valid THEN available+blocked ELSE 0 END) FILTER (WHERE kind='gift'),0) AS gifts,
     coalesce(bool_and(least(available,reserved,blocked,debt,reversed)>=0 AND reversed<=granted),true) AS valid
   FROM funds
 ), spendable AS (
   SELECT sum(CASE WHEN kind='gift' THEN least(amount,billing.gift_remaining(beneficiary,at_ms)) ELSE amount END) AS amount
   FROM (SELECT kind,beneficiary,sum(available) AS amount FROM funds WHERE valid AND available>0 GROUP BY kind,beneficiary) grouped
 )
 SELECT jsonb_build_object('balanceCents',w.balance,'reservedCents',w.reserved,'blockedCents',t.blocked,
   'debtCents',t.debt,'openingCents',t.opening,'paidCents',t.paid,'giftCents',t.gifts,
   'ledgerBalanceCents',t.balance,'ledgerReservedCents',t.reserved,'matched',m.ok,
   'availableCents',CASE WHEN m.ok AND t.debt=0 AND billing.test_profile() THEN coalesce(s.amount,0) ELSE 0 END)
 FROM billing.wallet w CROSS JOIN totals t CROSS JOIN spendable s
 CROSS JOIN LATERAL (SELECT t.valid AND t.balance=w.balance AND t.reserved=w.reserved AS ok) m
 WHERE w.organization_id=team
$$;

-- Lock the payer before the affected personal allowances in a stable order.
-- Identity locks are shared by all organizations and both hosted channels.
CREATE FUNCTION billing.lock_book(team uuid,person text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 IF NOT billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 FOR who IN SELECT DISTINCT k.identity FROM (
   SELECT beneficiary AS identity FROM billing.ledger_event WHERE organization_id=team AND kind IN ('paid','gift')
   UNION ALL SELECT person
 ) k WHERE k.identity IS NOT NULL ORDER BY k.identity LOOP
   PERFORM pg_advisory_xact_lock(hashtext('cf.wallet.person'),hashtext(who));
 END LOOP;
END $$;

-- An operation ID authorizes exactly one immutable set of input values.
CREATE FUNCTION billing.record_event(team uuid,op uuid,action text,lot uuid,amount integer,stamp bigint,
  parent uuid DEFAULT NULL,person text DEFAULT NULL,expiry bigint DEFAULT NULL,version integer DEFAULT NULL,
  gross_value integer DEFAULT NULL,tax_value integer DEFAULT NULL,fee_value integer DEFAULT NULL,
  tax_code text DEFAULT NULL,fx_code text DEFAULT NULL,compulsory boolean DEFAULT false,
  origin text DEFAULT NULL,ref uuid DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE proposed billing.ledger_event; prior billing.ledger_event;
BEGIN
 IF amount IS NULL OR amount<=0 OR stamp IS NULL OR stamp<=0 OR op IS NULL OR compulsory IS NULL
 THEN RAISE check_violation; END IF;
 proposed.id:=op; proposed.organization_id:=team; proposed.kind:=action; proposed.tranche:=lot;
 proposed.link:=parent; proposed.source:=origin; proposed.source_id:=ref; proposed.currency:='EUR';
 proposed.cents:=amount; proposed.at:=stamp; proposed.beneficiary:=person; proposed.expires_at:=expiry;
 proposed.price_version:=version; proposed.gross:=gross_value; proposed.tax:=tax_value;
 proposed.fee:=fee_value; proposed.tax_version:=tax_code; proposed.fx_version:=fx_code; proposed.forced:=compulsory;
 SELECT * INTO prior FROM billing.ledger_event WHERE id=op;
 IF FOUND THEN
   IF prior IS DISTINCT FROM proposed THEN RAISE unique_violation; END IF;
   RETURN false;
 END IF;
 INSERT INTO billing.ledger_event SELECT (proposed).*;
 RETURN true;
END $$;

CREATE FUNCTION billing.post(team uuid,op uuid,funding uuid,from_account text,to_account text,amount bigint)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF amount=0 THEN RETURN; END IF;
 INSERT INTO billing.ledger_transfer(organization_id,event_id,grant_id,debit,credit,cents)
   VALUES(team,op,funding,from_account,to_account,amount);
END $$;

CREATE FUNCTION billing.adjust_wallet(team uuid,balance_delta bigint,hold_delta bigint DEFAULT 0)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE billing.wallet SET balance=balance+balance_delta,reserved=reserved+hold_delta
   WHERE organization_id=team AND balance+balance_delta BETWEEN 0 AND 2147483647
     AND reserved+hold_delta BETWEEN 0 AND balance+balance_delta;
 IF NOT FOUND THEN RAISE check_violation; END IF;
END $$;

CREATE FUNCTION billing.grant_paid(team uuid,op uuid,tranche uuid,beneficiary text,cents integer,at_ms bigint,
 gross_cents integer,tax_cents integer,fee_cents integer,price_version integer,tax_version text,fx_version text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.lock_book(team,beneficiary);
 IF fee_cents>gross_cents THEN RAISE check_violation; END IF;
 IF billing.record_event(team,op,'paid',tranche,cents,at_ms,NULL,beneficiary,NULL,price_version,
     gross_cents,tax_cents,fee_cents,tax_version,fx_version) THEN
   PERFORM billing.post(team,op,op,'source','available',cents);
   PERFORM billing.adjust_wallet(team,cents);
 END IF;
 RETURN op;
END $$;

CREATE FUNCTION billing.grant_gift(team uuid,op uuid,tranche uuid,beneficiary text,cents integer,at_ms bigint,
 expires_at bigint,price_version integer DEFAULT 1)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.lock_book(team,beneficiary);
 IF billing.record_event(team,op,'gift',tranche,cents,at_ms,NULL,beneficiary,expires_at,price_version) THEN
   PERFORM billing.post(team,op,op,'source','available',cents);
   PERFORM billing.adjust_wallet(team,cents);
 END IF;
 RETURN op;
END $$;

CREATE FUNCTION billing.hold(team uuid,op uuid,tranche uuid,cents integer,at_ms bigint)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record;
BEGIN
 PERFORM billing.lock_book(team);
 IF NOT billing.record_event(team,op,'hold',tranche,cents,at_ms) THEN RETURN op; END IF;
 SELECT * INTO g FROM billing.funding(team) f WHERE f.tranche=$3;
 IF NOT FOUND OR g.kind='opening' OR NOT g.eligible OR g.granted_at>at_ms OR g.available<cents
   OR g.expires_at<=at_ms THEN RAISE check_violation; END IF;
 PERFORM billing.post(team,op,g.grant_id,'available','blocked',cents);
 RETURN op;
END $$;

CREATE FUNCTION billing.held_cents(team uuid,hold_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT h.cents-coalesce((
   SELECT sum(t.cents) FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id
   WHERE e.organization_id=team AND e.link=h.id AND t.debit='blocked'
 ),0)::integer FROM billing.ledger_event h WHERE h.organization_id=team AND h.id=hold_id AND h.kind='hold'
$$;

CREATE FUNCTION billing.release(team uuid,op uuid,hold_id uuid,cents integer,at_ms bigint)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; expired boolean;
BEGIN
 PERFORM billing.lock_book(team);
 SELECT f.* INTO g FROM billing.funding(team) f JOIN billing.ledger_event e ON e.tranche=f.tranche
   WHERE e.id=hold_id AND e.kind='hold' AND e.organization_id=team AND e.at<=at_ms;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 IF NOT billing.record_event(team,op,'release',g.tranche,cents,at_ms,hold_id) THEN RETURN op; END IF;
 IF billing.held_cents(team,hold_id)<cents THEN RAISE check_violation; END IF;
 expired:=g.expires_at<=at_ms;
 PERFORM billing.post(team,op,g.grant_id,'blocked',CASE WHEN expired THEN 'expired' ELSE 'available' END,cents);
 IF expired THEN PERFORM billing.adjust_wallet(team,-cents); END IF;
 RETURN op;
END $$;

-- A voluntary reversal consumes only its own prior lock. A compulsory
-- reversal can debit the remaining purchase and record the uncovered amount
-- as debt. Never turn used gifts into a debt or consume a different lock.
CREATE FUNCTION billing.reverse(team uuid,op uuid,tranche uuid,cents integer,at_ms bigint,
 hold_id uuid DEFAULT NULL,forced boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; locked integer:=0; unbound integer; uncovered integer;
BEGIN
 PERFORM billing.lock_book(team);
 IF hold_id IS NOT NULL AND NOT EXISTS(SELECT FROM billing.ledger_event e
    WHERE e.organization_id=team AND e.id=hold_id AND e.kind='hold' AND e.tranche=$3 AND e.at<=at_ms)
 THEN RAISE check_violation; END IF;
 IF NOT billing.record_event(team,op,'reverse',tranche,cents,at_ms,hold_id,compulsory=>forced) THEN
   RETURN op;
 END IF;
 SELECT * INTO g FROM billing.funding(team) f WHERE f.tranche=$3;
 IF NOT FOUND OR g.kind='opening' OR g.granted_at>at_ms OR g.granted-g.reversed<cents THEN RAISE check_violation; END IF;
 IF hold_id IS NOT NULL THEN locked:=least(cents,billing.held_cents(team,hold_id)); END IF;
 IF NOT forced AND locked<cents THEN RAISE check_violation; END IF;
 unbound:=least(cents-locked,g.available);
 uncovered:=cents-locked-unbound;
 IF uncovered>0 AND (g.kind<>'paid' OR g.blocked>locked) THEN RAISE check_violation; END IF;
 PERFORM billing.post(team,op,g.grant_id,'blocked','reversed',locked);
 PERFORM billing.post(team,op,g.grant_id,'available','reversed',unbound);
 PERFORM billing.post(team,op,g.grant_id,'debt','reversed',uncovered);
 PERFORM billing.adjust_wallet(team,-locked-unbound);
 RETURN op;
END $$;

CREATE FUNCTION billing.reinstate(team uuid,op uuid,reversal_id uuid,cents integer,at_ms bigint)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; original billing.ledger_event; restored bigint; debt_portion bigint; expired boolean;
BEGIN
 PERFORM billing.lock_book(team);
 SELECT * INTO original FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.id=reversal_id AND e.kind='reverse' AND e.at<=at_ms;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 IF NOT billing.record_event(team,op,'reinstate',original.tranche,cents,at_ms,reversal_id) THEN RETURN op; END IF;
 SELECT * INTO STRICT g FROM billing.funding(team) f WHERE f.tranche=original.tranche;
 SELECT coalesce(sum(t.cents) FILTER(WHERE e.link=reversal_id),0),
   coalesce(sum(t.cents) FILTER(WHERE t.debit='debt'),0)-coalesce(sum(t.cents) FILTER(WHERE t.credit='debt'),0)
 INTO restored,debt_portion FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id
 WHERE e.organization_id=team AND (e.id=reversal_id OR (e.kind='reinstate' AND e.link=reversal_id));
 IF restored+cents>original.cents THEN RAISE check_violation; END IF;
 debt_portion:=least(cents,g.debt,debt_portion);
 expired:=g.expires_at<=at_ms;
 PERFORM billing.post(team,op,g.grant_id,'reversed','debt',debt_portion);
 PERFORM billing.post(team,op,g.grant_id,'reversed',CASE WHEN expired THEN 'expired' ELSE 'available' END,cents-debt_portion);
 IF expired IS NOT TRUE THEN PERFORM billing.adjust_wallet(team,cents-debt_portion); END IF;
 RETURN op;
END $$;

-- Spending checks exclude expired gifts even if the maintenance call has not
-- run yet. Reserved portions stay bound and are resolved by their own job.
CREATE FUNCTION billing.expire_gifts(team uuid,at_ms bigint) RETURNS bigint LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; op uuid; total bigint:=0;
BEGIN
 PERFORM billing.lock_book(team);
 FOR g IN SELECT * FROM billing.funding(team) f WHERE f.kind='gift' AND f.expires_at<=at_ms AND f.available>0 LOOP
   op:=gen_random_uuid();
   PERFORM billing.record_event(team,op,'expire',g.tranche,g.available::integer,at_ms,g.grant_id);
   PERFORM billing.post(team,op,g.grant_id,'available','expired',g.available);
   total:=total+g.available;
 END LOOP;
 IF total>0 THEN PERFORM billing.adjust_wallet(team,-total); END IF;
 RETURN total;
END $$;

-- Once per worker cleanup, close at most one wallet. Rotate the first
-- candidate every minute and try a second one if a lock or mismatch blocks
-- the first. Each failed attempt releases its locks before the next payer.
CREATE INDEX ledger_gift_due ON billing.ledger_event(expires_at,organization_id)
 WHERE kind='gift' AND expires_at IS NOT NULL;
CREATE FUNCTION billing.expire_due_gifts() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.test_profile() THEN RETURN; END IF;
 FOR team IN
   WITH due AS (
     SELECT g.organization_id FROM billing.ledger_event g
     JOIN billing.ledger_transfer t ON t.organization_id=g.organization_id AND t.grant_id=g.id
     WHERE g.kind='gift' AND g.expires_at<=stamp AND (t.credit='available' OR t.debit='available')
     GROUP BY g.id HAVING sum(CASE WHEN t.credit='available' THEN t.cents ELSE -t.cents END)>0
   )
   SELECT organization_id FROM due GROUP BY organization_id
     ORDER BY (row_number() OVER(ORDER BY organization_id)+stamp/60000)%count(*) OVER() LIMIT 2
 LOOP
   BEGIN
     PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE SKIP LOCKED;
     IF NOT FOUND THEN CONTINUE; END IF;
     IF (billing.reconciliation(team,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
     IF billing.expire_gifts(team,stamp)>0 THEN PERFORM pg_notify('cf_changes',''); END IF;
     RETURN;
   EXCEPTION WHEN check_violation OR unique_violation OR numeric_value_out_of_range THEN
     RAISE WARNING 'Gift expiration deferred for organization % (%)',team,SQLSTATE;
   END;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION billing.expire_due_gifts() FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION billing.expire_due_gifts() TO cf_worker;
