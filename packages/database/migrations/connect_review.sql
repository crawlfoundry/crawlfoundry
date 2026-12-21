-- The single-use supplier transport may send only after this decision
-- commits. Keep its exact tag and a digest of the submitted metadata, never
-- the raw terms. No subsequent call, including after a crash, can mark twice.
CREATE FUNCTION billing.connect_mark(sale uuid,gid uuid,tag text,request_hash text,prices jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT billing.connect_dispatch(sale,gid) OR tag IS NULL OR request_hash IS NULL OR
   (jsonb_typeof(prices)='array' AND jsonb_array_length(prices) BETWEEN 2 AND 101 AND prices->>0='0') IS NOT TRUE
 THEN RETURN false; END IF;
 UPDATE billing.connect_sale s SET supplier_tag=tag,supplier_request=request_hash,charges=prices,
   next_review_at=floor(extract(epoch FROM clock_timestamp())*1000)+90000
 WHERE s.id=sale AND s.grant_id=gid AND s.state='sent' AND s.supplier_tag IS NULL
   AND (prices->>-1)::integer=s.maximum
   AND NOT EXISTS(SELECT FROM generate_series(1,jsonb_array_length(prices)-1) i WHERE
     ((prices->>i)::integer BETWEEN greatest(1,(prices->>(i-1))::integer) AND s.maximum) IS NOT TRUE);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.connect_mark(uuid,uuid,text,text,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_mark(uuid,uuid,text,text,jsonb) TO cf_app;

-- One free invoice lookup per cleanup tick. Unknown work stays fenced when
-- the supplier cannot provide an unambiguous receipt. A new account cannot
-- inspect the old one's tasks, including across restores or a change of payer.
CREATE FUNCTION billing.connect_review_next(team uuid,agreement uuid,account text,version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT app.ready() OR billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO s FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
 WHERE g.epoch=app.config('epoch')::uuid AND g.organization_id=team AND g.side='cloud'
   AND g.agreement_id=agreement AND g.account_hash=account AND g.price_version=version AND g.agreement_until>at_ms
   AND x.supplier_tag IS NOT NULL AND x.state IN ('sent','unresolved') AND x.next_review_at<=at_ms
 ORDER BY x.next_review_at,x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE billing.connect_sale SET next_review_at=at_ms+300000 WHERE id=s.id;
 RETURN jsonb_build_object('sale',s.id,'tag',s.supplier_tag,'metadata',s.supplier_request,'sentAt',s.sent_at);
END $$;
REVOKE ALL ON FUNCTION billing.connect_review_next(uuid,uuid,text,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_review_next(uuid,uuid,text,integer) TO cf_app;

-- Verify the same definition of a complete observation as completeStatistics.
-- Only a full supplier response can charge the payer. A late invoice carries
-- the operator's cost but no observations or new wallet charge.
CREATE FUNCTION billing.connect_invoice_valid(s billing.connect_sale,invoice jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE entries jsonb:=invoice->'values'; n integer;
BEGIN
 IF invoice IS NULL OR invoice='null'::jsonb THEN RETURN true; END IF;
 IF s.supplier_tag IS NULL THEN RETURN invoice='{"costUsd":"0","delivered":0}'::jsonb; END IF;
 IF (invoice->>'supplierTag'=s.supplier_tag AND invoice->>'costUsd'~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
     AND pg_input_is_valid(invoice->>'supplierTask','uuid') AND (invoice->>'supplierTask')::uuid<>'00000000-0000-0000-0000-000000000000'::uuid
     AND (invoice->>'actualCents')::integer>=0) IS NOT TRUE THEN RETURN false; END IF;
 IF entries IS NULL THEN RETURN (invoice->>'delivered')::integer=0 AND (invoice->>'chargedCents')::integer=0; END IF;
 IF (jsonb_typeof(entries)='array' AND jsonb_array_length(entries)+1=jsonb_array_length(s.charges)) IS NOT TRUE
   THEN RETURN false; END IF;
 SELECT count(*) INTO n FROM jsonb_array_elements(entries) e(item)
   WHERE jsonb_typeof(item->'observedAt')='number' AND jsonb_typeof(item->'volume')='number'
    AND jsonb_typeof(item->'difficulty')='number' AND jsonb_typeof(item->'competition')='number'
    AND jsonb_typeof(item->'cpc')='object' AND jsonb_typeof(item->'intent')='string'
    AND jsonb_typeof(item->'trend')='array' AND jsonb_array_length(item->'trend')>0;
 RETURN n=(invoice->>'delivered')::int AND (invoice->>'chargedCents')::int=(s.charges->>n)::int;
END $$;
REVOKE ALL ON FUNCTION billing.connect_invoice_valid(billing.connect_sale,jsonb) FROM PUBLIC,cf_app,cf_worker;
