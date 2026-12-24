-- Crawl Foundry can refuse a request that was already recorded as sent. Once it has
-- closed the order without a purchase, the order here ends without a charge too.
CREATE FUNCTION jobs.close_unbought(oid uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE origin text; m jobs.market_order; k jobs.keyword_order; at_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT source INTO origin FROM billing.connect_order WHERE id=oid AND state='open';
 IF fence IS NULL OR origin IS NULL THEN RETURN false; END IF;
 -- A settled order is not found again, so the money returns only once.
 IF origin='market' THEN
   m:=jobs.lock_market_order(oid,fence);
   IF m.id IS NULL OR m.sent_at IS NULL OR m.receipt IS NOT NULL THEN RETURN false; END IF;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   UPDATE jobs.market_order SET sent_at=NULL WHERE id=oid;
   m.sent_at:=NULL;
   PERFORM jobs.close_market_order(m,'failed',at_ms);
   UPDATE jobs.market_order SET failure='declined' WHERE id=oid;
   RETURN true;
 END IF;
 IF origin='keyword' THEN
   SELECT * INTO k FROM jobs.keyword_order WHERE id=oid;
   k:=jobs.lock_keyword_order(oid,k.workspace_id,k.organization_id,fence);
   -- An earlier try without an answer left a receipt that names neither cost nor task.
   IF k.id IS NULL OR k.sent_at IS NULL OR k.receipt IS NOT NULL
      AND (k.receipt->>'costUsd' IS NOT NULL OR k.receipt->'tickets' IS DISTINCT FROM '[]') THEN RETURN false; END IF;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   k.sent_at:=NULL; k.tags:=NULL;
   PERFORM billing.settle_keyword(k,0,at_ms,false);
   UPDATE jobs.keyword_order SET state='blocked',failure='declined',charged=0,settled_at=at_ms,sent_at=NULL,tags=NULL,
     result=NULL,receipt=NULL,lease_until=NULL,next_check_at=NULL WHERE id=oid;
   UPDATE app.workspace SET revision=revision+1 WHERE id=k.workspace_id;
   PERFORM pg_notify('cf_changes','');
   RETURN true;
 END IF;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION jobs.close_unbought(uuid,integer) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.close_unbought(uuid,integer) TO cf_worker;
