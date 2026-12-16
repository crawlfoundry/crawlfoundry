-- Historical single-process test cards also use the channel name "connect".
-- Only this specific, paired test profile can substitute a remote payer.
CREATE FUNCTION billing.connect_local(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=(j.plan#>>'{rates,accountId}')::uuid AND side='local'
  AND organization_id=j.organization_id AND epoch=j.epoch AND price_version=j.price_version
  AND redeemed_at IS NOT NULL FOR SHARE;
 RETURN FOUND AND billing.connect_valid(g) AND j.plan#>>'{quote,channel}'='connect'
   AND j.plan#>>'{rates,channel}'='connect' AND j.plan#>>'{quote,kind}'='metrics'
   AND j.plan#>>'{rates,simulated}'='true' AND j.campaign_id IS NULL AND j.price=14 AND j.exposure=10;
END $$;

ALTER FUNCTION billing.keyword_reserve(jobs.keyword_order,bigint) RENAME TO keyword_reserve_direct;
CREATE FUNCTION billing.keyword_reserve(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.plan#>>'{rates,connectTest}'='true' THEN billing.connect_local(j)
   ELSE billing.keyword_reserve_direct(j,at_ms) END
$$;

ALTER FUNCTION jobs.keyword_allowed(jobs.keyword_order) RENAME TO keyword_access_valid;
CREATE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.keyword_access_valid(j) AND (j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
   OR billing.connect_local(j))
$$;

-- Record the verified cloud proof in the same transaction as the local
-- publication, using the original lease fence, including a zero-cost denial.
CREATE FUNCTION billing.connect_record(oid uuid,w uuid,team uuid,fence integer,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF fence IS NULL THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 IF j.sent_at IS NULL OR j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
    OR j.plan#>>'{rates,accountId}' IS DISTINCT FROM proof->>'grantId'
    OR EXISTS(SELECT FROM jsonb_array_elements(j.tags) WHERE value->>'tag' IS DISTINCT FROM proof->>'fingerprint')
    OR (proof->>'operation')::uuid IS DISTINCT FROM oid OR (proof->>'chargedCents')::integer NOT IN (0,j.price)
    OR NOT EXISTS(SELECT FROM billing.connect_grant WHERE id=(proof->>'grantId')::uuid
      AND side='local' AND organization_id=team AND epoch=j.epoch)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_receipt(order_id,grant_id,sale_id,fingerprint,charged,settled_at)
 VALUES(oid,(proof->>'grantId')::uuid,(proof->>'saleId')::uuid,proof->>'fingerprint',
   (proof->>'chargedCents')::integer,(proof->>'settledAt')::bigint);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_record(uuid,uuid,uuid,integer,jsonb) TO cf_worker;

ALTER FUNCTION billing.keyword_settle(jobs.keyword_order,integer,bigint) RENAME TO keyword_settle_direct;
CREATE FUNCTION billing.keyword_settle(j jobs.keyword_order,capture integer,at_ms bigint) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.plan#>>'{rates,connectTest}'='true' THEN
  capture=coalesce((SELECT charged FROM billing.connect_receipt WHERE order_id=j.id),0)
  ELSE billing.keyword_settle_direct(j,capture,at_ms) END
$$;

-- A late access change can stop publication after a confirmed purchase.
-- Use the remote amount for local budget counters and usage history too.
ALTER FUNCTION billing.settle_keyword(jobs.keyword_order,integer,bigint,boolean) RENAME TO settle_keyword_usage;
CREATE FUNCTION billing.settle_keyword(j jobs.keyword_order,capture integer,at_ms bigint,received boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE remote integer;
BEGIN
 IF j.plan#>>'{rates,connectTest}'='true' THEN
   SELECT charged INTO remote FROM billing.connect_receipt WHERE order_id=j.id;
   IF capture>coalesce(remote,0) THEN RAISE check_violation; END IF;
   IF remote>0 THEN capture:=remote; received:=true; END IF;
 END IF;
 PERFORM billing.settle_keyword_usage(j,capture,at_ms,received);
END $$;

-- Existing order history reports the confirmed charge separately from the
-- number of readings which could still be delivered to this user.
CREATE FUNCTION billing.connect_history() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.charged:=coalesce((SELECT charged FROM billing.connect_receipt WHERE order_id=NEW.id),NEW.charged);
 RETURN NEW;
END $$;
CREATE TRIGGER connect_history BEFORE UPDATE OF settled_at ON jobs.keyword_order FOR EACH ROW
 WHEN (OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL AND NEW.plan#>>'{rates,connectTest}'='true')
 EXECUTE FUNCTION billing.connect_history();
