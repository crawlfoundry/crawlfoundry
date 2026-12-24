-- One refund request may need several orders at Stripe. Stripe keeps the first answer
-- to a key for a day, also a refusal, so a new order needs a new key. It may only
-- follow once the previous order surely moved no money. A round is one key.
--   sent     an order has left and its answer is not known
--   refused  Stripe surely did not refund
--   absent   no answer, but two late readings found no refund
-- NULL: nothing was ordered in this round. Polar has no key and never uses this.
ALTER TABLE billing.payment_delivery
 ADD COLUMN refund_round integer NOT NULL DEFAULT 0,
 ADD COLUMN refund_state text,
 ADD COLUMN refund_sends integer NOT NULL DEFAULT 0,
 ADD COLUMN refund_first_at bigint,
 ADD COLUMN refund_last_at bigint,
 ADD COLUMN refund_absent_at bigint,
 ADD CONSTRAINT payment_delivery_refund CHECK (refund_round>=0 AND refund_sends>=0
   AND refund_state IN ('sent','refused','absent') AND (kind='refund' OR (refund_state IS NULL AND refund_round=0))
   AND num_nonnulls(refund_state,refund_first_at,refund_last_at) IN (0,3) AND (refund_sends>0)=(refund_state IS NOT NULL)
   AND refund_first_at<=refund_last_at AND refund_absent_at>refund_last_at);
CREATE INDEX payment_delivery_order ON billing.payment_delivery(object) WHERE kind='refund';

-- Orders from before this file: nobody noted the answer, so each one counts as unknown
-- until a refund with its marker is noted, whatever became of its request. A request
-- approved again starts at attempt 0, but its approval is younger than itself. The
-- operator may have paid some of them by hand, so they are only looked for, never sent.
UPDATE billing.payment_delivery d SET refund_state='sent',refund_sends=greatest(d.attempts,1),
  refund_first_at=least(d.received_at,s.at-82800000),refund_last_at=s.at,done_at=NULL,outcome=NULL,due_at=s.at
FROM billing.checkout c,(SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at) s
WHERE d.kind='refund' AND c.id::text=d.object AND c.provider='stripe'
  AND (d.attempts>0 OR c.refund_approved_at IS DISTINCT FROM d.received_at)
  AND NOT EXISTS(SELECT FROM billing.checkout_event e WHERE e.checkout_id=c.id AND e.receipt->>'refundId'=substr(d.delivery_key,8));

-- Stripe keeps a key for at least 24 hours. The same key is used for 23 hours, then the
-- worker only reads. Both readings lie 24 hours after the last order and an hour apart,
-- each with five minutes for the time between reading and noting.
CREATE FUNCTION billing.refund_open_until(d billing.payment_delivery,at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(at_ms,CASE WHEN d.refund_absent_at IS NOT NULL THEN d.refund_absent_at+3900000
   ELSE greatest(at_ms,86700000+CASE WHEN d.refund_first_at+82800000>at_ms THEN d.refund_first_at+82800000 ELSE d.refund_last_at END)+3900000 END)
$$;

-- The whole purchase counts, because an earlier request may have gone without an
-- answer. A request counts until a refund with its marker is noted, whatever became of
-- it. So one that is pending at Stripe counts as well.
CREATE FUNCTION billing.open_refunds(c billing.checkout) RETURNS SETOF billing.payment_delivery
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.* FROM billing.payment_delivery d WHERE d.kind='refund' AND d.object=c.id::text
   AND NOT EXISTS(SELECT FROM billing.checkout_event e WHERE e.checkout_id=c.id AND e.receipt->>'refundId'=substr(d.delivery_key,8))
$$;

-- A paid purchase is also open while such an order is. Otherwise the key could be
-- deleted and the daily check would end before anyone learned what became of it.
CREATE OR REPLACE FUNCTION billing.payment_open(c billing.checkout) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.paid_at IS NULL THEN NOT billing.payment_over(c,s.at) ELSE c.dispute='open' OR c.refund_hold IS NOT NULL
   OR (c.paid_at>s.at-15552000000 AND c.refunded_gross<c.gross)
   OR EXISTS(SELECT FROM billing.open_refunds(c) d WHERE d.refund_state='sent') END
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at) s
$$;
-- Whatever was ordered stays in the inbox until its refund is noted.
CREATE OR REPLACE FUNCTION billing.sweep_deliveries() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 WITH old AS (SELECT id FROM billing.payment_delivery w WHERE done_at<floor(extract(epoch FROM clock_timestamp())*1000)-7776000000
   AND outcome IN ('applied','ignored') AND conflict_hash IS NULL
   AND CASE WHEN refund_state IS NULL AND refund_round=0 THEN true ELSE EXISTS(SELECT FROM billing.checkout_event e
     WHERE e.checkout_id=w.object::uuid AND e.receipt->>'refundId'=substr(w.delivery_key,8)) END LIMIT 1000 FOR UPDATE SKIP LOCKED)
 DELETE FROM billing.payment_delivery d USING old WHERE d.id=old.id;
 GET DIAGNOSTICS n=ROW_COUNT;
 -- An abandoned order no longer needs the buyer's details.
 PERFORM billing.invoice_release(c.id) FROM (SELECT x.id FROM billing.checkout x JOIN billing.invoice_request q ON q.checkout_id=x.id
   WHERE billing.payment_over(x,floor(extract(epoch FROM clock_timestamp())*1000)::bigint) LIMIT 1000 FOR UPDATE OF x SKIP LOCKED) c;
 RETURN n;
END $$;

-- An order without an answer stays in work after its request has gone, for example
-- through a dispute. Otherwise the customer could ask again and be paid twice.
CREATE OR REPLACE FUNCTION billing.claim_delivery() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT w.* INTO d FROM billing.payment_delivery w JOIN billing.payment_account p ON p.id=w.account_id
  JOIN app.installation i ON i.epoch=p.epoch
  WHERE w.done_at IS NULL AND w.due_at<=at_ms AND p.sealed IS NOT NULL ORDER BY w.due_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- The next attempt is set before the request, so a crash only delays it.
 UPDATE billing.payment_delivery SET attempts=attempts+1,
   due_at=at_ms+greatest(CASE d.kind WHEN 'refund' THEN 300000 ELSE 0 END,
     least(3600000,30000*power(2,least(d.attempts,7))))::bigint WHERE id=d.id;
 RETURN jsonb_build_object('id',d.id,'accountId',d.account_id,'kind',d.kind,'object',d.object,'attempts',d.attempts+1,
   -- others: earlier orders for this purchase that never showed up at the provider.
   'refund',(SELECT jsonb_strip_nulls(jsonb_build_object('id',substr(d.delivery_key,8),'paymentId',c.payment_id,
       'netCents',CASE WHEN x.live THEN c.refund_cents ELSE 0 END,'grossCents',CASE WHEN x.live THEN billing.refund_gross(c) ELSE 0 END,
       'others',(SELECT jsonb_agg(substr(o.delivery_key,8)) FROM billing.open_refunds(c) o
         WHERE o.id<>d.id AND (o.refund_state IS NOT NULL OR o.refund_round>0))))
     FROM billing.checkout c,LATERAL(SELECT 'refund:'||c.refund_hold IS NOT DISTINCT FROM d.delivery_key
       AND c.refund_approved_at IS NOT NULL AS live) x
     WHERE d.kind='refund' AND c.id::text=d.object AND (x.live OR d.refund_state='sent')));
END $$;

-- Called right before the order leaves. It returns the round, or NULL if nothing may
-- be ordered now. A crash after this call leaves an unknown outcome.
CREATE FUNCTION billing.send_refund(did uuid,attempt integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL OR d.attempts IS DISTINCT FROM attempt OR d.refund_state<>'sent'
   OR d.refund_first_at+82800000<=at_ms OR NOT EXISTS(SELECT FROM billing.checkout c WHERE c.id::text=d.object
     AND 'refund:'||c.refund_hold=d.delivery_key AND c.refund_approved_at IS NOT NULL) THEN RETURN NULL; END IF;
 UPDATE billing.payment_delivery SET refund_state='sent',refund_sends=refund_sends+1,
   refund_first_at=coalesce(refund_first_at,at_ms),refund_last_at=greatest(refund_last_at,at_ms) WHERE id=did;
 RETURN d.refund_round;
END $$;
-- skipped: Stripe did not run this order, an earlier one stays unknown.
-- refused: Stripe surely did not refund. absent: nothing was ordered, and no refund found.
-- found: there is a refund, but it may still be pending, so it stays open until it is
-- noted. other: an earlier order was carried out after all. Then this one never leaves,
-- the earlier one is worked off and the operator decides about the rest.
CREATE FUNCTION billing.answer_refund(did uuid,attempt integer,answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery; c billing.checkout; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR answer IS NULL OR answer NOT IN ('found','other','skipped','refused','absent') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL OR d.attempts IS DISTINCT FROM attempt THEN RETURN; END IF;
 SELECT * INTO c FROM billing.checkout WHERE id::text=d.object;
 IF c.provider IS DISTINCT FROM 'stripe' THEN RETURN; END IF;
 IF answer='found' THEN
   UPDATE billing.payment_delivery SET refund_state='sent',refund_sends=1,refund_first_at=at_ms-82800000,refund_last_at=at_ms
    WHERE id=did AND refund_state IS NULL;
 ELSIF answer='other' THEN
   UPDATE billing.payment_delivery o SET refund_state='sent',refund_sends=greatest(o.refund_sends,1),refund_first_at=at_ms-82800000,
     refund_last_at=at_ms,refund_absent_at=NULL,attempts=0,due_at=at_ms,done_at=NULL,outcome=NULL
    FROM billing.open_refunds(c) x WHERE o.id=x.id AND x.id<>did AND (x.refund_state IS NOT NULL OR x.refund_round>0)
      AND (x.refund_state IS DISTINCT FROM 'sent' OR x.done_at IS NOT NULL);
   PERFORM billing.finish_delivery(did,'failed');
 ELSIF d.refund_state IS DISTINCT FROM 'sent' THEN RETURN;
 ELSIF answer='skipped' THEN
   UPDATE billing.payment_delivery SET refund_sends=refund_sends-1,
     refund_state=CASE WHEN refund_sends>1 THEN refund_state END,
     refund_first_at=CASE WHEN refund_sends>1 THEN refund_first_at END,
     refund_last_at=CASE WHEN refund_sends>1 THEN refund_last_at END WHERE id=did;
 ELSIF answer='refused' THEN
   UPDATE billing.payment_delivery SET refund_state='refused' WHERE id=did;
   PERFORM billing.finish_delivery(did,'failed');
 ELSIF at_ms<d.refund_last_at+86700000 THEN
   UPDATE billing.payment_delivery SET due_at=least(due_at,refund_last_at+86700000) WHERE id=did;
 ELSIF d.refund_absent_at IS NULL OR at_ms<d.refund_absent_at+3900000 THEN
   UPDATE billing.payment_delivery SET refund_absent_at=coalesce(refund_absent_at,at_ms),
     due_at=coalesce(refund_absent_at,at_ms)+3900000 WHERE id=did;
 ELSE
   UPDATE billing.payment_delivery SET refund_state='absent' WHERE id=did;
   PERFORM billing.finish_delivery(did,'failed');
 END IF;
END $$;
CREATE OR REPLACE FUNCTION billing.finish_delivery(did uuid,result text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 -- Giving up on an order without an answer would allow a second one or block for good.
 UPDATE billing.payment_delivery SET done_at=floor(extract(epoch FROM clock_timestamp())*1000),outcome=result
  WHERE id=did AND done_at IS NULL AND NOT (result IN ('failed','ignored') AND refund_state IS NOT DISTINCT FROM 'sent') RETURNING * INTO d;
 -- A refund the provider never took goes back to the operator. The amount stays on hold.
 IF d.kind='refund' AND result='failed' THEN
   UPDATE billing.checkout c SET refund_approved_at=NULL,version=version+1
    WHERE c.id=d.object::uuid AND 'refund:'||c.refund_hold=d.delivery_key AND c.refund_approved_at IS NOT NULL;
 END IF;
END $$;

-- Whether money may leave for this purchase, in a new round or by bank transfer.
CREATE FUNCTION billing.refund_block(c billing.checkout,checked boolean) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN bool_or(d.refund_state='sent') THEN 'unresolved'
   WHEN bool_or(d.refund_state='absent') AND checked IS NOT TRUE THEN 'unconfirmed' END
 FROM billing.open_refunds(c) d
$$;
CREATE FUNCTION billing.next_refund_round(c billing.checkout,who text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Keeps who looked at the payment at Stripe and found no refund, and when.
 INSERT INTO app.system_event(at,event,actor,target) SELECT at_ms,'refund_checked',who,c.id
  WHERE EXISTS(SELECT FROM billing.open_refunds(c) d WHERE d.refund_state='absent');
 UPDATE billing.payment_delivery d SET refund_round=refund_round+1,refund_state=NULL,refund_sends=0,refund_first_at=NULL,
   refund_last_at=NULL,refund_absent_at=NULL WHERE d.kind='refund' AND d.object=c.id::text AND d.refund_state IN ('refused','absent');
END $$;
DROP FUNCTION billing.decide_refund(uuid,integer,boolean,text);
CREATE FUNCTION billing.decide_refund(cid uuid,expected integer,approve boolean,note text,checked boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); c billing.checkout; receipt jsonb; result text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=cid;
 IF NOT FOUND OR approve IS NULL OR note IS NULL OR length(trim(note)) NOT BETWEEN 1 AND 500 THEN RAISE insufficient_privilege; END IF;
 -- The same order as an incoming payment: payment, wallet, purchase.
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(c.payment_id));
 PERFORM billing.lock_wallet(c.organization_id);
 SELECT * INTO c FROM billing.checkout WHERE id=cid FOR UPDATE;
 IF c.version IS DISTINCT FROM expected OR c.refund_hold IS NULL THEN RETURN 'conflict'; END IF;
 -- Declining pays nothing out, so it needs no look at the provider. The missing
 -- answer stays noted and the next request asks for it.
 result:=billing.refund_block(c,checked OR NOT approve);
 IF result IS NOT NULL THEN RETURN result; END IF;
 IF c.refund_approved_at IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF NOT approve THEN
   PERFORM billing.release(c.organization_id,gen_random_uuid(),c.refund_hold,c.refund_cents,at_ms);
   UPDATE billing.checkout SET refund_hold=NULL,refund_cents=0,version=version+1 WHERE id=cid;
 ELSIF c.provider='bank' THEN
   -- The operator has already sent the money back by transfer.
   receipt:=jsonb_build_object('provider','bank','mode','live','account','bank','eventId','refund:'||c.refund_hold,
     'action','refund','checkoutId',c.id,'paymentId',c.payment_id,'occurredAt',at_ms,'refundedGrossCents',billing.refund_gross(c),
     'refundId',c.refund_hold,'pack',billing.checkout_pack(c));
   result:=billing.book_payment(receipt,encode(sha256(convert_to(receipt::text,'UTF8')),'hex'));
   IF result<>'applied' THEN RAISE check_violation; END IF;
 ELSE
   PERFORM billing.next_refund_round(c,who,at_ms);
   UPDATE billing.checkout SET refund_approved_at=at_ms,version=version+1 WHERE id=cid;
   INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,due_at)
   VALUES(gen_random_uuid(),c.account_id,'refund:'||c.refund_hold,'refund',c.id::text,
     encode(sha256(convert_to(c.refund_hold::text,'UTF8')),'hex'),at_ms,at_ms)
   -- Approved again after the provider refused. It is still the same request.
   ON CONFLICT(account_id,delivery_key) DO UPDATE SET attempts=0,due_at=at_ms+300000,done_at=NULL,outcome=NULL;
   PERFORM pg_notify('cf_payments','');
 END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,CASE WHEN approve THEN 'refund_approved' ELSE 'refund_declined' END,who,cid);
 PERFORM app.org_event(c.organization_id,CASE WHEN approve THEN 'refund' ELSE 'refundDeclined' END,who,cid::text,note,NULL,c.refund_cents::text);
 RETURN 'ok';
END $$;
DROP FUNCTION billing.refund_by_transfer(uuid,integer,text,text);
CREATE FUNCTION billing.refund_by_transfer(cid uuid,expected integer,bank_hash text,note text,checked boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); c billing.checkout; receipt jsonb; blocked text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=cid;
 IF NOT FOUND OR bank_hash IS NULL OR bank_hash !~ '^[0-9a-f]{64}$' OR note IS NULL OR length(trim(note)) NOT BETWEEN 1 AND 500
 THEN RAISE insufficient_privilege; END IF;
 -- The same order as an incoming payment: payment, wallet, purchase.
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(c.payment_id));
 PERFORM billing.lock_wallet(c.organization_id);
 SELECT * INTO c FROM billing.checkout WHERE id=cid FOR UPDATE;
 IF c.version IS DISTINCT FROM expected OR c.refund_hold IS NULL OR c.seller<>'operator' OR c.account_id IS NULL THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM billing.checkout_event x WHERE x.event_key='refund-bank:'||bank_hash) THEN RETURN 'bank_used'; END IF;
 blocked:=billing.refund_block(c,checked);
 IF blocked IS NOT NULL THEN RETURN blocked; END IF;
 IF c.refund_approved_at IS NOT NULL THEN RETURN 'conflict'; END IF;
 PERFORM billing.next_refund_round(c,who,at_ms);
 receipt:=jsonb_build_object('provider',c.provider,'mode',c.mode,'account',c.account,'eventId','refund-bank:'||bank_hash,
   'action','refund','checkoutId',c.id,'paymentId',c.payment_id,'occurredAt',at_ms,
   'refundedGrossCents',billing.refund_gross(c),'refundId',c.refund_hold,'pack',billing.checkout_pack(c));
 IF billing.book_payment(receipt,encode(sha256(convert_to(receipt::text,'UTF8')),'hex'))<>'applied' THEN RAISE check_violation; END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'refund_bank',who,cid);
 PERFORM app.org_event(c.organization_id,'refund',who,cid::text,note,NULL,c.refund_cents::text);
 RETURN 'ok';
END $$;
CREATE OR REPLACE FUNCTION billing.operator_payments() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('saleApproval',(SELECT i.sale_approval FROM app.installation i),
  'refunds',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'version',c.version,'organization',o.name,'provider',c.provider,
      'mode',c.mode,'seller',c.seller,'paidAt',c.paid_at,'netCents',c.refund_cents,'grossCents',billing.refund_gross(c),
      'failed',coalesce(q.failed,false),'proof',CASE billing.refund_block(c,false) WHEN 'unresolved' THEN 'waiting'
        WHEN 'unconfirmed' THEN 'confirm' ELSE 'none' END,'decideAt',q.decide_at,'paymentId',c.payment_id)
      ORDER BY c.paid_at,c.id)
    FROM billing.checkout c JOIN app.organization o ON o.id=c.organization_id
    CROSS JOIN LATERAL (SELECT bool_or(d.delivery_key='refund:'||c.refund_hold AND d.outcome='failed') AS failed,
        -- The first attempt is usually answered at once and nothing to look at.
        bool_or(d.refund_state='sent' AND d.done_at IS NULL AND (d.attempts>1
          OR d.refund_last_at<extract(epoch FROM statement_timestamp())*1000-300000)) AS late,
        max(billing.refund_open_until(d,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
          FILTER (WHERE d.refund_state='sent' AND d.done_at IS NULL) AS decide_at
      FROM billing.open_refunds(c) d) q
    WHERE c.refund_hold IS NOT NULL AND (c.refund_approved_at IS NULL OR q.late) AND c.provider<>'sample'),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC) FROM (
      SELECT v.received_at AS at,jsonb_build_object('id',v.id,'organization',o.name,'provider',v.provider,'mode',v.mode,'at',v.received_at,
        'grossCents',(v.receipt#>>'{pack,grossCents}')::int,'credited',c.paid_at IS NOT NULL) AS item
      FROM billing.checkout_event v LEFT JOIN billing.checkout c ON c.id=v.checkout_id LEFT JOIN app.organization o ON o.id=c.organization_id
      WHERE v.provider<>'sample' AND (v.status='quarantined' OR v.conflict_hash IS NOT NULL)
      ORDER BY v.received_at DESC LIMIT 50) x),'[]'::jsonb),
  'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'organization',x.name,'provider',x.provider,'mode',x.mode,'paidAt',x.paid_at,
      'netCents',x.net,'grossCents',x.gross,'usable',billing.purchase_posts(x.c)) ORDER BY x.paid_at DESC,x.id)
    FROM (SELECT c,c.id,o.name,c.provider,c.mode,c.paid_at,c.net,c.gross FROM billing.checkout c
      JOIN app.organization o ON o.id=c.organization_id
      WHERE c.paid_at IS NOT NULL AND c.provider<>'sample' ORDER BY c.paid_at DESC,c.id LIMIT 25) x),'[]'::jsonb));
END $$;
-- Before a bank transfer the server reads at the provider once more. NULL: nothing was
-- ever ordered there. A refund that is booked already does not count.
CREATE FUNCTION billing.ordered_refunds(cid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('accountId',c.account_id,'paymentId',c.payment_id,'requestIds',jsonb_agg(substr(d.delivery_key,8)))
   FROM billing.checkout c CROSS JOIN LATERAL billing.open_refunds(c) d
   WHERE c.id=cid AND (d.refund_state IS NOT NULL OR d.refund_round>0) GROUP BY c.id);
END $$;
-- That reading found a refund. The worker reads the purchase again and books it.
CREATE FUNCTION billing.recheck_payment(cid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.operator_actor();
 INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,due_at)
 SELECT gen_random_uuid(),c.account_id,'found:'||c.id||':'||at_ms,'check',c.session,
   encode(sha256(convert_to(c.session,'UTF8')),'hex'),at_ms,at_ms
  FROM billing.checkout c WHERE c.id=cid AND c.session IS NOT NULL AND c.account_id IS NOT NULL
 ON CONFLICT(account_id,delivery_key) DO NOTHING;
 PERFORM pg_notify('cf_payments','');
END $$;

REVOKE ALL ON FUNCTION billing.refund_open_until(billing.payment_delivery,bigint),billing.send_refund(uuid,integer),
 billing.answer_refund(uuid,integer,text),billing.open_refunds(billing.checkout),billing.refund_block(billing.checkout,boolean),
 billing.next_refund_round(billing.checkout,text,bigint),billing.decide_refund(uuid,integer,boolean,text,boolean),
 billing.refund_by_transfer(uuid,integer,text,text,boolean),billing.ordered_refunds(uuid),billing.recheck_payment(uuid)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.decide_refund(uuid,integer,boolean,text,boolean),
 billing.refund_by_transfer(uuid,integer,text,text,boolean),billing.ordered_refunds(uuid),billing.recheck_payment(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.send_refund(uuid,integer),billing.answer_refund(uuid,integer,text) TO cf_worker;
