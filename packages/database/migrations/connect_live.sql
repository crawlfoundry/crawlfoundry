-- Only the isolated database may use the version 1 simulator. A live
-- capability is bound to the approved account, price card and payer in the
-- installation's key fingerprint. Neither side accepts these from an order.

CREATE OR REPLACE FUNCTION billing.connect_valid(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile()=(g.price_version=1) AND g.id IS NOT NULL AND g.epoch=app.config('epoch')::uuid AND g.revoked_at IS NULL
   AND g.expires_at>floor(extract(epoch FROM statement_timestamp())*1000)
   AND app.ready() AND EXISTS(
     SELECT FROM app.membership m JOIN app.installation i ON i.epoch=g.epoch
     WHERE m.organization_id=g.organization_id AND m.user_id=g.approver AND m.incarnation=g.incarnation
       AND m.active AND m.role='owner' AND (g.side='cloud' OR i.operator_id=m.user_id))
$$;

CREATE OR REPLACE FUNCTION billing.connect_manage(team uuid,stamp text,revision integer,role_name text,action text,terms jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 gid uuid:=(terms->>'id')::uuid; local_side boolean:=role_name='local';
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF m.user_id IS NULL OR m.role<>'owner' OR role_name NOT IN ('local','cloud') OR gid IS NULL
   OR (local_side AND NOT EXISTS(SELECT FROM app.installation WHERE operator_id=m.user_id))
   THEN RAISE insufficient_privilege; END IF;
 IF action='begin' THEN RETURN local_side; END IF;
 IF action IN ('approve','activate') THEN
   IF (action='activate')<>local_side OR (CASE WHEN billing.test_profile() THEN
       terms->>'service'='keyword-metrics-test' AND (terms->>'priceVersion')::int=1
     ELSE terms->>'service'='keyword-metrics' AND (terms->>'priceVersion')::int>=2 END) IS NOT TRUE
     OR (terms->>'dailyLimit')::int NOT BETWEEN 1 AND 500
     OR (terms->>'issuedAt')::bigint NOT BETWEEN now_ms-300000 AND now_ms+5000
     OR (terms->>'expiresAt')::bigint<>(terms->>'issuedAt')::bigint+86400000
     THEN RETURN false; END IF;
   INSERT INTO billing.connect_grant AS prior(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
     price_version,daily_limit,issued_at,expires_at,redeemed_at)
   VALUES(gid,role_name,team,m.user_id,m.incarnation,app.config('epoch')::uuid,(terms->>'installation')::uuid,
     terms->>'keyHash',(terms->>'priceVersion')::int,(terms->>'dailyLimit')::int,(terms->>'issuedAt')::bigint,(terms->>'expiresAt')::bigint,
     CASE WHEN local_side THEN now_ms END)
   ON CONFLICT(id) DO UPDATE SET issued_at=excluded.issued_at,expires_at=excluded.expires_at,daily_limit=excluded.daily_limit
   WHERE NOT local_side AND excluded.price_version>1 AND prior.side='cloud' AND prior.revoked_at IS NULL
     AND (prior.organization_id,prior.approver,prior.incarnation,prior.epoch,prior.installation,prior.key_hash,prior.price_version)
       =(excluded.organization_id,excluded.approver,excluded.incarnation,excluded.epoch,excluded.installation,excluded.key_hash,excluded.price_version)
     AND ((prior.issued_at=excluded.issued_at AND prior.daily_limit=excluded.daily_limit AND now_ms<prior.issued_at+300000)
       OR (prior.redeemed_at IS NULL AND now_ms>=prior.issued_at+300000 AND excluded.issued_at>prior.issued_at));
   RETURN FOUND;
 END IF;
 IF action='revoke' THEN
   UPDATE billing.connect_grant SET revoked_at=coalesce(revoked_at,now_ms)
     WHERE id=gid AND organization_id=team AND side=role_name;
   IF NOT FOUND THEN RETURN false; END IF;
   UPDATE billing.connect_sale SET result=NULL WHERE grant_id=gid AND result IS NOT NULL;
   RETURN true;
 END IF;
 IF local_side AND action IN ('rotate','balance','check') THEN
   UPDATE billing.connect_grant g SET key_hash=CASE WHEN action='rotate' THEN terms->>'keyHash' ELSE key_hash END
    WHERE g.id=gid AND g.organization_id=team AND g.side='local' AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g);
   RETURN FOUND;
 END IF;
 RETURN false;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_key(gid uuid,installation_id uuid,fingerprint text) RETURNS billing.connect_grant
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND installation=installation_id AND side='cloud'
   AND key_hash=fingerprint AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND OR billing.test_profile()<>(g.price_version=1) THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_local(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=(j.plan#>>'{rates,accountId}')::uuid AND side='local'
  AND organization_id=j.organization_id AND epoch=j.epoch AND price_version=j.price_version
  AND redeemed_at IS NOT NULL FOR SHARE;
 RETURN FOUND AND billing.connect_valid(g) AND j.plan#>>'{quote,channel}'='connect'
   AND j.plan#>>'{rates,channel}'='connect' AND j.plan#>>'{quote,kind}'='metrics'
   AND j.campaign_id IS NULL AND (CASE WHEN g.price_version=1 THEN
     j.plan#>>'{rates,simulated}'='true' AND j.price=14 AND j.exposure=10
   ELSE j.plan#>>'{rates,simulated}'='false' AND j.plan#>>'{quote,simulated}'='false'
     AND j.plan#>'{rates,direct}' IS NULL AND j.price BETWEEN 1 AND g.daily_limit
     AND j.exposure BETWEEN 1 AND j.price END);
END $$;

ALTER FUNCTION jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb) RENAME TO keyword_direct_only;
CREATE FUNCTION jobs.keyword_direct_allowed(w uuid,team uuid,customer uuid,terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN terms#>>'{rates,connectTest}'='true' AND terms#>>'{rates,simulated}'='false' THEN
  NOT billing.test_profile() AND terms#>>'{quote,simulated}'='false'
    AND terms#>>'{rates,channel}'='connect' AND terms#>>'{quote,channel}'='connect'
    AND terms#>>'{quote,kind}'='metrics' AND terms#>'{rates,direct}' IS NULL
    AND EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.organization_id=team AND a.customer_id=customer)
    AND billing.connect_enabled(team,(terms#>>'{rates,accountId}')::uuid)
 ELSE jobs.keyword_direct_only(w,team,customer,terms) END
$$;
REVOKE ALL ON FUNCTION jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;

ALTER FUNCTION billing.connect_control(uuid,uuid,text,jsonb) RENAME TO connect_control_test;
REVOKE ALL ON FUNCTION billing.connect_control_test(uuid,uuid,text,jsonb) FROM PUBLIC,cf_app,cf_worker;

-- The existing status path remains available after revocation, with values redacted.
CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; terms jsonb; at_ms bigint;
BEGIN
 IF billing.test_profile() THEN RETURN billing.connect_control_test(gid,installation_id,fingerprint,cmd); END IF;
 IF cmd->>'action' IN ('balance','status','revoke') THEN
   RETURN billing.connect_control_once(gid,installation_id,fingerprint,cmd);
 END IF;
 IF cmd->>'action' IS DISTINCT FROM 'redeem' THEN RAISE insufficient_privilege; END IF;
 g:=billing.connect_key(gid,installation_id,fingerprint);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 terms:=jsonb_build_object('id',g.id,'installation',g.installation,'keyHash',g.key_hash,
    'issuedAt',g.issued_at,'expiresAt',g.expires_at,'service','keyword-metrics',
    'priceVersion',g.price_version,'dailyLimit',g.daily_limit);
 IF cmd->'terms' IS DISTINCT FROM terms OR NOT billing.connect_valid(g) OR at_ms>=g.issued_at+300000 THEN
   RAISE insufficient_privilege;
 END IF;
 IF g.redeemed_at IS NULL THEN UPDATE billing.connect_grant SET redeemed_at=at_ms WHERE id=gid; END IF;
 RETURN jsonb_build_object('kind','approved','terms',terms);
END $$;
REVOKE ALL ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;

CREATE OR REPLACE FUNCTION billing.connect_purchase(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,exposure_cents integer,version integer,payer uuid,risk_limit integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; at_ms bigint; bucket text; used bigint;
 cap billing.budget; allowed boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.connect.supplier'));
 g:=billing.connect_key(gid,installation_id,key_hash);
 IF g.redeemed_at IS NULL OR version IS DISTINCT FROM g.price_version OR
    (version>1 AND payer IS DISTINCT FROM g.organization_id) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op;
 IF FOUND THEN
   IF s.fingerprint<>body_hash THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF (version=1 AND (price IS DISTINCT FROM 14 OR exposure_cents IS DISTINCT FROM 10)) OR
    (price BETWEEN 1 AND 500 AND exposure_cents BETWEEN 1 AND price AND risk_limit BETWEEN 1 AND 500) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 bucket:=(at_ms/86400000)::text;
 SELECT coalesce(sum(coalesce(charged,maximum)),0) INTO used FROM billing.connect_sale
   WHERE grant_id=gid AND sent_at/86400000=at_ms/86400000;
 allowed:=billing.connect_valid(g) AND used+price<=g.daily_limit AND (SELECT coalesce(sum(previous.exposure),0)
   FROM billing.connect_sale previous JOIN billing.connect_grant account ON account.id=previous.grant_id
   WHERE account.account_hash IS NOT DISTINCT FROM g.account_hash AND previous.state<>'denied'
     AND (previous.state IN ('sent','unresolved') OR previous.sent_at>=at_ms-86400000))
   +exposure_cents<=risk_limit;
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

REVOKE ALL ON FUNCTION billing.connect_purchase(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_purchase(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer) TO cf_app;
CREATE OR REPLACE FUNCTION billing.connect_start(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,exposure_cents integer) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_purchase(gid,installation_id,key_hash,op,body_hash,price,exposure_cents,1,NULL,500)
$$;

-- Check the grant once before reading the tariff and again just before POST,
-- after any wait for the supplier's account rate limit.
CREATE FUNCTION billing.connect_dispatch(sale uuid,gid uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
   WHERE s.id=sale AND s.grant_id=gid AND s.state='sent' AND g.price_version>1 AND billing.connect_valid(g)
     AND g.redeemed_at IS NOT NULL AND floor(extract(epoch FROM clock_timestamp())*1000)<s.sent_at+300000
     AND s.sent_at/86400000=floor(extract(epoch FROM clock_timestamp())/86400))
$$;
REVOKE ALL ON FUNCTION billing.connect_dispatch(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_dispatch(uuid,uuid) TO cf_app;

CREATE OR REPLACE FUNCTION billing.connect_close(s billing.connect_sale,final_state text,at_ms bigint,values_json jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE payer uuid; simulated boolean; amount integer:=0; invoice text; delivered integer:=0;
BEGIN
 SELECT organization_id,price_version=1 INTO STRICT payer,simulated FROM billing.connect_grant WHERE id=s.grant_id;
 IF simulated THEN
   IF final_state='completed' THEN amount:=s.maximum; END IF;
   invoice:=CASE WHEN final_state IN ('completed','failed') THEN '0.1' ELSE '0' END;
 ELSE
   invoice:=CASE WHEN final_state='denied' THEN '0' ELSE values_json->>'costUsd' END;
   IF final_state='completed' THEN
     amount:=(values_json->>'chargedCents')::integer;
     delivered:=(values_json->>'delivered')::integer;
     IF (amount BETWEEN 1 AND s.maximum AND delivered BETWEEN 1 AND 100 AND invoice IS NOT NULL) IS NOT TRUE
        THEN RAISE check_violation; END IF;
   END IF;
 END IF;
 IF final_state<>'denied' THEN
   IF NOT billing.wallet_settle(payer,'connect',s.id,amount,at_ms) THEN RAISE serialization_failure; END IF;
   UPDATE billing.counter c SET reserved=c.reserved-s.maximum,consumed=c.consumed+amount
     FROM billing.budget b WHERE c.budget=b.id AND b.kind='organization' AND b.subject=payer::text
       AND b.unit='cents' AND b.period='daily' AND c."window"=(s.sent_at/86400000)::text;
 END IF;
 UPDATE billing.connect_sale SET state=final_state,charged=amount,settled_at=at_ms,
   exposure=greatest(exposure,(values_json->>'actualCents')::integer),
   result=CASE WHEN amount>0 THEN CASE WHEN simulated THEN values_json ELSE values_json->'values' END END,
   receipt=jsonb_build_object('saleId',s.id,'grantId',s.grant_id,'operation',s.operation_id,'fingerprint',s.fingerprint,
    'settledAt',at_ms,'chargedCents',amount,'state',final_state,
    'costUsd',invoice) || CASE WHEN simulated THEN '{}'::jsonb ELSE
      jsonb_strip_nulls(jsonb_build_object('delivered',delivered,'supplierTask',values_json->>'supplierTask')) END
   WHERE id=s.id AND state='sent';
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_finish(sale uuid,values_json jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant; at_ms bigint; outcome text:='failed';
BEGIN
 SELECT * INTO STRICT g FROM billing.connect_grant WHERE id=(SELECT grant_id FROM billing.connect_sale WHERE id=sale) FOR SHARE;
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF g.price_version>1 AND s.state IN ('sent','unresolved') AND
    (g.epoch IS DISTINCT FROM app.config('epoch')::uuid OR NOT app.ready()
      OR billing.connect_invoice_valid(s,values_json) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 -- A late invoice resolves only the supplier exposure. The original
 -- zero-cent financial settlement and its timestamp remain unchanged.
 IF s.state='unresolved' AND g.price_version>1 AND s.supplier_tag IS NOT NULL
    AND values_json->>'supplierTask' IS NOT NULL AND values_json->>'delivered'='0' THEN
   UPDATE billing.connect_sale SET state='failed',next_review_at=NULL,
     exposure=greatest(exposure,(values_json->>'actualCents')::integer),
     receipt=receipt||jsonb_build_object('state','failed','costUsd',values_json->>'costUsd',
       'supplierTask',values_json->>'supplierTask') WHERE id=sale;
   RETURN;
 END IF;
 IF s.state<>'sent' THEN RETURN; END IF;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF at_ms>=s.sent_at+86400000 THEN outcome:='unresolved';
 ELSIF g.price_version>1 THEN
   IF values_json->>'costUsd' IS NULL THEN outcome:='unresolved';
   ELSIF billing.connect_valid(g) AND jsonb_typeof(values_json->'values')='array'
      AND octet_length(values_json::text)<=524288 AND jsonb_array_length(values_json->'values') BETWEEN 1 AND 100
      AND (values_json->>'delivered')::int BETWEEN 1 AND jsonb_array_length(values_json->'values')
   THEN outcome:='completed'; END IF;
 ELSIF billing.connect_valid(g) AND jsonb_typeof(values_json)='array' AND octet_length(values_json::text)<=524288
    AND jsonb_array_length(values_json) BETWEEN 1 AND 100 AND EXISTS(
      SELECT FROM jsonb_array_elements(values_json) WHERE jsonb_typeof(value)='object')
 THEN outcome:='completed'; END IF;
 PERFORM billing.connect_close(s,outcome,at_ms,values_json);
END $$;

CREATE OR REPLACE FUNCTION billing.connect_record(oid uuid,w uuid,team uuid,fence integer,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF fence IS NULL THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 IF j.sent_at IS NULL OR j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
    OR j.plan#>>'{rates,accountId}' IS DISTINCT FROM proof->>'grantId'
    OR EXISTS(SELECT FROM jsonb_array_elements(j.tags) WHERE value->>'tag' IS DISTINCT FROM proof->>'fingerprint')
    OR (proof->>'operation')::uuid IS DISTINCT FROM oid OR
      (CASE WHEN j.price_version=1 THEN (proof->>'chargedCents')::integer IN (0,j.price)
       ELSE (proof->>'delivered')::integer BETWEEN 0 AND jsonb_array_length(j.plan->'charges')-1
        AND (proof->>'chargedCents')::integer=(j.plan->'charges'->>((proof->>'delivered')::integer))::integer
        AND proof->>'costUsd'~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
        AND CASE WHEN proof->>'state'='completed' THEN (proof->>'delivered')::integer>0
          AND pg_input_is_valid(proof->>'supplierTask','uuid')
        ELSE proof->>'state' IN ('denied','failed') AND proof->>'delivered'='0' END END) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM billing.connect_grant WHERE id=(proof->>'grantId')::uuid
      AND side='local' AND organization_id=team AND epoch=j.epoch)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_receipt(order_id,grant_id,sale_id,fingerprint,charged,settled_at,supplier_task,cost_usd,delivered)
 VALUES(oid,(proof->>'grantId')::uuid,(proof->>'saleId')::uuid,proof->>'fingerprint',
   (proof->>'chargedCents')::integer,(proof->>'settledAt')::bigint,(proof->>'supplierTask')::uuid,
   proof->>'costUsd',(proof->>'delivered')::int)
 ON CONFLICT(order_id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM billing.connect_receipt r WHERE r.order_id=oid
    AND r.grant_id=(proof->>'grantId')::uuid AND r.sale_id=(proof->>'saleId')::uuid
    AND r.fingerprint=proof->>'fingerprint' AND r.charged=(proof->>'chargedCents')::integer
    AND r.supplier_task IS NOT DISTINCT FROM (proof->>'supplierTask')::uuid
    AND r.cost_usd IS NOT DISTINCT FROM proof->>'costUsd' AND r.delivered IS NOT DISTINCT FROM (proof->>'delivered')::int
    AND r.settled_at=(proof->>'settledAt')::bigint) THEN RAISE insufficient_privilege; END IF;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_cleanup() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR s IN SELECT x.* FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
     WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.sent_at<=at_ms-86400000
       AND (x.state='sent' OR x.result IS NOT NULL)
     ORDER BY x.sent_at,x.id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP
   IF s.state='sent' THEN PERFORM billing.connect_close(s,'unresolved',at_ms,NULL);
   ELSE UPDATE billing.connect_sale SET result=NULL WHERE id=s.id; END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION billing.daily_limit(team uuid,expected text,version integer,ceiling_cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial boolean; result jsonb; bucket bigint; held bigint; spent bigint;
BEGIN
 IF NOT EXISTS(SELECT FROM billing.connect_grant WHERE organization_id=team AND side='cloud')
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
