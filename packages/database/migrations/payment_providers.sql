-- Payment providers on the existing purchase, event and EUR book.
-- customer_invoice.sql follows and brings billing.invoice_*. Without it no
-- purchase can be ordered or posted.

-- One merchant account per provider and mode. Secrets are sealed by the
-- application. The epoch binds them to this installation, so a restored copy
-- cannot act for the merchant until the operator confirms the account again.
CREATE TABLE billing.payment_account (
 id uuid PRIMARY KEY,
 epoch uuid NOT NULL,
 provider text NOT NULL,
 mode text NOT NULL,
 reference text NOT NULL,
 seller text NOT NULL,
 -- Polar needs one product to hang the price of a pack on.
 product text,
 hook uuid NOT NULL UNIQUE,
 sealed text,
 hint text,
 hook_sealed text,
 enabled boolean NOT NULL DEFAULT false,
 -- A dated note that the provider accepts this kind of sale. Shown, never enforced.
 approved_at bigint,
 approved_by text REFERENCES auth."user"(id),
 approval text,
 retired_at bigint,
 version integer NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 tested_at bigint,
 test_outcome text,
 CONSTRAINT payment_account_kind CHECK (provider IN ('polar','stripe') AND mode IN ('test','live')
   AND (provider,seller) IN (('polar','polar'),('stripe','operator'),('stripe','stripe'))
   AND length(reference) BETWEEN 1 AND 200 AND length(product) BETWEEN 1 AND 200
   AND (provider='polar' OR product IS NULL) AND version>0),
 CONSTRAINT payment_account_secret CHECK (length(sealed)<=16384 AND length(hook_sealed)<=16384
   AND length(hint)<=4 AND (sealed IS NULL)=(hint IS NULL)),
 CONSTRAINT payment_account_enabled CHECK (NOT enabled OR (sealed IS NOT NULL AND retired_at IS NULL
   AND (provider<>'polar' OR product IS NOT NULL))),
 CONSTRAINT payment_account_approval CHECK (num_nonnulls(approved_at,approved_by,approval) IN (0,3)
   AND length(approval) BETWEEN 1 AND 500),
 CONSTRAINT payment_account_test CHECK ((tested_at IS NULL)=(test_outcome IS NULL)
   AND test_outcome IN ('ok','auth','unavailable','invalid')),
 UNIQUE(provider,mode,reference)
);
CREATE UNIQUE INDEX payment_account_current ON billing.payment_account(provider,mode) WHERE retired_at IS NULL;

-- The operator notes who cleared the tax side of balance and refunds, and when.
-- Until then no real sale starts, neither at a provider nor by bank transfer.
ALTER TABLE app.installation ADD COLUMN sale_approval text,
 ADD CONSTRAINT installation_sale CHECK (length(sale_approval) BETWEEN 1 AND 500);

-- Durable inbox. It keeps identifiers and a digest, never the raw message,
-- because raw messages carry names, addresses and tax numbers.
CREATE TABLE billing.payment_delivery (
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES billing.payment_account(id),
 delivery_key text NOT NULL,
 kind text NOT NULL,
 object text NOT NULL,
 digest text NOT NULL,
 conflict_hash text,
 received_at bigint NOT NULL,
 attempts integer NOT NULL DEFAULT 0,
 due_at bigint NOT NULL,
 done_at bigint,
 outcome text,
 CONSTRAINT payment_delivery_shape CHECK (length(delivery_key) BETWEEN 1 AND 200 AND length(kind) BETWEEN 1 AND 100
   AND length(object) BETWEEN 1 AND 200 AND digest ~ '^[0-9a-f]{64}$' AND attempts>=0
   AND (done_at IS NULL)=(outcome IS NULL) AND outcome IN ('applied','ignored','quarantined','failed')),
 UNIQUE(account_id,delivery_key)
);
CREATE INDEX payment_delivery_due ON billing.payment_delivery(due_at) WHERE done_at IS NULL;
ALTER TABLE billing.payment_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.payment_account FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.payment_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.payment_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.payment_account TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.payment_delivery TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.payment_account,billing.payment_delivery FROM PUBLIC,cf_app,cf_worker;

-- The net amount is fixed at the order. If we sell, tax and total are fixed too.
-- If the provider sells, both come from the verified payment, because only the
-- seller decides them once address and tax number are known.
ALTER TABLE billing.checkout
 ALTER COLUMN tax DROP NOT NULL, ALTER COLUMN gross DROP NOT NULL,
 ADD COLUMN account_id uuid REFERENCES billing.payment_account(id),
 ADD COLUMN seller text NOT NULL DEFAULT 'operator',
 ADD COLUMN session text,
 ADD COLUMN returned_net integer,
 ADD COLUMN dispute_ref text,
 ADD COLUMN refund_approved_at bigint,
 ADD COLUMN method text,
 ADD COLUMN business_at bigint,
 DROP CONSTRAINT checkout_paid,
 ADD CONSTRAINT checkout_paid CHECK ((payment_id IS NULL)=(paid_at IS NULL) AND (paid_at IS NOT NULL OR fee IS NULL)
   AND fee BETWEEN 0 AND gross),
 ADD CONSTRAINT checkout_tax CHECK ((tax IS NULL)=(gross IS NULL) AND ((paid_at IS NULL AND seller<>'operator') OR tax IS NOT NULL)),
 ADD CONSTRAINT checkout_seller CHECK (seller IN ('operator','polar','stripe')
   AND (account_id IS NULL)=(provider IN ('sample','bank')) AND (business_at IS NULL)=(account_id IS NULL) AND returned_net BETWEEN 0 AND net
   AND (refund_approved_at IS NULL OR refund_hold IS NOT NULL)
   AND method~'^[a-z0-9_]{1,40}$' AND (method IS NULL OR paid_at IS NOT NULL)),
 ADD CONSTRAINT checkout_session UNIQUE(account_id,session);
CREATE INDEX checkout_account ON billing.checkout(account_id,created_at) WHERE account_id IS NOT NULL;

-- Outside the sample returned_net is exactly what the book took back, so rounding
-- happens once per refund. Tax-only corrections never reduce the balance.
CREATE OR REPLACE FUNCTION billing.refunded_net(c billing.checkout) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.dispute='lost' THEN c.net WHEN c.returned_net IS NOT NULL THEN c.returned_net
   WHEN c.gross IS NULL THEN 0
   ELSE ((c.refunded_gross::bigint*c.net+c.gross/2)/c.gross)::integer END
$$;

-- Test purchases run the whole path in a real installation without ever
-- giving buying power. Only a disposable test database may post them.
CREATE FUNCTION billing.purchase_posts(c billing.checkout) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.mode='live' OR billing.test_profile()
$$;
-- Shared answer for wallet, Connect and welcome gifts: is this tranche backed
-- by a verified purchase that is not in dispute?
CREATE OR REPLACE FUNCTION billing.purchase_proof(team uuid,lot uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.checkout c WHERE c.id=lot AND c.organization_id=team
   AND c.paid_at IS NOT NULL AND c.dispute IN ('none','won') AND billing.purchase_posts(c))
$$;

-- The frozen invoice details may go once this is true. An own sale is not
-- booked by itself any more after that, a person decides instead.
CREATE FUNCTION billing.payment_over(c billing.checkout,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.paid_at IS NULL AND c.expires_at<at_ms-2592000000
$$;

-- What is left of a purchase and may go back to the buyer. The general
-- tranche_state answers zero outside a test database.
CREATE FUNCTION billing.purchase_unused(team uuid,lot uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.available::integer FROM billing.funding(team) f WHERE f.tranche=lot AND f.kind='paid' AND f.eligible
$$;
-- A refund the customer asked for locks its own amount only. Everything else
-- that is held back still stops all spending, and so does an open dispute, even
-- when that purchase is already used up and nothing is left to hold.
CREATE FUNCTION billing.tranche_frozen(team uuid,lot uuid,held bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (held<>0 AND held IS DISTINCT FROM (SELECT c.refund_cents FROM billing.checkout c
     WHERE c.id=lot AND c.organization_id=team AND c.refund_hold IS NOT NULL))
   OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=lot AND c.organization_id=team AND c.dispute='open')
$$;
DO $$
DECLARE target text; source text; changed text;
BEGIN
 -- cloud_funds asks cloud_balance.
 FOREACH target IN ARRAY ARRAY['billing.reconciliation(uuid,bigint)',
   'billing.connect_statement(billing.connect_grant,bigint,boolean)','billing.cloud_balance(uuid,uuid,bigint)'] LOOP
   source:=pg_get_functiondef(target::regprocedure);
   changed:=CASE WHEN target LIKE 'billing.connect_statement%' THEN replace(source,'(NOT settling AND f.blocked<>0)',
       '(NOT settling AND billing.tranche_frozen(g.organization_id,f.tranche,f.blocked))')
     ELSE replace(source,'f.blocked<>0','billing.tranche_frozen(team,f.tranche,f.blocked)') END;
   IF changed=source THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE changed;
 END LOOP;
END $$;

-- For the second welcome gift. Fees and tax do not count, refunds do.
CREATE FUNCTION billing.qualifying_payment(c billing.checkout) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.purchase_proof(c.organization_id,c.id) AND c.net-billing.refunded_net(c)-c.refund_cents>=1000
$$;

-- A refund after spending leaves a debt that stops new jobs. A later payment
-- takes over that spending first, otherwise the customer could never return.
ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_kind,
 ADD CONSTRAINT ledger_event_kind CHECK (kind IN ('opening','paid','gift','hold','release','reverse','reinstate',
   'reserve','capture','return','expire','settle'));
ALTER TABLE billing.ledger_transfer DROP CONSTRAINT ledger_transfer_debit,
 ADD CONSTRAINT ledger_transfer_debit CHECK (debit IN ('source','available','reserved','blocked','reversed','debt','consumed'));
CREATE OR REPLACE FUNCTION billing.check_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
DECLARE event_key uuid;
BEGIN
 IF TG_TABLE_NAME='ledger_event' THEN event_key:=NEW.id; ELSE event_key:=NEW.event_id; END IF;
 IF NOT EXISTS(
   SELECT FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id
   JOIN billing.ledger_event g ON g.id=t.grant_id
   WHERE e.id=event_key GROUP BY e.id
   HAVING sum(t.cents)=e.cents*CASE e.kind WHEN 'settle' THEN 2 ELSE 1 END AND bool_and(g.kind IN ('opening','paid','gift') AND
     CASE e.kind
       WHEN 'reserve' THEN t.debit='available' AND t.credit='reserved'
       WHEN 'capture' THEN t.debit='reserved' AND t.credit='consumed'
       WHEN 'return' THEN t.debit='reserved' AND t.credit IN ('available','expired','debt')
       WHEN 'hold' THEN t.debit='available' AND t.credit='blocked'
       WHEN 'release' THEN t.debit='blocked' AND t.credit IN ('available','expired')
       WHEN 'reverse' THEN t.debit IN ('blocked','available','debt') AND t.credit='reversed'
       WHEN 'reinstate' THEN t.debit='reversed' AND t.credit IN ('available','expired','debt')
       WHEN 'expire' THEN t.debit='available' AND t.credit='expired'
       WHEN 'settle' THEN t.cents=e.cents AND CASE WHEN g.tranche=e.tranche THEN t.debit='available' AND t.credit='consumed'
         ELSE g.id=e.link AND t.debit='consumed' AND t.credit='debt' END
       ELSE e.id=g.id AND t.debit='source' AND t.credit='available'
     END)
 ) THEN RAISE check_violation; END IF;
 RETURN NULL;
END $$;
-- Money that has already arrived or goes back is always booked. A paused
-- installation or a revoked seller approval only stops new purchases, so these
-- steps lock the wallet without asking whether the book is open for spending.
DO $$
DECLARE target regprocedure; source text;
BEGIN
 FOREACH target IN ARRAY ARRAY[
   'billing.grant_paid(uuid,uuid,uuid,text,integer,bigint,integer,integer,integer,integer,text,text)',
   'billing.hold(uuid,uuid,uuid,integer,bigint)','billing.release(uuid,uuid,uuid,integer,bigint)',
   'billing.reverse(uuid,uuid,uuid,integer,bigint,uuid,boolean)','billing.reinstate(uuid,uuid,uuid,integer,bigint)']::regprocedure[]
 LOOP
   source:=pg_get_functiondef(target);
   IF cardinality(string_to_array(source,'PERFORM billing.lock_book('))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,'PERFORM billing.lock_book(','PERFORM billing.lock_wallet(');
 END LOOP;
END $$;
-- grant_gift keeps asking for an open book: the first welcome gift and the
-- operator's credit are new money of ours. Only the second welcome gift belongs
-- to a payment that has already arrived.
CREATE FUNCTION billing.grant_payment_gift(team uuid,op uuid,tranche uuid,beneficiary text,cents integer,at_ms bigint,
 expires_at bigint,price_version integer) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.lock_wallet(team,beneficiary);
 IF billing.record_event(team,op,'gift',tranche,cents,at_ms,NULL,beneficiary,expires_at,price_version) THEN
   PERFORM billing.post(team,op,op,'source','available',cents);
   PERFORM billing.adjust_wallet(team,cents);
 END IF;
 RETURN op;
END $$;
REVOKE ALL ON FUNCTION billing.grant_payment_gift(uuid,uuid,uuid,text,integer,bigint,bigint,integer) FROM PUBLIC,cf_app,cf_worker;
DO $$
DECLARE source text:=pg_get_functiondef('billing.payment_changed(billing.checkout,bigint)'::regprocedure);
BEGIN
 IF cardinality(string_to_array(source,'billing.grant_gift('))<>2 THEN RAISE EXCEPTION 'Unexpected definition of payment_changed'; END IF;
 EXECUTE replace(source,'billing.grant_gift(','billing.grant_payment_gift(');
END $$;
CREATE FUNCTION billing.settle_debt(team uuid,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE owed record; lot record; rest bigint; part integer; op uuid; total integer:=0;
BEGIN
 PERFORM billing.lock_wallet(team);
 FOR owed IN SELECT f.grant_id,least(f.debt,u.spent) AS due FROM billing.funding(team) f CROSS JOIN LATERAL (
     SELECT coalesce(sum(CASE WHEN t.credit='consumed' THEN t.cents WHEN t.debit='consumed' THEN -t.cents END),0) AS spent
     FROM billing.ledger_transfer t WHERE t.organization_id=team AND t.grant_id=f.grant_id) u
   WHERE f.debt>0 ORDER BY f.granted_at,f.grant_id
 LOOP
   rest:=owed.due;
   FOR lot IN SELECT f.grant_id,f.tranche,f.available FROM billing.funding(team) f
     WHERE f.kind='paid' AND f.eligible AND f.available>0 AND f.granted_at<=at_ms AND f.grant_id<>owed.grant_id
     ORDER BY f.granted_at,f.grant_id
   LOOP
     part:=least(rest,lot.available);
     EXIT WHEN part=0;
     op:=gen_random_uuid();
     PERFORM billing.record_event(team,op,'settle',lot.tranche,part,at_ms,owed.grant_id);
     PERFORM billing.post(team,op,lot.grant_id,'available','consumed',part);
     PERFORM billing.post(team,op,owed.grant_id,'consumed','debt',part);
     PERFORM billing.adjust_wallet(team,-part);
     rest:=rest-part; total:=total+part;
   END LOOP;
 END LOOP;
 RETURN total;
END $$;

-- One state machine for the sample, Polar, Stripe and bank transfers.
CREATE OR REPLACE FUNCTION billing.apply_checkout_event(e billing.checkout_event,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c billing.checkout; team uuid; v jsonb:=e.receipt; kind text:=v->>'action'; charge text:=v->>'paymentId';
 happened bigint:=(v->>'occurredAt')::bigint; fee integer:=(v->>'feeCents')::integer;
 returned integer:=(v->>'refundedGrossCents')::integer; net_back integer:=(v->>'refundedNetCents')::integer;
 prior integer; amount integer; held_before integer; quarrel text:=v->>'disputeId'; contested integer;
 ref uuid:=(v->>'refundId')::uuid; held_by uuid; used integer; sample boolean; ours boolean; booked billing.checkout_event;
BEGIN
 SELECT * INTO c FROM billing.checkout WHERE id=e.checkout_id FOR UPDATE;
 sample:=c.provider='sample';
 -- Only a selling provider fixes tax and total with the payment. The net amount
 -- and everything we promised ourselves may not differ.
 IF FOUND AND NOT sample AND kind='pay' AND c.paid_at IS NULL AND c.tax IS NULL THEN
   c.tax:=(v#>>'{pack,taxCents}')::int; c.gross:=(v#>>'{pack,grossCents}')::int;
   c.tax_version:=v#>>'{pack,taxVersion}';
 END IF;
 IF c.id IS NULL OR (sample AND (c.mode<>'test' OR c.epoch IS DISTINCT FROM app.config('epoch')::uuid))
   OR (e.provider,e.mode,e.account) IS DISTINCT FROM (c.provider,c.mode,c.account)
   -- The clock of a real provider may differ from ours. The sample runs on our own.
   OR charge IS NULL OR charge='' OR happened<c.created_at-(CASE WHEN sample THEN 0 ELSE 300000 END) OR happened>at_ms+300000
 THEN RETURN 'quarantined'; END IF;
 IF kind<>'pay' AND c.paid_at IS NULL THEN RETURN 'waiting'; END IF;
 IF v->'pack' IS DISTINCT FROM billing.checkout_pack(c) OR c.gross IS DISTINCT FROM c.net+c.tax OR c.tax<0
   OR returned IS NULL OR returned NOT BETWEEN 0 AND c.gross OR net_back NOT BETWEEN 0 AND c.net
   OR (c.payment_id IS NOT NULL AND c.payment_id<>charge)
 THEN RETURN 'quarantined'; END IF;
 team:=c.organization_id;
 IF kind='pay' THEN
   -- A late payment is still the customer's money. Only the sample expires.
   IF (sample AND (happened>=c.expires_at OR fee IS NULL)) OR fee NOT BETWEEN 0 AND c.gross OR returned<>0
      OR ref IS NOT NULL OR EXISTS(SELECT FROM billing.checkout other WHERE other.id<>c.id AND other.provider=e.provider
         AND other.mode=e.mode AND other.account=e.account AND other.payment_id=charge)
     THEN RETURN 'quarantined'; END IF;
   IF c.paid_at IS NOT NULL THEN
     RETURN CASE WHEN sample AND c.fee IS DISTINCT FROM fee THEN 'quarantined' ELSE 'ignored' END;
   END IF;
   IF c.seller='operator' AND c.account_id IS NOT NULL AND billing.payment_over(c,at_ms) THEN RETURN 'quarantined'; END IF;
   IF billing.purchase_posts(c) THEN
     PERFORM billing.grant_paid(team,e.id,c.id,c.beneficiary,c.net,at_ms,c.gross,c.tax,coalesce(fee,0),
       c.price_version,c.tax_version,'eur-1');
   END IF;
   c.payment_id:=charge; c.paid_at:=happened; c.fee:=fee; c.method:=substring(v->>'method' FROM '^[a-z0-9_]{1,40}$');
 ELSIF NOT billing.purchase_posts(c) THEN RETURN 'ignored';
 ELSIF happened<c.paid_at THEN RETURN 'quarantined';
 ELSIF kind='cancelRefund' THEN
   SELECT x.* INTO booked FROM billing.checkout_event x WHERE x.checkout_id=c.id AND x.status='applied'
     AND x.receipt->>'action'='refund' AND x.receipt->>'refundRef'=v->>'refundRef';
   IF FOUND THEN
     -- A booked refund came back later. The operator has the money again, so the
     -- customer gets the balance again and can ask once more. An open dispute
     -- keeps everything frozen and takes this amount along if it is lost.
     IF c.dispute='lost' THEN RETURN 'quarantined'; END IF;
     amount:=coalesce((SELECT l.cents FROM billing.ledger_event l WHERE l.organization_id=team AND l.id=booked.id AND l.kind='reverse'),0);
     c.refunded_gross:=c.refunded_gross-(booked.receipt->>'refundedGrossCents')::integer;
     c.returned_net:=c.returned_net-amount;
     IF amount>0 THEN PERFORM billing.reinstate(team,e.id,booked.id,amount,at_ms); END IF;
   ELSIF ref=c.refund_hold THEN
     PERFORM billing.release(team,e.id,c.refund_hold,c.refund_cents,at_ms);
     c.refund_cents:=0; c.refund_hold:=NULL;
   ELSE RETURN 'ignored'; END IF;
 ELSIF kind='refund' THEN
   -- Our own tax case is fixed. Only a selling provider may correct tax alone.
   -- Money that went back twice, once through the bank's case, needs a person.
   IF NOT sample AND ((c.seller='operator' AND net_back IS NOT NULL) OR c.dispute='lost') THEN RETURN 'quarantined'; END IF;
   -- An old reading of a refund that has failed since.
   IF EXISTS(SELECT FROM billing.checkout_event x WHERE x.checkout_id=c.id AND x.receipt->>'action'='cancelRefund'
     AND x.receipt->>'refundRef'=v->>'refundRef') THEN RETURN 'ignored'; END IF;
   -- The sample names the total so far, everyone else the amount of this refund.
   IF NOT sample THEN
     returned:=c.refunded_gross+returned;
     net_back:=coalesce(c.returned_net,0)+coalesce(net_back,
       greatest(0,((returned::bigint*c.net+c.gross/2)/c.gross)::integer-coalesce(c.returned_net,0)));
   END IF;
   IF returned>c.gross OR net_back>c.net THEN RETURN 'quarantined'; END IF;
   IF returned<=c.refunded_gross THEN RETURN 'ignored'; END IF;
   -- The money has left, also when the request was declined or a dispute came in
   -- between. It is then booked like a refund made at the provider.
   ours:=ref IS NOT NULL AND ref IS NOT DISTINCT FROM c.refund_hold;
   IF NOT ours THEN
     IF sample AND ref IS NOT NULL THEN RETURN 'quarantined'; END IF;
     ref:=NULL;
   END IF;
   prior:=billing.refunded_net(c);
   c.refunded_gross:=returned; c.returned_net:=net_back;
   amount:=billing.refunded_net(c)-prior;
   -- A refund made at the provider may have used up part of this hold before.
   IF ours AND amount<>c.refund_cents THEN
     IF sample THEN RETURN 'quarantined'; END IF;
     ref:=NULL;
   END IF;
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
   -- The request is answered, so nothing of it stays on hold.
   IF ours AND c.refund_hold IS NOT NULL THEN
     PERFORM billing.release(team,gen_random_uuid(),c.refund_hold,c.refund_cents,at_ms);
     c.refund_cents:=0; c.refund_hold:=NULL;
   END IF;
 ELSIF kind='dispute' THEN
   -- A new case may follow a won one. The same case never reopens.
   IF c.refunded_gross=c.gross OR (c.dispute<>'none' AND (c.dispute<>'won' OR quarrel IS NOT DISTINCT FROM c.dispute_ref))
     THEN RETURN 'ignored'; END IF;
   IF c.refund_hold IS NOT NULL THEN
     PERFORM billing.release(team,gen_random_uuid(),c.refund_hold,c.refund_cents,at_ms);
     c.refund_cents:=0; c.refund_hold:=NULL;
   END IF;
   c.held:=coalesce(billing.purchase_unused(team,c.id),0);
   IF c.held>0 THEN c.dispute_hold:=billing.hold(team,e.id,c.id,c.held,at_ms); END IF;
   c.dispute:='open'; c.dispute_ref:=quarrel; c.loss:=NULL;
 ELSIF kind IN ('win','lose') THEN
   IF c.dispute='none' THEN RETURN CASE WHEN c.gross=c.refunded_gross THEN 'ignored' ELSE 'waiting' END; END IF;
   IF quarrel IS DISTINCT FROM c.dispute_ref THEN RETURN 'quarantined'; END IF;
   IF c.dispute='won' OR (kind='lose' AND c.dispute='lost') THEN RETURN 'ignored'; END IF;
   IF kind='lose' THEN
     -- A bank that only contests a part leaves the hold until a person decides.
     contested:=(v->>'disputedGrossCents')::int;
     IF contested<c.gross-c.refunded_gross THEN RETURN 'quarantined'; END IF;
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
   tax=c.tax,gross=c.gross,tax_version=c.tax_version,
   paid_at=c.paid_at,payment_id=c.payment_id,fee=c.fee,method=c.method,refunded_gross=c.refunded_gross,returned_net=c.returned_net,
   refund_hold=c.refund_hold,refund_cents=c.refund_cents,
   refund_approved_at=CASE WHEN c.refund_hold IS NOT NULL THEN c.refund_approved_at END,dispute_hold=c.dispute_hold,held=c.held,
   dispute=c.dispute,dispute_ref=c.dispute_ref,loss=c.loss,version=c.version+1
 WHERE id=c.id RETURNING * INTO c;
 IF billing.purchase_posts(c) THEN
   PERFORM billing.settle_debt(team,at_ms);
   IF kind='pay' THEN
     -- The money has arrived. A gift that cannot be booked never holds it up.
     BEGIN
       PERFORM billing.payment_changed(c,at_ms);
     EXCEPTION WHEN insufficient_privilege OR integrity_constraint_violation THEN
       RAISE WARNING 'welcome gift not booked for checkout %',c.id;
     END;
   ELSE PERFORM billing.payment_changed(c,at_ms); END IF;
 END IF;
 -- Invoice or correction in the same transaction. The function knows the seller
 -- and the state, a repeated call changes nothing.
 PERFORM billing.invoice_sync(c.id,e.id,at_ms);
 PERFORM pg_notify('cf_changes','');
 RETURN 'applied';
END $$;

-- Shared by the worker and the operator's bank entry. The caller proved the
-- source. Stable event keys make webhook, return and daily check idempotent.
CREATE FUNCTION billing.book_payment(receipt jsonb,hash text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 e billing.checkout_event; pending billing.checkout_event; c billing.checkout;
 at_ms bigint; result text; cid uuid:=(receipt->>'checkoutId')::uuid;
 p text:=receipt->>'provider'; a text:=receipt->>'account'; m text:=receipt->>'mode'; k text:=receipt->>'eventId';
BEGIN
 IF hash IS NULL OR hash !~ '^[a-f0-9]{64}$' OR k IS NULL OR cid IS NULL OR p='sample' THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(receipt->>'paymentId'));
 PERFORM pg_advisory_xact_lock(hashtext('cf.payment.event'),hashtext(p||m||a||k));
 SELECT * INTO e FROM billing.checkout_event ev WHERE ev.provider=p AND ev.mode=m AND ev.account=a AND ev.event_key=k;
 IF FOUND THEN
   IF e.digest<>hash THEN
     UPDATE billing.checkout_event SET conflict_hash=hash WHERE id=e.id;
     RETURN 'quarantined';
   END IF;
   RETURN e.status;
 END IF;
 SELECT * INTO c FROM billing.checkout WHERE id=cid;
 IF FOUND AND billing.purchase_posts(c) THEN PERFORM billing.lock_wallet(c.organization_id,c.beneficiary); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 INSERT INTO billing.checkout_event(id,provider,mode,account,event_key,checkout_id,digest,receipt,received_at,status)
 VALUES(gen_random_uuid(),p,m,a,k,cid,hash,receipt,at_ms,'waiting') RETURNING * INTO e;
 FOR pending IN SELECT v.* FROM billing.checkout_event v WHERE v.checkout_id=cid AND v.status='waiting'
   ORDER BY CASE v.receipt->>'action' WHEN 'pay' THEN 0 WHEN 'refund' THEN 1 WHEN 'dispute' THEN 2 ELSE 3 END,
   (v.receipt->>'occurredAt')::bigint,v.received_at,v.id FOR UPDATE
 LOOP
   result:=billing.apply_checkout_event(pending,at_ms);
   IF result<>'waiting' THEN
     UPDATE billing.checkout_event SET status=result,processed_at=at_ms WHERE id=pending.id;
   END IF;
 END LOOP;
 RETURN (SELECT status FROM billing.checkout_event WHERE id=e.id);
END $$;
CREATE FUNCTION billing.receive_payment(account uuid,receipt jsonb,hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT EXISTS(SELECT FROM billing.payment_account p JOIN app.installation i ON i.epoch=p.epoch
   WHERE p.id=$1 AND p.sealed IS NOT NULL
     AND (p.provider,p.mode,p.reference)=(receipt->>'provider',receipt->>'mode',receipt->>'account'))
 THEN RAISE insufficient_privilege; END IF;
 RETURN billing.book_payment(receipt,hash);
END $$;

-- Webhook. The application verifies signature and time window first, stores
-- the receipt here and only then answers the provider.
CREATE FUNCTION billing.payment_hook(address uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('id',p.id,'provider',p.provider,'mode',p.mode,'reference',p.reference,'secret',p.hook_sealed)
   FROM billing.payment_account p JOIN app.installation i ON i.epoch=p.epoch
   WHERE p.hook=address AND p.hook_sealed IS NOT NULL);
END $$;
CREATE FUNCTION billing.accept_delivery(address uuid,k text,what text,target text,hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE aid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); prior billing.payment_delivery;
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 SELECT p.id INTO aid FROM billing.payment_account p JOIN app.installation i ON i.epoch=p.epoch
  WHERE p.hook=address AND p.hook_sealed IS NOT NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,due_at)
 VALUES(gen_random_uuid(),aid,k,what,target,hash,at_ms,at_ms) ON CONFLICT(account_id,delivery_key) DO NOTHING;
 IF FOUND THEN PERFORM pg_notify('cf_payments',''); RETURN 'stored'; END IF;
 SELECT * INTO prior FROM billing.payment_delivery d WHERE d.account_id=aid AND d.delivery_key=k FOR UPDATE;
 IF prior.digest<>hash THEN
   UPDATE billing.payment_delivery SET conflict_hash=hash WHERE id=prior.id;
   RETURN 'conflict';
 END IF;
 RETURN 'known';
END $$;
-- The refund request is the idempotency key at the provider. Polar has none, so a
-- refund is only repeated once an earlier attempt must have become visible there.
CREATE FUNCTION billing.claim_delivery() RETURNS jsonb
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
   'refund',(SELECT jsonb_build_object('id',c.refund_hold,'paymentId',c.payment_id,'netCents',c.refund_cents,
       'grossCents',billing.refund_gross(c)) FROM billing.checkout c
     WHERE d.kind='refund' AND c.id::text=d.object AND 'refund:'||c.refund_hold=d.delivery_key AND c.refund_approved_at IS NOT NULL));
END $$;
CREATE FUNCTION billing.finish_delivery(did uuid,result text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d billing.payment_delivery;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.payment_delivery SET done_at=floor(extract(epoch FROM clock_timestamp())*1000),outcome=result
  WHERE id=did AND done_at IS NULL RETURNING * INTO d;
 -- A refund the provider never took goes back to the operator. The amount stays on hold.
 IF d.kind='refund' AND result='failed' THEN
   UPDATE billing.checkout c SET refund_approved_at=NULL,version=version+1
    WHERE c.id=d.object::uuid AND 'refund:'||c.refund_hold=d.delivery_key AND c.refund_approved_at IS NOT NULL;
 END IF;
END $$;
-- Daily comparison. Every purchase that can still change is read again, also a
-- fully refunded one, because the bank may still send the refund back.
CREATE FUNCTION billing.schedule_checks() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,due_at)
 SELECT gen_random_uuid(),c.account_id,'daily:'||c.id||':'||at_ms/86400000,'check',c.session,
   encode(sha256(convert_to(c.session,'UTF8')),'hex'),at_ms,at_ms
  FROM billing.checkout c JOIN billing.payment_account p ON p.id=c.account_id AND p.sealed IS NOT NULL
  WHERE c.session IS NOT NULL AND (billing.payment_open(c) OR c.paid_at>at_ms-15552000000)
 ON CONFLICT(account_id,delivery_key) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;

-- Retired accounts stay readable, so refunds and disputes keep arriving.
CREATE FUNCTION billing.payment_runtime() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'provider',p.provider,'mode',p.mode,'reference',p.reference,
   'product',p.product,'seller',p.seller,'sealed',p.sealed,'enabled',p.enabled,'retired',p.retired_at IS NOT NULL,'version',p.version) ORDER BY p.created_at)
   FROM billing.payment_account p JOIN app.installation i ON i.epoch=p.epoch WHERE p.sealed IS NOT NULL),'[]'::jsonb);
END $$;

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

REVOKE ALL ON FUNCTION billing.payment_view(uuid,integer),billing.payment_status(uuid,uuid),billing.payment_buyer(uuid),billing.operator_payments(),billing.transfer_quote(uuid,integer),
 billing.sale_block(uuid,boolean,text),billing.sale_approval(),billing.approve_sales(text),billing.purchase_posts(billing.checkout),billing.payment_access(uuid,boolean),billing.qualifying_payment(billing.checkout),
 billing.settle_debt(uuid,bigint),billing.purchase_unused(uuid,uuid),billing.tranche_frozen(uuid,uuid,bigint),billing.refund_gross(billing.checkout),billing.payment_over(billing.checkout,bigint),
 billing.request_refund_rest(uuid),billing.refund_by_transfer(uuid,integer,text,text),billing.request_refund(uuid,uuid,integer,integer),
 billing.decide_refund(uuid,integer,boolean,text),billing.purchase_proof(uuid,uuid),billing.book_payment(jsonb,text),
 billing.payment_open(billing.checkout),billing.receive_payment(uuid,jsonb,text),billing.payment_hook(uuid),
 billing.accept_delivery(uuid,text,text,text,text),billing.claim_delivery(),billing.finish_delivery(uuid,text),billing.payment_runtime(),
 billing.begin_checkout(uuid,uuid,integer,uuid,integer,boolean),billing.bind_session(uuid,uuid,text),billing.check_checkout(uuid,uuid),
 billing.operator_payment(uuid,text,uuid,integer,integer,text,bigint,text),billing.payment_accounts(),
 billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text),billing.change_payment_account(uuid,integer,text,text),
 billing.record_payment_test(uuid,integer,text),billing.sweep_deliveries(),billing.schedule_checks() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.payment_view(uuid,integer),billing.payment_status(uuid,uuid),billing.payment_buyer(uuid),billing.operator_payments(),billing.transfer_quote(uuid,integer),
 billing.sale_approval(),billing.approve_sales(text),billing.request_refund(uuid,uuid,integer,integer),billing.request_refund_rest(uuid),
 billing.refund_by_transfer(uuid,integer,text,text),billing.decide_refund(uuid,integer,boolean,text),
 billing.payment_hook(uuid),billing.accept_delivery(uuid,text,text,text,text),billing.payment_runtime(),
 billing.begin_checkout(uuid,uuid,integer,uuid,integer,boolean),billing.bind_session(uuid,uuid,text),billing.check_checkout(uuid,uuid),
 billing.operator_payment(uuid,text,uuid,integer,integer,text,bigint,text),billing.payment_accounts(),
 billing.save_payment_account(uuid,integer,text,text,text,text,text,text,text,text),billing.change_payment_account(uuid,integer,text,text),
 billing.record_payment_test(uuid,integer,text) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.receive_payment(uuid,jsonb,text),billing.claim_delivery(),billing.finish_delivery(uuid,text),
 billing.payment_runtime(),billing.sweep_deliveries(),billing.schedule_checks() TO cf_worker;
