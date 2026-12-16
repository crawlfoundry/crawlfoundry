-- One source id per sale and one irreversible dispatch decision. A retry
-- with the same body can only recover the state of the initial purchase.
CREATE FUNCTION billing.connect_close(s billing.connect_sale,final_state text,at_ms bigint,values_json jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE payer uuid; amount integer:=CASE WHEN final_state='completed' THEN s.maximum ELSE 0 END;
BEGIN
 SELECT organization_id INTO STRICT payer FROM billing.connect_grant WHERE id=s.grant_id;
 IF final_state<>'denied' THEN
   IF NOT billing.wallet_settle(payer,'connect',s.id,amount,at_ms) THEN RAISE serialization_failure; END IF;
   UPDATE billing.counter c SET reserved=c.reserved-s.maximum,consumed=c.consumed+amount
     FROM billing.budget b WHERE c.budget=b.id AND b.kind='organization' AND b.subject=payer::text
       AND b.unit='cents' AND b.period='daily' AND c."window"=(s.sent_at/86400000)::text;
 END IF;
 UPDATE billing.connect_sale SET state=final_state,charged=amount,settled_at=at_ms,
   result=CASE WHEN amount>0 THEN values_json END,
   receipt=jsonb_build_object('saleId',s.id,'grantId',s.grant_id,'operation',s.operation_id,'fingerprint',s.fingerprint,
    'settledAt',at_ms,'chargedCents',amount,'state',final_state,
    'costUsd',CASE WHEN final_state IN ('completed','failed') THEN '0.1' ELSE '0' END)
   WHERE id=s.id AND state='sent';
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

CREATE FUNCTION billing.connect_start(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,exposure_cents integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; at_ms bigint; bucket text; used bigint;
 cap billing.budget; allowed boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.connect.simulated'));
 g:=billing.connect_key(gid,installation_id,key_hash);
 IF g.redeemed_at IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op;
 IF FOUND THEN
   IF s.fingerprint<>body_hash THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF price IS DISTINCT FROM 14 OR exposure_cents IS DISTINCT FROM 10 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 bucket:=(at_ms/86400000)::text;
 SELECT coalesce(sum(coalesce(charged,maximum)),0) INTO used FROM billing.connect_sale
   WHERE grant_id=gid AND sent_at/86400000=at_ms/86400000;
 allowed:=billing.connect_valid(g) AND used+price<=g.daily_limit AND (SELECT coalesce(sum(exposure),0)
   FROM billing.connect_sale WHERE state<>'denied' AND (state IN ('sent','unresolved') OR sent_at>=at_ms-86400000))
   +exposure_cents<=500;
 SELECT * INTO cap FROM billing.budget WHERE kind='organization' AND subject=g.organization_id::text
   AND unit='cents' AND period='daily' FOR UPDATE;
 IF cap.id IS NOT NULL AND allowed THEN
   INSERT INTO billing.counter(budget,"window") VALUES(cap.id,bucket) ON CONFLICT DO NOTHING;
   PERFORM FROM billing.counter WHERE budget=cap.id AND "window"=bucket AND cap.maximum-reserved-consumed>=price FOR UPDATE;
   allowed:=FOUND;
 END IF;
 INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)
   VALUES(gen_random_uuid(),gid,op,body_hash,price,exposure_cents,at_ms,'sent') RETURNING * INTO s;
 IF allowed IS TRUE THEN
   allowed:=billing.wallet_reserve(g.organization_id,'connect',s.id,g.approver,price,price,g.price_version,at_ms);
 END IF;
 IF allowed IS NOT TRUE THEN
   PERFORM billing.connect_close(s,'denied',at_ms,NULL);
   RETURN NULL;
 END IF;
 UPDATE billing.counter SET reserved=reserved+price WHERE budget=cap.id AND "window"=bucket;
 RETURN s.id;
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_start(uuid,uuid,text,uuid,text,integer,integer) TO cf_app;

CREATE FUNCTION billing.connect_finish(sale uuid,values_json jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant; at_ms bigint; outcome text:='failed';
BEGIN
 SELECT * INTO STRICT g FROM billing.connect_grant WHERE id=(SELECT grant_id FROM billing.connect_sale WHERE id=sale) FOR SHARE;
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF s.state<>'sent' THEN RETURN; END IF;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF at_ms>=s.sent_at+86400000 THEN outcome:='unresolved';
 ELSIF billing.connect_valid(g) AND jsonb_typeof(values_json)='array' AND octet_length(values_json::text)<=524288
    AND jsonb_array_length(values_json) BETWEEN 1 AND 100 AND EXISTS(
      SELECT FROM jsonb_array_elements(values_json) WHERE jsonb_typeof(value)='object')
 THEN outcome:='completed'; END IF;
 PERFORM billing.connect_close(s,outcome,at_ms,values_json);
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_finish(uuid,jsonb) TO cf_app;

CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; op text:=cmd->>'action'; at_ms bigint;
BEGIN
 g:=billing.connect_key(gid,installation_id,fingerprint);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF op='revoke' THEN
   UPDATE billing.connect_grant SET revoked_at=coalesce(revoked_at,at_ms) WHERE id=gid;
   UPDATE billing.connect_sale SET result=NULL WHERE grant_id=gid AND result IS NOT NULL;
   RETURN jsonb_build_object('kind','revoked');
 END IF;
 IF op='status' AND g.redeemed_at IS NOT NULL THEN
   SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=(cmd->>'operation')::uuid FOR UPDATE;
   IF s.id IS NULL THEN RETURN jsonb_build_object('kind','pending'); END IF;
   IF s.state='sent' THEN
     IF at_ms<s.sent_at+86400000 THEN RETURN jsonb_build_object('kind','pending'); END IF;
     PERFORM billing.connect_close(s,'unresolved',at_ms,NULL);
     SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=s.id;
   END IF;
   -- Revocation can stop data delivery without hiding the financial receipt.
   RETURN jsonb_build_object('kind','settled','receipt',s.receipt,
     'values',CASE WHEN billing.connect_valid(g) AND at_ms<s.sent_at+86400000 THEN s.result END);
 END IF;
 IF NOT billing.connect_valid(g) THEN RAISE insufficient_privilege; END IF;
 IF op='redeem' AND g.redeemed_at IS NULL AND at_ms<g.issued_at+300000 AND g.daily_limit=(cmd->>'dailyLimit')::int THEN
   UPDATE billing.connect_grant SET redeemed_at=at_ms WHERE id=gid;
 ELSIF op='rotate' AND g.redeemed_at IS NOT NULL THEN
   UPDATE billing.connect_grant SET key_hash=cmd->>'next' WHERE id=gid RETURNING * INTO g;
 ELSIF op='balance' AND g.redeemed_at IS NOT NULL THEN
   RETURN jsonb_build_object('kind','balance','availableCents',billing.reconciliation(g.organization_id,at_ms)->'availableCents');
 ELSE RAISE insufficient_privilege;
 END IF;
 RETURN jsonb_build_object('kind','approved','terms',jsonb_build_object('id',g.id,'installation',g.installation,
   'keyHash',g.key_hash,'issuedAt',g.issued_at,'expiresAt',g.expires_at,'service','keyword-metrics-test',
   'priceVersion',g.price_version,'dailyLimit',g.daily_limit));
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;

-- A crashed sender must not pin customer funds indefinitely. There is no
-- retry of the original request, even if neither installation asks for status.
CREATE FUNCTION billing.connect_cleanup() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT billing.test_profile() OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR s IN SELECT x.* FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
     WHERE g.epoch=app.config('epoch')::uuid AND x.sent_at<=at_ms-86400000
       AND (x.state='sent' OR x.result IS NOT NULL)
     ORDER BY x.sent_at,x.id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP
   IF s.state='sent' THEN PERFORM billing.connect_close(s,'unresolved',at_ms,NULL);
   ELSE UPDATE billing.connect_sale SET result=NULL WHERE id=s.id; END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_cleanup() TO cf_app;

-- A payer may turn on the common daily budget after the first relay sale.
-- Include its open and completed amounts once, under the same wallet lock.
ALTER FUNCTION billing.daily_limit(uuid,text,integer,integer) RENAME TO daily_limit_direct;
REVOKE EXECUTE ON FUNCTION billing.daily_limit_direct(uuid,text,integer,integer) FROM cf_app;
CREATE FUNCTION billing.daily_limit(team uuid,expected text,version integer,ceiling_cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial boolean; result jsonb; bucket bigint; held bigint; spent bigint;
BEGIN
 IF NOT billing.test_profile() OR NOT EXISTS(SELECT FROM billing.connect_grant WHERE organization_id=team AND side='cloud')
   THEN RETURN billing.daily_limit_direct(team,expected,version,ceiling_cents); END IF;
 IF app.org_info(team)->>'role' IS DISTINCT FROM 'owner' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 initial:=NOT EXISTS(SELECT FROM billing.budget WHERE kind='organization' AND subject=team::text
   AND period='daily' AND unit='cents');
 result:=billing.daily_limit_direct(team,expected,version,ceiling_cents);
 IF initial AND NOT result?'error' THEN
   bucket:=floor(extract(epoch FROM clock_timestamp())/86400)::bigint;
   SELECT coalesce(sum(s.maximum) FILTER(WHERE s.settled_at IS NULL),0),coalesce(sum(s.charged),0)
    INTO held,spent FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
    WHERE g.organization_id=team AND s.sent_at/86400000=bucket;
   IF held+spent>0 THEN
     UPDATE billing.counter c SET reserved=c.reserved+held,consumed=c.consumed+spent
       FROM billing.budget b WHERE c.budget=b.id AND b.kind='organization' AND b.subject=team::text
        AND b.period='daily' AND b.unit='cents' AND c."window"=bucket::text
        AND c.reserved+c.consumed+held+spent<=ceiling_cents;
     IF NOT FOUND THEN RAISE EXCEPTION 'Connect usage exceeds limit' USING ERRCODE='CF001'; END IF;
   END IF;
 END IF;
 RETURN result;
EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN jsonb_build_object('error','limit_reached');
END $$;
GRANT EXECUTE ON FUNCTION billing.daily_limit(uuid,text,integer,integer) TO cf_app;
