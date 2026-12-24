-- The purchase of a check (docs/domain-checks.md). It needs domain_checks.sql and purchase_guard.sql.
-- One order pays all requests of a check: reserved once, one receipt per request,
-- settled once. Domain orders of websites stay in jobs.market_order.
CREATE TABLE jobs.check_order (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 -- Set for a check inside the area of a customer, so its cost limits apply too.
 workspace_id uuid,
 customer_id uuid,
 -- The receipt outlives a removed check.
 check_id uuid REFERENCES data.domain_check(id) ON DELETE SET NULL,
 epoch uuid NOT NULL,
 actor text NOT NULL,
 kind text NOT NULL,
 -- What start_check or extend_check receives, frozen with the price.
 input jsonb NOT NULL,
 -- Set when more of an existing check is loaded.
 extends integer,
 -- Modules of links taken from a website of the organization, already left out of the price.
 reuse text[] NOT NULL DEFAULT '{}',
 payer text NOT NULL,
 channel text NOT NULL,
 -- The account at the supplier, as a digest.
 scope_key text NOT NULL,
 price_version integer NOT NULL,
 eur_per_usd numeric NOT NULL,
 -- The most the supplier may charge for everything.
 external_usd numeric NOT NULL,
 external_cents integer NOT NULL,
 -- The most the organization pays. Zero with an own supplier account.
 maximum_cents integer NOT NULL,
 -- The most an own supplier account may spend a day, for free checks together or per website.
 daily_cents integer,
 simulated boolean NOT NULL,
 state text NOT NULL DEFAULT 'quoted',
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 accepted_at bigint,
 -- The person ended it. A request under way is still stored and paid.
 stopped_at bigint,
 settled_at bigint,
 charged_cents integer,
 supplier_usd numeric,
 CONSTRAINT check_order_bound CHECK (kind IN ('links','mentions','brand','prompt') AND payer IN ('operator','wallet')
   AND channel IN ('selfhost','cloud','connect') AND (payer='operator')=(channel='selfhost')
   AND scope_key ~ '^[a-f0-9]{64}$' AND price_version>0 AND eur_per_usd>0 AND external_usd>0 AND external_cents>0
   AND CASE payer WHEN 'operator' THEN maximum_cents=0 ELSE maximum_cents>0 END
   AND CASE WHEN payer='operator' AND NOT simulated THEN daily_cents>0 AND daily_cents IS NOT NULL ELSE daily_cents IS NULL END
   AND (extends IS NULL OR kind='links') AND (workspace_id IS NULL)=(customer_id IS NULL)
   AND octet_length(input::text)<=65536 AND expires_at>created_at
   AND state IN ('quoted','accepted','settled') AND (state='quoted')=(accepted_at IS NULL)
   AND (state='settled')=(settled_at IS NOT NULL) AND (settled_at IS NULL)=(charged_cents IS NULL)
   AND charged_cents BETWEEN 0 AND maximum_cents AND supplier_usd>=0)
);
CREATE INDEX check_order_open ON jobs.check_order(accepted_at) WHERE state='accepted';
CREATE INDEX check_order_team ON jobs.check_order(organization_id,created_at);

-- One request to the supplier. Its row exists before it is sent and is never sent again,
-- except when the supplier stated that it charged nothing.
CREATE TABLE jobs.check_call (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES jobs.check_order(id) ON DELETE CASCADE,
 module text NOT NULL,
 step integer NOT NULL,
 maximum_usd numeric NOT NULL,
 sent_at bigint NOT NULL,
 -- sent: answer open. stored: page saved. refused: nothing usable came.
 -- unresolved: no receipt within a day, the operator bears it.
 state text NOT NULL DEFAULT 'sent',
 actual_usd numeric,
 task text,
 closed_at bigint,
 CONSTRAINT check_call_bound CHECK (step BETWEEN 1 AND 1000 AND module ~ '^[a-zA-Z]{1,40}$' AND maximum_usd>0
   AND actual_usd>=0 AND length(task)<=100 AND state IN ('sent','stored','refused','unresolved')
   AND (state='sent')=(closed_at IS NULL) AND (state NOT IN ('stored','refused') OR actual_usd IS NOT NULL))
);
CREATE UNIQUE INDEX check_call_once ON jobs.check_call(order_id,module,step) WHERE NOT (state='refused' AND actual_usd=0);
CREATE TABLE billing.check_hold (
 order_id uuid NOT NULL REFERENCES jobs.check_order(id) ON DELETE CASCADE,
 budget uuid NOT NULL,
 "window" text NOT NULL,
 amount integer NOT NULL CHECK (amount>=0),
 settled boolean NOT NULL DEFAULT false,
 CONSTRAINT check_hold_pk PRIMARY KEY (order_id,budget),
 CONSTRAINT check_hold_counter_fk FOREIGN KEY (budget,"window") REFERENCES billing.counter(budget,"window")
);
ALTER TABLE jobs.check_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.check_order FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs.check_call ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.check_call FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.check_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.check_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.check_order TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON jobs.check_call TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.check_hold TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.check_order,jobs.check_call,billing.check_hold FROM PUBLIC,cf_app,cf_worker;

-- The guard of the book expects the source of the product: links are domain data, the
-- AI tools fall under the agreement for AI visibility.
CREATE FUNCTION billing.check_source(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT CASE kind WHEN 'links' THEN 'market' ELSE 'visibility' END $$;
CREATE FUNCTION billing.check_product(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT CASE kind WHEN 'links' THEN 'marketLinks' ELSE 'visibility' END $$;
-- Customer price of an amount at the supplier. Rounded once, up, on the full sum.
CREATE FUNCTION billing.check_price(o jobs.check_order,usd numeric) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN o.payer='operator' THEN 0 ELSE ceil(usd*o.eur_per_usd*(100+billing.channel_markup(o.channel)))::bigint END
$$;
-- The amount the cost limits see: the customer price, or the purchase of an own account.
CREATE FUNCTION billing.check_limit(o jobs.check_order) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT CASE o.payer WHEN 'operator' THEN o.external_cents ELSE o.maximum_cents END $$;
-- What they see once it is settled.
CREATE FUNCTION billing.check_cost(o jobs.check_order) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT CASE o.payer WHEN 'operator' THEN ceil(o.supplier_usd*o.eur_per_usd*100)::integer ELSE o.charged_cents END $$;

-- Every use of an own supplier account counts against one limit, whether a website or a
-- check asked. An open order counts in full, an answer without a receipt with its maximum.
CREATE FUNCTION billing.check_commitment(o jobs.check_order) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN o.settled_at IS NULL THEN o.external_cents ELSE
   (SELECT ceil(coalesce(sum(coalesce(k.actual_usd,k.maximum_usd)),0)*o.eur_per_usd*100) FROM jobs.check_call k WHERE k.order_id=o.id) END::bigint
$$;
ALTER FUNCTION billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint) RENAME TO remaining_before_checks;
-- Without a website: the free checks of the organization.
CREATE FUNCTION billing.direct_remaining_workspace(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.remaining_before_checks(w,team,customer,cap,at_ms)-coalesce(sum(billing.check_commitment(o)),0))::bigint
 FROM jobs.check_order o WHERE o.organization_id=team AND o.workspace_id IS NOT DISTINCT FROM w AND o.payer='operator' AND NOT o.simulated
   AND o.accepted_at IS NOT NULL AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)
$$;
ALTER FUNCTION billing.installation_direct_spent(bigint) RENAME TO spent_before_checks;
CREATE FUNCTION billing.installation_direct_spent(from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (billing.spent_before_checks(from_ms)+coalesce(sum(billing.check_commitment(o)),0))::bigint
 FROM jobs.check_order o WHERE o.payer='operator' AND NOT o.simulated AND o.accepted_at IS NOT NULL
   AND (o.accepted_at>=from_ms OR o.settled_at IS NULL)
$$;

-- Freezes what is bought and for how much. `offer` comes from purchaseOffer.
CREATE FUNCTION jobs.quote_check(team uuid,input jsonb,offer jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.check_order; who text; w uuid:=(input->>'site')::uuid; client uuid; available bigint;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 who:=(data.check_member(team,input->>'kind',true)).user_id;
 IF who IS NULL OR (w IS NOT NULL AND data.check_site(team,w,true) IS NULL) THEN RAISE insufficient_privilege; END IF;
 IF w IS NOT NULL THEN SELECT customer_id INTO client FROM app.workspace WHERE id=w; END IF;
 DELETE FROM jobs.check_order x WHERE x.organization_id=team AND x.actor=who AND x.state='quoted' AND x.expires_at<=at_ms;
 INSERT INTO jobs.check_order(organization_id,workspace_id,customer_id,epoch,actor,kind,input,extends,reuse,payer,channel,scope_key,
   price_version,eur_per_usd,external_usd,external_cents,maximum_cents,daily_cents,simulated,created_at,expires_at)
 SELECT team,w,client,i.epoch,who,input->>'kind',input,(offer->>'extends')::integer,
   ARRAY(SELECT jsonb_array_elements_text(coalesce(offer->'reuse','[]'::jsonb))),offer->>'payer',offer->>'channel',offer->>'scope',
   (offer->>'priceVersion')::integer,(offer->>'eurPerUsd')::numeric,(offer->>'externalUsd')::numeric,
   ceil((offer->>'externalUsd')::numeric*(offer->>'eurPerUsd')::numeric*100)::integer,
   (offer->>'maximumCents')::integer,(offer->>'dailyCents')::integer,(input->>'simulated')::boolean,at_ms,least((offer->>'expiresAt')::bigint,at_ms+900000)
 FROM app.installation i RETURNING * INTO o;
 -- The price on screen is the formula of the book and nothing else.
 IF o.maximum_cents<>billing.check_price(o,o.external_usd) THEN RAISE check_violation; END IF;
 IF NOT billing.test_profile() AND o.channel IS DISTINCT FROM coalesce(billing.sales_channel(app.service_mode()),'selfhost') THEN
   RAISE check_violation; END IF;
 available:=CASE WHEN o.payer='wallet' THEN coalesce((billing.purchase_funds(team,at_ms)->>'availableCents')::bigint,0)
   WHEN NOT o.simulated THEN billing.direct_remaining(w,team,client,o.daily_cents,at_ms) END;
 RETURN jsonb_build_object('id',o.id,'expiresAt',o.expires_at,'maximumCents',o.maximum_cents,'priceVersion',o.price_version,
   -- The balance, or what the limits of an own supplier account still allow.
   'availableCents',available,'affordable',coalesce(available>=billing.check_limit(o),true),
   'blocked',billing.purchase_block(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key));
END $$;

-- 'ok' with the number of the check, or the one reason why nothing was bought.
-- "account" is the scope of the supplier account in use now, NULL without one.
CREATE FUNCTION jobs.accept_check(team uuid,oid uuid,confirmed_cents integer,version integer,account text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.check_order; b billing.budget; bucket text; made jsonb; n integer; cid uuid; blocked text; module text;
 at_ms bigint; who text:=(SELECT p.actor FROM app.identity() p);
BEGIN
 -- Same order of locks as every purchase: account, order, budgets. New rows that refer to
 -- the account stay possible meanwhile. The customer needs no lock: a website changes
 -- its customer only under the wallet lock, so the comparison below stays true.
 PERFORM FROM billing.budget x WHERE x.kind='installation' ORDER BY x.id FOR UPDATE;
 PERFORM FROM auth."user" WHERE id=who FOR NO KEY UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR NO KEY UPDATE;
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=who FOR NO KEY UPDATE;
 SELECT * INTO o FROM jobs.check_order WHERE id=oid AND organization_id=team AND actor=who FOR UPDATE;
 IF NOT FOUND THEN
   IF (data.check_member(team,'links',true)).user_id IS NULL AND (data.check_member(team,'prompt',true)).user_id IS NULL
     THEN RAISE insufficient_privilege; END IF;
   -- Old offers are deleted. The person asks for the price again.
   RETURN jsonb_build_object('state','conflict'); END IF;
 IF (data.check_member(team,o.kind,true)).user_id IS NULL
   OR (o.workspace_id IS NOT NULL AND data.check_site(team,o.workspace_id,true) IS NULL) THEN RAISE insufficient_privilege; END IF;
 -- A second click opens the same check.
 IF o.state<>'quoted' THEN
   RETURN jsonb_build_object('state','ok','number',(SELECT c.number FROM data.domain_check c WHERE c.id=o.check_id)); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF o.expires_at<=at_ms OR confirmed_cents IS DISTINCT FROM o.maximum_cents OR version IS DISTINCT FROM o.price_version
   OR o.epoch<>(SELECT i.epoch FROM app.installation i)
   -- Another account never pays an older offer.
   OR o.scope_key IS DISTINCT FROM account
   -- The offer names the customer who pays. A website that moved needs a new one.
   OR (o.workspace_id IS NOT NULL AND o.customer_id IS DISTINCT FROM (SELECT a.customer_id FROM app.workspace a WHERE a.id=o.workspace_id))
   THEN RETURN jsonb_build_object('state','conflict'); END IF;
 blocked:=billing.purchase_lock(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key);
 IF blocked IS NOT NULL THEN RETURN jsonb_build_object('state','blocked','reason',blocked); END IF;
 -- Holds the lock of the supplier account until the order counts as well.
 IF o.payer='operator' AND NOT o.simulated
   AND billing.direct_remaining(o.workspace_id,team,o.customer_id,o.daily_cents,at_ms)<o.external_cents
   THEN RETURN jsonb_build_object('state','limit'); END IF;
 BEGIN
   IF o.payer='wallet' AND billing.purchase_reserve(team,billing.check_source(o.kind),o.id,who,o.maximum_cents,o.price_version,at_ms)<>'ok'
     THEN RAISE SQLSTATE 'CF002'; END IF;
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(o.workspace_id,team,o.customer_id,who) k ON k.id=x.id
     WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
     IF NOT billing.hold_counter(b,bucket,billing.check_limit(o)) THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.check_hold(order_id,budget,"window",amount) VALUES(o.id,b.id,bucket,billing.check_limit(o));
   END LOOP;
   IF o.extends IS NULL THEN
     made:=data.start_check(team,o.input||jsonb_build_object('purchase',o.id));
     cid:=(made->>'id')::uuid; n:=(made->>'number')::integer;
     -- What the preview promised for free must still be there. Otherwise the price is wrong.
     FOREACH module IN ARRAY o.reuse LOOP
       IF data.reuse_delivery(team,n,module) IS NULL THEN RAISE SQLSTATE 'CF003'; END IF;
     END LOOP;
   ELSE
     n:=o.extends; cid:=data.extend_check(team,n,o.input#>'{scope,modules}',o.id);
     IF cid IS NULL THEN RAISE SQLSTATE 'CF003'; END IF;
   END IF;
 EXCEPTION
   WHEN SQLSTATE 'CF001' THEN RETURN jsonb_build_object('state','limit');
   WHEN SQLSTATE 'CF002' THEN RETURN jsonb_build_object('state','balance');
   WHEN SQLSTATE 'CF003' THEN RETURN jsonb_build_object('state','conflict');
 END;
 UPDATE jobs.check_order SET state='accepted',accepted_at=at_ms,check_id=cid WHERE id=o.id;
 RETURN jsonb_build_object('state','ok','number',n);
END $$;

CREATE FUNCTION jobs.stop_check(team uuid,n integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check; m app.membership;
BEGIN
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n;
 IF NOT FOUND OR data.check_visible(c) IS NOT TRUE THEN RETURN NULL; END IF;
 m:=data.check_member(team,c.kind,true);
 -- The own check, or with the right to manage that of others.
 IF m.user_id IS NULL OR NOT (m.role IN ('owner','admin') OR m.level='manage' OR m.user_id=c.actor) THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.check_order SET stopped_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE id=c.purchase_id AND state='accepted' AND stopped_at IS NULL;
 RETURN FOUND;
END $$;

-- Open orders for the worker, and everything it needs to continue after a restart.
CREATE FUNCTION jobs.open_checks(size integer) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT id FROM jobs.check_order WHERE state='accepted' AND session_user IN ('cf_worker','cf_migrate') ORDER BY accepted_at,id LIMIT least(size,100)
$$;
CREATE FUNCTION jobs.read_check_order(oid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',o.id,'state',o.state,'kind',o.kind,'input',o.input,'scope',o.scope_key,'channel',o.channel,
   'simulated',o.simulated,'externalUsd',o.external_usd::text,'acceptedAt',o.accepted_at,'stopped',o.stopped_at IS NOT NULL,
   'check',(SELECT c.id FROM data.domain_check c WHERE c.id=o.check_id AND c.state='running'),
   'calls',coalesce((SELECT jsonb_agg(jsonb_build_object('id',k.id,'module',k.module,'step',k.step,'state',k.state,'sentAt',k.sent_at,
     'usd',coalesce(k.actual_usd,k.maximum_usd)::text) ORDER BY k.sent_at,k.step) FROM jobs.check_call k WHERE k.order_id=o.id),'[]'::jsonb),
   'pages',coalesce((SELECT jsonb_agg(jsonb_build_object('module',p.module,'page',p.page,'rows',p.rows,'total',p.total,'cursor',p.cursor)
     ORDER BY p.module,p.page) FROM data.domain_check_page p WHERE p.check_id=o.check_id),'[]'::jsonb))
 FROM jobs.check_order o WHERE o.id=oid AND session_user IN ('cf_worker','cf_migrate')
$$;

-- Asked right before a request leaves. 'send' names the id to send it under. Any other
-- answer ends the check, except 'wait': an earlier request is still open.
-- The worker may name the id itself, because the request carries it as its mark.
CREATE FUNCTION jobs.send_check(oid uuid,wanted text,step_no integer,usd numeric,mark uuid DEFAULT gen_random_uuid()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.check_order; spent numeric; call uuid; at_ms bigint;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO o FROM jobs.check_order WHERE id=oid FOR UPDATE;
 IF NOT FOUND OR o.state<>'accepted' OR usd IS NULL OR usd<=0 THEN RETURN jsonb_build_object('state','closed'); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF o.stopped_at IS NOT NULL THEN RETURN jsonb_build_object('state','cancelled'); END IF;
 IF at_ms>=o.accepted_at+86400000 THEN RETURN jsonb_build_object('state','expired'); END IF;
 -- Never twice, not even when the answer got lost. Only after a refusal stated at zero
 -- cost another try is certainly no second purchase, three in all.
 IF EXISTS(SELECT FROM jobs.check_call k WHERE k.order_id=oid AND k.module=wanted AND k.step=step_no AND NOT (k.state='refused' AND k.actual_usd=0))
   OR (SELECT count(*) FROM jobs.check_call k WHERE k.order_id=oid AND k.module=wanted AND k.step=step_no)>=3
   THEN RETURN jsonb_build_object('state','sent'); END IF;
 -- A list continues behind its last page. Answers of AI systems do not depend on each other.
 IF (CASE o.kind WHEN 'links' THEN EXISTS(SELECT FROM jobs.check_call k WHERE k.order_id=oid AND k.state='sent' AND k.module=wanted)
     ELSE (SELECT count(*) FROM jobs.check_call k WHERE k.order_id=oid AND k.state='sent')>=6 END)
   THEN RETURN jsonb_build_object('state','wait'); END IF;
 -- Only what was bought, for a check that still runs, while person and module are active.
 IF NOT EXISTS(SELECT FROM data.domain_check c JOIN app.organization g ON g.id=c.organization_id CROSS JOIN app.installation i
     JOIN app.membership m ON m.organization_id=o.organization_id AND m.user_id=o.actor AND m.active
       AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
     WHERE c.id=o.check_id AND c.state='running' AND i.epoch=o.epoch AND i.enabled AND NOT i.paused
       AND c.scope->'modules' @> jsonb_build_array(jsonb_build_object('module',wanted))
       AND NOT CASE c.kind WHEN 'links' THEN 'backlinks' ELSE 'visibility' END=ANY(i.disabled_modules||g.disabled_modules))
   THEN RETURN jsonb_build_object('state','access'); END IF;
 SELECT coalesce(sum(coalesce(k.actual_usd,k.maximum_usd)),0) INTO spent FROM jobs.check_call k WHERE k.order_id=oid;
 IF spent+usd>o.external_usd THEN RETURN jsonb_build_object('state','ceiling'); END IF;
 IF billing.purchase_lock(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key) IS NOT NULL THEN
   RETURN jsonb_build_object('state','blocked'); END IF;
 INSERT INTO jobs.check_call(id,order_id,module,step,maximum_usd,sent_at) VALUES(mark,oid,wanted,step_no,usd,at_ms) RETURNING id INTO call;
 RETURN jsonb_build_object('state','send','id',call);
END $$;

-- Stores the answer and its receipt together. Without a page the receipt still counts.
CREATE FUNCTION jobs.receive_check(call uuid,usd numeric,task_id text,page jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k jobs.check_call; o jobs.check_order; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO o FROM jobs.check_order x JOIN jobs.check_call y ON y.order_id=x.id WHERE y.id=call FOR UPDATE OF x;
 SELECT * INTO k FROM jobs.check_call WHERE id=call FOR UPDATE;
 IF NOT FOUND OR usd IS NULL THEN RETURN false; END IF;
 IF k.state='unresolved' AND k.actual_usd IS NULL THEN
   -- The reservation went back long ago. Only the operator learns the cost.
   UPDATE jobs.check_call SET actual_usd=usd,task=task_id WHERE id=call;
   RETURN true;
 END IF;
 IF k.state<>'sent' OR o.state<>'accepted' THEN RETURN false; END IF;
 IF page IS NOT NULL AND NOT data.store_check_page(o.check_id,k.module,
     1+(SELECT count(*) FROM data.domain_check_page p WHERE p.check_id=o.check_id AND p.module=k.module)::integer,
     page->'body',(page->>'rows')::integer,(page->>'total')::integer,page->>'cursor',page->'figures') THEN RAISE check_violation; END IF;
 UPDATE jobs.check_call SET state=CASE WHEN page IS NULL THEN 'refused' ELSE 'stored' END,actual_usd=usd,task=task_id,closed_at=at_ms WHERE id=call;
 RETURN true;
END $$;

-- One settlement over all receipts. NULL while an answer is open, at most for a day.
CREATE FUNCTION jobs.settle_check(oid uuid,outcome text,why text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.check_order; h record; spent numeric; useful numeric; charge integer; cost integer; at_ms bigint;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 -- Same order of locks as the purchase, so neither ever waits for the other in a circle.
 PERFORM FROM billing.budget WHERE kind='installation' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet w JOIN jobs.check_order x ON x.organization_id=w.organization_id
   WHERE x.id=oid AND x.payer='wallet' FOR UPDATE OF w;
 SELECT * INTO o FROM jobs.check_order WHERE id=oid FOR UPDATE;
 IF NOT FOUND OR o.state='quoted' THEN RETURN NULL; END IF;
 IF o.state='settled' THEN RETURN o.charged_cents; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE jobs.check_call SET state='unresolved',closed_at=at_ms WHERE order_id=oid AND state='sent' AND sent_at<=at_ms-86400000;
 IF EXISTS(SELECT FROM jobs.check_call WHERE order_id=oid AND state='sent') THEN RETURN NULL; END IF;
 SELECT coalesce(sum(k.actual_usd),0),coalesce(sum(k.actual_usd) FILTER (WHERE k.state='stored'),0) INTO spent,useful
 FROM jobs.check_call k WHERE k.order_id=oid AND k.state IN ('stored','refused');
 -- The organization pays what arrived. An answer lost or unreadable and everything above
 -- the agreed price is the loss of the operator, as with every other purchase.
 charge:=least(o.maximum_cents,billing.check_price(o,useful));
 IF o.payer='wallet' THEN PERFORM billing.purchase_settle(o.organization_id,billing.check_source(o.kind),o.id,charge,at_ms); END IF;
 o.charged_cents:=charge; o.supplier_usd:=spent; cost:=billing.check_cost(o);
 FOR h IN SELECT l.*,b.period FROM billing.check_hold l JOIN billing.budget b ON b.id=l.budget
   WHERE l.order_id=oid AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+cost
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.check_hold SET settled=true WHERE order_id=oid AND NOT settled;
 UPDATE jobs.check_order SET state='settled',settled_at=at_ms,charged_cents=charge,supplier_usd=spent WHERE id=oid;
 PERFORM data.finish_check(o.check_id,outcome,why);
 RETURN charge;
END $$;

-- What a preview shows beside the price: what the balance still allows and whether the
-- channel is open. Reading it reserves nothing.
CREATE FUNCTION jobs.check_terms(team uuid,wanted text,way text,scope text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (data.check_member(team,wanted,false)).user_id IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('mayBuy',(data.check_member(team,wanted,true)).user_id IS NOT NULL,
   'availableCents',CASE WHEN way<>'selfhost' THEN coalesce((billing.purchase_funds(team,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)->>'availableCents')::bigint,0) END,
   'blocked',billing.purchase_block(way,'dataforseo',billing.check_product(wanted),scope));
END $$;
-- A failure only the operator can fix: one entry in the activity per reason and day, and
-- the address for the mail. The same shape as jobs.market_notice.
CREATE FUNCTION jobs.check_notice(oid uuid,why text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.check_order; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); day_start bigint:=at_ms-at_ms%86400000;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO o FROM jobs.check_order x JOIN data.domain_check c ON c.id=x.check_id AND c.reason=why WHERE x.id=oid AND x.state='settled';
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('operator_notice:'||o.organization_id::text||':'||why));
 IF NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=o.organization_id
     AND e.action='operatorIssue' AND e.target=why AND e.at>=day_start) THEN
   INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,before,after)
   VALUES(o.organization_id,at_ms,'operatorIssue',o.actor,o.workspace_id::text,why,NULL,'market');
 END IF;
 RETURN jsonb_build_object('reason',why,'day',to_char(to_timestamp(day_start/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
   'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id));
END $$;

-- The answers a judgement reads. Only while the check runs.
CREATE FUNCTION jobs.check_answers(oid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('module',p.module,'body',p.body) ORDER BY p.module,p.page),'[]'::jsonb)
 FROM jobs.check_order o JOIN data.domain_check c ON c.id=o.check_id AND c.state='running' JOIN data.domain_check_page p ON p.check_id=c.id
 WHERE o.id=oid AND o.kind='brand' AND p.body IS NOT NULL AND session_user IN ('cf_worker','cf_migrate')
$$;
-- What a check cost so far, for the people who see it. An own account shows its purchase,
-- everybody else the price of the organization and never the purchase.
CREATE FUNCTION jobs.check_costs(team uuid,numbers integer[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(c.number,x.cost),'{}'::jsonb) FROM data.domain_check c CROSS JOIN LATERAL (
   SELECT jsonb_build_object('spentCents',sum(CASE WHEN o.state='settled' AND o.payer='wallet' THEN o.charged_cents
       ELSE least(billing.check_limit(o),CASE o.payer WHEN 'operator' THEN ceil(s.usd*o.eur_per_usd*100) ELSE billing.check_price(o,s.useful) END) END),
     'maximumCents',max(billing.check_limit(o)) FILTER (WHERE o.id=c.purchase_id)) AS cost
   FROM jobs.check_order o CROSS JOIN LATERAL (SELECT coalesce(sum(k.actual_usd),0) AS usd,coalesce(sum(k.actual_usd) FILTER (WHERE k.state='stored'),0) AS useful FROM jobs.check_call k
     WHERE k.order_id=o.id AND k.state IN ('stored','refused')) s
   WHERE o.check_id=c.id AND o.state<>'quoted' HAVING count(*)>0) x
 WHERE c.organization_id=team AND c.number=ANY(numbers) AND data.check_visible(c)
$$;

-- How an order ended, the same in every list. Only an own supplier account can stay unclear:
-- a customer of the balance never pays for an answer without a receipt.
CREATE FUNCTION jobs.check_result(o jobs.check_order) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN o.payer='operator' AND NOT o.simulated AND k.unclear THEN 'unclear' WHEN c.state='complete' THEN 'delivered'
   WHEN k.stored=0 THEN CASE WHEN o.stopped_at IS NULL THEN 'none' ELSE 'cancelled' END
   WHEN c.state IS NOT NULL OR k.missed OR o.stopped_at IS NOT NULL THEN 'partial' ELSE 'delivered' END
 FROM (SELECT count(*) FILTER(WHERE x.state='stored') AS stored,
     coalesce(bool_or(x.state='unresolved' AND x.actual_usd IS NULL),false) AS unclear,
     coalesce(bool_or(x.state<>'stored' AND x.actual_usd IS DISTINCT FROM 0),false) AS missed
   FROM jobs.check_call x WHERE x.order_id=o.id) k
 LEFT JOIN data.domain_check c ON c.id=o.check_id AND c.purchase_id=o.id
$$;

-- The spending report: one row per order, like every other purchase. A free check has no
-- website. Dollars appear only for an own supplier account, never beside a customer price.
CREATE FUNCTION billing.spending_checks(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.id,billing.check_product(o.kind),o.workspace_id,o.customer_id,o.actor,false,NULL::text,NULL::text,o.accepted_at,
   CASE WHEN o.settled_at<=as_of THEN o.settled_at END,
   jobs.check_result(o),
   NULL::text,NULL::bigint,d.direct,CASE WHEN d.direct THEN k.usd END,CASE WHEN d.direct THEN k.lost END
 FROM jobs.check_order o
 CROSS JOIN LATERAL (SELECT count(*) AS sent,coalesce(sum(x.actual_usd),0) AS usd,
     coalesce(sum(x.actual_usd) FILTER(WHERE x.state<>'stored'),0) AS lost
   FROM jobs.check_call x WHERE x.order_id=o.id) k
 CROSS JOIN LATERAL (SELECT o.payer='operator' AND NOT o.simulated AND k.sent>0 AS direct) d
 WHERE o.organization_id=team AND o.state<>'quoted' AND o.accepted_at<=as_of AND (o.settled_at>=from_ms OR o.settled_at IS NULL)
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL)
$$;
DO $$
DECLARE step jsonb; source text; steps constant jsonb:=jsonb_build_array(
 jsonb_build_array('billing.spending_rows(uuid,text,bigint)',
   $a$UNION ALL SELECT u.* FROM span s,billing.spending_usage(team,s.from_ms,as_of) u$a$,
   $b$UNION ALL SELECT u.* FROM span s,billing.spending_usage(team,s.from_ms,as_of) u
   UNION ALL SELECT c.* FROM span s,billing.spending_checks(team,s.from_ms,as_of) c$b$),
 -- The course of the month is only shown when it adds up to the counter of the limit.
 jsonb_build_array('billing.spending_month(uuid,bigint)',
   $a$SELECT s.settled_at,s.charged FROM cap JOIN billing.connect_sale s$a$,
   $b$SELECT o.settled_at,billing.check_cost(o) FROM cap JOIN jobs.check_order o ON o.organization_id=team AND o.settled_at>=cap.from_ms
     JOIN billing.check_hold h ON h.budget=cap.id AND h.order_id=o.id
   UNION ALL
   SELECT s.settled_at,s.charged FROM cap JOIN billing.connect_sale s$b$),
 -- Another way to buy only starts when nothing is open.
 jsonb_build_array('app.guard_service_mode()',
   $a$OR EXISTS(SELECT FROM billing.market_hold WHERE NOT settled)$a$,
   $b$OR EXISTS(SELECT FROM billing.market_hold WHERE NOT settled)
    OR EXISTS(SELECT FROM jobs.check_order WHERE state='accepted')$b$),
 -- The last check before money is reserved knows the product of an order from its own row.
 jsonb_build_array('billing.market_needs(uuid,uuid)',$a$-- next order of this source$a$,
   $b$UNION ALL SELECT 'dataforseo',billing.check_product(o.kind),o.scope_key,false
 FROM jobs.check_order o WHERE o.id=p_order AND o.organization_id=p_team AND billing.check_source(o.kind)='market'
 -- next order of this source$b$),
 jsonb_build_array('billing.visibility_needs(uuid,uuid)',$a$-- next order of this source$a$,
   $b$UNION ALL SELECT 'dataforseo',billing.check_product(o.kind),o.scope_key,false
 FROM jobs.check_order o WHERE o.id=p_order AND o.organization_id=p_team AND billing.check_source(o.kind)='visibility'
 -- next order of this source$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
   EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint),billing.installation_direct_spent(bigint),
 billing.check_commitment(jobs.check_order),billing.check_cost(jobs.check_order),jobs.check_result(jobs.check_order),billing.spending_checks(uuid,bigint,bigint)
 FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION billing.check_source(text),billing.check_product(text),billing.check_price(jobs.check_order,numeric),
 billing.check_limit(jobs.check_order),jobs.quote_check(uuid,jsonb,jsonb),jobs.accept_check(uuid,uuid,integer,integer,text),
 jobs.stop_check(uuid,integer),jobs.open_checks(integer),jobs.read_check_order(uuid),jobs.send_check(uuid,text,integer,numeric,uuid),
 jobs.receive_check(uuid,numeric,text,jsonb),jobs.settle_check(uuid,text,text),jobs.check_answers(uuid),jobs.check_costs(uuid,integer[]),
 jobs.check_terms(uuid,text,text,text),jobs.check_notice(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.quote_check(uuid,jsonb,jsonb),jobs.accept_check(uuid,uuid,integer,integer,text),jobs.stop_check(uuid,integer),
 jobs.check_costs(uuid,integer[]),jobs.check_terms(uuid,text,text,text) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.open_checks(integer),jobs.read_check_order(uuid),jobs.send_check(uuid,text,integer,numeric,uuid),
 jobs.receive_check(uuid,numeric,text,jsonb),jobs.settle_check(uuid,text,text),jobs.check_answers(uuid),
 jobs.check_notice(uuid,text) TO cf_worker;
-- A paid check only starts through its order.
REVOKE EXECUTE ON FUNCTION data.start_check(uuid,jsonb),data.extend_check(uuid,integer,jsonb,uuid),data.reuse_delivery(uuid,integer,text) FROM cf_app;
