-- Polar does not remember a key. Never send twice in the same round. Both
-- providers can also acknowledge an order before their list shows the receipt.
-- Acknowledged money stays on hold even if a later read is empty.
ALTER TABLE billing.payment_delivery ADD COLUMN refund_seen boolean NOT NULL DEFAULT false
 CHECK (NOT refund_seen OR (kind='refund' AND refund_state IS NOT DISTINCT FROM 'sent'));

-- A claim is a snapshot. A manual refund may have reduced the outstanding
-- amount while the worker was reading at the provider. Lock the purchase
-- before the delivery, in the same order used by decide_refund.
DROP FUNCTION billing.send_refund(uuid,integer);
CREATE FUNCTION billing.send_refund(did uuid,attempt integer,net_cents integer,gross_cents integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery; c billing.checkout; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO c FROM billing.payment_delivery o JOIN billing.checkout x ON x.id=o.object::uuid
   WHERE o.id=did AND o.kind='refund' FOR UPDATE OF x;
 IF NOT FOUND OR c.refund_hold IS NULL OR c.refund_approved_at IS NULL
   OR c.refund_cents IS DISTINCT FROM net_cents OR billing.refund_gross(c) IS DISTINCT FROM gross_cents THEN RETURN NULL; END IF;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL OR d.attempts=0 OR d.attempts IS DISTINCT FROM attempt OR d.refund_seen
   OR d.delivery_key<>'refund:'||c.refund_hold OR d.account_id IS DISTINCT FROM c.account_id
   OR d.refund_state<>'sent' OR d.refund_first_at+82800000<=at_ms
   OR (c.provider='polar' AND (d.refund_sends>0 OR billing.refund_block(c,false) IS NOT NULL))
   OR c.provider NOT IN ('stripe','polar') THEN RETURN NULL; END IF;
 UPDATE billing.payment_delivery SET refund_state='sent',refund_sends=refund_sends+1,
   refund_first_at=coalesce(refund_first_at,at_ms),refund_last_at=greatest(refund_last_at,at_ms) WHERE id=did;
 RETURN d.refund_round;
END $$;

DROP FUNCTION billing.answer_refund(uuid,integer,text);
CREATE FUNCTION billing.answer_refund(did uuid,attempt integer,answer text,earlier uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery; c billing.checkout; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR answer IS NULL OR answer NOT IN ('found','other','skipped','refused','absent')
    OR (answer='other')<>(earlier IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO c FROM billing.payment_delivery o JOIN billing.checkout x ON x.id=o.object::uuid
   WHERE o.id=did AND o.kind='refund' FOR UPDATE OF x;
 IF NOT FOUND OR c.provider NOT IN ('stripe','polar') THEN RETURN; END IF;
 IF c.provider='polar' AND answer='skipped' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 -- A late acknowledgement for this approval remains proof. A late refusal
 -- cannot undo a later attempt. A new approval always has a new delivery ID.
 IF NOT FOUND OR d.done_at IS NOT NULL OR attempt IS NULL OR attempt NOT BETWEEN 1 AND d.attempts
   OR (d.attempts<>attempt AND (answer<>'found' OR d.refund_state IS DISTINCT FROM 'sent')) THEN RETURN; END IF;
 IF answer='found' THEN
   UPDATE billing.payment_delivery SET refund_state='sent',refund_seen=true,refund_sends=greatest(refund_sends,1),
     refund_first_at=coalesce(refund_first_at,at_ms),refund_last_at=greatest(refund_last_at,at_ms),refund_absent_at=NULL
    WHERE id=did AND NOT refund_seen;
 ELSIF answer='other' THEN
   -- Wake up only the request whose marker actually turned up. It will book
   -- the receipt. An unrelated earlier refusal must not block this purchase.
   UPDATE billing.payment_delivery o SET refund_state='sent',refund_seen=true,refund_sends=greatest(o.refund_sends,1),
     refund_first_at=coalesce(o.refund_first_at,at_ms),refund_last_at=greatest(o.refund_last_at,at_ms),
     refund_absent_at=NULL,due_at=at_ms,done_at=NULL,outcome=NULL
    FROM billing.open_refunds(c) x WHERE o.id=x.id AND x.id<>did AND x.delivery_key='refund:'||earlier
      AND (x.refund_state IS NOT NULL OR x.refund_round>0) AND NOT x.refund_seen;
   PERFORM billing.finish_delivery(did,'failed');
 ELSIF d.refund_state IS DISTINCT FROM 'sent' OR d.refund_seen THEN RETURN;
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
REVOKE ALL ON FUNCTION billing.send_refund(uuid,integer,integer,integer),
 billing.answer_refund(uuid,integer,text,uuid) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION billing.send_refund(uuid,integer,integer,integer),
 billing.answer_refund(uuid,integer,text,uuid) TO cf_worker;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- The report and the action it invokes must agree on lock order. Stale
   -- reports cannot change credentials, but can acknowledge the same order.
   ('billing.record_refund_attempt(uuid,integer,integer,text,boolean)',
    $a$SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL OR d.attempts IS DISTINCT FROM attempt THEN RETURN; END IF;$a$,
    $b$PERFORM 1 FROM billing.checkout WHERE id=(SELECT object::uuid FROM billing.payment_delivery
   WHERE id=did AND kind='refund') FOR UPDATE;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL THEN RETURN; END IF;
 IF d.attempts IS DISTINCT FROM attempt THEN
   IF answer='created' THEN PERFORM billing.answer_refund(did,attempt,'found'); END IF;
   RETURN;
 END IF;$b$),
   ('billing.finish_delivery(uuid,text)',
    $a$UPDATE billing.payment_delivery SET done_at=$a$,
    $b$IF result='failed' THEN
   PERFORM 1 FROM billing.checkout WHERE id=(SELECT object::uuid FROM billing.payment_delivery
     WHERE id=did AND kind='refund') FOR UPDATE;
 END IF;
 UPDATE billing.payment_delivery SET done_at=$b$),
   -- A late worker from the old approval must not answer for the new one.
   ('billing.decide_refund(uuid,integer,boolean,text,boolean)',
    $a$DO UPDATE SET attempts=0,$a$,
    $b$DO UPDATE SET id=excluded.id,attempts=0,$b$),
   -- Once a write has gone to Polar, only this request can be looked up.
   ('billing.claim_delivery()',
    $a$AND (c.provider='polar' OR o.refund_state IS NOT NULL OR o.refund_round>0)$a$,
    $b$AND NOT d.refund_seen AND (d.refund_state IS NULL OR c.provider='stripe')
           AND (o.refund_state IS NOT NULL OR o.refund_round>0)$b$),
   ('billing.claim_delivery()',
    $a$AND (x.live OR d.refund_state='sent')$a$,
    $b$AND (x.live OR d.refund_state='sent')
       AND NOT EXISTS(SELECT FROM billing.checkout_event e WHERE e.checkout_id=c.id AND e.receipt->>'refundId'=substr(d.delivery_key,8))$b$),
   -- Reading the original payment or another refund is not a receipt for this one.
   ('billing.finish_delivery(uuid,text)',
    $a$NOT (result IN ('failed','ignored') AND refund_state IS NOT DISTINCT FROM 'sent')$a$,
    $b$CASE WHEN refund_state='sent' THEN EXISTS(SELECT FROM billing.checkout_event e
     WHERE e.checkout_id=payment_delivery.object::uuid AND e.receipt->>'refundId'=substr(payment_delivery.delivery_key,8))
     ELSE true END$b$),
   -- Polar has no 23-hour window for repeats with a key. A pending refund
   -- has no guaranteed end time at either provider.
   ('billing.operator_payments()',
    $a$max(billing.refund_open_until(d,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
          FILTER (WHERE d.refund_state='sent' AND d.done_at IS NULL)$a$,
    $b$CASE WHEN NOT bool_or(d.refund_seen) THEN
          max(CASE WHEN c.provider='polar' AND d.refund_absent_at IS NULL
           THEN greatest(floor(extract(epoch FROM statement_timestamp())*1000)::bigint,d.refund_last_at+86700000)+3900000
           ELSE billing.refund_open_until(d,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) END)
          FILTER (WHERE d.refund_state='sent' AND d.done_at IS NULL) END$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Existing Polar attempts had no durable marker. A new approval can have
-- reset the attempt count. Leave a single untouched first approval alone.
-- Reopen acknowledged Stripe orders closed by a different receipt as well.
UPDATE billing.payment_delivery d SET refund_state='sent',refund_sends=greatest(d.refund_sends,1),
 refund_seen=coalesce(d.outcome IN ('applied','quarantined'),false),
 refund_first_at=coalesce(d.refund_first_at,least(d.received_at,s.at)),refund_last_at=greatest(d.refund_last_at,s.at),
 refund_absent_at=NULL,done_at=NULL,outcome=NULL,due_at=s.at
FROM billing.checkout c,(SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at) s
WHERE d.kind='refund' AND c.id::text=d.object AND
 ((c.provider='polar' AND d.refund_state IS NULL
    AND (d.attempts>0 OR c.refund_approved_at IS DISTINCT FROM d.received_at
     OR 'refund:'||c.refund_hold IS DISTINCT FROM d.delivery_key
     OR EXISTS(SELECT FROM billing.open_refunds(c) prior WHERE prior.id<>d.id)))
  OR (c.provider='stripe' AND d.refund_state='sent' AND d.done_at IS NOT NULL))
 AND NOT EXISTS(SELECT FROM billing.checkout_event e WHERE e.checkout_id=c.id AND e.receipt->>'refundId'=substr(d.delivery_key,8));
