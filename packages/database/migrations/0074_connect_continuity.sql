CREATE TABLE "billing"."connect_continuation" (
	"organization_id" uuid NOT NULL,
	"target_epoch" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"account_hash" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"statement_hash" text NOT NULL,
	"actor" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "connect_continuation_organization_id_target_epoch_pk" PRIMARY KEY("organization_id","target_epoch"),
	CONSTRAINT "connect_continuation_evidence_hash_unique" UNIQUE("evidence_hash"),
	CONSTRAINT "connect_continuation_evidence" CHECK ("billing"."connect_continuation"."at">0 and "billing"."connect_continuation"."account_hash"~'^[0-9a-f]{64}$' and "billing"."connect_continuation"."evidence_hash"~'^[0-9a-f]{64}$' and "billing"."connect_continuation"."statement_hash"~'^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_continuation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_handoff" (
	"organization_id" uuid NOT NULL,
	"source_epoch" uuid NOT NULL,
	"target_epoch" uuid NOT NULL,
	"retirement_id" uuid NOT NULL,
	"book_hash" text NOT NULL,
	CONSTRAINT "connect_handoff_organization_id_target_epoch_pk" PRIMARY KEY("organization_id","target_epoch"),
	CONSTRAINT "connect_handoff_identity" CHECK ("billing"."connect_handoff"."source_epoch"<>"billing"."connect_handoff"."target_epoch" and "billing"."connect_handoff"."book_hash"~'^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_handoff" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_continuation" ADD CONSTRAINT "connect_continuation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_continuation" ADD CONSTRAINT "connect_continuation_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_continuation" ADD CONSTRAINT "connect_continuation_handoff" FOREIGN KEY ("organization_id","target_epoch") REFERENCES "billing"."connect_handoff"("organization_id","target_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_handoff" ADD CONSTRAINT "connect_handoff_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connect_handoff_once" ON "billing"."connect_handoff" USING btree ("organization_id","source_epoch");

-- The stopped source and the destination agree on the book before the new
-- operator can enable it. Neither record belongs to an application role.
ALTER TABLE billing.connect_handoff FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_continuation FORCE ROW LEVEL SECURITY;
REVOKE ALL ON billing.connect_handoff,billing.connect_continuation FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE POLICY maintenance ON billing.connect_handoff TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.connect_continuation TO cf_migrate USING (true) WITH CHECK(true);
CREATE TRIGGER immutable_connect_handoff BEFORE UPDATE OR DELETE ON billing.connect_handoff
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER immutable_connect_continuation BEFORE UPDATE OR DELETE ON billing.connect_continuation
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- Hash the immutable source records, including supplier evidence and prior
-- continuations. Ignore session state, mutable grants, review timers, and the
-- short-lived result payload. Sorting fixed-size hashes is locale-independent.
CREATE FUNCTION billing.connect_book_hash(team uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH records(kind,body) AS (
    SELECT 'payment',to_jsonb(p) FROM billing.connect_payment p WHERE p.organization_id=team
    UNION ALL SELECT 'bank',to_jsonb(b) FROM billing.bank_entry b
      WHERE b.organization_id=team AND b.channel='connect'
    UNION ALL SELECT 'event',to_jsonb(e) FROM billing.ledger_event e WHERE e.organization_id=team
    UNION ALL SELECT 'transfer',to_jsonb(t) FROM billing.ledger_transfer t WHERE t.organization_id=team
    UNION ALL SELECT 'wallet',jsonb_build_array(w.balance,w.reserved) FROM billing.wallet w
      WHERE w.organization_id=team
    UNION ALL SELECT 'sale',jsonb_build_array(s.id,s.grant_id,s.operation_id,s.fingerprint,
      s.maximum,s.exposure,s.sent_at,s.settled_at,s.charged,s.state,s.receipt,s.supplier_tag,
      s.supplier_request,s.charges,g.epoch,g.agreement_id,g.account_hash,g.price_version)
      FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
      WHERE g.organization_id=team
    UNION ALL SELECT 'continued',jsonb_build_array(to_jsonb(h),to_jsonb(c))
      FROM billing.connect_handoff h JOIN billing.connect_continuation c USING(organization_id,target_epoch)
      WHERE h.organization_id=team
 ), digests AS (
    SELECT kind,sha256(convert_to(jsonb_build_array(kind,body)::text,'UTF8')) AS part FROM records
 )
 SELECT CASE WHEN bool_or(kind='payment') AND NOT billing.test_profile()
   THEN encode(sha256(string_agg(part,''::bytea ORDER BY part)),'hex') END FROM digests
$$;
REVOKE ALL ON FUNCTION billing.connect_book_hash(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The current epoch always owns its own entries. Reach old entries only
-- through an unbroken chain of approved handoffs on the same account.
CREATE FUNCTION billing.connect_epochs(team uuid,current_epoch uuid,account text) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH RECURSIVE history(epoch) AS (
   SELECT current_epoch
   UNION
   SELECT h.source_epoch FROM history r
     JOIN billing.connect_handoff h ON h.organization_id=team AND h.target_epoch=r.epoch
     JOIN billing.connect_continuation c USING(organization_id,target_epoch)
   WHERE c.account_hash=account
 )
 SELECT epoch FROM history
$$;
REVOKE ALL ON FUNCTION billing.connect_epochs(uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Preserve the payment, refund and debt checks. Only the epoch comparison
-- expands to include independently continued books.
CREATE OR REPLACE FUNCTION billing.connect_statement(g billing.connect_grant,at_ms bigint,settling boolean) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH statement AS (SELECT billing.reconciliation(g.organization_id,at_ms) AS state),
 funds AS (SELECT f.*,p.epoch,p.agreement_id,p.account_hash
   FROM billing.funding(g.organization_id) f LEFT JOIN billing.connect_payment p ON p.event_id=f.grant_id)
 SELECT CASE WHEN NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
   AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL AND (state->>'matched')::boolean
   AND (settling OR (state->>'debtCents')::bigint=0) AND NOT EXISTS(SELECT FROM funds f WHERE
     f.kind<>'paid' OR f.epoch IS NULL OR f.granted_at>at_ms OR (NOT settling AND f.blocked<>0)
     OR f.reversed<>(SELECT coalesce(sum(CASE WHEN b.kind='reinstate' THEN -b.net ELSE b.net END),0)
       FROM billing.bank_entry b WHERE b.payment_id=f.tranche AND b.channel='connect'
       AND b.organization_id=g.organization_id AND b.kind IN ('refund','chargeback','reinstate'))
     OR ((f.available<>0 OR f.reserved<>0 OR f.blocked<>0) AND (f.epoch NOT IN (
       SELECT billing.connect_epochs(g.organization_id,g.epoch,g.account_hash))
       OR f.agreement_id IS DISTINCT FROM g.agreement_id OR f.account_hash IS DISTINCT FROM g.account_hash))
     OR EXISTS(SELECT FROM billing.checkout c WHERE c.id=f.tranche))
   THEN (SELECT coalesce(sum(available),0)::bigint FROM funds) END FROM statement
$$;

-- Corrections still name the original payment. They belong to the current
-- epoch and keep enforcing one reference, one link and cumulative refunds.
CREATE OR REPLACE FUNCTION billing.journal_bank_entry(b billing.bank_entry,cumulative integer)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE original billing.bank_entry; linked billing.bank_entry; prior billing.bank_entry;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_migrate' OR billing.test_profile() OR b.at>now_ms OR NOT EXISTS(
   SELECT FROM app.installation i JOIN app.membership m ON i.operator_id=m.user_id
   WHERE i.epoch=b.epoch AND i.enabled AND NOT i.paused AND m.organization_id=b.organization_id
     AND m.user_id=b.actor AND m.active AND m.role='owner' AND m.scope='all')
 THEN RAISE insufficient_privilege; END IF;
 IF b.channel='connect' THEN
   IF b.kind='payment' OR b.ledger_id IS DISTINCT FROM b.id THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM billing.wallet WHERE organization_id=b.organization_id FOR UPDATE;
   IF NOT FOUND OR (billing.reconciliation(b.organization_id,now_ms)->>'matched')::boolean IS NOT TRUE
     THEN RAISE check_violation; END IF;
 END IF;
 IF b.kind<>'payment' THEN
   SELECT * INTO original FROM billing.bank_entry e WHERE e.id=b.payment_id AND e.kind='payment'
     AND e.organization_id=b.organization_id AND e.account_hash=b.account_hash
     AND (e.epoch=b.epoch OR (e.channel='connect' AND e.epoch IN (
       SELECT billing.connect_epochs(b.organization_id,b.epoch,b.account_hash))))
     AND e.channel=b.channel FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 ELSIF b.basis<>'payment' OR b.linked IS NOT NULL OR b.fee>b.gross THEN RAISE check_violation;
 END IF;
 SELECT * INTO prior FROM billing.bank_entry WHERE id=b.id;
 IF FOUND THEN
   IF prior IS DISTINCT FROM b THEN RAISE unique_violation; END IF;
   RETURN 'same';
 END IF;
 IF b.kind<>'payment' THEN
   SELECT * INTO linked FROM billing.bank_entry WHERE id=b.linked AND payment_id=original.id;
   PERFORM billing.check_bank_return(b,original,linked,cumulative);
   IF b.channel='connect' THEN
     PERFORM billing.post_connect_return(b,original,linked);
     IF (billing.reconciliation(b.organization_id,now_ms)->>'matched')::boolean IS NOT TRUE
       THEN RAISE check_violation; END IF;
   END IF;
 END IF;
 INSERT INTO billing.bank_entry SELECT b.*;
 RETURN 'recorded';
END $$;
