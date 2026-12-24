-- What a call for the text about a company costs and who pays it. It counts
-- against every limit that applies, like any other purchase, so it is part of
-- the spending of a person and of the report. In the Cloud the balance of the
-- organization pays, and only for a usable text. app.provider_usage stays the
-- book of the operator's own account.
ALTER TABLE jobs.company_brief ADD customer_id uuid,ADD maximum_cents integer,ADD charged_cents integer,
 ADD settled_at bigint,ADD usd numeric,ADD price_version integer,ADD holds jsonb NOT NULL DEFAULT '[]';
-- The exact dollars of earlier calls were not kept.
UPDATE jobs.company_brief b SET customer_id=w.customer_id,maximum_cents=u.maximum_cents,charged_cents=u.cost_cents,
 settled_at=u.settled_at,usd=CASE WHEN u.cost_cents=0 THEN 0 END
FROM app.provider_usage u,app.workspace w WHERE u.id=b.id AND w.id=b.workspace_id;
-- holds: the limits it counts against, each as budget and window. price_version
-- is set when the balance pays. charged_cents stays NULL when nobody knows.
ALTER TABLE jobs.company_brief ALTER customer_id SET NOT NULL,ALTER maximum_cents SET NOT NULL,
 ADD CONSTRAINT company_brief_money CHECK (maximum_cents>0 AND usd>=0 AND jsonb_typeof(holds)='array'
   AND (charged_cents IS NULL OR (settled_at IS NOT NULL AND charged_cents BETWEEN 0 AND maximum_cents)));
CREATE INDEX company_brief_open ON jobs.company_brief(created_at) WHERE settled_at IS NULL;
DROP FUNCTION jobs.begin_company_brief(uuid,uuid,boolean,text),jobs.finish_company_brief(uuid,uuid,text);

-- One more thing the balance can pay. Added to the current lists.
DO $$
DECLARE
 step jsonb; source text; steps jsonb:=jsonb_build_array(
  jsonb_build_array('billing.wallet_reserve(uuid,text,uuid,text,integer,integer,integer,bigint)',
   $a$origin NOT IN ('audit',$a$,$b$origin NOT IN ('brief','audit',$b$),
  jsonb_build_array('billing.order_needs(text,uuid,uuid)',$a$-- next source$a$,
   $b$WHEN 'brief' THEN RETURN QUERY SELECT * FROM billing.brief_needs(p_team,p_order);
  -- next source$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
   EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
 SELECT pg_get_constraintdef(oid) INTO STRICT source FROM pg_constraint
  WHERE conrelid='billing.ledger_event'::regclass AND conname='ledger_event_source';
 IF cardinality(string_to_array(source,$a$ARRAY['audit'::text,$a$))<>2 THEN
   RAISE EXCEPTION 'Unexpected sources of billing.ledger_event'; END IF;
 ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
 EXECUTE 'ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source '
   ||replace(source,$a$ARRAY['audit'::text,$a$,$b$ARRAY['brief'::text, 'audit'::text,$b$);
END $$;

-- The operator's model account, as a written agreement names it. A new key can
-- belong to another account, so it needs an agreement of its own.
CREATE FUNCTION billing.model_account() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to('["openrouter/v1","'||grant_id||'"]','UTF8')),'hex')
 FROM app.provider_setting WHERE kind='openrouter'
$$;
-- What a call buys, for billing.guard_purchase_reservation.
CREATE FUNCTION billing.brief_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'openrouter'::text,'agent'::text,coalesce(billing.model_account(),''),false
 FROM jobs.company_brief b WHERE b.id=p_order AND b.organization_id=p_team
 -- next order of this source
$$;

-- Whether the current person could order now. 'balance': only the money is
-- missing, so the price stays visible.
CREATE FUNCTION jobs.company_brief_room(w uuid,cents integer) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; cloud boolean:=app.service_mode()='cloud';
 now_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR w IS NULL OR app.module_site('knowledge',false) IS DISTINCT FROM w
   THEN RAISE insufficient_privilege; END IF;
 IF app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true' OR (NOT cloud AND app.service_mode()<>'selfhost')
   THEN RETURN 'channel'; END IF;
 IF cloud AND (billing.purchase_block('cloud','openrouter','agent',billing.model_account()) IS NOT NULL
   OR billing.book_open(team) IS NOT TRUE) THEN RETURN 'channel'; END IF;
 IF EXISTS(SELECT FROM app.workspace s CROSS JOIN LATERAL billing.applies(w,team,s.customer_id,app.config('actor')) b
   WHERE s.id=w AND b.unit='cents' AND billing.used(b,now_ms)+cents>b.maximum) THEN RETURN 'limit'; END IF;
 RETURN CASE WHEN cloud AND ((billing.purchase_funds(team,now_ms)->>'availableCents')::bigint>=cents) IS NOT TRUE
   THEN 'balance' ELSE 'ok' END;
END $$;

-- One paid call: the limits, the balance and the operator's account together or
-- not at all. The locks follow the order of the other purchases. The call is
-- stored before the balance is asked, because the guard reads what it buys. A
-- refusal undoes everything, so it leaves no call behind.
CREATE FUNCTION jobs.order_company_brief(w uuid,ref uuid,starts_itself boolean,origin text,cents integer,
 supplier_cents integer,binding jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); client uuid; now_ms bigint;
 b billing.budget; bucket text; held jsonb:='[]'; version integer; answer text;
BEGIN
 SELECT s.customer_id INTO client FROM app.workspace s WHERE s.id=w AND s.organization_id=team;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_parents(w,team,client,who);
 PERFORM app.lock_module(w,'knowledge');
 PERFORM app.lock_purchase(w);
 IF EXISTS(SELECT FROM jobs.company_brief x WHERE x.id=ref) THEN RETURN 'known'; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF app.service_mode()='cloud' THEN
   -- Nobody's balance is spent without a click.
   IF starts_itself IS NOT FALSE THEN RAISE insufficient_privilege; END IF;
   IF billing.purchase_lock('cloud','openrouter','agent',billing.model_account()) IS NOT NULL
     OR billing.book_open(team) IS NOT TRUE THEN RETURN 'channel'; END IF;
   -- The operator pays for calls without a usable text, so their number is limited.
   IF (SELECT count(*) FROM jobs.company_brief x WHERE x.organization_id=team AND x.charged_cents=0
     AND x.created_at>now_ms-86400000)>=20 THEN RETURN 'busy'; END IF;
   SELECT price_version INTO STRICT version FROM billing.wallet WHERE organization_id=team;
 ELSIF app.service_mode()<>'selfhost' THEN RETURN 'channel'; END IF;
 BEGIN
   answer:='limit';
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,client,who) k ON k.id=x.id
     WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,now_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (now_ms/86400000)::text ELSE b.period END;
     IF NOT billing.hold_counter(b,bucket,cents) THEN RAISE SQLSTATE 'CF001'; END IF;
     held:=held||jsonb_build_object('budget',b.id,'window',bucket);
   END LOOP;
   -- The balance comes before the operator's account in the order of the locks.
   IF version IS NOT NULL THEN PERFORM billing.lock_book(team); END IF;
   answer:='account';
   IF app.reserve_provider_usage('openrouter',ref,supplier_cents,binding)<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,created_at,
     maximum_cents,price_version,holds) VALUES(ref,w,team,client,who,starts_itself,origin,now_ms,cents,version,held);
   answer:='balance';
   IF version IS NOT NULL AND billing.purchase_reserve(team,'brief',ref,who,cents,version,now_ms)<>'ok'
     THEN RAISE SQLSTATE 'CF001'; END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN answer;
 END;
 RETURN 'ok';
END $$;

-- Right before the call: the reservation, its price and, when the balance pays,
-- the permission to sell are still there.
CREATE FUNCTION jobs.company_brief_current(ref uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT app.visibility_current('openrouter',b.id,u.maximum_cents,u.visibility_binding)
   AND (b.price_version IS NULL OR billing.purchase_lock('cloud','openrouter','agent',billing.model_account()) IS NULL)
   FROM jobs.company_brief b JOIN app.provider_usage u ON u.id=b.id WHERE b.id=ref AND b.settled_at IS NULL),false)
$$;

-- Closes one call in every book at once. It needs no person, because the rights
-- can end while the call runs. Without a reliable amount the operator's account
-- keeps its reservation, the limits count the highest price and the balance
-- gets everything back.
CREATE FUNCTION jobs.settle_company_brief(ref uuid,outcome text,supplier_cents integer,cents integer,
 supplier_usd numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b jobs.company_brief; h record; charge integer; now_ms bigint;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet w JOIN jobs.company_brief x ON x.organization_id=w.organization_id
   WHERE x.id=ref FOR UPDATE OF w;
 SELECT * INTO b FROM jobs.company_brief x WHERE x.id=ref AND x.settled_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 charge:=CASE WHEN cents BETWEEN 0 AND b.maximum_cents THEN cents END;
 IF b.price_version IS NOT NULL THEN
   charge:=CASE WHEN outcome='ready' THEN coalesce(charge,0) ELSE 0 END;
   PERFORM billing.purchase_settle(b.organization_id,'brief',ref,charge,now_ms);
 END IF;
 FOR h IN SELECT x.id,x.period,e->>'window' AS bucket FROM jsonb_array_elements(b.holds) e
   JOIN billing.budget x ON x.id=(e->>'budget')::uuid ORDER BY x.id FOR UPDATE OF x LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.id,now_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-b.maximum_cents,consumed=consumed+coalesce(charge,b.maximum_cents)
     WHERE budget=h.id AND "window"=h.bucket AND reserved>=b.maximum_cents;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 IF supplier_cents IS NOT NULL THEN PERFORM app.settle_provider_usage(ref,supplier_cents); END IF;
 UPDATE jobs.company_brief SET result=coalesce(result,outcome),charged_cents=charge,settled_at=now_ms,
   usd=CASE WHEN supplier_cents IS NOT NULL THEN supplier_usd END WHERE id=ref;
 PERFORM pg_notify('cf_changes','');
END $$;

-- The server can stop during a call. The worker closes what is left. No call
-- lasts longer than a few minutes.
CREATE FUNCTION jobs.close_company_briefs() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ref uuid;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 FOR ref IN SELECT id FROM jobs.company_brief WHERE settled_at IS NULL
   AND created_at<floor(extract(epoch FROM clock_timestamp())*1000)-600000 ORDER BY created_at LIMIT 20 LOOP
   PERFORM jobs.settle_company_brief(ref,'failed',NULL,NULL,NULL);
 END LOOP;
END $$;

CREATE FUNCTION jobs.company_brief_state(b jobs.company_brief) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN b.settled_at IS NULL THEN 'running' WHEN b.charged_cents IS NULL THEN 'unresolved'
   WHEN b.result IN ('ready','little') THEN 'completed' ELSE 'failed' END
$$;
CREATE OR REPLACE FUNCTION jobs.company_brief_paid(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('cents',sum(coalesce(b.charged_cents,b.maximum_cents)),
   'exact',bool_and(b.charged_cents IS NOT NULL)) END FROM jobs.company_brief b
 WHERE app.module_site('knowledge',false)=w AND app.preferences(w)->>'canBuy'='true'
   AND b.workspace_id=w AND b.organization_id=app.config('org')::uuid
$$;

REVOKE ALL ON FUNCTION billing.model_account(),billing.brief_needs(uuid,uuid),jobs.company_brief_room(uuid,integer),
 jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb),jobs.company_brief_current(uuid),
 jobs.settle_company_brief(uuid,text,integer,integer,numeric),jobs.close_company_briefs(),
 jobs.company_brief_state(jobs.company_brief) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.company_brief_room(uuid,integer),
 jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb),jobs.company_brief_current(uuid),
 jobs.settle_company_brief(uuid,text,integer,integer,numeric) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.close_company_briefs() TO cf_worker;

-- The readers. A customer sees what the balance paid and never our own price.
DO $$
DECLARE
 state constant text:=$a$CASE WHEN u.cost_cents IS NOT NULL THEN CASE WHEN b.result IN ('ready','little') THEN 'completed' ELSE 'failed' END
     WHEN b.created_at>extract(epoch FROM statement_timestamp())*1000-300000 THEN 'running' ELSE 'unresolved' END$a$;
 usage constant text:=$a$ JOIN app.provider_usage u ON u.id=b.id
$a$;
 step jsonb; edit jsonb; source text; steps jsonb:=jsonb_build_array(
  jsonb_build_array('jobs.purchase_entries(uuid,uuid,boolean)',
   jsonb_build_array(state,'jobs.company_brief_state(b)'),jsonb_build_array(usage,''),
   jsonb_build_array($a$'result',b.result,'priceVersion',NULL,
     'maximumCents',u.maximum_cents,'chargedCents',u.cost_cents,'finishedAt',u.settled_at)$a$,
    $b$'result',b.result,'priceVersion',b.price_version,
     'maximumCents',b.maximum_cents,'chargedCents',b.charged_cents,'finishedAt',b.settled_at)$b$)),
  jsonb_build_array('app.activity_entries(uuid,uuid,bigint)',
   jsonb_build_array(state,'jobs.company_brief_state(b)'),jsonb_build_array(usage,'')),
  -- Dollars show only where the balance was not charged. A call that surely cost nothing is no spending.
  jsonb_build_array('billing.spending_usage(uuid,bigint,bigint)',jsonb_build_array(
   $a$ FROM measured r WHERE r.state='running' OR r.paid IS DISTINCT FROM 0$a$,
   $b$ FROM measured r WHERE r.state='running' OR r.paid IS DISTINCT FROM 0
 UNION ALL
 SELECT b.id,'companyBrief',b.workspace_id,b.customer_id,b.actor,false,NULL,NULL,b.created_at,f.ended,
   CASE WHEN f.direct AND b.usd IS NULL THEN 'unclear' WHEN b.result='ready' THEN 'delivered' ELSE 'none' END,
   NULL,NULL,f.direct,CASE WHEN f.direct THEN b.usd END,CASE WHEN b.result='ready' THEN 0 WHEN f.direct THEN b.usd END
 FROM jobs.company_brief b CROSS JOIN LATERAL (SELECT b.price_version IS NULL AS direct,
   CASE WHEN b.settled_at<=as_of THEN b.settled_at END AS ended) f
 WHERE b.organization_id=team AND b.created_at<=as_of AND (b.settled_at>=from_ms OR b.settled_at IS NULL)
   AND (NOT f.direct OR f.ended IS NULL OR b.usd IS DISTINCT FROM 0)$b$)),
  -- The charge of a website that is gone keeps its name.
  jsonb_build_array('billing.spending_rows(uuid,text,bigint)',jsonb_build_array(
   $a$SELECT m.id,CASE WHEN m.source IN ($a$,$b$SELECT m.id,CASE WHEN m.source='brief' THEN 'companyBrief' WHEN m.source IN ($b$)),
  jsonb_build_array('billing.spending_month(uuid,bigint)',jsonb_build_array(
   $a$ ), daily AS ($a$,$b$   UNION ALL
   SELECT b.settled_at,coalesce(b.charged_cents,b.maximum_cents) FROM cap JOIN jobs.company_brief b
     ON b.organization_id=team AND b.settled_at>=cap.from_ms AND b.holds @> jsonb_build_array(jsonb_build_object('budget',cap.id))
 ), daily AS ($b$)));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   FOR edit IN SELECT value FROM jsonb_array_elements(step-0) LOOP
     IF cardinality(string_to_array(source,edit->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
     source:=replace(source,edit->>0,edit->>1);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;
