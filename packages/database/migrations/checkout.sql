-- Provider receipts, payment identifiers and identity links stay server-side.
-- This release only enables a sample processor on disposable installations.
CREATE POLICY maintenance ON billing.checkout TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.checkout_event TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.checkout,billing.checkout_event FROM PUBLIC,cf_app,cf_worker;

-- Round cumulative net once, never the individual webhook deltas. A loss
-- already reverses the remaining balance, including any disputed taxes.
CREATE FUNCTION billing.refunded_net(c billing.checkout) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.dispute='lost' THEN c.net
   ELSE ((c.refunded_gross::bigint*c.net+c.gross/2)/c.gross)::integer END
$$;

-- Optional benefit policies run inside the same transaction, after posting.
CREATE FUNCTION billing.payment_changed(c billing.checkout,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN RETURN; END $$;

-- Pending reservations released during a dispute remain unavailable.
CREATE OR REPLACE FUNCTION billing.payment_eligible(tranche uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() AND NOT EXISTS (SELECT FROM billing.checkout c WHERE c.id=$1 AND c.dispute IN ('open','lost'))
$$;
REVOKE ALL ON FUNCTION billing.payment_eligible(uuid) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.checkout_access(team uuid) RETURNS app.membership
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); m app.membership; cred jsonb:=app.config('credential')::jsonb;
BEGIN
 IF session_user<>'cf_app' OR NOT billing.test_profile() OR cred->>'kind' IS DISTINCT FROM 'session'
    OR cred->>'expectedAccess' IS NULL OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess'
    OR info->>'billing' IS DISTINCT FROM 'true' OR info->>'level'='customer' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM billing.lock_book(team,cred->>'subject');
 m:=app.lock_org(team,cred->>'expectedAccess',(info->>'revision')::int);
 IF m.user_id IS NULL OR NOT m.active OR m.level='customer' OR (m.role='member' AND NOT m.billing)
   THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;

REVOKE ALL ON FUNCTION billing.refunded_net(billing.checkout),
  billing.payment_changed(billing.checkout,bigint),billing.checkout_access(uuid) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.checkout_pack(c billing.checkout) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('priceVersion',c.price_version,'taxVersion',c.tax_version,'currency',c.currency,
   'netCents',c.net,'grossCents',c.gross,'taxCents',c.tax)
$$;

CREATE FUNCTION billing.checkout_list(team uuid, page_no integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); cred jsonb:=app.config('credential')::jsonb; items jsonb;
 stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); who text;
BEGIN
 IF session_user<>'cf_app' OR NOT billing.test_profile() OR cred->>'kind' IS DISTINCT FROM 'session'
    OR cred->>'expectedAccess' IS NULL OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess'
    OR info->>'billing' IS DISTINCT FROM 'true' OR info->>'level'='customer' OR page_no NOT BETWEEN 1 AND 10000
   THEN RAISE insufficient_privilege; END IF;
 SELECT i.actor INTO STRICT who FROM app.identity() i WHERE i.granted_site IS NULL;
 WITH page AS (
  SELECT id FROM billing.checkout WHERE organization_id=team ORDER BY created_at DESC,id LIMIT 25 OFFSET (page_no-1)*25
 ), funds AS MATERIALIZED (SELECT f.* FROM billing.funding(team) f WHERE f.tranche IN (SELECT id FROM page))
 SELECT jsonb_agg(jsonb_build_object(
   'id',c.id,'version',c.version,'createdAt',c.created_at,'expiresAt',c.expires_at,
   'myPurchase',c.beneficiary=who,'pack',billing.checkout_pack(c),'paidAt',c.paid_at,
   'feeCents',c.fee,'refundedGrossCents',c.refunded_gross,'reversedCents',billing.refunded_net(c),
   'pendingCents',c.refund_cents,'dispute',c.dispute,'blockedCents',coalesce(f.blocked+CASE WHEN f.eligible THEN 0 ELSE f.available END,0),
   'refundableCents',CASE WHEN c.dispute IN ('none','won') AND c.refund_hold IS NULL THEN coalesce(f.available,0) ELSE 0 END,
   'waiting',e.waiting,'review',coalesce(e.review,false)) ORDER BY c.created_at DESC,c.id)
 INTO items FROM billing.checkout c JOIN page USING(id) LEFT JOIN funds f ON f.tranche=c.id
 CROSS JOIN LATERAL (
    SELECT count(*) FILTER(WHERE status='waiting') AS waiting,
      bool_or(status='quarantined' OR conflict_hash IS NOT NULL) AS review
    FROM billing.checkout_event WHERE checkout_id=c.id AND provider=c.provider AND account=c.account AND mode=c.mode
 ) e;
 RETURN jsonb_build_object('organizationId',team,'asOf',stamp,'owner',info->>'role'='owner',
    'items',coalesce(items,'[]'::jsonb),'total',(SELECT count(*) FROM billing.checkout WHERE organization_id=team),
    'reconciliation',billing.reconciliation(team,stamp));
END $$;

-- No payment event can originate from a redirect. The simulator obtains
-- its immutable instructions only after locking the original payer.
CREATE FUNCTION billing.sample_checkout(team uuid,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 m app.membership:=billing.checkout_access(team); c billing.checkout; kind text:=cmd->>'action';
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 who text:=m.user_id; pack jsonb:=cmd->'pack'; refund integer; target_gross integer;
BEGIN
 IF cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE insufficient_privilege; END IF;
 IF kind='create' THEN
   SELECT * INTO c FROM billing.checkout WHERE organization_id=team AND beneficiary=who AND request_id=(cmd->>'requestId')::uuid;
   IF NOT FOUND THEN
     IF pack->>'currency' IS DISTINCT FROM 'EUR' OR pack->>'taxVersion' IS DISTINCT FROM 'test-19-v1'
       OR pack->>'priceVersion' IS DISTINCT FROM '1'
       OR (pack->>'netCents')::integer NOT IN (1000,2000,5000,10000,20000)
       OR (pack->>'taxCents')::integer*100<>(pack->>'netCents')::int*19 THEN RETURN NULL; END IF;
     INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,
       price_version,tax_version,net,tax,gross,created_at,expires_at)
     VALUES(gen_random_uuid(),team,who,app.config('epoch')::uuid,(cmd->>'requestId')::uuid,'sample','test','sample-eu','EUR',
       1,'test-19-v1',(pack->>'netCents')::int,(pack->>'taxCents')::int,(pack->>'grossCents')::int,at_ms,at_ms+1800000)
     RETURNING * INTO c;
   END IF;
   IF billing.checkout_pack(c) IS DISTINCT FROM pack THEN RETURN NULL; END IF;
 ELSE
   SELECT * INTO c FROM billing.checkout WHERE organization_id=team AND id=(cmd->>'id')::uuid FOR UPDATE;
   IF NOT FOUND OR c.epoch<>app.config('epoch')::uuid OR c.provider<>'sample' OR c.mode<>'test' THEN RETURN NULL; END IF;
   IF (kind='pay' AND c.beneficiary<>who) OR (kind<>'pay' AND m.role<>'owner') THEN RAISE insufficient_privilege; END IF;
   IF c.version IS DISTINCT FROM (cmd->>'version')::int THEN RETURN NULL; END IF;
   IF kind='pay' THEN
     IF c.paid_at IS NOT NULL OR c.expires_at<=at_ms THEN RETURN NULL; END IF;
   ELSIF c.paid_at IS NULL THEN RETURN NULL;
   ELSIF kind='requestRefund' THEN
     refund:=(cmd->>'netCents')::int;
     IF c.dispute NOT IN ('none','won') OR c.refund_hold IS NOT NULL OR refund IS NULL OR refund<1 OR
       refund>coalesce((billing.tranche_state(team,c.id,at_ms)->>'availableCents')::int,0) THEN RETURN NULL; END IF;
     UPDATE billing.checkout SET refund_hold=billing.hold(team,gen_random_uuid(),c.id,refund,at_ms),
       refund_cents=refund,version=version+1 WHERE id=c.id RETURNING * INTO c;
   ELSIF kind IN ('refund','cancelRefund') THEN
     IF c.refund_hold IS NULL THEN RETURN NULL; END IF;
     target_gross:=((billing.refunded_net(c)+c.refund_cents)::bigint*c.gross+c.net/2)/c.net;
   ELSIF kind='dispute' THEN
     IF c.dispute<>'none' OR c.refund_hold IS NOT NULL OR c.refunded_gross=c.gross THEN RETURN NULL; END IF;
   ELSIF kind='win' THEN
     IF c.dispute NOT IN ('open','lost') THEN RETURN NULL; END IF;
   ELSIF kind='lose' THEN
     IF c.dispute<>'open' THEN RETURN NULL; END IF;
   ELSE RETURN NULL;
   END IF;
 END IF;
 IF kind IN ('create','requestRefund') THEN
   RETURN jsonb_build_object('id',c.id);
 END IF;
 RETURN jsonb_build_object('id',c.id,'intent',jsonb_build_object(
     'provider',c.provider,'mode',c.mode,'account',c.account,'paymentId',coalesce(c.payment_id,'sample-'||c.id),
     'checkoutId',c.id,'pack',billing.checkout_pack(c),'occurredAt',at_ms,
     'refundId',c.refund_hold,'refundedGrossCents',coalesce(target_gross,c.refunded_gross),
     'action',kind));
END $$;

REVOKE ALL ON FUNCTION billing.checkout_pack(billing.checkout),billing.checkout_list(uuid,integer),
  billing.sample_checkout(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.checkout_list(uuid,integer),billing.sample_checkout(uuid,jsonb) TO cf_app;
