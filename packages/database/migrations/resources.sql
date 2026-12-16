-- Locks shared by admission and completion. No global lock without a shared limit.
CREATE FUNCTION billing.lock_parents(w uuid, payer uuid, client uuid, subject text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.budget WHERE kind='installation' AND billing.budget.subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM auth."user" WHERE id=subject FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=payer FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing account'; END IF;
 PERFORM FROM app.membership WHERE organization_id=payer AND user_id=subject FOR UPDATE;
 PERFORM FROM app.customer WHERE id=client AND organization_id=payer FOR UPDATE;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=payer
   AND (session_user='cf_worker' OR customer_id=client) FOR UPDATE;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

CREATE FUNCTION billing.applies(w uuid, payer uuid, client uuid, subject_id text)
RETURNS SETOF billing.budget LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.* FROM billing.budget b WHERE b.subject=CASE b.kind
   WHEN 'installation' THEN 'local'
   WHEN 'person' THEN subject_id
   WHEN 'organization' THEN payer::text
   WHEN 'customer' THEN client::text
   WHEN 'workspace' THEN w::text
   WHEN 'host' THEN (SELECT domain FROM app.workspace WHERE id=w) END
 ORDER BY b.id
$$;

CREATE FUNCTION billing.admission_state(w uuid,payer uuid,client uuid,at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 subject_id text:=app.config('actor');
 b billing.budget;
 c billing.counter;
 a billing.wallet;
 time_key text;
 budgets jsonb:='[]';
BEGIN
 IF app.permits(w,true) IS NOT TRUE OR payer::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_parents(w,payer,client,subject_id);
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT a FROM billing.wallet WHERE organization_id=payer;
 FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,payer,client,subject_id) k ON k.id=x.id
     ORDER BY x.id FOR UPDATE OF x LOOP
   time_key:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   INSERT INTO billing.counter(budget,"window") VALUES(b.id,time_key) ON CONFLICT DO NOTHING;
   SELECT * INTO STRICT c FROM billing.counter WHERE budget=b.id AND "window"=time_key FOR UPDATE;
   budgets:=budgets||jsonb_build_object('id',b.id,'window',time_key,'unit',b.unit,
       'remaining',b.maximum-c.reserved-c.consumed);
 END LOOP;
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('price',a.price,'priceVersion',a.price_version,
   'available',a.balance-a.reserved,'limits',budgets);
END $$;

CREATE FUNCTION billing.reserve(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 j jobs.operation;
 b billing.budget;
 time_key text;
 amount integer;
BEGIN
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF app.permits(j.workspace_id,true) IS NOT TRUE OR j.actor IS DISTINCT FROM app.config('actor') OR j.status<>'queued'
   OR j.organization_id::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.wallet SET reserved=reserved+j.price
   WHERE organization_id=j.organization_id AND price=j.price AND price_version=j.price_version
     AND balance-reserved>=j.price;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) LOOP
   time_key:=CASE b.period WHEN 'daily' THEN (j.created_at/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price WHEN 'pages' THEN (j.input->>'pageLimit')::integer ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=time_key
     AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     VALUES(j.workspace_id,j.id,b.id,time_key,amount);
 END LOOP;
 INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
   VALUES(j.workspace_id,j.id,'reserve',j.price,j.created_at);
END $$;

CREATE FUNCTION billing.settle(j jobs.operation,capture integer,pages integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF capture<0 OR capture>j.price THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.operation_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' OR pages IS NULL THEN 0
      WHEN h.unit='cents' THEN capture WHEN h.unit='pages' THEN pages ELSE 1 END
    WHERE budget=h.budget AND "window"=h."window";
 END LOOP;
 UPDATE billing.hold SET settled=true WHERE operation_id=j.id;
 UPDATE billing.wallet SET balance=balance-capture,reserved=reserved-j.price WHERE organization_id=j.organization_id;
 IF pages IS NOT NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'capture',capture,at_ms);
 END IF;
 IF capture<j.price OR pages IS NULL THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'release',j.price-capture,at_ms);
 END IF;
END $$;
GRANT EXECUTE ON FUNCTION billing.admission_state(uuid,uuid,uuid,bigint),billing.reserve(uuid) TO cf_app;
