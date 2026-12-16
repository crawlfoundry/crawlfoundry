-- Apply one normalized event to its exact purchase. Caller holds the wallet
-- and checkout locks. Refunds are cumulative and belong to that payment.
CREATE FUNCTION billing.apply_checkout_event(e billing.checkout_event,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c billing.checkout; team uuid; v jsonb:=e.receipt; kind text:=v->>'action'; charge text:=v->>'paymentId';
 happened bigint:=(v->>'occurredAt')::bigint; fee integer:=(v->>'feeCents')::integer;
 returned integer:=(v->>'refundedGrossCents')::integer; prior integer; amount integer; held_before integer;
 ref uuid:=(v->>'refundId')::uuid; held_by uuid; used integer;
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=e.checkout_id FOR UPDATE;
 IF NOT FOUND OR c.epoch IS DISTINCT FROM app.config('epoch')::uuid
   OR (e.provider,e.mode,e.account) IS DISTINCT FROM (c.provider,c.mode,c.account)
   OR c.mode<>'test' OR c.provider<>'sample' OR v->'pack' IS DISTINCT FROM billing.checkout_pack(c)
   OR happened<c.created_at OR happened>at_ms+300000 OR charge IS NULL OR charge=''
   OR returned NOT BETWEEN 0 AND c.gross OR (c.payment_id IS NOT NULL AND c.payment_id<>charge)
 THEN RETURN 'quarantined'; END IF;
 team:=c.organization_id;
 IF kind='pay' THEN
   IF happened>=c.expires_at OR fee IS NULL OR fee NOT BETWEEN 0 AND c.gross OR returned<>0 OR ref IS NOT NULL
      OR EXISTS(SELECT FROM billing.checkout other WHERE other.id<>c.id AND other.provider=e.provider
         AND other.mode=e.mode AND other.account=e.account AND other.payment_id=charge)
     THEN RETURN 'quarantined'; END IF;
   IF c.paid_at IS NOT NULL THEN
     RETURN CASE WHEN c.fee=fee THEN 'ignored' ELSE 'quarantined' END;
   END IF;
   PERFORM billing.grant_paid(team,e.id,c.id,c.beneficiary,c.net,at_ms,c.gross,c.tax,fee,c.price_version,c.tax_version,'eur-1');
   c.payment_id:=charge; c.paid_at:=happened; c.fee:=fee;
 ELSIF c.paid_at IS NULL THEN
   RETURN 'waiting';
 ELSIF happened<c.paid_at THEN RETURN 'quarantined';
 ELSIF kind='cancelRefund' THEN
   IF ref IS NULL THEN RETURN 'quarantined'; END IF;
   IF ref IS DISTINCT FROM c.refund_hold THEN RETURN 'ignored'; END IF;
   PERFORM billing.release(team,e.id,c.refund_hold,c.refund_cents,at_ms);
   c.refund_cents:=0; c.refund_hold:=NULL;
 ELSIF kind='refund' THEN
   IF returned<=c.refunded_gross THEN RETURN 'ignored'; END IF;
   IF ref IS NOT NULL AND ref IS DISTINCT FROM c.refund_hold THEN RETURN 'quarantined'; END IF;
   prior:=billing.refunded_net(c);
   c.refunded_gross:=returned;
   amount:=billing.refunded_net(c)-prior;
   IF ref IS NOT NULL AND amount<>c.refund_cents THEN RETURN 'quarantined'; END IF;
   IF amount>0 THEN
     held_by:=coalesce(c.refund_hold,c.dispute_hold);
     held_before:=c.refund_cents+c.held;
     used:=least(amount,held_before);
     PERFORM billing.reverse(team,e.id,c.id,amount,at_ms,held_by,ref IS NULL);
     IF c.refund_hold IS NOT NULL THEN
       c.refund_cents:=c.refund_cents-used;
       IF c.refund_cents=0 THEN c.refund_hold:=NULL; END IF;
     ELSIF c.dispute_hold IS NOT NULL THEN
       c.held:=c.held-used;
       IF c.held=0 THEN c.dispute_hold:=NULL; END IF;
     END IF;
   END IF;
 ELSIF kind='dispute' THEN
   IF c.dispute<>'none' OR c.refunded_gross=c.gross THEN RETURN 'ignored'; END IF;
   IF c.refund_hold IS NOT NULL THEN
     PERFORM billing.release(team,gen_random_uuid(),c.refund_hold,c.refund_cents,at_ms);
     c.refund_cents:=0; c.refund_hold:=NULL;
   END IF;
   c.held:=(billing.tranche_state(team,c.id,at_ms)->>'availableCents')::int;
   IF c.held>0 THEN c.dispute_hold:=billing.hold(team,e.id,c.id,c.held,at_ms); END IF;
   c.dispute:='open';
 ELSIF kind IN ('win','lose') THEN
   IF c.dispute='none' THEN RETURN CASE WHEN c.gross=c.refunded_gross THEN 'ignored' ELSE 'waiting' END; END IF;
   IF c.dispute='won' OR (kind='lose' AND c.dispute='lost') THEN RETURN 'ignored'; END IF;
   IF kind='lose' THEN
     amount:=c.net-billing.refunded_net(c);
     IF amount>0 THEN c.loss:=billing.reverse(team,e.id,c.id,amount,at_ms,c.dispute_hold,true); END IF;
     c.dispute:='lost';
   ELSE
     IF c.held>0 THEN PERFORM billing.release(team,e.id,c.dispute_hold,c.held,at_ms); END IF;
     c.dispute:='won';
     amount:=c.net-billing.refunded_net(c);
     IF c.loss IS NOT NULL AND amount>0 THEN PERFORM billing.reinstate(team,e.id,c.loss,amount,at_ms); END IF;
   END IF;
   c.held:=0; c.dispute_hold:=NULL;
 ELSE RETURN 'quarantined';
 END IF;
 UPDATE billing.checkout SET
   paid_at=c.paid_at,payment_id=c.payment_id,fee=c.fee,refunded_gross=c.refunded_gross,
   refund_hold=c.refund_hold,refund_cents=c.refund_cents,dispute_hold=c.dispute_hold,held=c.held,
   dispute=c.dispute,loss=c.loss,version=c.version+1
 WHERE id=c.id RETURNING * INTO c;
 PERFORM billing.payment_changed(c,at_ms);
 PERFORM pg_notify('cf_changes','');
 RETURN 'applied';
END $$;

-- Store the signed delivery and its posting in one transaction. The caller
-- acknowledges it only after commit. A duplicate with different contents
-- never overwrites the original, even if the purchase has already settled.
CREATE FUNCTION billing.receive_checkout(receipt jsonb,hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 e billing.checkout_event; pending billing.checkout_event; c billing.checkout;
 at_ms bigint; result text; cid uuid:=(receipt->>'checkoutId')::uuid;
 p text:=receipt->>'provider'; a text:=receipt->>'account'; m text:=receipt->>'mode'; k text:=receipt->>'eventId';
BEGIN
 IF session_user<>'cf_app' OR NOT billing.test_profile() OR nullif(app.config('credential'),'') IS NOT NULL
    OR (p,m,a) IS DISTINCT FROM ('sample'::text,'test'::text,'sample-eu'::text)
    OR hash IS NULL OR hash !~ '^[a-f0-9]{64}$' OR k IS NULL OR cid IS NULL
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(receipt->>'paymentId'));
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.event'),hashtext(k));
 SELECT * INTO e FROM billing.checkout_event ev WHERE ev.provider=p AND ev.mode=m AND ev.account=a AND ev.event_key=k;
 IF FOUND THEN
   IF e.digest<>hash OR e.receipt IS DISTINCT FROM receipt THEN
     UPDATE billing.checkout_event SET conflict_hash=hash WHERE id=e.id;
     RETURN 'quarantined';
   END IF;
   RETURN e.status;
 END IF;
 SELECT * INTO c FROM billing.checkout WHERE id=cid;
 IF FOUND THEN PERFORM billing.lock_book(c.organization_id,c.beneficiary); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 INSERT INTO billing.checkout_event(id,provider,mode,account,event_key,checkout_id,digest,receipt,received_at,status)
 VALUES(gen_random_uuid(),p,m,a,k,cid,hash,receipt,at_ms,'waiting') RETURNING * INTO e;
 -- Receive missing predecessors in any order. A refund or dispute can
 -- post only once the initial payment has a verified purchase lot.
 FOR pending IN SELECT v.* FROM billing.checkout_event v WHERE v.checkout_id=cid AND v.status='waiting'
   ORDER BY CASE v.receipt->>'action' WHEN 'pay' THEN 0 WHEN 'dispute' THEN 1 ELSE 2 END,
   (v.receipt->>'occurredAt')::bigint,v.received_at,v.id FOR UPDATE
 LOOP
   result:=billing.apply_checkout_event(pending,at_ms);
   IF result<>'waiting' THEN
     UPDATE billing.checkout_event SET status=result,processed_at=at_ms WHERE id=pending.id;
   END IF;
 END LOOP;
 RETURN (SELECT status FROM billing.checkout_event WHERE id=e.id);
END $$;

REVOKE ALL ON FUNCTION billing.apply_checkout_event(billing.checkout_event,bigint),
  billing.receive_checkout(jsonb,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.receive_checkout(jsonb,text) TO cf_app;
