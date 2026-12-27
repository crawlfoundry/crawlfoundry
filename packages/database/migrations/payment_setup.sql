-- This table and its sealed credentials are managed only in SQL.
ALTER TABLE billing.payment_account
 ADD COLUMN test_reason text,
 ADD COLUMN write_proven boolean NOT NULL DEFAULT false,
 ADD COLUMN hook_verified_at bigint,
 ADD COLUMN hook_origin text,
 ADD CONSTRAINT payment_hook_proof CHECK ((hook_verified_at IS NULL)=(hook_origin IS NULL)
   AND (hook_verified_at IS NULL OR (hook_sealed IS NOT NULL AND hook_verified_at>0))),
 ADD CONSTRAINT payment_check_reason CHECK (test_reason IN (
   'invalid_key',
   'test_key_in_live',
   'live_key_in_test',
   'missing_organizations_read',
   'missing_products_read',
   'missing_checkouts_read',
   'missing_orders_read',
   'missing_account_read',
   'missing_checkout_sessions_read',
   'missing_payment_intents_read',
   'missing_charges_read',
   'missing_balance_transactions_read',
   'missing_refunds_read',
   'missing_refunds_write',
   'missing_disputes_read',
   'wrong_organization',
   'charges_disabled',
   'checkout_refused',
   'product_not_found',
   'product_archived',
   'product_subscription',
   'product_required',
   'no_products',
   'unavailable',
   'invalid_response'));

ALTER TABLE billing.payment_delivery
 ADD COLUMN refund_reason text,
 ADD CONSTRAINT payment_refund_reason CHECK (refund_reason IN ('invalid_key','missing_refunds_read','missing_refunds_write'));

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('billing.payment_accounts()',
    $a$'testOutcome',p.test_outcome,$a$,
    $b$'testOutcome',p.test_outcome,'testReason',p.test_reason,'writeProven',p.write_proven,
   'hookVerifiedAt',p.hook_verified_at,'hookOrigin',p.hook_origin,$b$),
   ('billing.payment_hook(uuid)',
    $a$'secret',p.hook_sealed$a$,
    $b$'secret',p.hook_sealed,'version',p.version$b$),
   -- A secret from before a restore cannot be opened any more.
   ('billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text)',
    $a$hook_sealed=coalesce(hook_secret,hook_sealed),$a$,
    $b$hook_sealed=coalesce(hook_secret,CASE WHEN epoch=app.config('epoch')::uuid THEN hook_sealed END),$b$),
   ('billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text)',
    $a$product=coalesce(item,product),$a$,
    $b$product=CASE WHEN a.retired_at IS NULL THEN coalesce(item,product) ELSE item END,$b$),
   ('billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text)',
    $a$enabled=false,retired_at=NULL,$a$,
    $b$test_reason=NULL,
    write_proven=write_proven AND secret IS NULL AND epoch=app.config('epoch')::uuid,
    hook_verified_at=CASE WHEN hook_secret IS NULL AND secret IS NULL AND coalesce(item,product) IS NOT DISTINCT FROM product
      AND epoch=app.config('epoch')::uuid THEN hook_verified_at END,
    hook_origin=CASE WHEN hook_secret IS NULL AND secret IS NULL AND coalesce(item,product) IS NOT DISTINCT FROM product
      AND epoch=app.config('epoch')::uuid THEN hook_origin END,
    enabled=a.enabled AND a.epoch=app.config('epoch')::uuid,retired_at=NULL,$b$),
   ('billing.change_payment_account(uuid,integer,text,text)',
    $a$hook_sealed=a.hook_sealed,$a$,
    $b$hook_sealed=a.hook_sealed,
  write_proven=write_proven AND a.sealed IS NOT NULL,
  hook_verified_at=CASE WHEN a.hook_sealed IS NOT NULL THEN hook_verified_at END,
  hook_origin=CASE WHEN a.hook_sealed IS NOT NULL THEN hook_origin END,$b$),
   ('billing.change_payment_account(uuid,integer,text,text)',
    $a$IF a.retired_at IS NOT NULL OR (a.provider='polar'$a$,
    $b$IF a.epoch IS DISTINCT FROM app.config('epoch')::uuid OR a.sealed IS NULL
     OR a.retired_at IS NOT NULL OR (a.provider='polar'$b$),
   ('billing.operator_payments()',
    $a$'failed',coalesce(q.failed,false),$a$,
    $b$'failed',coalesce(q.failed,false),'reason',q.reason,$b$),
   ('billing.operator_payments()',
    $a$AS failed,$a$,
    $b$AS failed,
        max(d.refund_reason) FILTER (WHERE d.delivery_key='refund:'||c.refund_hold) AS reason,$b$),
   -- A reason belongs to its own attempt only.
   ('billing.claim_delivery()',
    $a$SET attempts=attempts+1,$a$,
    $b$SET attempts=attempts+1,refund_reason=NULL,$b$),
   -- Polar notes no order, so every earlier request without a booked refund is looked for.
   ('billing.claim_delivery()',
    $a$AND (o.refund_state IS NOT NULL$a$,
    $b$AND (c.provider='polar' OR o.refund_state IS NOT NULL$b$),
   ('billing.decide_refund(uuid,integer,boolean,text,boolean)',
    $a$attempts=0,due_at=at_ms+300000,$a$,
    $b$attempts=0,due_at=CASE WHEN payment_delivery.refund_reason IS NULL THEN at_ms+300000 ELSE at_ms END,
     refund_reason=NULL,$b$),
   ('billing.record_payment_test(uuid,integer,text)',
    $a$test_outcome=result$a$,
    $b$test_outcome=result,test_reason=NULL$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE FUNCTION billing.record_payment_check(aid uuid,expected integer,result text,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 UPDATE billing.payment_account SET tested_at=floor(extract(epoch FROM clock_timestamp())*1000),
   test_outcome=result,test_reason=reason
 WHERE id=aid AND version=expected AND epoch=app.config('epoch')::uuid AND retired_at IS NULL
   AND sealed IS NOT NULL AND (result='ok')=(reason IS NULL);
 RETURN FOUND;
END $$;

-- Evidence for the setup only. It never waits for a purchase or a change of the account.
CREATE FUNCTION billing.confirm_payment_hook(address uuid,expected integer,origin text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE aid uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT p.id INTO aid FROM billing.payment_account p
  WHERE p.hook=address AND p.version=expected AND p.hook_sealed IS NOT NULL
   AND p.epoch=(SELECT i.epoch FROM app.installation i) FOR NO KEY UPDATE OF p SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE billing.payment_account p SET hook_verified_at=greatest(p.hook_verified_at,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint),hook_origin=origin WHERE p.id=aid;
 RETURN true;
END $$;

-- The free check cannot try a right to write. A refused order notes it here and switches nothing.
CREATE FUNCTION billing.note_payment_refusal(aid uuid,expected integer,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR coalesce(reason,'') NOT IN ('invalid_key','checkout_refused')
  THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.payment_account p SET tested_at=floor(extract(epoch FROM clock_timestamp())*1000),
   test_outcome='auth',test_reason=reason,write_proven=false
 WHERE p.id=aid AND p.version=expected AND p.enabled AND p.epoch=(SELECT i.epoch FROM app.installation i);
 RETURN FOUND;
END $$;

-- Only a newly opened session proves a write, never a resumed checkout. A refused write
-- takes the proof back, because the free check cannot see that the right is missing.
CREATE FUNCTION billing.bind_payment_session(team uuid,cid uuid,session_ref text,expected integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT billing.bind_session(team,cid,session_ref) THEN RETURN false; END IF;
 UPDATE billing.payment_account p SET write_proven=true FROM billing.checkout c
 WHERE c.id=cid AND c.organization_id=team AND c.session=session_ref AND c.account_id=p.id
   AND p.version=expected AND p.epoch=app.config('epoch')::uuid AND NOT p.write_proven;
 RETURN true;
END $$;

-- A refusal concerns this attempt only. An earlier unanswered Stripe order stays open.
CREATE FUNCTION billing.record_refund_attempt(did uuid,attempt integer,expected integer,answer text,sent boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery;
 access_reasons constant text[]:=ARRAY['invalid_key','missing_refunds_read','missing_refunds_write'];
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR sent IS NULL OR answer IS NULL
   OR (sent AND answer NOT IN ('created','invalid_key','missing_refunds_write'))
   OR (NOT sent AND answer NOT IN ('invalid_key','missing_refunds_read'))
  THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO d FROM billing.payment_delivery WHERE id=did AND kind='refund' FOR UPDATE;
 IF NOT FOUND OR d.done_at IS NOT NULL OR d.attempts IS DISTINCT FROM attempt THEN RETURN; END IF;
 UPDATE billing.payment_delivery SET refund_reason=nullif(answer,'created') WHERE id=did;
 IF answer='created' THEN
   PERFORM billing.answer_refund(did,attempt,'found');
   UPDATE billing.payment_account p SET write_proven=true,
     tested_at=CASE WHEN test_reason=ANY(access_reasons) THEN at_ms ELSE tested_at END,
     test_reason=CASE WHEN NOT (test_reason=ANY(access_reasons)) THEN test_reason END,
     test_outcome=CASE WHEN test_reason=ANY(access_reasons) THEN 'ok' ELSE test_outcome END
    WHERE p.id=d.account_id AND p.version=expected AND p.epoch=(SELECT epoch FROM app.installation);
 ELSE
   IF sent AND d.refund_sends>1 THEN
     PERFORM billing.answer_refund(did,attempt,'skipped');
   ELSIF sent AND d.refund_state='sent' THEN
     PERFORM billing.answer_refund(did,attempt,'refused');
   ELSE
     PERFORM billing.finish_delivery(did,'failed');
   END IF;
   UPDATE billing.payment_account p SET tested_at=at_ms,test_outcome='auth',test_reason=answer,
     write_proven=p.write_proven AND NOT sent
    WHERE p.id=d.account_id AND p.version=expected AND p.epoch=(SELECT epoch FROM app.installation);
 END IF;
END $$;

REVOKE ALL ON FUNCTION billing.record_refund_attempt(uuid,integer,integer,text,boolean) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION billing.record_refund_attempt(uuid,integer,integer,text,boolean) TO cf_worker;
REVOKE ALL ON FUNCTION billing.bind_payment_session(uuid,uuid,text,integer) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION billing.bind_payment_session(uuid,uuid,text,integer) TO cf_app;
REVOKE ALL ON FUNCTION billing.record_payment_check(uuid,integer,text,text),billing.confirm_payment_hook(uuid,integer,text),
 billing.note_payment_refusal(uuid,integer,text) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION billing.record_payment_check(uuid,integer,text,text),billing.confirm_payment_hook(uuid,integer,text),
 billing.note_payment_refusal(uuid,integer,text) TO cf_app;
