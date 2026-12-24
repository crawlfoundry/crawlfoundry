-- Ordering, refunds, the operator's side and what the pages show, on the accounts
-- and the booking of payment_providers.sql.

-- The person at the checkout: signed in, allowed to manage the billing of an
-- open organization. checkout_access stays with the sample. Buying also needs
-- an open book, asking for a refund does not.
CREATE FUNCTION billing.payment_access(team uuid,buying boolean) RETURNS app.membership
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); m app.membership; cred jsonb:=app.config('credential')::jsonb;
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session'
    OR cred->>'expectedAccess' IS NULL OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess'
    OR info->>'billing' IS DISTINCT FROM 'true' OR info->>'level'='customer' THEN RAISE insufficient_privilege; END IF;
 IF buying THEN PERFORM billing.lock_book(team,cred->>'subject'); ELSE PERFORM billing.lock_wallet(team,cred->>'subject'); END IF;
 m:=app.lock_org(team,cred->>'expectedAccess',(info->>'revision')::int);
 IF m.user_id IS NULL OR NOT m.active OR m.level='customer' OR (m.role='member' AND NOT m.billing)
   THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;
-- Why this team cannot buy right now, or NULL. We sell to businesses only, with
-- complete invoice details. Test purchases do not need the operator's note.
CREATE FUNCTION billing.sale_block(team uuid,live boolean,merchant text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE buyer text;
BEGIN
 IF live AND (SELECT i.sale_approval FROM app.installation i) IS NULL THEN RETURN 'unavailable'; END IF;
 SELECT x.kind INTO buyer FROM billing.invoice_profile x WHERE x.organization_id=team;
 IF buyer='private' THEN RETURN 'business_only'; END IF;
 -- Polar collects name and address in its own checkout. For our own invoices the
 -- profile is needed, and a stored one always has both.
 IF merchant='operator' AND buyer IS NULL THEN RETURN 'details_missing'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION billing.sale_approval() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT i.sale_approval FROM app.installation i);
END $$;
-- NULL takes the note back and stops real sales at once.
CREATE FUNCTION billing.approve_sales(note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor();
BEGIN
 UPDATE app.installation SET sale_approval=nullif(trim(note),'');
 INSERT INTO app.system_event(at,event,actor)
 VALUES(floor(extract(epoch FROM clock_timestamp())*1000),CASE WHEN nullif(trim(note),'') IS NULL THEN 'sales_stopped' ELSE 'sales_approved' END,who);
END $$;
-- The list of purchases keeps its checks of person and access, but no longer
-- needs a disposable database.
DO $$
DECLARE source text:=pg_get_functiondef('billing.checkout_list(uuid,integer)'::regprocedure); part constant text:=' OR NOT billing.test_profile()';
BEGIN
 IF cardinality(string_to_array(source,part))<>2 THEN RAISE EXCEPTION 'Unexpected definition of billing.checkout_list'; END IF;
 EXECUTE replace(source,part,'');
END $$;

-- Order by someone allowed to manage the organization's billing. The server
-- decides the tax for our own sales. The browser names the package and the total
-- it showed, so nobody pays an amount they have not seen. The buyer confirms to
-- act for a business, the time of that stays with the purchase.
CREATE FUNCTION billing.begin_checkout(team uuid,request uuid,net_cents integer,aid uuid,shown_gross integer,company boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,true); c billing.checkout; p billing.payment_account; q jsonb; block text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE organization_id=team AND beneficiary=m.user_id AND request_id=request;
 IF FOUND THEN
   IF (c.net,c.account_id) IS DISTINCT FROM (net_cents,aid) THEN RETURN jsonb_build_object('error','conflict'); END IF;
   RETURN jsonb_build_object('id',c.id,'session',c.session,'taxCents',c.tax,'taxVersion',c.tax_version);
 END IF;
 SELECT a.* INTO p FROM billing.payment_account a JOIN app.installation i ON i.epoch=a.epoch
  WHERE a.id=aid AND a.enabled FOR SHARE OF a;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 -- Test accounts are for the operator's own trial purchases.
 IF p.mode='test' AND NOT billing.test_profile() AND app.mail_operator() IS NULL THEN
   RETURN jsonb_build_object('error','unavailable'); END IF;
 IF net_cents IS NULL OR net_cents NOT IN (1000,2000,5000,10000,20000)
   OR (p.seller='operator')<>(shown_gross IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
 IF company IS NOT TRUE THEN RETURN jsonb_build_object('error','business_only'); END IF;
 block:=billing.sale_block(team,p.mode='live',p.seller);
 IF block IS NOT NULL THEN RETURN jsonb_build_object('error',block); END IF;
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
   1,coalesce(q->>'taxVersion','pending'),net_cents,(q->>'taxCents')::int,(q->>'grossCents')::int,at_ms,at_ms+86400000,p.id,p.seller,at_ms) RETURNING * INTO c;
 IF p.seller='operator' THEN PERFORM billing.invoice_prepare(c.id,at_ms); END IF;
 RETURN jsonb_build_object('id',c.id,'session',NULL,'taxCents',c.tax,'taxVersion',c.tax_version);
END $$;
CREATE FUNCTION billing.bind_session(team uuid,cid uuid,reference text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false);
BEGIN
 UPDATE billing.checkout SET session=reference WHERE id=cid AND organization_id=team AND beneficiary=m.user_id
   AND account_id IS NOT NULL AND (session IS NULL OR session=reference);
 RETURN FOUND;
END $$;
-- Returning from the provider only asks for a check. It never posts.
CREATE FUNCTION billing.check_checkout(team uuid,cid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false); c billing.checkout;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=cid AND organization_id=team AND session IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,due_at)
 VALUES(gen_random_uuid(),c.account_id,'check:'||cid||':'||at_ms/15000,'check',c.session,
   encode(sha256(convert_to(c.session,'UTF8')),'hex'),at_ms,at_ms) ON CONFLICT(account_id,delivery_key) DO NOTHING;
 PERFORM pg_notify('cf_payments','');
 RETURN true;
END $$;

-- Operator: a transfer received on the bank account. No membership in the
-- customer's organization is needed. The bank reference can be used once. The
-- amount received must be the total of a package including the customer's tax.
CREATE FUNCTION billing.operator_payment(team uuid,person text,request uuid,net_cents integer,received integer,bank_hash text,paid bigint,note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); c billing.checkout; result text; receipt jsonb; q jsonb; block text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF request IS NULL OR bank_hash !~ '^[0-9a-f]{64}$' OR length(trim(note)) NOT BETWEEN 1 AND 500 OR note IS NULL
   OR net_cents IS NULL OR net_cents NOT IN (1000,2000,5000,10000,20000) OR received IS NULL
   OR paid IS NULL OR paid NOT BETWEEN at_ms-31536000000 AND at_ms THEN RAISE insufficient_privilege; END IF;
 -- Without a name the purchase belongs to the first owner.
 IF person IS NULL THEN SELECT m.user_id INTO person FROM app.membership m WHERE m.organization_id=team AND m.active
   AND m.role='owner' AND m.level<>'customer' ORDER BY m.user_id LIMIT 1; END IF;
 IF NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team AND m.user_id=person AND m.active
   AND (m.role='owner' OR m.billing) AND m.level<>'customer') THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT * INTO c FROM billing.checkout WHERE id=request;
 IF FOUND THEN
   IF (c.organization_id,c.provider,c.payment_id,c.net,c.gross) IS DISTINCT FROM
     (team,'bank',bank_hash,net_cents,received) THEN RETURN jsonb_build_object('error','conflict'); END IF;
   RETURN jsonb_build_object('id',c.id);
 END IF;
 IF EXISTS(SELECT FROM billing.checkout x WHERE x.provider='bank' AND x.payment_id=bank_hash)
   THEN RETURN jsonb_build_object('error','conflict'); END IF;
 block:=billing.sale_block(team,true,'operator');
 IF block IS NOT NULL THEN RETURN jsonb_build_object('error',block); END IF;
 q:=billing.invoice_tax(billing.invoice_seller(),(SELECT x FROM billing.invoice_profile x WHERE x.organization_id=team),net_cents,at_ms);
 IF q ? 'blocked' THEN RETURN jsonb_build_object('error','blocked','quote',q); END IF;
 IF (q->>'grossCents')::int<>received THEN RETURN jsonb_build_object('error','amount','quote',q); END IF;
 PERFORM billing.lock_wallet(team,person);
 INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,
   price_version,tax_version,net,tax,gross,created_at,expires_at)
 VALUES(request,team,person,app.config('epoch')::uuid,request,'bank','live','bank','EUR',1,
   q->>'taxVersion',net_cents,(q->>'taxCents')::int,received,paid,at_ms+86400000) RETURNING * INTO c;
 PERFORM billing.invoice_prepare(c.id,at_ms);
 receipt:=jsonb_build_object('provider','bank','mode','live','account','bank','eventId','pay:'||bank_hash,'action','pay',
   'checkoutId',c.id,'paymentId',bank_hash,'occurredAt',paid,'refundedGrossCents',0,'feeCents',0,'method','bank_transfer','pack',billing.checkout_pack(c));
 result:=billing.book_payment(receipt,encode(sha256(convert_to(receipt::text,'UTF8')),'hex'));
 IF result<>'applied' THEN RAISE check_violation; END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'payment_bank',who,c.id);
 PERFORM app.org_event(team,'payment',who,c.id::text,note,NULL,c.net::text);
 RETURN jsonb_build_object('id',c.id);
END $$;

-- Refund of unused balance. The customer's request locks the amount at once,
-- the operator decides. The provider only sees an approved refund.
CREATE FUNCTION billing.request_refund(team uuid,cid uuid,expected integer,cents integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false); c billing.checkout; op uuid:=gen_random_uuid();
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM billing.lock_wallet(team);
 SELECT * INTO c FROM billing.checkout WHERE id=cid AND organization_id=team AND provider<>'sample' FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF c.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF c.paid_at IS NULL OR NOT billing.purchase_posts(c) OR c.refund_hold IS NOT NULL OR c.dispute NOT IN ('none','won')
   OR cents IS NULL OR cents<1 OR cents>coalesce(billing.purchase_unused(team,cid),0) THEN RETURN 'unavailable'; END IF;
 PERFORM billing.hold(team,op,cid,cents,at_ms);
 UPDATE billing.checkout SET refund_hold=op,refund_cents=cents,version=version+1 WHERE id=cid;
 RETURN 'ok';
END $$;
-- Closing an organization: every unused purchase becomes a refund request.
CREATE FUNCTION billing.request_refund_rest(team uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false); c billing.checkout; op uuid; cents integer; total integer:=0;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM billing.lock_wallet(team);
 FOR c IN SELECT x.* FROM billing.checkout x WHERE x.organization_id=team AND x.provider<>'sample' AND x.paid_at IS NOT NULL
   AND x.refund_hold IS NULL AND x.dispute IN ('none','won') ORDER BY x.paid_at,x.id FOR UPDATE
 LOOP
   CONTINUE WHEN NOT billing.purchase_posts(c);
   cents:=billing.purchase_unused(team,c.id);
   CONTINUE WHEN cents IS NULL OR cents<1;
   op:=gen_random_uuid();
   PERFORM billing.hold(team,op,c.id,cents,at_ms);
   UPDATE billing.checkout SET refund_hold=op,refund_cents=cents,version=version+1 WHERE id=c.id;
   total:=total+cents;
 END LOOP;
 RETURN total;
END $$;
CREATE FUNCTION billing.decide_refund(cid uuid,expected integer,approve boolean,note text) RETURNS text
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
 IF c.version IS DISTINCT FROM expected OR c.refund_hold IS NULL OR c.refund_approved_at IS NOT NULL THEN RETURN 'conflict'; END IF;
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
-- The card no longer takes the money back: the operator has sent it by transfer.
-- Only for our own sales, Polar returns its sales itself. Not while a refund
-- is on its way to the provider, otherwise the buyer could be paid twice.
CREATE FUNCTION billing.refund_by_transfer(cid uuid,expected integer,bank_hash text,note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); c billing.checkout; receipt jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=cid;
 IF NOT FOUND OR bank_hash IS NULL OR bank_hash !~ '^[0-9a-f]{64}$' OR note IS NULL OR length(trim(note)) NOT BETWEEN 1 AND 500
 THEN RAISE insufficient_privilege; END IF;
 -- The same order as an incoming payment: payment, wallet, purchase.
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(c.payment_id));
 PERFORM billing.lock_wallet(c.organization_id);
 SELECT * INTO c FROM billing.checkout WHERE id=cid FOR UPDATE;
 IF c.version IS DISTINCT FROM expected OR c.refund_hold IS NULL OR c.refund_approved_at IS NOT NULL
   OR c.seller<>'operator' OR c.account_id IS NULL THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM billing.checkout_event x WHERE x.event_key='refund-bank:'||bank_hash) THEN RETURN 'bank_used'; END IF;
 receipt:=jsonb_build_object('provider',c.provider,'mode',c.mode,'account',c.account,'eventId','refund-bank:'||bank_hash,
   'action','refund','checkoutId',c.id,'paymentId',c.payment_id,'occurredAt',at_ms,
   'refundedGrossCents',billing.refund_gross(c),'refundId',c.refund_hold,'pack',billing.checkout_pack(c));
 IF billing.book_payment(receipt,encode(sha256(convert_to(receipt::text,'UTF8')),'hex'))<>'applied' THEN RAISE check_violation; END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'refund_bank',who,cid);
 PERFORM app.org_event(c.organization_id,'refund',who,cid::text,note,NULL,c.refund_cents::text);
 RETURN 'ok';
END $$;
-- What the buyer gets back for the pending request, tax included. A selling
-- provider sets its tax itself, so its amount is an estimate for the operator.
CREATE FUNCTION billing.refund_gross(c billing.checkout) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.seller='operator'
   THEN (((billing.refunded_net(c)+c.refund_cents)::bigint*c.gross+c.net/2)/c.net)::integer-c.refunded_gross
   ELSE least(c.gross-c.refunded_gross,((c.refund_cents::bigint*c.gross+c.net/2)/c.net)::integer) END
$$;

-- Operator: accounts. Secrets go in, only the last characters come out.
CREATE FUNCTION billing.payment_accounts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'provider',p.provider,'mode',p.mode,'reference',p.reference,
   'product',p.product,'seller',p.seller,'hint',p.hint,'hook',p.hook,'hookSet',p.hook_sealed IS NOT NULL,'enabled',p.enabled,'approvedAt',p.approved_at,
   'approval',p.approval,'retiredAt',p.retired_at,'version',p.version,'testedAt',p.tested_at,'testOutcome',p.test_outcome,
   'current',p.epoch=(SELECT epoch FROM app.installation),
   'openCount',(SELECT count(*) FROM billing.checkout c WHERE c.account_id=p.id AND billing.payment_open(c)),
   'reviewCount',(SELECT count(*) FROM billing.checkout_event v WHERE (v.provider,v.mode,v.account)=(p.provider,p.mode,p.reference)
     AND (v.status='quarantined' OR v.conflict_hash IS NOT NULL))) ORDER BY p.provider,p.mode,p.created_at)
   FROM billing.payment_account p),'[]'::jsonb);
END $$;
-- Refunds and chargebacks can still arrive for 180 days after a payment. A bank
-- debit can still pay an order that ran out.
CREATE FUNCTION billing.payment_open(c billing.checkout) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.paid_at IS NULL THEN NOT billing.payment_over(c,s.at) ELSE c.dispute='open' OR c.refund_hold IS NOT NULL
   OR (c.paid_at>s.at-15552000000 AND c.refunded_gross<c.gross) END
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at) s
$$;
CREATE FUNCTION billing.save_payment_account(aid uuid,expected integer,p text,m text,ref text,merchant text,
 secret text,secret_hint text,hook_secret text,item text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); a billing.payment_account; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.account'),hashtext(p||m));
 SELECT * INTO a FROM billing.payment_account WHERE id=aid FOR UPDATE;
 IF coalesce(a.version,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF a.id IS NULL THEN
   IF secret IS NULL THEN RETURN 'secret_required'; END IF;
   -- A provider change keeps the previous account for its own purchases.
   UPDATE billing.payment_account SET enabled=false,retired_at=at_ms,version=version+1,updated_at=at_ms
    WHERE provider=p AND mode=m AND retired_at IS NULL;
   INSERT INTO billing.payment_account(id,epoch,provider,mode,reference,product,seller,hook,sealed,hint,hook_sealed,version,created_at,updated_at)
   VALUES(aid,app.config('epoch')::uuid,p,m,ref,item,merchant,gen_random_uuid(),secret,secret_hint,hook_secret,1,at_ms,at_ms);
 ELSE
   IF (a.provider,a.mode,a.reference,a.seller) IS DISTINCT FROM (p,m,ref,merchant) THEN RETURN 'conflict'; END IF;
   IF a.sealed IS NULL AND secret IS NULL THEN RETURN 'secret_required'; END IF;
   -- Saving a retired account brings it back in place of the current one.
   UPDATE billing.payment_account SET enabled=false,retired_at=at_ms,version=version+1,updated_at=at_ms
    WHERE provider=p AND mode=m AND retired_at IS NULL AND id<>aid;
   UPDATE billing.payment_account SET sealed=coalesce(secret,sealed),hint=coalesce(secret_hint,hint),
    hook_sealed=coalesce(hook_secret,hook_sealed),product=coalesce(item,product),epoch=app.config('epoch')::uuid,tested_at=NULL,test_outcome=NULL,
    enabled=false,retired_at=NULL,version=version+1,updated_at=at_ms WHERE id=aid;
 END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'payment_account_saved',who,aid);
 RETURN 'ok';
EXCEPTION WHEN unique_violation THEN RETURN 'conflict';
END $$;
CREATE FUNCTION billing.change_payment_account(aid uuid,expected integer,act text,note text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); a billing.payment_account; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO a FROM billing.payment_account WHERE id=aid FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF a.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF act='approve' AND length(trim(note)) BETWEEN 1 AND 500 THEN
   a.approved_at:=at_ms; a.approved_by:=who; a.approval:=note;
 ELSIF act='enable' THEN
   -- Works without a webhook: the return and the daily check book on their own.
   IF a.retired_at IS NOT NULL OR (a.provider='polar' AND a.product IS NULL) OR a.test_outcome IS DISTINCT FROM 'ok'
     OR (a.mode='live' AND (SELECT i.sale_approval FROM app.installation i) IS NULL) THEN RETURN 'not_ready'; END IF;
   a.enabled:=true;
 ELSIF act='disable' THEN a.enabled:=false;
 ELSIF act='retire' THEN a.enabled:=false; a.retired_at:=coalesce(a.retired_at,at_ms);
 ELSIF act='forget' THEN
   IF a.retired_at IS NULL OR EXISTS(SELECT FROM billing.checkout c WHERE c.account_id=aid AND billing.payment_open(c))
     THEN RETURN 'in_use'; END IF;
   a.sealed:=NULL; a.hint:=NULL; a.hook_sealed:=NULL;
 ELSE RAISE insufficient_privilege; END IF;
 UPDATE billing.payment_account SET enabled=a.enabled,approved_at=a.approved_at,approved_by=a.approved_by,approval=a.approval,
  retired_at=a.retired_at,sealed=a.sealed,hint=a.hint,hook_sealed=a.hook_sealed,version=version+1,updated_at=at_ms WHERE id=aid;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'payment_account_'||act,who,aid);
 RETURN 'ok';
END $$;
CREATE FUNCTION billing.record_payment_test(aid uuid,expected integer,result text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 UPDATE billing.payment_account SET tested_at=floor(extract(epoch FROM clock_timestamp())*1000),test_outcome=result
  WHERE id=aid AND version=expected;
 RETURN FOUND;
END $$;

-- Everything the top-up window and the list of purchases show. Without a usable
-- account the list of accounts is empty and the page stays as it is. Orders that
-- were never paid stay out, unless something about them needs a person.
CREATE FUNCTION billing.payment_view(team uuid,page_no integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); cred jsonb:=app.config('credential')::jsonb; who text; items jsonb; total integer; q jsonb; total_net integer; quotes jsonb:='[]';
 stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); book jsonb;
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session' OR cred->>'expectedAccess' IS NULL
    OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess' OR info->>'billing' IS DISTINCT FROM 'true'
    OR info->>'level'='customer' OR page_no IS NULL OR page_no NOT BETWEEN 1 AND 10000 THEN RAISE insufficient_privilege; END IF;
 SELECT i.actor INTO STRICT who FROM app.identity() i WHERE i.granted_site IS NULL;
 book:=billing.reconciliation(team,stamp);
 WITH shown AS MATERIALIZED (
   SELECT c.id,c.created_at,e.review FROM billing.checkout c CROSS JOIN LATERAL (
     SELECT coalesce(bool_or(v.status='quarantined' OR v.conflict_hash IS NOT NULL),false) AS review FROM billing.checkout_event v
     WHERE v.checkout_id=c.id AND (v.provider,v.mode,v.account)=(c.provider,c.mode,c.account)) e
   WHERE c.organization_id=team AND c.provider<>'sample' AND (c.paid_at IS NOT NULL OR e.review)
 ), page AS (SELECT * FROM shown ORDER BY created_at DESC,id LIMIT 25 OFFSET (page_no-1)*25),
 funds AS MATERIALIZED (SELECT f.* FROM billing.funding(team) f WHERE f.tranche IN (SELECT id FROM page))
 SELECT jsonb_agg(jsonb_build_object('id',c.id,'version',c.version,'provider',c.provider,'mode',c.mode,'seller',c.seller,
     'createdAt',c.created_at,'paidAt',c.paid_at,'netCents',c.net,'taxCents',c.tax,'grossCents',c.gross,
     'refundedNetCents',billing.refunded_net(c),'pendingCents',c.refund_cents,'dispute',c.dispute,'review',p.review,
     'refundableCents',CASE WHEN c.dispute IN ('none','won') AND c.refund_hold IS NULL THEN coalesce(f.available,0) ELSE 0 END)
     ORDER BY c.created_at DESC,c.id),(SELECT count(*) FROM shown)
 INTO items,total FROM page p JOIN billing.checkout c USING(id) LEFT JOIN funds f ON f.tranche=c.id;
 -- Prices with tax for our own sales. A selling provider adds its tax itself.
 IF EXISTS(SELECT FROM billing.payment_account a JOIN app.installation i ON i.epoch=a.epoch WHERE a.enabled AND a.seller='operator')
   AND billing.sale_block(team,false,'operator') IS NULL THEN
   FOR total_net IN SELECT unnest(ARRAY[1000,2000,5000,10000,20000]) LOOP
     q:=billing.invoice_quote(team,total_net);
     IF NOT q ? 'blocked' THEN
       quotes:=quotes||jsonb_build_object('netCents',total_net,'taxCents',(q->>'taxCents')::int,'grossCents',(q->>'grossCents')::int); END IF;
   END LOOP;
 END IF;
 RETURN jsonb_build_object('organizationId',team,'quotes',quotes,'asOf',stamp,
   'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'provider',a.provider,'mode',a.mode,'seller',a.seller)
       ORDER BY a.mode,a.provider)
     FROM billing.payment_account a JOIN app.installation i ON i.epoch=a.epoch WHERE a.enabled AND billing.book_open(team)
       AND (a.mode='live' OR billing.test_profile() OR app.mail_operator() IS NOT NULL)
       AND billing.sale_block(team,a.mode='live',a.seller) IS DISTINCT FROM 'unavailable'),'[]'::jsonb),
   'privateBuyer',coalesce(billing.sale_block(team,false,'polar')='business_only',false),
   'confirmed',EXISTS(SELECT FROM billing.checkout c WHERE c.organization_id=team AND c.beneficiary=who AND c.business_at IS NOT NULL
     AND c.paid_at IS NOT NULL),
   'availableCents',coalesce((book->>'availableCents')::bigint,0),'debtCents',coalesce((book->>'debtCents')::bigint,0),
   'items',coalesce(items,'[]'::jsonb),'total',coalesce(total,0));
END $$;
-- State of one order after the return from the provider.
CREATE FUNCTION billing.payment_status(team uuid,cid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); cred jsonb:=app.config('credential')::jsonb;
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session' OR cred->>'expectedAccess' IS NULL
    OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess' OR info->>'billing' IS DISTINCT FROM 'true'
    OR info->>'level'='customer' THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('id',c.id,'provider',c.provider,'mode',c.mode,'netCents',c.net,'paymentId',c.payment_id,
     'accountId',c.account_id,'usable',billing.purchase_posts(c),
     'state',CASE WHEN c.paid_at IS NOT NULL THEN 'paid' WHEN EXISTS(SELECT FROM billing.checkout_event v WHERE v.checkout_id=c.id
       AND (v.provider,v.mode,v.account)=(c.provider,c.mode,c.account) AND (v.status='quarantined' OR v.conflict_hash IS NOT NULL))
       THEN 'review' ELSE 'checking' END)
   FROM billing.checkout c WHERE c.id=cid AND c.organization_id=team AND c.provider<>'sample');
END $$;
-- The buyer's own details, only to fill in the provider's page.
CREATE FUNCTION billing.payment_buyer(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false);
BEGIN
 RETURN (SELECT jsonb_build_object('email',u.email,'profile',(SELECT to_jsonb(p) FROM billing.invoice_profile p
   WHERE p.organization_id=team AND p.kind='business')) FROM auth."user" u WHERE u.id=m.user_id);
END $$;
-- Operator: what waits for a decision and what came in last.
CREATE FUNCTION billing.operator_payments() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('saleApproval',(SELECT i.sale_approval FROM app.installation i),
  'refunds',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'version',c.version,'organization',o.name,'provider',c.provider,
      'mode',c.mode,'seller',c.seller,'paidAt',c.paid_at,'netCents',c.refund_cents,'grossCents',billing.refund_gross(c),
      'failed',EXISTS(SELECT FROM billing.payment_delivery d WHERE d.account_id=c.account_id
        AND d.delivery_key='refund:'||c.refund_hold AND d.outcome='failed'))
      ORDER BY c.paid_at,c.id)
    FROM billing.checkout c JOIN app.organization o ON o.id=c.organization_id
    WHERE c.refund_hold IS NOT NULL AND c.refund_approved_at IS NULL AND c.provider<>'sample'),'[]'::jsonb),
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
-- The total a customer has to transfer for a package.
CREATE FUNCTION billing.transfer_quote(team uuid,net_cents integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE block text; q jsonb;
BEGIN
 IF app.mail_operator() IS NULL OR net_cents IS NULL OR net_cents NOT IN (1000,2000,5000,10000,20000)
   THEN RAISE insufficient_privilege; END IF;
 block:=billing.sale_block(team,true,'operator');
 IF block IS NOT NULL THEN RETURN jsonb_build_object('error',block); END IF;
 q:=billing.invoice_tax(billing.invoice_seller(),(SELECT x FROM billing.invoice_profile x WHERE x.organization_id=team),net_cents,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 IF q ? 'blocked' THEN RETURN jsonb_build_object('error','blocked'); END IF;
 RETURN jsonb_build_object('grossCents',(q->>'grossCents')::int);
END $$;

-- Retention. Purchases, events and postings stay for the tax period. The inbox
-- holds no personal data and empties after 90 days, open entries stay.
CREATE FUNCTION billing.sweep_deliveries() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 WITH old AS (SELECT id FROM billing.payment_delivery WHERE done_at<floor(extract(epoch FROM clock_timestamp())*1000)-7776000000
   AND outcome IN ('applied','ignored') AND conflict_hash IS NULL LIMIT 1000 FOR UPDATE SKIP LOCKED)
 DELETE FROM billing.payment_delivery d USING old WHERE d.id=old.id;
 GET DIAGNOSTICS n=ROW_COUNT;
 -- An abandoned order no longer needs the buyer's details.
 PERFORM billing.invoice_release(c.id) FROM (SELECT x.id FROM billing.checkout x JOIN billing.invoice_request q ON q.checkout_id=x.id
   WHERE billing.payment_over(x,floor(extract(epoch FROM clock_timestamp())*1000)::bigint) LIMIT 1000 FOR UPDATE OF x SKIP LOCKED) c;
 RETURN n;
END $$;

REVOKE ALL ON FUNCTION billing.payment_view(uuid,integer),billing.payment_status(uuid,uuid),billing.payment_buyer(uuid),billing.operator_payments(),
 billing.transfer_quote(uuid,integer),billing.sale_block(uuid,boolean,text),billing.sale_approval(),billing.approve_sales(text),
 billing.payment_access(uuid,boolean),billing.refund_gross(billing.checkout),billing.request_refund_rest(uuid),
 billing.refund_by_transfer(uuid,integer,text,text),billing.request_refund(uuid,uuid,integer,integer),
 billing.decide_refund(uuid,integer,boolean,text),billing.payment_open(billing.checkout),
 billing.begin_checkout(uuid,uuid,integer,uuid,integer,boolean),billing.bind_session(uuid,uuid,text),billing.check_checkout(uuid,uuid),
 billing.operator_payment(uuid,text,uuid,integer,integer,text,bigint,text),billing.payment_accounts(),
 billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text),billing.change_payment_account(uuid,integer,text,text),
 billing.record_payment_test(uuid,integer,text),billing.sweep_deliveries() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.payment_view(uuid,integer),billing.payment_status(uuid,uuid),billing.payment_buyer(uuid),
 billing.operator_payments(),billing.transfer_quote(uuid,integer),billing.sale_approval(),billing.approve_sales(text),
 billing.request_refund(uuid,uuid,integer,integer),billing.request_refund_rest(uuid),billing.refund_by_transfer(uuid,integer,text,text),
 billing.decide_refund(uuid,integer,boolean,text),billing.begin_checkout(uuid,uuid,integer,uuid,integer,boolean),billing.bind_session(uuid,uuid,text),
 billing.check_checkout(uuid,uuid),billing.operator_payment(uuid,text,uuid,integer,integer,text,bigint,text),billing.payment_accounts(),
 billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text),billing.change_payment_account(uuid,integer,text,text),
 billing.record_payment_test(uuid,integer,text) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.sweep_deliveries() TO cf_worker;
