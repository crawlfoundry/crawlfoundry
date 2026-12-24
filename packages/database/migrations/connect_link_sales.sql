-- Sales over a lasting link. Runs after connect_links.sql and after
-- purchase_wallet.sql, whose agreement, switch and wallet it uses. There is no
-- second way to buy.
-- Connect sells to other installations and charges a wallet. An agreement that
-- does not name both uses covers no sale.
ALTER TABLE billing.supplier_agreement ADD CONSTRAINT supplier_agreement_connect
 CHECK (channel<>'connect' OR uses @> ARRAY['connect','wallet']) NOT VALID;
ALTER TABLE billing.connect_sale
 ADD COLUMN product text CHECK (product~'^[a-zA-Z][a-zA-Z0-9._-]{1,63}$'),
 ADD COLUMN supplier text CHECK (supplier IN ('dataforseo','openrouter')),
 ADD COLUMN account_hash text CHECK (account_hash~'^[0-9a-f]{64}$'),
 ADD COLUMN offer jsonb,
 -- The last sign of life of this order. Seven silent days end it.
 ADD COLUMN touched_at bigint,
 -- What the supplier really charged. NULL until known, then the maximum counts.
 ADD COLUMN supplier_cents integer CHECK (supplier_cents>=0),
 ADD CONSTRAINT connect_sale_terms CHECK ((product IS NULL)=(supplier IS NULL) AND (product IS NULL)=(account_hash IS NULL)
   AND (product IS NULL)=(offer IS NULL) AND (product IS NULL)=(touched_at IS NULL));

-- A lasting link names no supplier account and no agreement: both belong to the
-- sale. Another account or a new contract must not end the link.
ALTER FUNCTION billing.connect_licensed(billing.connect_grant) RENAME TO connect_pair_licensed;
CREATE FUNCTION billing.connect_licensed(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.term=2 THEN g.side='cloud' AND EXISTS(SELECT FROM billing.supplier_agreement a
     WHERE a.channel='connect' AND a.revoked_at IS NULL
       AND billing.purchase_block('connect',a.supplier,NULL,a.account_hash) IS NULL)
   ELSE billing.connect_pair_licensed(g) END
$$;

-- What a link may still spend. The wallet decides like for any other purchase,
-- the limit of the link comes on top. This sale is already part of the room.
ALTER FUNCTION billing.connect_funds(billing.connect_grant,bigint) RENAME TO connect_pair_funds;
CREATE FUNCTION billing.connect_funds(g billing.connect_grant,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.term=2 THEN CASE WHEN billing.connect_link_live(g) AND billing.connect_link_room(g,at_ms)>=0
     THEN (billing.purchase_funds(g.organization_id,at_ms)->>'availableCents')::bigint END
   ELSE billing.connect_pair_funds(g,at_ms) END
$$;
-- After sending a sale is always settled, also when the link ended meanwhile.
ALTER FUNCTION billing.connect_settlement_valid(billing.connect_grant,bigint) RENAME TO connect_pair_settlement_valid;
CREATE FUNCTION billing.connect_settlement_valid(g billing.connect_grant,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.term=2 THEN true ELSE billing.connect_pair_settlement_valid(g,at_ms) END
$$;

-- ---- Our own purchases --------------------------------------------------
-- The most this cloud spends at suppliers for Connect in one month, over all
-- payers. The operator names the amount, there is no default: without it the
-- relay sells nothing. A restored cloud needs a new confirmation.
CREATE TABLE billing.connect_supply_limit (
 epoch uuid PRIMARY KEY,
 cents bigint NOT NULL CHECK (cents>0),
 changed_at bigint NOT NULL,
 changed_by text NOT NULL CHECK (length(btrim(changed_by)) BETWEEN 1 AND 200),
 refused_at bigint
);
ALTER TABLE billing.connect_supply_limit ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_supply_limit FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_supply_limit TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_supply_limit FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE INDEX connect_supply_month ON billing.connect_sale(sent_at) INCLUDE (state,exposure,supplier_cents);

CREATE FUNCTION billing.set_connect_supply_limit(amount bigint,by_whom text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_migrate' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_supply_limit AS l(epoch,cents,changed_at,changed_by)
 SELECT i.epoch,amount,billing.now_ms(),by_whom FROM app.installation i
 ON CONFLICT(epoch) DO UPDATE SET cents=excluded.cents,changed_at=excluded.changed_at,changed_by=excluded.changed_by;
END $$;

-- Sales of the month at supplier cost. An open or unresolved sale counts with
-- its maximum, a settled one with the receipt.
CREATE FUNCTION billing.connect_supply_used(at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(s.supplier_cents,s.exposure)),0)::bigint FROM billing.connect_sale s
 WHERE s.sent_at>=billing.month_start(at_ms) AND s.state<>'denied'
$$;
-- The row lock makes every payer wait here until the previous reservation is
-- committed. The sum is read afterwards and therefore contains it. Callers
-- hold their wallet and budgets already, nobody waits for those with this lock.
CREATE FUNCTION billing.connect_supply_open(at_ms bigint,extra integer) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE most bigint;
BEGIN
 SELECT l.cents INTO most FROM billing.connect_supply_limit l WHERE l.epoch=app.config('epoch')::uuid FOR UPDATE;
 RETURN most IS NOT NULL AND billing.connect_supply_used(at_ms)+extra<=most;
END $$;

-- What is left of it, for the status of a link. Nothing is reserved here.
CREATE FUNCTION billing.connect_supply_left(at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,coalesce((SELECT l.cents FROM billing.connect_supply_limit l WHERE l.epoch=app.config('epoch')::uuid)
  -billing.connect_supply_used(at_ms),0))
$$;
-- True while other installations are connected and no amount is recorded. The
-- operator sees it in the status and gets a mail.
CREATE FUNCTION billing.connect_supply_missing() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM billing.connect_supply_limit l JOIN app.installation i ON i.epoch=l.epoch)
  AND EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='cloud' AND g.revoked_at IS NULL AND g.redeemed_at IS NOT NULL
   AND (g.term=2 OR g.price_version>1 AND least(g.expires_at,g.agreement_until)>extract(epoch FROM statement_timestamp())*1000))
$$;
-- The operator hears of a refused purchase, see connect_supply_warnings.
CREATE FUNCTION billing.connect_supply_refused(at_ms bigint) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE billing.connect_supply_limit SET refused_at=at_ms WHERE epoch=app.config('epoch')::uuid
$$;

-- Former pairings: the same check before anything is reserved. Without it the
-- guard below would end the whole call, and the buyer could not tell a refusal
-- from a lost reply. Now the sale closes as denied with a signed receipt over
-- zero cents, which installations of every version already understand.
DO $$
DECLARE f text:=pg_get_functiondef('billing.connect_purchase(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer)'::regprocedure);
 needle text:=$old$ INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)$old$;
BEGIN
 IF cardinality(string_to_array(f,needle)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'unexpected connect purchase'; END IF;
 EXECUTE replace(f,needle,$new$ IF allowed AND NOT billing.test_profile() THEN
   allowed:=billing.connect_licensed(g);
   IF allowed AND NOT billing.connect_supply_open(at_ms,exposure_cents) THEN
     PERFORM billing.connect_supply_refused(at_ms);
     allowed:=false;
   END IF;
 END IF;
$new$||needle);
END $$;

-- Last check in the transaction that reserves the money, whatever the calling
-- path checked before. The sale itself is already part of both sums.
CREATE OR REPLACE FUNCTION billing.guard_connect_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant;
BEGIN
 SELECT * INTO s FROM billing.connect_sale WHERE id=NEW.source_id AND state='sent';
 SELECT * INTO g FROM billing.connect_grant WHERE id=s.grant_id AND organization_id=NEW.organization_id;
 -- Former pairings have their own small fixed limit in the example installation.
 IF billing.test_profile() AND g.term IS DISTINCT FROM 2 THEN RETURN NEW; END IF;
 IF g.id IS NULL OR billing.connect_valid(g) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF g.term=2 THEN
  IF s.product IS NULL OR billing.purchase_lock('connect',s.supplier,s.product,s.account_hash) IS NOT NULL
  THEN RAISE insufficient_privilege; END IF;
 ELSIF billing.connect_licensed(g) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.connect_supply_open(s.sent_at,0) THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

-- ---- One order ------------------------------------------------------------
-- An order reserves its confirmed maximum once and is settled once. In between
-- it may send several supplier requests, its parts. Money is taken for answers
-- only. An answer stays until the order is closed, so a lost reply can be
-- collected again.
CREATE TABLE billing.connect_part (
 sale_id uuid NOT NULL REFERENCES billing.connect_sale(id),
 n integer NOT NULL CHECK (n BETWEEN 1 AND 2000),
 request_hash text NOT NULL CHECK (request_hash~'^[0-9a-f]{64}$'),
 path text NOT NULL CHECK (length(path) BETWEEN 3 AND 100),
 -- The tags of the installation. The supplier sees others, made from the sale.
 tags text[] NOT NULL,
 maximum_usd numeric NOT NULL CHECK (maximum_usd>0),
 state text NOT NULL CHECK (state IN ('sent','answered','failed','lost')),
 cost_usd numeric CHECK (cost_usd>=0),
 -- The lines of the supplier's invoice for this part: id, usd and base fee.
 receipts jsonb,
 answer text,
 sent_at bigint NOT NULL CHECK (sent_at>0),
 closed_at bigint,
 served_at bigint,
 review_at bigint,
 PRIMARY KEY(sale_id,n),
 CHECK ((state='sent')=(closed_at IS NULL) AND (state='sent')=(review_at IS NOT NULL)
   AND (state IN ('answered','failed'))=(cost_usd IS NOT NULL) AND (answer IS NULL OR state='answered'))
);
CREATE INDEX connect_part_review ON billing.connect_part(review_at) WHERE state='sent';
CREATE INDEX connect_sale_open_orders ON billing.connect_sale(touched_at) WHERE state='sent' AND product IS NOT NULL;
ALTER TABLE billing.connect_part ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_part FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_part TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_part FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- {"state":"open"|"repeat"|"refused", ...}. A refusal leaves nothing behind, so
-- the same operation may be tried again after topping up. The reason "supply"
-- is for our log. The installation only learns that Connect cannot sell now.
CREATE FUNCTION billing.connect_sale_open(gid uuid,installation_id uuid,key text,op uuid,body_hash text,
 p_product text,p_supplier text,p_account text,p_offer jsonb,price integer,supply integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; at_ms bigint; reason text; cap billing.budget;
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL
    OR (price>0 AND supply BETWEEN 1 AND price AND (p_offer->>'externalUsd')::numeric>0) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid FOR UPDATE;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op;
 IF FOUND THEN
  IF s.fingerprint<>body_hash THEN RAISE unique_violation; END IF;
  RETURN jsonb_build_object('state','repeat','saleId',s.id,'sale',s.state);
 END IF;
 IF NOT billing.connect_link_live(g) THEN RETURN '{"state":"refused","reason":"link"}'; END IF;
 reason:=billing.purchase_lock('connect',p_supplier,p_product,p_account);
 IF reason IS NOT NULL THEN RETURN jsonb_build_object('state','refused','reason',reason); END IF;
 PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 at_ms:=billing.now_ms();
 IF billing.connect_link_room(g,at_ms)<price THEN RETURN '{"state":"refused","reason":"limit"}'; END IF;
 IF NOT billing.connect_supply_open(at_ms,supply) THEN
  PERFORM billing.connect_supply_refused(at_ms);
  RETURN '{"state":"refused","reason":"supply"}';
 END IF;
 -- Any refusal from here on takes the sale and every counter back with it.
 BEGIN
  INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,touched_at,state,product,supplier,account_hash,offer)
  VALUES(gen_random_uuid(),gid,op,body_hash,price,supply,at_ms,at_ms,'sent',p_product,p_supplier,p_account,p_offer) RETURNING * INTO s;
  SELECT * INTO cap FROM billing.budget WHERE kind='organization' AND subject=g.organization_id::text
    AND unit='cents' AND period='daily' FOR UPDATE;
  IF cap.id IS NOT NULL AND NOT billing.hold_counter(cap,(at_ms/86400000)::text,price)
  THEN RAISE EXCEPTION 'limit' USING ERRCODE='CF402'; END IF;
  IF billing.purchase_reserve(g.organization_id,'connect',s.id,g.approver,price,g.price_version,at_ms) IS DISTINCT FROM 'ok'
  THEN
   -- With enough balance the month of the organization is used up. Adding funds would not help.
   RAISE EXCEPTION '%',CASE WHEN (billing.purchase_funds(g.organization_id,at_ms)->>'availableCents')::bigint>=price
     THEN 'limit' ELSE 'balance' END USING ERRCODE='CF402';
  END IF;
 EXCEPTION WHEN SQLSTATE 'CF402' THEN RETURN jsonb_build_object('state','refused','reason',SQLERRM);
 END;
 RETURN jsonb_build_object('state','open','saleId',s.id);
END $$;

-- The order of the calling installation, locked. An ended link still reads and
-- closes what it bought.
CREATE FUNCTION billing.connect_own_sale(gid uuid,installation_id uuid,key text,op uuid) RETURNS billing.connect_sale
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale;
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op AND product IS NOT NULL FOR UPDATE;
 RETURN s;
END $$;

-- Commits the intent before the supplier hears of it. Only one caller ever
-- gets "send" for a part, so no repetition and no restart buys twice.
CREATE FUNCTION billing.connect_part_open(gid uuid,installation_id uuid,key text,op uuid,part integer,body_hash text,
 p_path text,own_tags text[],usd numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant; p billing.connect_part; at_ms bigint;
BEGIN
 s:=billing.connect_own_sale(gid,installation_id,key,op);
 IF s.id IS NULL THEN RETURN '{"state":"unknown"}'; END IF;
 SELECT * INTO p FROM billing.connect_part WHERE sale_id=s.id AND n=part;
 IF FOUND THEN
  IF p.request_hash<>body_hash THEN RAISE unique_violation; END IF;
  RETURN '{"state":"repeat"}';
 END IF;
 IF s.state<>'sent' THEN RETURN '{"state":"closed"}'; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid;
 IF NOT billing.connect_link_live(g) OR billing.purchase_lock('connect',s.supplier,s.product,s.account_hash) IS NOT NULL
 THEN RETURN '{"state":"refused"}'; END IF;
 IF (usd>0 AND usd+(SELECT coalesce(sum(coalesce(x.cost_usd,x.maximum_usd)),0) FROM billing.connect_part x WHERE x.sale_id=s.id)
    <=(s.offer->>'externalUsd')::numeric) IS NOT TRUE THEN RETURN '{"state":"budget"}'; END IF;
 at_ms:=billing.now_ms();
 INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,review_at)
  VALUES(s.id,part,body_hash,p_path,own_tags,usd,'sent',at_ms,at_ms+240000);
 UPDATE billing.connect_sale SET touched_at=at_ms WHERE id=s.id;
 RETURN jsonb_build_object('state','send','saleId',s.id);
END $$;

-- Right before sending, after any wait for the supplier.
CREATE FUNCTION billing.connect_sale_ready(sale uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; g billing.connect_grant;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE id=sale AND state='sent' AND product IS NOT NULL;
 SELECT * INTO g FROM billing.connect_grant WHERE id=s.grant_id;
 RETURN g.id IS NOT NULL AND billing.connect_link_live(g)
   AND billing.purchase_lock('connect',s.supplier,s.product,s.account_hash) IS NULL;
END $$;

-- answered: data and its cost. failed: no data, our cost is known.
-- lost: no receipt within a day. false: closed before, the first result stays.
CREATE FUNCTION billing.connect_part_close(sale uuid,part integer,outcome text,cost numeric,supplier_receipts jsonb,data text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR (outcome IN ('answered','failed','lost') AND (outcome='answered')=(data IS NOT NULL)) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 UPDATE billing.connect_part SET state=outcome,cost_usd=cost,receipts=supplier_receipts,answer=data,closed_at=at_ms,review_at=NULL
  WHERE sale_id=sale AND n=part AND state='sent';
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE billing.connect_sale SET touched_at=at_ms WHERE id=sale;
 RETURN true;
END $$;

-- Hands the answer over. From here on it counts as delivered.
CREATE FUNCTION billing.connect_part_read(gid uuid,installation_id uuid,key text,op uuid,part integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; p billing.connect_part; at_ms bigint:=billing.now_ms();
BEGIN
 s:=billing.connect_own_sale(gid,installation_id,key,op);
 SELECT * INTO p FROM billing.connect_part WHERE sale_id=s.id AND n=part;
 IF p.n IS NULL THEN RETURN '{"state":"unknown"}'; END IF;
 IF p.state='answered' AND s.state='sent' THEN
  UPDATE billing.connect_part SET served_at=coalesce(served_at,at_ms) WHERE sale_id=s.id AND n=part;
  UPDATE billing.connect_sale SET touched_at=at_ms WHERE id=s.id;
 END IF;
 RETURN jsonb_build_object('state',p.state,'saleId',s.id,'tags',p.tags,'answer',p.answer,'costUsd',trim_scale(p.cost_usd)::text);
END $$;
-- A later free read of one supplier task, only by the installation that paid.
CREATE FUNCTION billing.connect_part_task(gid uuid,installation_id uuid,key text,op uuid,part integer,task text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; p billing.connect_part;
BEGIN
 s:=billing.connect_own_sale(gid,installation_id,key,op);
 SELECT * INTO p FROM billing.connect_part WHERE sale_id=s.id AND n=part AND state='answered'
  AND receipts @> jsonb_build_array(jsonb_build_object('id',task));
 IF p.n IS NULL OR s.state<>'sent' THEN RETURN NULL; END IF;
 UPDATE billing.connect_sale SET touched_at=billing.now_ms() WHERE id=s.id;
 RETURN jsonb_build_object('saleId',s.id,'path',p.path,'tags',p.tags);
END $$;

CREATE FUNCTION billing.connect_sale_view(s billing.connect_sale) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('saleId',s.id,'operation',s.operation_id,'state',s.state,'product',s.product,'offer',s.offer,'maximumCents',s.maximum,
   'chargedCents',s.charged,'receipt',s.receipt,'parts',(SELECT coalesce(jsonb_agg(jsonb_build_object('n',p.n,'state',p.state,
     'served',p.served_at IS NOT NULL,'costUsd',trim_scale(p.cost_usd)::text,'maximumUsd',trim_scale(p.maximum_usd)::text) ORDER BY p.n),'[]')
     FROM billing.connect_part p WHERE p.sale_id=s.id)) WHERE s.id IS NOT NULL
$$;
CREATE FUNCTION billing.connect_sale_state(gid uuid,installation_id uuid,key text,op uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_sale_view(billing.connect_own_sale(gid,installation_id,key,op))
$$;

-- Settles once. true: booked now. false: booked before with the same values.
-- NULL: a part is still under way or changed meanwhile, ask again.
-- cost NULL means unknown, then our maximum keeps counting. A late receipt
-- only corrects our own cost, the customer already got the money back.
-- Without a closing word of the installation the order ends after seven days.
-- Answers it never collected are free then.
CREATE FUNCTION billing.connect_sale_close(sale uuid,outcome text,charge integer,cost integer,charged_usd numeric,expired boolean,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; payer uuid; at_ms bigint; due numeric; parts bigint; pending bigint;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() OR (outcome IN ('completed','failed','unresolved') AND proof IS NOT NULL
    AND expired IS NOT NULL AND (outcome='completed' OR charge=0) AND (outcome='unresolved')=(cost IS NULL)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT g.organization_id INTO payer FROM billing.connect_sale x JOIN billing.connect_grant g ON g.id=x.grant_id
  WHERE x.id=sale AND x.product IS NOT NULL;
 IF payer IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=payer FOR UPDATE;
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF s.state<>'sent' THEN
  IF s.state='unresolved' AND cost IS NOT NULL THEN
   IF s.supplier_cents IS NULL THEN UPDATE billing.connect_sale SET supplier_cents=cost WHERE id=sale;
   ELSIF s.supplier_cents<>cost THEN RAISE unique_violation; END IF;
  ELSIF (s.state,s.charged,s.supplier_cents) IS DISTINCT FROM (outcome,charge,cost) THEN RAISE unique_violation; END IF;
  RETURN false;
 END IF;
 at_ms:=greatest(billing.now_ms(),s.sent_at);
 SELECT count(*),count(*) FILTER(WHERE p.state='sent'),coalesce(sum(p.cost_usd) FILTER(WHERE p.state='answered' AND (NOT expired OR p.served_at IS NOT NULL)),0)
  INTO parts,pending,due FROM billing.connect_part p WHERE p.sale_id=sale;
 IF pending>0 OR due IS DISTINCT FROM charged_usd OR (expired AND s.touched_at>at_ms-CASE WHEN parts=0 THEN 3600000 ELSE 604800000 END) THEN RETURN NULL; END IF;
 IF NOT billing.purchase_settle(payer,'connect',sale,charge,at_ms) THEN RAISE serialization_failure; END IF;
 UPDATE billing.counter c SET reserved=c.reserved-s.maximum,consumed=c.consumed+charge FROM billing.budget b
  WHERE c.budget=b.id AND b.kind='organization' AND b.subject=payer::text AND b.unit='cents' AND b.period='daily'
    AND c."window"=(s.sent_at/86400000)::text;
 IF s.monthly_budget IS NOT NULL THEN
  PERFORM billing.roll_period(s.monthly_budget,at_ms);
  UPDATE billing.counter SET reserved=reserved-s.maximum,consumed=consumed+charge WHERE budget=s.monthly_budget AND "window"='monthly';
 END IF;
 UPDATE billing.connect_sale SET state=outcome,charged=charge,settled_at=at_ms,supplier_cents=cost,receipt=proof WHERE id=sale;
 UPDATE billing.connect_part SET answer=NULL WHERE sale_id=sale AND answer IS NOT NULL;
 RETURN true;
END $$;

-- Work of the relay without a caller. Several relays never take the same row.
CREATE FUNCTION billing.connect_parts_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); found jsonb;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 WITH due AS (SELECT sale_id,n FROM billing.connect_part WHERE state='sent' AND review_at<=at_ms ORDER BY review_at LIMIT 20 FOR UPDATE SKIP LOCKED),
 taken AS (UPDATE billing.connect_part p SET review_at=at_ms+300000 FROM due d WHERE p.sale_id=d.sale_id AND p.n=d.n RETURNING p.*)
 SELECT jsonb_agg(jsonb_build_object('saleId',t.sale_id,'n',t.n,'path',t.path,'tags',t.tags,'sentAt',t.sent_at,'supplier',s.supplier,
   'accountHash',s.account_hash,'maximumUsd',trim_scale(t.maximum_usd)::text)) INTO found FROM taken t JOIN billing.connect_sale s ON s.id=t.sale_id;
 RETURN coalesce(found,'[]');
END $$;
CREATE FUNCTION billing.connect_sales_due() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(billing.connect_sale_view(s)),'[]') FROM (SELECT x.* FROM billing.connect_sale x, LATERAL (
   SELECT count(*) AS n,count(*) FILTER(WHERE p.state='sent') AS pending FROM billing.connect_part p WHERE p.sale_id=x.id) p
  WHERE session_user='cf_app' AND app.ready() AND x.state='sent' AND x.product IS NOT NULL AND p.pending=0
    AND x.touched_at<=billing.now_ms()-CASE WHEN p.n=0 THEN 3600000 ELSE 604800000 END ORDER BY x.touched_at LIMIT 50) s
$$;

-- True while money or a paid result of this payer is still under way. The
-- final deletion of an organization waits for it, at most eight days.
CREATE FUNCTION billing.connect_undelivered(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
  WHERE g.organization_id=team AND g.side='cloud' AND s.state='sent')
$$;

-- Why the balance of a payer buys nothing now, NULL if it does. A disputed
-- payment comes first, because adding funds does not end it. A link sells from
-- billing.purchase_funds, so the amount and the reason ask the same function.
-- Money that is there but not proven is under review. It is not missing, and
-- nobody should be asked to pay it twice.
CREATE FUNCTION billing.connect_stop(team uuid,at_ms bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (b.funds->>'availableCents')::bigint>0 THEN NULL
  WHEN b.funds IS NULL OR (b.state->>'matched')::boolean IS NOT TRUE
    OR EXISTS(SELECT FROM billing.funding(team) f WHERE f.blocked<>0) THEN 'held'
  WHEN (b.state->>'debtCents')::bigint>0 THEN 'debt'
  WHEN EXISTS(SELECT FROM billing.funding(team) f WHERE f.kind<>'gift' AND f.available>0 AND NOT f.eligible) THEN 'held'
  ELSE 'balance' END
 FROM (SELECT billing.purchase_funds(team,at_ms) AS funds,billing.reconciliation(team,at_ms) AS state) b
$$;
-- For the owners of the paying organization, like billing.connect_links.
CREATE FUNCTION billing.connect_links_stop(team uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.org_info(team)->>'role'='owner' THEN billing.connect_stop(team,billing.now_ms()) END
$$;

-- What the installation shows: balance, limits, what can be bought and what the
-- supplier allows with purchased data. The relay signs the rights.
CREATE FUNCTION billing.connect_link_status(gid uuid,installation_id uuid,key text,offers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid;
 RETURN jsonb_build_object('at',at_ms,'slug',(SELECT o.slug FROM app.organization o WHERE o.id=g.organization_id),
  'availableCents',(billing.purchase_funds(g.organization_id,at_ms)->>'availableCents')::bigint,
  'stopped',billing.connect_stop(g.organization_id,at_ms),
  'monthlyLimit',g.monthly_limit,'dailyLimit',g.daily_limit,
  'monthCents',(SELECT coalesce(sum(coalesce(s.charged,s.maximum)),0) FROM billing.connect_sale s WHERE s.grant_id=gid AND s.sent_at>=billing.month_start(at_ms)),
  'supplyCents',billing.connect_supply_left(at_ms),
  'products',(SELECT coalesce(jsonb_agg(jsonb_build_object('product',o->>'product','supplier',o->>'supplier','blocked',
     billing.purchase_block('connect',o->>'supplier',o->>'product',o->>'accountHash') IS NOT NULL) ORDER BY i),'[]') FROM jsonb_array_elements(offers) WITH ORDINALITY x(o,i)),
  -- Each contract is one version. A better right also covers earlier purchases,
  -- a weaker one only those made from its date on.
  'rights',(SELECT coalesce(jsonb_agg(jsonb_build_object('link',gid,'product',r.product,'version',r.version,'effectiveFrom',
      CASE WHEN (r.keep OR NOT coalesce(r.old_keep,false)) AND (r.export OR NOT coalesce(r.old_export,false)) THEN 0 ELSE r.created_at END,
      'keep',r.keep,'export',r.export) ORDER BY r.product,r.version),'[]')
    FROM (SELECT v.*,row_number() OVER w AS version,lag(v.keep) OVER w AS old_keep,lag(v.export) OVER w AS old_export FROM (
       SELECT p.product,a.id,a.created_at,'app'=ANY(a.uses) AS keep,'export'=ANY(a.uses) AS export
       FROM billing.supplier_agreement a CROSS JOIN LATERAL unnest(a.products) p(product) WHERE a.channel='connect') v
      WINDOW w AS (PARTITION BY v.product ORDER BY v.created_at,v.id)) r));
END $$;

-- ---- Warning before our own limit --------------------------------------
-- At 80 percent, and once more when a purchase was refused because of it. Step 0
-- says that no amount is recorded. One mail per step, month and amount. A raised
-- amount starts again.
CREATE TABLE billing.connect_supply_notice (
 epoch uuid NOT NULL,
 month bigint NOT NULL,
 cents bigint NOT NULL,
 percent integer NOT NULL CHECK (percent IN (0,80,100)),
 at bigint NOT NULL,
 PRIMARY KEY(epoch,month,cents,percent)
);
ALTER TABLE billing.connect_supply_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_supply_notice FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_supply_notice TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_supply_notice FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.connect_supply_warnings() RETURNS TABLE(percent integer,used_cents bigint,limit_cents bigint,month bigint,operator text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); l billing.connect_supply_limit; spent bigint; stage integer;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO l FROM billing.connect_supply_limit x WHERE x.epoch=app.config('epoch')::uuid;
 spent:=billing.connect_supply_used(at_ms);
 stage:=CASE WHEN billing.connect_supply_missing() THEN 0 WHEN l.refused_at>=greatest(l.changed_at,billing.month_start(at_ms)) THEN 100 WHEN spent*100>=l.cents*80 THEN 80 END;
 IF stage IS NULL THEN RETURN; END IF;
 INSERT INTO billing.connect_supply_notice AS n VALUES(app.config('epoch')::uuid,billing.month_start(at_ms),coalesce(l.cents,0),stage,at_ms) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 RETURN QUERY SELECT stage,spent,coalesce(l.cents,0),billing.month_start(at_ms),(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id);
END $$;

-- Former pairings run until they are replaced. The contract now counts as a
-- second source besides the single approvals of 24 hours.
DO $$
DECLARE f text:=pg_get_functiondef('billing.connect_control(uuid,uuid,text,jsonb)'::regprocedure);
 needle text:=$old$HAVING count(DISTINCT c.channel) FILTER(WHERE c.product='keywordMetrics')=2;$old$;
BEGIN
 IF array_length(string_to_array(f,needle),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'unexpected keyword access profile'; END IF;
 EXECUTE replace(f,needle,needle||$new$
   IF live_until IS NULL AND billing.agreement_covers('connect','dataforseo',g.account_hash,'keywordMetrics','connect',g.agreement_id::text)
      AND billing.agreement_covers('connect','dataforseo',g.account_hash,'keywordMetrics','wallet',g.agreement_id::text) THEN
     SELECT least(g.agreement_until,g.expires_at,max(coalesce(a.ends_at,9007199254740991))) INTO live_until
     FROM billing.supplier_agreement a WHERE a.epoch=g.epoch AND a.channel='connect' AND a.supplier='dataforseo'
       AND a.account_hash=g.account_hash AND g.agreement_id::text IN (a.reference,a.id::text) AND a.revoked_at IS NULL
       AND a.starts_at<=at_ms AND 'keywordMetrics'=ANY(a.products) AND a.uses @> ARRAY['connect','wallet'];
   END IF;$new$);
END $$;

REVOKE ALL ON FUNCTION billing.connect_licensed(billing.connect_grant),billing.connect_funds(billing.connect_grant,bigint),
 billing.connect_settlement_valid(billing.connect_grant,bigint),billing.connect_undelivered(uuid),
 billing.set_connect_supply_limit(bigint,text),billing.connect_supply_used(bigint),billing.connect_supply_open(bigint,integer),
 billing.connect_supply_left(bigint),billing.connect_supply_missing(),billing.connect_supply_refused(bigint),
 billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer),billing.connect_own_sale(uuid,uuid,text,uuid),
 billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric),billing.connect_sale_ready(uuid),
 billing.connect_part_close(uuid,integer,text,numeric,jsonb,text),billing.connect_part_read(uuid,uuid,text,uuid,integer),
 billing.connect_part_task(uuid,uuid,text,uuid,integer,text),billing.connect_sale_view(billing.connect_sale),
 billing.connect_sale_state(uuid,uuid,text,uuid),billing.connect_sale_close(uuid,text,integer,integer,numeric,boolean,jsonb),
 billing.connect_parts_due(),billing.connect_sales_due(),billing.connect_link_status(uuid,uuid,text,jsonb),billing.connect_supply_warnings(),
 billing.connect_stop(uuid,bigint),billing.connect_links_stop(uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer),
 billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric),billing.connect_part_close(uuid,integer,text,numeric,jsonb,text),
 billing.connect_part_read(uuid,uuid,text,uuid,integer),billing.connect_part_task(uuid,uuid,text,uuid,integer,text),
 billing.connect_sale_state(uuid,uuid,text,uuid),billing.connect_parts_due(),billing.connect_sales_due(),
 billing.connect_link_status(uuid,uuid,text,jsonb),billing.connect_links_stop(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.connect_sale_ready(uuid),billing.connect_sale_close(uuid,text,integer,integer,numeric,boolean,jsonb) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_supply_warnings() TO cf_worker;
