-- One wallet for gifts and payments, one switch per sales channel and supplier
-- agreements that last as long as the contract (docs/adr/0016-wallet-purchases.md).
CREATE TABLE billing.purchase_channel (
 channel text NOT NULL CHECK (channel IN ('selfhost','cloud','connect')),
 supplier text NOT NULL CHECK (supplier IN ('dataforseo','openrouter')),
 epoch uuid NOT NULL,
 open boolean NOT NULL,
 changed_at bigint NOT NULL,
 changed_by text NOT NULL CHECK (length(btrim(changed_by)) BETWEEN 1 AND 200),
 PRIMARY KEY(channel,supplier)
);
CREATE TABLE billing.supplier_agreement (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 epoch uuid NOT NULL,
 channel text NOT NULL CHECK (channel IN ('selfhost','cloud','connect')),
 supplier text NOT NULL CHECK (supplier IN ('dataforseo','openrouter')),
 account_hash text NOT NULL CHECK (account_hash ~ '^[0-9a-f]{64}$'),
 products text[] NOT NULL,
 uses text[] NOT NULL,
 reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$'),
 evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$' AND evidence_hash<>account_hash),
 starts_at bigint NOT NULL CHECK (starts_at>0),
 -- NULL: the contract runs until it is revoked.
 ends_at bigint CHECK (ends_at>starts_at),
 created_at bigint NOT NULL,
 revoked_at bigint CHECK (revoked_at>=created_at),
 CONSTRAINT supplier_agreement_products CHECK (cardinality(products) BETWEEN 1 AND 40
   AND array_position(products,NULL) IS NULL
   AND array_to_string(products,' ') ~ '^[a-zA-Z][a-zA-Z0-9._-]{1,63}( [a-zA-Z][a-zA-Z0-9._-]{1,63})*$'),
 CONSTRAINT supplier_agreement_uses CHECK (cardinality(uses)>0 AND array_position(uses,NULL) IS NULL
   AND uses <@ ARRAY['api','mcp','report','export','reuse','wallet','connect','app'])
);
CREATE INDEX supplier_agreement_lookup ON billing.supplier_agreement(channel,supplier,account_hash);
-- One warning per agreement and stage. The mail key alone would forget it.
CREATE TABLE billing.agreement_notice (
 agreement_id uuid NOT NULL REFERENCES billing.supplier_agreement(id) ON DELETE CASCADE,
 days smallint NOT NULL CHECK (days IN (60,30,14,7,1)),
 at bigint NOT NULL,
 PRIMARY KEY(agreement_id,days)
);
ALTER TABLE billing.purchase_channel ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.purchase_channel FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.supplier_agreement ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.supplier_agreement FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.agreement_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agreement_notice FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.purchase_channel TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.supplier_agreement TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.agreement_notice TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.purchase_channel,billing.supplier_agreement,billing.agreement_notice
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The terms of a recorded agreement never change. A new contract is a new row.
CREATE FUNCTION billing.guard_supplier_agreement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_migrate' OR TG_OP='DELETE' THEN RAISE insufficient_privilege; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR to_jsonb(OLD)-'revoked_at'<>to_jsonb(NEW)-'revoked_at' THEN RAISE insufficient_privilege; END IF;
   NEW.revoked_at:=at_ms;
   RETURN NEW;
 END IF;
 IF NEW.revoked_at IS NOT NULL OR coalesce(NEW.ends_at<=at_ms,false)
    OR NOT EXISTS(SELECT FROM app.installation i WHERE i.epoch=NEW.epoch AND i.enabled
      AND billing.channel_served(i.service_mode,NEW.channel)) THEN RAISE insufficient_privilege; END IF;
 NEW.created_at:=at_ms;
 RETURN NEW;
END $$;
-- The channel of the installation's own purchases.
CREATE FUNCTION billing.sales_channel(mode text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE mode WHEN 'selfhost' THEN 'selfhost' WHEN 'cloud' THEN 'cloud'
   WHEN 'connect-cloud' THEN 'connect' WHEN 'connect-local' THEN 'connect' END
$$;
-- One Cloud sells to its own customers and to paired installations from the
-- same balance, each channel under its own agreement and supplier account.
CREATE FUNCTION billing.channel_served(mode text,channel text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE mode WHEN 'selfhost' THEN channel IN ('selfhost','connect') WHEN 'cloud' THEN channel IN ('cloud','connect')
   WHEN 'connect-cloud' THEN channel='connect' WHEN 'connect-local' THEN channel='connect' END,false)
$$;
CREATE TRIGGER supplier_agreement_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.supplier_agreement
 FOR EACH ROW EXECUTE FUNCTION billing.guard_supplier_agreement();

-- Opening needs a deliberate operator command. Closing works the same way and
-- also stops sales that single approvals would still allow.
CREATE FUNCTION billing.set_purchase_channel(p_channel text,p_supplier text,p_open boolean,p_by text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); changed boolean;
BEGIN
 IF session_user<>'cf_migrate' OR p_open IS NULL OR NOT EXISTS(SELECT FROM app.installation i
     WHERE billing.channel_served(i.service_mode,p_channel)) THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.purchase_channel AS c(channel,supplier,epoch,open,changed_at,changed_by)
 SELECT p_channel,p_supplier,i.epoch,p_open,at_ms,p_by FROM app.installation i
 ON CONFLICT(channel,supplier) DO UPDATE SET epoch=excluded.epoch,open=excluded.open,
   changed_at=excluded.changed_at,changed_by=excluded.changed_by
   WHERE (c.epoch,c.open) IS DISTINCT FROM (excluded.epoch,excluded.open)
 RETURNING true INTO changed;
 RETURN coalesce(changed,false);
END $$;

-- The written agreement alone, without the switch. NULL as product: any.
CREATE FUNCTION billing.agreement_covers(p_channel text,p_supplier text,p_account text,p_product text,p_use text,
 p_reference text DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.supplier_agreement a JOIN app.installation i ON i.epoch=a.epoch
   CROSS JOIN LATERAL (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms) t
   WHERE a.channel=p_channel AND a.supplier=p_supplier AND a.account_hash=p_account
     AND billing.channel_served(i.service_mode,a.channel) AND i.enabled AND NOT i.paused
     AND (p_product IS NULL OR p_product=ANY(a.products)) AND (p_use IS NULL OR p_use=ANY(a.uses))
     AND (p_reference IS NULL OR p_reference IN (a.reference,a.id::text))
     AND a.revoked_at IS NULL AND a.starts_at<=t.now_ms AND (a.ends_at IS NULL OR a.ends_at>t.now_ms))
$$;

-- NULL when the product may be sold now. The own account of a self-hosted
-- installation needs no agreement. A paired installation asks its hub.
CREATE FUNCTION billing.purchase_block(p_channel text,p_supplier text,p_product text,p_account_hash text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.purchase_channel; i app.installation; last billing.supplier_agreement; now_ms bigint;
BEGIN
 IF p_channel='selfhost' THEN RETURN NULL; END IF;
 SELECT * INTO i FROM app.installation;
 SELECT * INTO s FROM billing.purchase_channel c WHERE c.channel=p_channel AND c.supplier=p_supplier AND c.epoch=i.epoch;
 IF s.open IS FALSE THEN RETURN 'closed'; END IF;
 IF billing.test_profile() THEN RETURN NULL; END IF;
 IF (i.enabled AND NOT i.paused AND billing.channel_served(i.service_mode,p_channel)) IS NOT TRUE
   THEN RETURN 'installation'; END IF;
 IF i.service_mode IN ('connect-local','selfhost') THEN RETURN NULL; END IF;
 IF s.open IS NOT TRUE THEN RETURN 'closed'; END IF;
 IF billing.agreement_covers(p_channel,p_supplier,p_account_hash,p_product,'wallet') THEN RETURN NULL; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO last FROM billing.supplier_agreement a WHERE a.channel=p_channel AND a.supplier=p_supplier
   AND a.account_hash=p_account_hash AND a.epoch=i.epoch AND 'wallet'=ANY(a.uses)
   AND (p_product IS NULL OR p_product=ANY(a.products)) ORDER BY a.created_at DESC LIMIT 1;
 RETURN CASE WHEN last.revoked_at IS NOT NULL THEN 'revoked' WHEN last.ends_at<=now_ms THEN 'expired' ELSE 'agreement' END;
END $$;

-- Before a reservation and right before sending: a concurrent revocation or
-- closing waits until this transaction ends or is seen here.
CREATE FUNCTION billing.purchase_lock(p_channel text,p_supplier text,p_product text,p_account_hash text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.purchase_channel c WHERE c.channel=p_channel AND c.supplier=p_supplier FOR SHARE;
 PERFORM FROM billing.supplier_agreement a WHERE a.channel=p_channel AND a.supplier=p_supplier
   AND a.account_hash=p_account_hash AND a.revoked_at IS NULL ORDER BY a.id FOR SHARE;
 RETURN billing.purchase_block(p_channel,p_supplier,p_product,p_account_hash);
END $$;

-- Stages that became due and were not reported yet, for the operator mail.
CREATE FUNCTION billing.agreement_warnings() RETURNS TABLE(id uuid,channel text,supplier text,reference text,
 ends_at bigint,days integer,operator text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY
 WITH due AS (
   SELECT a.id,a.channel,a.supplier,a.reference,a.ends_at,min(d.days) AS stage
   FROM billing.supplier_agreement a JOIN app.installation i ON i.epoch=a.epoch
   CROSS JOIN unnest(ARRAY[60,30,14,7,1]) d(days)
   WHERE a.revoked_at IS NULL AND a.ends_at>now_ms AND a.ends_at-now_ms<=d.days*86400000::bigint
     -- A later contract for the same account already covers every product.
     AND NOT EXISTS(SELECT FROM billing.supplier_agreement n WHERE n.epoch=a.epoch AND n.channel=a.channel
       AND n.supplier=a.supplier AND n.account_hash=a.account_hash AND n.revoked_at IS NULL AND n.starts_at<=a.ends_at
       AND (n.ends_at IS NULL OR n.ends_at>a.ends_at) AND n.products @> a.products AND n.uses @> a.uses)
   GROUP BY a.id
 ), fresh AS (
   INSERT INTO billing.agreement_notice AS n(agreement_id,days,at) SELECT d.id,d.stage,now_ms FROM due d
   ON CONFLICT DO NOTHING RETURNING n.agreement_id
 )
 SELECT d.id,d.channel,d.supplier,d.reference,d.ends_at,d.stage,
   (SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id)
 FROM due d JOIN fresh f ON f.agreement_id=d.id;
END $$;

-- Paired installations are served under the Connect agreement, also by a Cloud.
CREATE FUNCTION billing.seller_channel(p_use text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN $1='connect' AND billing.channel_served(app.service_mode(),'connect') THEN 'connect'
   ELSE billing.sales_channel(app.service_mode()) END
$$;

-- Single approvals (24 hours) still count. The written agreement now covers
-- every organization of the channel. A closed switch stops selling, never the
-- reading of values a customer already paid for.
CREATE OR REPLACE FUNCTION billing.supplier_permitted(team uuid,w uuid,epoch_id uuid,account_hash text,
 product text,channel text,recipient uuid,agreement uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.ready() AND ($2 IS NULL OR EXISTS(SELECT FROM app.workspace s WHERE s.id=$2 AND s.organization_id=$1))
  AND NOT ($6 IN ('wallet','connect') AND EXISTS(SELECT FROM billing.purchase_channel p
    WHERE p.supplier='dataforseo' AND p.channel=billing.seller_channel($6)
      AND p.channel<>'selfhost' AND p.epoch=$3 AND NOT p.open))
  AND (EXISTS(
   SELECT FROM billing.supplier_contract c JOIN app.installation i ON i.epoch=c.epoch AND i.service_mode=c.mode
   WHERE c.epoch=$3 AND c.mode=app.service_mode() AND i.enabled AND NOT i.paused
     AND c.organization_id=$1 AND c.workspace_id IS NOT DISTINCT FROM $2
     AND c.supplier='dataforseo' AND c.account_hash=$4 AND c.product=$5 AND c.channel=$6 AND c.recipient=$7
     AND ($8 IS NULL OR c.reference=$8::text) AND c.revoked_at IS NULL
     AND floor(extract(epoch FROM clock_timestamp())*1000) BETWEEN c.issued_at AND c.expires_at-1
  ) OR ($7 IS NOT NULL AND EXISTS(SELECT FROM app.installation i WHERE i.epoch=$3)
    AND billing.agreement_covers(billing.seller_channel($6),'dataforseo',$4,$5,$6,$8::text)
    AND ($6 NOT IN ('wallet','connect')
      OR billing.purchase_block(billing.seller_channel($6),'dataforseo',$5,$4) IS NULL)))
$$;

-- No checkout is a proof yet. The payment providers replace this function.
CREATE FUNCTION billing.purchase_proof(team uuid,lot uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$;
-- Money counts only with its receipt: a checked payment or a welcome claim.
-- An unproven tranche is not spendable, the rest of the wallet stays usable.
CREATE FUNCTION billing.funding_proof(team uuid,grant_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() OR EXISTS(
   SELECT FROM billing.ledger_event g JOIN app.installation i ON i.service_mode IN ('cloud','connect-cloud')
   WHERE g.id=$2 AND g.organization_id=$1 AND CASE g.kind
     WHEN 'gift' THEN EXISTS(SELECT FROM billing.welcome_claim w WHERE w.organization_id=g.organization_id
       AND w.beneficiary=g.beneficiary AND g.id IN (w.first_grant,w.second_grant))
       -- Credit given by the operator is in the operator's journal.
       OR EXISTS(SELECT FROM app.operator_event o WHERE o.id=g.id AND o.action='credit'
         AND o.organization_id=g.organization_id AND o.cents=g.cents AND g.beneficiary='operator:'||g.organization_id::text)
     -- A purchase at a checkout proves itself, including refunds and disputes.
     WHEN 'paid' THEN CASE WHEN EXISTS(SELECT FROM billing.checkout c WHERE c.id=g.tranche)
       THEN billing.purchase_proof(g.organization_id,g.tranche)
       ELSE (EXISTS(SELECT FROM billing.cloud_entry c JOIN billing.cloud_approval a ON a.id=c.approval_id
           JOIN billing.bank_entry b ON b.id=c.bank_id
         WHERE i.service_mode='cloud' AND c.ledger_id=g.id AND c.organization_id=g.organization_id
           AND a.organization_id=g.organization_id AND a.epoch=i.epoch
           AND b.kind='payment' AND b.channel='cloud' AND b.id=g.tranche AND b.organization_id=g.organization_id
           AND b.net=g.cents AND b.at=g.at AND b.at>=a.issued_at AND b.at<a.expires_at
           AND b.epoch=a.epoch AND b.account_hash=a.account_hash)
         OR EXISTS(SELECT FROM billing.connect_payment p WHERE i.service_mode='connect-cloud' AND p.event_id=g.id
           AND p.epoch IN (SELECT billing.connect_epochs(g.organization_id,i.epoch,p.account_hash))))
       -- Every refund and chargeback in the bank journal must be in the book.
       AND (SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0) FROM billing.bank_entry b
           WHERE b.payment_id=g.tranche AND b.organization_id=g.organization_id
             AND b.kind IN ('refund','chargeback','reinstate'))
         =(SELECT coalesce(sum(CASE WHEN t.credit='reversed' THEN t.cents ELSE 0 END)
             -sum(CASE WHEN t.debit='reversed' THEN t.cents ELSE 0 END),0)
           FROM billing.ledger_transfer t WHERE t.grant_id=g.id AND t.organization_id=g.organization_id) END
     ELSE false END)
$$;
CREATE OR REPLACE FUNCTION billing.payment_eligible(tranche uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM billing.checkout c WHERE c.id=$1 AND c.dispute IN ('open','lost'))
   AND (billing.test_profile() OR EXISTS(SELECT FROM billing.ledger_event g WHERE g.kind='paid' AND g.tranche=$1
     AND billing.funding_proof(g.organization_id,g.id)))
$$;

-- Cloud and Connect share one balance for each organization.
CREATE OR REPLACE FUNCTION billing.cloud_installation(team uuid, installation_epoch uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT NOT billing.test_profile() AND EXISTS(SELECT FROM app.installation i
    WHERE i.enabled AND NOT i.paused AND i.service_mode='cloud' AND i.epoch=installation_epoch)
   AND NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo')
$function$;

-- An expired seller approval keeps the money usable. Only a revoked one that
-- nobody replaced closes the book of this customer.
CREATE FUNCTION billing.book_open(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() OR (EXISTS(SELECT FROM app.installation i WHERE i.enabled AND NOT i.paused
     AND (i.service_mode='connect-cloud' OR (i.service_mode='cloud' AND billing.cloud_installation(team,i.epoch))))
   AND (SELECT a.revoked_at IS NULL FROM billing.cloud_approval a WHERE a.organization_id=team
     ORDER BY a.revoked_at DESC NULLS FIRST,a.issued_at DESC LIMIT 1) IS NOT FALSE)
$$;
CREATE FUNCTION billing.lock_wallet(team uuid,person text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 FOR who IN SELECT DISTINCT k.identity FROM (
   SELECT beneficiary AS identity FROM billing.ledger_event WHERE organization_id=team AND kind IN ('paid','gift')
   UNION ALL SELECT person
 ) k WHERE k.identity IS NOT NULL ORDER BY k.identity LOOP
   PERFORM pg_advisory_xact_lock(hashtext('cf.wallet.person'),hashtext(who));
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION billing.lock_book(team uuid,person text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF billing.book_open(team) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_wallet(team,person);
 -- Closing may have committed while this transaction waited for the wallet.
 IF billing.book_open(team) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source CHECK ((source IS NULL)=(source_id IS NULL)
 AND source IN ('audit','keyword','connect','market','visibility','agent','discovery','area')
 AND (kind IN ('reserve','capture','return'))=(source IS NOT NULL));

CREATE OR REPLACE FUNCTION billing.funding(team uuid)
 RETURNS TABLE(grant_id uuid, tranche uuid, kind text, beneficiary text, granted_at bigint, expires_at bigint, granted integer, available bigint, reserved bigint, blocked bigint, debt bigint, reversed bigint, eligible boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT g.id,g.tranche,g.kind,g.beneficiary,g.at,g.expires_at,g.cents,
   coalesce(sum(x.amount) FILTER(WHERE x.account='available'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='reserved'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='blocked'),0),
   -coalesce(sum(x.amount) FILTER(WHERE x.account='debt'),0),
   coalesce(sum(x.amount) FILTER(WHERE x.account='reversed'),0),
   CASE g.kind WHEN 'paid' THEN billing.payment_eligible(g.tranche) IS TRUE ELSE billing.funding_proof(team,g.id) IS TRUE END
 FROM billing.ledger_event g JOIN billing.ledger_transfer t ON t.grant_id=g.id AND t.organization_id=team
 CROSS JOIN LATERAL (VALUES(t.debit,-t.cents),(t.credit,t.cents)) x(account,amount)
 WHERE g.organization_id=team AND g.kind IN ('opening','paid','gift') GROUP BY g.id
$function$;

CREATE OR REPLACE FUNCTION billing.has_qualified_payment(beneficiary text, at_ms bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT EXISTS(
   SELECT FROM billing.ledger_event g JOIN billing.ledger_transfer t ON t.grant_id=g.id
   WHERE g.kind='paid' AND g.beneficiary=$1 AND g.at<=$2 AND g.cents>=1000 AND billing.payment_eligible(g.tranche)
   GROUP BY g.id HAVING g.cents+
     sum(CASE WHEN t.debit IN ('blocked','reversed') THEN t.cents ELSE 0 END)-
     sum(CASE WHEN t.credit IN ('blocked','reversed') THEN t.cents ELSE 0 END)>=1000)
$function$;

CREATE OR REPLACE FUNCTION billing.qualified_paid_cents(team uuid, at_ms bigint)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT coalesce(sum(g.granted-g.blocked-g.reversed),0)::bigint FROM billing.funding(team) g
 WHERE g.kind='paid' AND g.eligible AND g.granted_at<=at_ms
$function$;

CREATE OR REPLACE FUNCTION billing.reconciliation(team uuid, at_ms bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
   'availableCents',CASE WHEN m.ok AND t.debt=0 AND billing.book_open(team)
     AND (billing.test_profile() OR NOT EXISTS(SELECT FROM funds f WHERE f.blocked<>0)) THEN coalesce(s.amount,0) ELSE 0 END)
 FROM billing.wallet w CROSS JOIN totals t CROSS JOIN spendable s
 CROSS JOIN LATERAL (SELECT t.valid AND t.balance=w.balance AND t.reserved=w.reserved AS ok) m
 WHERE w.organization_id=team
$function$;

CREATE OR REPLACE FUNCTION billing.wallet_reserve(team uuid, origin text, reference_id uuid, actor_id text, cents integer, paid_ceiling integer, price_version integer, at_ms bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE approved billing.connect_grant; prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect','market','visibility','agent','discovery','area') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 IF origin='connect' AND NOT billing.test_profile() THEN
   approved:=billing.connect_lock(team,reference_id);
   IF NOT billing.connect_valid(approved) OR approved.approver<>actor_id OR approved.price_version<>price_version
     OR paid_ceiling<>cents OR NOT EXISTS(SELECT FROM billing.connect_sale s WHERE s.id=reference_id
       AND s.maximum=cents AND s.sent_at=at_ms) THEN RETURN false; END IF;
 ELSE PERFORM billing.lock_book(team); END IF;
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 IF approved.id IS NULL THEN
   state:=billing.reconciliation(team,at_ms);
   payable:=(state->>'availableCents')::bigint;
 ELSE payable:=billing.connect_funds(approved,at_ms); END IF;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 IF origin='connect' AND NOT billing.connect_month(team,reference_id,cents,at_ms) THEN RETURN false; END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND (f.eligible OR (approved.agreement_id IS NOT NULL AND f.kind='paid')) AND (f.kind='opening' OR f.granted_at<=at_ms)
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
END $function$;

CREATE OR REPLACE FUNCTION billing.wallet_settle(team uuid, origin text, reference_id uuid, capture integer, at_ms bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF origin='connect' AND NOT billing.test_profile() THEN
   IF billing.connect_settlement_valid(billing.connect_lock(team,reference_id),floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
     IS NOT TRUE THEN RAISE check_violation; END IF;
 ELSE PERFORM billing.lock_wallet(team); END IF;
 RETURN billing.post_settlement(team,origin,reference_id,capture,at_ms);
END $function$;

CREATE OR REPLACE FUNCTION billing.expire_gifts(team uuid, at_ms bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE g record; op uuid; total bigint:=0;
BEGIN
 PERFORM billing.lock_wallet(team);
 FOR g IN SELECT * FROM billing.funding(team) f WHERE f.kind='gift' AND f.expires_at<=at_ms AND f.available>0 LOOP
   op:=gen_random_uuid();
   PERFORM billing.record_event(team,op,'expire',g.tranche,g.available::integer,at_ms,g.grant_id);
   PERFORM billing.post(team,op,g.grant_id,'available','expired',g.available);
   total:=total+g.available;
 END LOOP;
 IF total>0 THEN PERFORM billing.adjust_wallet(team,-total); END IF;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION billing.expire_due_gifts()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE team uuid; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.test_profile() AND app.service_mode() NOT IN ('cloud','connect-cloud') THEN RETURN; END IF;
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
   EXCEPTION WHEN check_violation OR SQLSTATE 'CF409' OR unique_violation OR numeric_value_out_of_range THEN
     RAISE WARNING 'Gift expiration deferred for organization % (%)',team,SQLSTATE;
   END;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION billing.connect_statement(g billing.connect_grant, at_ms bigint, settling boolean)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 WITH statement AS (SELECT billing.reconciliation(g.organization_id,at_ms) AS state),
 funds AS (SELECT f.*,p.epoch,p.agreement_id,p.account_hash
   FROM billing.funding(g.organization_id) f LEFT JOIN billing.connect_payment p ON p.event_id=f.grant_id)
 SELECT CASE WHEN NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
   AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND (state->>'matched')::boolean
   AND (settling OR (state->>'debtCents')::bigint=0) AND NOT EXISTS(SELECT FROM funds f WHERE
     f.kind<>'gift' AND (f.kind<>'paid' OR f.epoch IS NULL OR f.granted_at>at_ms OR (NOT settling AND f.blocked<>0)
     OR f.reversed<>(SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0)
       FROM billing.bank_entry b WHERE b.payment_id=f.tranche AND b.channel='connect'
       AND b.organization_id=g.organization_id AND b.kind IN ('refund','chargeback','reinstate'))
     OR ((f.available<>0 OR f.reserved<>0 OR f.blocked<>0) AND (f.epoch NOT IN (
       SELECT billing.connect_epochs(g.organization_id,g.epoch,g.account_hash))
       OR f.agreement_id IS DISTINCT FROM g.agreement_id OR f.account_hash IS DISTINCT FROM g.account_hash))
     OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=f.tranche)))
   THEN (SELECT coalesce(sum(available),0)::bigint FROM funds WHERE kind='paid')
     +(SELECT coalesce(sum(least(x.cents,billing.gift_remaining(x.beneficiary,at_ms))),0)::bigint FROM (
       SELECT beneficiary,sum(available) AS cents FROM funds WHERE kind='gift' AND eligible AND granted_at<=at_ms
         AND coalesce(expires_at>at_ms,true) GROUP BY beneficiary) x) END FROM statement
$function$;


-- What a purchase dialog shows. NULL when this book is not open.
CREATE FUNCTION billing.purchase_funds(team uuid,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH total AS (SELECT (billing.reconciliation(team,at_ms)->>'availableCents')::bigint AS cents),
 paid AS (SELECT coalesce(sum(f.available),0)::bigint AS cents FROM billing.funding(team) f
   WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms)),
 gift AS (SELECT coalesce(sum(f.available),0)::bigint AS cents FROM billing.funding(team) f
   WHERE f.kind='gift' AND f.eligible AND f.granted_at<=at_ms AND coalesce(f.expires_at>at_ms,true))
 SELECT jsonb_build_object('availableCents',t.cents,'paidCents',least(p.cents,t.cents),
   'giftCents',CASE WHEN t.cents=0 THEN 0 ELSE g.cents END,'giftTodayCents',greatest(0,t.cents-p.cents))
 FROM total t,paid p,gift g WHERE billing.book_open(team) AND t.cents IS NOT NULL
$$;
CREATE FUNCTION billing.purchase_reserve(team uuid,p_source text,p_source_id uuid,p_actor text,
 maximum_cents integer,p_price_version integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN CASE WHEN billing.wallet_reserve(team,p_source,p_source_id,p_actor,maximum_cents,maximum_cents,
   p_price_version,at_ms) THEN 'ok' ELSE 'balance' END;
END $$;
-- true: booked now. false: the same settlement was booked before.
CREATE FUNCTION billing.purchase_settle(team uuid,p_source text,p_source_id uuid,capture integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE before_at bigint;
BEGIN
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 SELECT max(e.at) INTO before_at FROM billing.ledger_event r JOIN billing.ledger_event e ON e.link=r.id
   AND e.organization_id=r.organization_id AND e.kind IN ('capture','return')
   WHERE r.organization_id=team AND r.kind='reserve' AND r.source=p_source AND r.source_id=p_source_id;
 PERFORM billing.wallet_settle(team,p_source,p_source_id,capture,coalesce(before_at,at_ms));
 RETURN before_at IS NULL;
END $$;

-- Reservations outside the example installation need an open channel with an
-- agreement for this kind of data, whatever the calling path checked before.
CREATE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE wanted text[]:=CASE NEW.source WHEN 'market' THEN ARRAY['domainSnapshot','marketLinks']
  WHEN 'discovery' THEN ARRAY['keywordDiscovery'] WHEN 'area' THEN ARRAY['area']
  WHEN 'visibility' THEN ARRAY['visibility'] END;
BEGIN
 -- The Connect seller sells supplier data only. Crawling runs at the customer.
 -- Its own sales are checked against the pairing in wallet_reserve.
 IF wanted IS NULL AND NEW.source<>'connect' AND EXISTS(SELECT FROM app.installation i WHERE i.service_mode='connect-cloud')
   THEN wanted:=CASE NEW.source WHEN 'keyword' THEN ARRAY['keywordMetrics','organic']
     WHEN 'agent' THEN ARRAY['agent'] ELSE ARRAY[]::text[] END; END IF;
 IF billing.test_profile() OR wanted IS NULL THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM billing.supplier_agreement a WHERE a.products && wanted
     AND a.channel=billing.sales_channel((SELECT i.service_mode FROM app.installation i))
     AND billing.purchase_block(a.channel,a.supplier,(SELECT p FROM unnest(a.products) p WHERE p=ANY(wanted) LIMIT 1),
       a.account_hash) IS NULL)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_reservation BEFORE INSERT ON billing.ledger_event FOR EACH ROW
 WHEN (NEW.kind='reserve') EXECUTE FUNCTION billing.guard_purchase_reservation();

REVOKE ALL ON FUNCTION billing.guard_supplier_agreement(),billing.sales_channel(text),billing.channel_served(text,text),billing.seller_channel(text),
 billing.set_purchase_channel(text,text,boolean,text),billing.agreement_covers(text,text,text,text,text,text),
 billing.purchase_block(text,text,text,text),billing.purchase_lock(text,text,text,text),billing.agreement_warnings(),
 billing.purchase_proof(uuid,uuid),billing.funding_proof(uuid,uuid),billing.book_open(uuid),billing.lock_wallet(uuid,text),
 billing.purchase_funds(uuid,bigint),billing.purchase_reserve(uuid,text,uuid,text,integer,integer,bigint),
 billing.purchase_settle(uuid,text,uuid,integer,bigint),billing.guard_purchase_reservation()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.agreement_warnings() TO cf_worker;
