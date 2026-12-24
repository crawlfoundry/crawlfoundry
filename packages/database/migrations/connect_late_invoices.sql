-- A verified supplier response can arrive on either side of the cleanup
-- transaction. Final payments stay final. A late response can resolve only
-- the supplier cost, never add a reading or debit a released reservation.
CREATE OR REPLACE FUNCTION billing.connect_finish(sale uuid,values_json jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant; at_ms bigint; outcome text:='failed'; invoiced boolean;
BEGIN
 SELECT * INTO STRICT g FROM billing.connect_grant WHERE id=(SELECT grant_id FROM billing.connect_sale WHERE id=sale) FOR SHARE;
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF s.state NOT IN ('sent','unresolved') THEN RETURN; END IF;
 IF g.price_version>1 AND
    (g.epoch IS DISTINCT FROM app.config('epoch')::uuid OR app.ready() IS NOT TRUE
      OR billing.connect_invoice_valid(s,values_json) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 invoiced:=g.price_version>1 AND s.supplier_tag IS NOT NULL AND values_json->>'supplierTask' IS NOT NULL;
 IF s.state='unresolved' THEN
   IF NOT invoiced THEN RETURN; END IF;
   -- A predecessor could already have retained evidence while timing out.
   IF (s.receipt->>'supplierTask' IS NOT NULL AND s.receipt->>'supplierTask'<>values_json->>'supplierTask')
      OR (s.receipt->>'costUsd' IS NOT NULL AND (s.receipt->>'costUsd')::numeric<>(values_json->>'costUsd')::numeric)
      OR s.charged IS DISTINCT FROM 0 OR s.result IS NOT NULL
   THEN RAISE check_violation; END IF;
   UPDATE billing.connect_sale SET state='failed',next_review_at=NULL,
     exposure=greatest(exposure,(values_json->>'actualCents')::integer),
     receipt=receipt||jsonb_build_object('state','failed','costUsd',values_json->>'costUsd',
       'supplierTask',values_json->>'supplierTask') WHERE id=sale;
   RETURN;
 END IF;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF at_ms>=s.sent_at+86400000 THEN
   IF NOT invoiced THEN outcome:='unresolved'; END IF;
 ELSIF g.price_version>1 THEN
   IF values_json->>'costUsd' IS NULL THEN outcome:='unresolved';
   ELSIF at_ms<least(g.expires_at,g.agreement_until) AND billing.connect_valid(g) AND billing.connect_licensed(g)
      AND jsonb_typeof(values_json->'values')='array'
      AND octet_length(values_json::text)<=524288 AND jsonb_array_length(values_json->'values') BETWEEN 1 AND 100
      AND (values_json->>'delivered')::int BETWEEN 1 AND jsonb_array_length(values_json->'values')
   THEN outcome:='completed'; END IF;
 ELSIF billing.connect_valid(g) AND jsonb_typeof(values_json)='array' AND octet_length(values_json::text)<=524288
    AND jsonb_array_length(values_json) BETWEEN 1 AND 100 AND EXISTS(
      SELECT FROM jsonb_array_elements(values_json) WHERE jsonb_typeof(value)='object')
 THEN outcome:='completed'; END IF;
 PERFORM billing.connect_close(s,outcome,at_ms,values_json);
END $$;

-- A review is an external invoice read. Recheck the original authority after
-- waiting for a transport slot. A new owner or contract cannot inherit it.
CREATE FUNCTION billing.connect_reviewable(g billing.connect_grant,team uuid,agreement uuid,account text,version integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.organization_id=team AND g.agreement_id=agreement AND g.account_hash=account AND g.price_version=version
   AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g) AND billing.connect_licensed(g)
$$;
REVOKE ALL ON FUNCTION billing.connect_reviewable(billing.connect_grant,uuid,uuid,text,integer)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.connect_review_allowed(sale uuid,team uuid,agreement uuid,account text,version integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT billing.test_profile() AND EXISTS(
   SELECT FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
   WHERE s.id=sale AND s.supplier_tag IS NOT NULL AND s.state IN ('sent','unresolved')
     AND billing.connect_reviewable(g,team,agreement,account,version))
$$;
REVOKE ALL ON FUNCTION billing.connect_review_allowed(uuid,uuid,uuid,text,integer) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_review_allowed(uuid,uuid,uuid,text,integer) TO cf_app;

CREATE OR REPLACE FUNCTION billing.connect_review_next(team uuid,agreement uuid,account text,version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT app.ready() OR billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO s FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
 WHERE x.supplier_tag IS NOT NULL AND x.state IN ('sent','unresolved') AND x.next_review_at<=at_ms
   AND billing.connect_reviewable(g,team,agreement,account,version)
 ORDER BY x.next_review_at,x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE billing.connect_sale SET next_review_at=at_ms+300000 WHERE id=s.id;
 RETURN jsonb_build_object('sale',s.id,'tag',s.supplier_tag,'metadata',s.supplier_request,'sentAt',s.sent_at);
END $$;
