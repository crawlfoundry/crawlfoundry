-- Bootstrap previous balances rather than fabricating a payment receipt.
-- An opening balance can never confer a payment tier or a first-purchase gift.
CREATE FUNCTION billing.opening(team uuid,amount integer,version integer,at_ms bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE op uuid:=gen_random_uuid();
BEGIN
 IF EXISTS(SELECT FROM billing.ledger_event WHERE organization_id=team) THEN RAISE check_violation; END IF;
 PERFORM billing.record_event(team,op,'opening',op,amount,at_ms,version=>version);
 PERFORM billing.post(team,op,op,'source','available',amount);
 RETURN op;
END $$;

DO $$
DECLARE w billing.wallet; funding uuid; item record; op uuid; pending bigint;
BEGIN
 FOR w IN SELECT * FROM billing.wallet WHERE balance>0 FOR UPDATE LOOP
   funding:=billing.opening(w.organization_id,w.balance,w.price_version,floor(extract(epoch FROM statement_timestamp())*1000)::bigint);
   pending:=0;
   FOR item IN
     SELECT 'audit' AS source,j.id,j.actor,j.price,j.price_version,b.created_at
     FROM jobs.operation j JOIN billing.journal b ON b.operation_id=j.id AND b.entry='reserve'
     WHERE j.organization_id=w.organization_id AND j.price>0
       AND NOT EXISTS(SELECT FROM billing.journal closed WHERE closed.operation_id=j.id AND closed.entry<>'reserve')
     UNION ALL
     SELECT 'keyword',j.id,j.actor,j.price,j.price_version,j.accepted_at
     FROM jobs.keyword_order j WHERE j.organization_id=w.organization_id
       AND j.price>0 AND j.accepted_at IS NOT NULL AND j.settled_at IS NULL
   LOOP
     op:=gen_random_uuid();
     PERFORM billing.record_event(w.organization_id,op,'reserve',NULL,item.price,item.created_at,
       person=>item.actor,version=>item.price_version,origin=>item.source,ref=>item.id);
     PERFORM billing.post(w.organization_id,op,funding,'available','reserved',item.price);
     pending:=pending+item.price;
   END LOOP;
   IF pending<>w.reserved THEN RAISE EXCEPTION 'Reconcile prior reservations before upgrading'; END IF;
 END LOOP;
END $$;

-- Existing synthetic fixtures initialize the wallet directly as cf_migrate.
-- This hook can recognize a first opening balance only on disposable clusters.
CREATE FUNCTION billing.sample_opening() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' AND billing.test_profile() AND NEW.reserved=0
   AND NOT EXISTS(SELECT FROM billing.ledger_event WHERE organization_id=NEW.organization_id)
 THEN
   PERFORM billing.opening(NEW.organization_id,NEW.balance,NEW.price_version,
     floor(extract(epoch FROM statement_timestamp())*1000)::bigint);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sample_opening AFTER INSERT OR UPDATE OF balance ON billing.wallet
 FOR EACH ROW WHEN (NEW.balance>0) EXECUTE FUNCTION billing.sample_opening();

-- Keep the existing admission, budget and work journals. Both services and
-- the authorized Connect caller use the same allocation and settlement code.
CREATE FUNCTION billing.wallet_reserve(team uuid,origin text,reference_id uuid,actor_id text,
 cents integer,paid_ceiling integer,price_version integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 PERFORM billing.lock_book(team);
 -- The deterministic event identity also binds the paid portion of consent.
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 state:=billing.reconciliation(team,at_ms);
 payable:=(state->>'availableCents')::bigint;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms)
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

CREATE FUNCTION billing.wallet_settle(team uuid,origin text,reference_id uuid,capture integer,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE reservation billing.ledger_event; recorded int; previous_at bigint; charge uuid:=gen_random_uuid();
 refund uuid:=gen_random_uuid(); g record; remaining integer:=capture; used integer; unused integer;
 retired integer:=0; repayment integer; expired boolean;
BEGIN
 PERFORM billing.lock_book(team);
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

-- Reserve and settle hooks are also used by the campaign scheduler. Provider
-- selection is separate from the local budget and the visible usage journal.
CREATE FUNCTION billing.keyword_reserve(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.price=0 THEN true ELSE
   billing.wallet_reserve(j.organization_id,'keyword',j.id,j.actor,j.price,j.price,j.price_version,at_ms) END
$$;
CREATE FUNCTION billing.keyword_settle(j jobs.keyword_order,capture integer,at_ms bigint) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.price=0 THEN capture=0 ELSE
   billing.wallet_settle(j.organization_id,'keyword',j.id,capture,at_ms) END
$$;

CREATE OR REPLACE FUNCTION billing.reserve(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF app.permits(j.workspace_id,true) IS NOT TRUE OR j.actor IS DISTINCT FROM app.config('actor') OR j.status<>'queued'
   OR j.organization_id::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM billing.wallet WHERE organization_id=j.organization_id
   AND price=j.price AND price_version=j.price_version FOR UPDATE) THEN RAISE serialization_failure; END IF;
 IF j.price>0 THEN
   IF NOT billing.wallet_reserve(j.organization_id,'audit',j.id,j.actor,j.price,j.price,j.price_version,j.created_at)
     THEN RAISE serialization_failure; END IF;
 END IF;
 PERFORM billing.reserve_audit_units(j);
END $$;

CREATE OR REPLACE FUNCTION billing.settle(j jobs.operation,capture integer,pages integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; sent boolean:=j.input->>'mode'='http' AND EXISTS(SELECT FROM jobs.intent i WHERE i.operation_id=j.id);
BEGIN
 IF capture<0 OR capture>j.price THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.operation_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND sent THEN 1 WHEN pages IS NULL THEN 0
      WHEN h.unit='cents' THEN capture WHEN h.unit='pages' THEN pages ELSE 1 END
    WHERE budget=h.budget AND "window"=h."window";
 END LOOP;
 UPDATE billing.hold SET settled=true WHERE operation_id=j.id;
 IF j.price>0 THEN
   PERFORM billing.wallet_settle(j.organization_id,'audit',j.id,capture,at_ms);
 END IF;
 IF pages IS NOT NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'capture',capture,at_ms);
 END IF;
 IF capture<j.price OR pages IS NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'release',j.price-capture,at_ms);
 END IF;
END $$;

CREATE OR REPLACE FUNCTION jobs.reserve_keyword_wallet(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=j.organization_id; who text:=j.actor; w uuid:=j.workspace_id; oid uuid:=j.id;
 b billing.budget; q jsonb:=j.plan->'quote'; bucket text; amount integer; risk bigint;
BEGIN
 -- An in-flight or unresolved effect cannot be purchased under another key.
 -- Do not let a second tab use a stale quote after the first one settled.
 IF EXISTS (
   SELECT FROM jobs.keyword_order other
   WHERE other.workspace_id=w AND other.customer_id=j.customer_id AND other.scope_key=j.scope_key AND other.id<>oid
     AND ((other.plan#>>'{quote,kind}'='metrics')=(q->>'kind'='metrics'))
     AND other.accepted_at IS NOT NULL AND (other.settled_at IS NULL OR other.state='unresolved' OR other.settled_at>=j.created_at)
     AND EXISTS(SELECT FROM jsonb_array_elements_text(j.plan->'purchases') p
       WHERE jobs.keyword_blocks(other,p.value))
 ) THEN RETURN 'conflict'; END IF;
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO risk
 FROM jobs.keyword_order o WHERE o.scope_key=j.scope_key AND o.accepted_at IS NOT NULL AND (
   o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 IF admit IS TRUE AND risk+j.exposure<=(j.plan#>>'{rates,riskLimitCents}')::integer THEN
   admit:=billing.keyword_reserve(j,at_ms);
 ELSE admit:=false; END IF;
 IF admit IS NOT TRUE THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
   RETURN 'denied';
 END IF;
 FOR b IN SELECT * FROM billing.applies(w,team,j.customer_id,who) WHERE unit<>'pages' ORDER BY id LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=bucket
    AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.keyword_hold(order_id,budget,"window",amount) VALUES(oid,b.id,bucket,amount);
 END LOOP;
 INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at) VALUES (oid,'reserve',j.price,at_ms);
 UPDATE jobs.keyword_order SET accepted_at=at_ms,state='queued',next_check_at=at_ms+30000 WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
 RETURN 'queued';
END $$;

CREATE OR REPLACE FUNCTION billing.settle_keyword(j jobs.keyword_order,capture integer,at_ms bigint,received boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF capture IS NULL OR capture NOT BETWEEN 0 AND j.price OR (capture>0 AND NOT received)
   THEN RAISE EXCEPTION 'Invalid keyword settlement'; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.keyword_hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND j.sent_at IS NOT NULL THEN 1 WHEN h.unit='cents' THEN capture ELSE 0 END
    WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE EXCEPTION 'Missing keyword hold'; END IF;
 END LOOP;
 UPDATE billing.keyword_hold SET settled=true WHERE order_id=j.id;
 IF billing.keyword_settle(j,capture,at_ms) IS NOT TRUE THEN RAISE check_violation; END IF;
 IF received THEN
   INSERT INTO billing.keyword_journal VALUES(j.id,'capture',capture,at_ms);
 END IF;
 IF capture<j.price OR NOT received THEN
   INSERT INTO billing.keyword_journal VALUES(j.id,'release',j.price-capture,at_ms);
 END IF;
END $$;

-- Keep each existing session/membership check as the only way into its view.
-- A stale projection, dispute, debt or expired gift cannot authorize new work.
ALTER FUNCTION billing.admission_state(uuid,uuid,uuid,bigint) RENAME TO budget_state;
REVOKE ALL ON FUNCTION billing.budget_state(uuid,uuid,uuid,bigint) FROM PUBLIC,cf_app;
CREATE FUNCTION billing.admission_state(w uuid,payer uuid,client uuid,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state jsonb:=billing.budget_state(w,payer,client,at_ms);
BEGIN
 IF (state->>'available')::integer>0 THEN
   state:=jsonb_set(state,'{available}',billing.reconciliation(payer,at_ms)->'availableCents');
 END IF;
 RETURN state;
END $$;
GRANT EXECUTE ON FUNCTION billing.admission_state(uuid,uuid,uuid,bigint) TO cf_app;

ALTER FUNCTION billing.available(uuid) RENAME TO wallet_summary;
REVOKE ALL ON FUNCTION billing.wallet_summary(uuid) FROM PUBLIC,cf_app;
CREATE FUNCTION billing.available(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE summary jsonb:=billing.wallet_summary(team); at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF (summary->>'availableCents')::integer>0 THEN
   summary:=jsonb_set(summary,'{availableCents}',billing.reconciliation(team,at_ms)->'availableCents');
 END IF;
 RETURN summary;
END $$;
GRANT EXECUTE ON FUNCTION billing.available(uuid) TO cf_app;

ALTER FUNCTION billing.funds(uuid) RENAME TO wallet_history;
REVOKE ALL ON FUNCTION billing.wallet_history(uuid) FROM PUBLIC,cf_app;
CREATE FUNCTION billing.funds(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE report jsonb:=billing.wallet_history(team); spendable integer; projected integer;
BEGIN
 projected:=(report#>>'{wallet,balanceCents}')::integer-(report#>>'{wallet,reservedCents}')::integer;
 IF projected>0 THEN
   spendable:=(billing.reconciliation(team,(report->>'asOf')::bigint)->>'availableCents')::integer;
   IF projected<>spendable THEN
     report:=jsonb_set(report,'{wallet,availableCents}',to_jsonb(spendable));
   END IF;
 END IF;
 RETURN report;
END $$;
GRANT EXECUTE ON FUNCTION billing.funds(uuid) TO cf_app;
