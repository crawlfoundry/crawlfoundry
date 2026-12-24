ALTER TABLE "billing"."connect_grant" ADD COLUMN "eur_per_usd" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "metrics_base" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "metrics_each" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD CONSTRAINT "connect_tariff" CHECK (num_nonnulls("billing"."connect_grant"."eur_per_usd","billing"."connect_grant"."metrics_base","billing"."connect_grant"."metrics_each")=0 or
          ("billing"."connect_grant"."side"='cloud' and "billing"."connect_grant"."price_version">1 and "billing"."connect_grant"."redeemed_at" is not null
           and "billing"."connect_grant"."agreement_id" is not null and "billing"."connect_grant"."agreement_until" is not null and "billing"."connect_grant"."account_hash" is not null
           and "billing"."connect_grant"."eur_per_usd" ~ '^(0|[1-9][0-9]{0,3})([.][0-9]{1,18})?$' and "billing"."connect_grant"."eur_per_usd" ~ '[1-9]'
           and "billing"."connect_grant"."metrics_base" ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
           and "billing"."connect_grant"."metrics_each" ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$') is true);

-- Only the first live redemption can supply a tariff. Never fill in a
-- predecessor's missing prices during a retry, rotation or restoration.
CREATE TRIGGER immutable_connect_tariff BEFORE UPDATE ON billing.connect_grant
FOR EACH ROW WHEN (OLD.redeemed_at IS NOT NULL AND (
  (OLD.eur_per_usd,OLD.metrics_base,OLD.metrics_each) IS DISTINCT FROM
  (NEW.eur_per_usd,NEW.metrics_base,NEW.metrics_each) OR
  (OLD.eur_per_usd IS NOT NULL AND
   (OLD.id,OLD.epoch,OLD.organization_id,OLD.installation,OLD.key_hash,OLD.price_version,
    OLD.agreement_id,OLD.agreement_until,OLD.account_hash,OLD.redeemed_at) IS DISTINCT FROM
   (NEW.id,NEW.epoch,NEW.organization_id,NEW.installation,NEW.key_hash,NEW.price_version,
    NEW.agreement_id,NEW.agreement_until,NEW.account_hash,NEW.redeemed_at))))
EXECUTE FUNCTION billing.immutable_posting();

-- The public connect_control checks the signing context via the relay's
-- fingerprint. Only the server adds tariff to the internal redemption call.
CREATE OR REPLACE FUNCTION billing.connect_grant_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; terms jsonb; at_ms bigint; t jsonb:=cmd->'tariff';
BEGIN
 IF cmd->>'action' IS DISTINCT FROM 'redeem' OR billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 g:=billing.connect_key(gid,installation_id,fingerprint);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 terms:=jsonb_build_object('id',g.id,'installation',g.installation,'keyHash',g.key_hash,
    'issuedAt',g.issued_at,'expiresAt',g.expires_at,'service','keyword-metrics',
    'priceVersion',g.price_version,'dailyLimit',g.daily_limit);
 IF cmd->'terms' IS DISTINCT FROM terms OR NOT billing.connect_valid(g) OR at_ms>=g.issued_at+300000 THEN
   RAISE insufficient_privilege;
 END IF;
 IF (lower(t->>'payer')=g.organization_id::text AND lower(t->>'reference')=g.agreement_id::text
     AND t->'validUntil'=to_jsonb(g.agreement_until) AND t->>'accountHash'=g.account_hash
     AND t->'priceVersion'=to_jsonb(g.price_version)
     AND jsonb_typeof(t->'eurPerUsd')='string' AND jsonb_typeof(t->'metricsBase')='string'
     AND jsonb_typeof(t->'metricsEach')='string') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF g.redeemed_at IS NULL THEN
   UPDATE billing.connect_grant SET redeemed_at=at_ms,eur_per_usd=t->>'eurPerUsd',
     metrics_base=t->>'metricsBase',metrics_each=t->>'metricsEach' WHERE id=gid;
 ELSIF g.eur_per_usd IS NOT NULL AND (g.eur_per_usd,g.metrics_base,g.metrics_each)
   IS DISTINCT FROM (t->>'eurPerUsd',t->>'metricsBase',t->>'metricsEach') THEN
   RAISE insufficient_privilege;
 END IF;
 RETURN jsonb_build_object('kind','approved','terms',terms);
END $$;

-- Select the original rate with the exact pending dispatch. The existing
-- authority checks also run immediately before the supplier read.
CREATE OR REPLACE FUNCTION billing.connect_review_next(team uuid,agreement uuid,account text,version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT app.ready() OR billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 SELECT x.id,x.supplier_tag,x.supplier_request,x.sent_at,g.eur_per_usd INTO s
 FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
 WHERE x.supplier_tag IS NOT NULL AND x.state IN ('sent','unresolved') AND x.next_review_at<=at_ms
   AND billing.connect_reviewable(g,team,agreement,account,version)
 ORDER BY x.next_review_at,x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE billing.connect_sale SET next_review_at=at_ms+300000 WHERE id=s.id;
 RETURN jsonb_build_object('sale',s.id,'tag',s.supplier_tag,'metadata',s.supplier_request,
   'sentAt',s.sent_at,'eurPerUsd',s.eur_per_usd);
END $$;

-- Include the frozen tariff with every new sale. Keep predecessor book hashes byte-for-byte.
CREATE OR REPLACE FUNCTION billing.connect_book_hash(team uuid) RETURNS text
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
      || CASE WHEN g.eur_per_usd IS NULL THEN '[]'::jsonb
              ELSE jsonb_build_array(g.eur_per_usd,g.metrics_base,g.metrics_each) END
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
