-- Only when Polar sells the credit can a customer buy privately. Keep the
-- business confirmation of every existing order and the original rules for
-- Stripe, bank transfers and samples. No buyer details are inferred or changed.
ALTER TABLE billing.checkout
 DROP CONSTRAINT checkout_seller,
 ADD CONSTRAINT checkout_seller CHECK (seller IN ('operator','polar','stripe')
   AND (account_id IS NULL)=(provider IN ('sample','bank'))
   AND ((business_at IS NULL)=(account_id IS NULL)
     OR (business_at IS NULL AND (provider,seller)=('polar','polar') AND net BETWEEN 500 AND 20000 AND net%100=0))
   AND returned_net BETWEEN 0 AND net
   AND (refund_approved_at IS NULL OR refund_hold IS NOT NULL)
   AND method~'^[a-z0-9_]{1,40}$' AND (method IS NULL OR paid_at IS NOT NULL));

CREATE OR REPLACE FUNCTION billing.begin_checkout(team uuid,request uuid,net_cents integer,aid uuid,shown_gross integer,company boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,true); c billing.checkout; p billing.payment_account; q jsonb; block text;
 polar boolean; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE organization_id=team AND beneficiary=m.user_id AND request_id=request;
 IF FOUND THEN
   -- The provider may already have supplied tax and gross. Only an operator's
   -- total was part of the original request. The buyer's choice always was.
   IF c.account_id IS NULL OR (c.net,c.account_id,c.business_at IS NOT NULL) IS DISTINCT FROM (net_cents,aid,company)
      OR (CASE WHEN c.seller='operator' THEN c.gross END) IS DISTINCT FROM shown_gross
     THEN RETURN jsonb_build_object('error','conflict'); END IF;
   RETURN jsonb_build_object('id',c.id,'session',c.session,'taxCents',c.tax,'taxVersion',c.tax_version);
 END IF;
 SELECT a.* INTO p FROM billing.payment_account a JOIN app.installation i ON i.epoch=a.epoch
  WHERE a.id=aid AND a.enabled FOR SHARE OF a;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 IF p.mode='test' AND NOT billing.test_profile() AND app.mail_operator() IS NULL THEN
   RETURN jsonb_build_object('error','unavailable'); END IF;
 polar:=(p.provider,p.seller)=('polar','polar');
 IF net_cents IS NULL OR net_cents NOT BETWEEN 500 AND 20000 OR net_cents%100<>0 THEN RAISE insufficient_privilege; END IF;
 IF NOT polar AND net_cents NOT IN (1000,2000,5000,10000,20000) THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 IF company IS NULL OR (NOT company AND NOT polar) THEN RETURN jsonb_build_object('error','business_only'); END IF;
 IF (p.seller='operator')<>(shown_gross IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
 block:=billing.sale_block(team,p.mode='live',p.seller);
 -- sale_block also reports a stored private profile to payment_view. Only an
 -- explicit private Polar order may proceed with that profile. Live sales
 -- still require approval and a business order still needs a compatible profile.
 IF polar AND NOT company AND block='business_only' THEN block:=NULL; END IF;
 IF block IS NOT NULL THEN RETURN jsonb_build_object('error',CASE block WHEN 'seller_missing' THEN 'unavailable' ELSE block END); END IF;
 IF p.seller='operator' THEN
   q:=billing.invoice_quote(team,net_cents);
   IF q ? 'blocked' THEN RETURN jsonb_build_object('error','blocked','quote',q); END IF;
   IF (q->>'grossCents')::int<>shown_gross THEN RETURN jsonb_build_object('error','price_changed','quote',q); END IF;
 END IF;
 IF (SELECT count(*) FROM billing.checkout x WHERE x.organization_id=team AND x.paid_at IS NULL
   AND x.created_at>at_ms-3600000)>=10 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,
   price_version,tax_version,net,tax,gross,created_at,expires_at,account_id,seller,business_at)
 VALUES(gen_random_uuid(),team,m.user_id,app.config('epoch')::uuid,request,p.provider,p.mode,p.reference,'EUR',
   1,coalesce(q->>'taxVersion','pending'),net_cents,(q->>'taxCents')::int,(q->>'grossCents')::int,at_ms,at_ms+86400000,
   p.id,p.seller,CASE WHEN company THEN at_ms END) RETURNING * INTO c;
 IF p.seller='operator' THEN PERFORM billing.invoice_prepare(c.id,at_ms); END IF;
 RETURN jsonb_build_object('id',c.id,'session',NULL,'taxCents',c.tax,'taxVersion',c.tax_version);
END $$;
