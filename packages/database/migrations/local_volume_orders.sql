-- Orders for search volume of one town or region: preview, admission, dispatch, receipt
-- and storage. One order is one supplier task with up to 1000 keywords and one price.
-- It is sent once. Without an answer only the receipt search tells what happened.
-- Needs local_volume.sql, purchase_guard.sql and purchase_wallet_market.sql. The lists that
-- name every order table follow in local_volume_records.sql.
CREATE TABLE jobs.local_volume_order (
 id uuid PRIMARY KEY,                    -- also the tag at the supplier
 workspace_id uuid NOT NULL, organization_id uuid NOT NULL, customer_id uuid NOT NULL, epoch uuid NOT NULL,
 actor text NOT NULL, session_hash text NOT NULL, access_stamp text NOT NULL, modules_stamp text NOT NULL,
 scope_key text NOT NULL,                -- the supplier account, only as a hash
 market text NOT NULL, language text NOT NULL, place integer NOT NULL REFERENCES data.market_place(code),
 phrases jsonb NOT NULL,                 -- the frozen, ordered list [{key,phrase}]
 ordered integer NOT NULL CHECK (ordered BETWEEN 1 AND 1000), -- stays after an erasure, a receipt is compared with it
 plan jsonb NOT NULL                     -- channel, tariff, rate, markup and maximum. Never keywords or places
  CHECK ((jsonb_typeof(plan->'simulated')='boolean') IS TRUE),
 state text NOT NULL CHECK (state IN ('quoted','queued','sending','unresolved','complete','lost','failed','cancelled')),
 price integer NOT NULL CHECK (price BETWEEN 0 AND 1000), price_version integer NOT NULL,
 created_at bigint NOT NULL, expires_at bigint NOT NULL,
 accepted_at bigint, send_by bigint,     -- 30 minutes after the acceptance. Then failed as expired, money free
 sent_at bigint, settled_at bigint,      -- unresolved: settled after 24 hours, the state stays
 tried_at bigint[] NOT NULL DEFAULT '{}', -- every call. A certain refusal empties sent_at, never tried_at
 next_check_at bigint,                   -- set while something is still awaited, also a receipt
 cancelled_at bigint, cancelled_by text,
 generation integer NOT NULL DEFAULT 0, lease_until bigint,
 charged integer,                        -- NULL: cost unknown
 receipt jsonb,                          -- taskId, externalUsd, chargedCents. Never keywords or places
 failure text CONSTRAINT local_volume_failure CHECK (failure IN ('tariff','balance','rates','account','busy','expired','revoked','rejected')),
 delivered integer NOT NULL DEFAULT 0,   -- stored results, also 'none' and 'omitted'
 without_value integer NOT NULL DEFAULT 0, only_similar integer NOT NULL DEFAULT 0, -- of these 'none' and 'omitted'
 undelivered integer NOT NULL DEFAULT 0, -- ordered without exactly one row in the answer
 ignored integer NOT NULL DEFAULT 0,     -- foreign and repeated rows of the answer
 answer text CHECK (octet_length(answer)<=8388608), -- only a paid answer we could not read, 30 days
 answer_tried_at bigint,                 -- the last free attempt to read it
 delivered_at bigint,                    -- values stored after the settlement, see jobs.local_volume_overlap
 CHECK (jsonb_typeof(phrases)='array' AND jsonb_array_length(phrases) IN (0,ordered)), -- 0 only after an erasure
 CHECK (charged IS NULL OR charged BETWEEN 0 AND price),
 CHECK ((state='failed')=(failure IS NOT NULL)),
 CHECK ((accepted_at IS NULL)=(send_by IS NULL)),
 CHECK ((state='quoted')=(accepted_at IS NULL)),
 CHECK (state<>'quoted' OR (sent_at IS NULL AND settled_at IS NULL)),
 CHECK (state NOT IN ('sending','unresolved','complete','lost') OR sent_at IS NOT NULL),
 CHECK (state NOT IN ('complete','lost','failed','cancelled') OR (settled_at IS NOT NULL AND charged IS NOT NULL)),
 CHECK (state NOT IN ('failed','cancelled') OR (sent_at IS NULL AND charged=0)),
 CHECK (cardinality(tried_at)<=3 AND (sent_at IS NULL OR cardinality(tried_at)>0)),
 CHECK (answer IS NULL OR state IN ('unresolved','lost')),
 -- Open and accepted always has a next date, never after its deadline. Otherwise it would never end.
 CHECK (accepted_at IS NOT NULL OR next_check_at IS NULL),
 CHECK (accepted_at IS NULL OR settled_at IS NOT NULL
   OR (next_check_at IS NOT NULL AND next_check_at<=coalesce(sent_at+86400000,send_by))),
 CHECK (state NOT IN ('complete','lost','failed','cancelled') OR next_check_at IS NULL)
);
-- One order per website, place and language while it waits or is on its way, which takes seconds.
-- Another website of the customer buys for itself, it would not get the values otherwise.
-- Once unresolved only its own keywords stay blocked, see jobs.local_volume_overlap.
CREATE UNIQUE INDEX local_volume_open ON jobs.local_volume_order(workspace_id,market,language,place)
 WHERE state IN ('queued','sending');
CREATE INDEX local_volume_due ON jobs.local_volume_order(next_check_at) WHERE next_check_at IS NOT NULL;
CREATE INDEX local_volume_rate ON jobs.local_volume_order(scope_key,accepted_at) WHERE accepted_at IS NOT NULL;
CREATE INDEX local_volume_answer ON jobs.local_volume_order(answer_tried_at) WHERE answer IS NOT NULL;
CREATE INDEX local_volume_site ON jobs.local_volume_order(workspace_id,created_at DESC);
CREATE INDEX local_volume_team ON jobs.local_volume_order(organization_id,accepted_at) WHERE accepted_at IS NOT NULL;
CREATE UNIQUE INDEX local_volume_task ON jobs.local_volume_order((receipt->>'taskId')) WHERE receipt IS NOT NULL;
CREATE TABLE billing.local_volume_hold (
 order_id uuid NOT NULL REFERENCES jobs.local_volume_order(id) ON DELETE CASCADE,
 budget uuid NOT NULL, "window" text NOT NULL, amount integer NOT NULL CHECK (amount>=0),
 settled boolean NOT NULL DEFAULT false,
 PRIMARY KEY (order_id,budget),
 FOREIGN KEY (budget,"window") REFERENCES billing.counter(budget,"window")
);
ALTER TABLE jobs.local_volume_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.local_volume_order FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.local_volume_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.local_volume_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.local_volume_order TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.local_volume_hold TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.local_volume_order,billing.local_volume_hold FROM PUBLIC,cf_app,cf_worker;

-- The keywords of this order that are also in another order of the website, which is still open or
-- was settled after since. Preview: since NULL. Acceptance: since is the creation of the preview, so
-- two previews never buy the same one after the other, not even after 'lost'. delivered_at counts as
-- well: a late reading between preview and acceptance already brought the values.
CREATE FUNCTION jobs.local_volume_overlap(j jobs.local_volume_order,since bigint) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(array_agg(DISTINCT x->>'key'),'{}') FROM jobs.local_volume_order o
 CROSS JOIN LATERAL jsonb_array_elements(o.phrases) x
 WHERE o.workspace_id=j.workspace_id AND o.market=j.market AND o.language=j.language AND o.place=j.place
   AND o.id<>j.id AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR (greatest(o.settled_at,o.delivered_at)>=since AND o.state IN ('complete','lost','unresolved')))
   AND x->>'key' IN (SELECT y->>'key' FROM jsonb_array_elements(j.phrases) y)
$$;
-- How long an order waits. One rule for the search of due orders and for the claim.
CREATE FUNCTION jobs.local_volume_deadline(sent bigint,send_by bigint,settled bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN settled IS NULL THEN coalesce(sent+86400000,send_by) ELSE sent+2592000000 END
$$;

-- What the last check before money is reserved asks for (purchase_guard.sql).
CREATE FUNCTION billing.local_volume_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'dataforseo'::text,'localKeywordMetrics'::text,o.scope_key,false
 FROM jobs.local_volume_order o WHERE o.id=p_order AND o.organization_id=p_team
 -- next order of this source
$$;
-- Why the balance cannot pay this order now. NULL: it can, or the own account pays.
CREATE FUNCTION billing.local_volume_lock(j jobs.local_volume_order) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.plan ? 'wallet'
   THEN billing.purchase_lock(j.plan#>>'{wallet,channel}','dataforseo','localKeywordMetrics',j.scope_key) END
$$;
-- The price on screen is the formula of the book and nothing else. The balance pays only in the
-- channel this installation sells in, the own account only where the operator hosts it.
CREATE FUNCTION billing.local_volume_terms(plan jsonb,price integer,scope_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(scope_key=plan->>'scope' AND price=(plan->>'maximumCents')::integer AND price BETWEEN 1 AND 1000
   AND price=billing.market_charge(plan,(plan#>>'{pricing,externalUsd}')::numeric)
   AND CASE WHEN (plan->>'simulated')::boolean THEN billing.test_profile() AND NOT plan ? 'wallet'
     WHEN plan ? 'wallet' THEN plan->>'channel'=plan#>>'{wallet,channel}' AND plan#>>'{wallet,channel}' IN ('cloud','connect')
       AND plan->'wallet'=jsonb_build_object('channel',plan#>'{wallet,channel}',
         'markupPercent',billing.channel_markup(plan#>>'{wallet,channel}'))
       AND (billing.test_profile() OR plan#>>'{wallet,channel}'=billing.sales_channel(app.service_mode()))
     ELSE plan->>'channel'='selfhost' AND (billing.test_profile() OR app.service_mode()='selfhost') END,false)
$$;
-- What an order cost against the limits. A wallet pays nothing for an answer that never arrived.
CREATE FUNCTION billing.local_volume_cost(o jobs.local_volume_order) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(o.charged,CASE WHEN billing.market_wallet(o.plan) THEN 0 ELSE o.price END)
$$;

CREATE FUNCTION billing.local_volume_reserve(j jobs.local_volume_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; bucket text; check_ms bigint;
BEGIN
 IF j.state IS DISTINCT FROM 'quoted' OR j.accepted_at IS NOT NULL THEN RAISE check_violation; END IF;
 IF NOT billing.local_volume_terms(j.plan,j.price,j.scope_key) OR billing.local_volume_lock(j) IS NOT NULL THEN RETURN false; END IF;
 IF billing.market_wallet(j.plan) AND NOT billing.wallet_reserve(j.organization_id,'local_volume',j.id,j.actor,
   j.price,j.price,j.price_version,at_ms) THEN RETURN false; END IF;
 FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) k ON k.id=x.id
   WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   IF NOT billing.hold_counter(b,bucket,j.price) THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.local_volume_hold(order_id,budget,"window",amount) VALUES(j.id,b.id,bucket,j.price);
 END LOOP;
 -- Waiting for a budget lock must not extend an expired preview.
 check_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.expires_at<=check_ms OR j.created_at/86400000<>check_ms/86400000 THEN RAISE SQLSTATE 'CF001'; END IF;
 RETURN true;
EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN false;
END $$;
-- capture is what the wallet pays, cost what counts against the limits.
CREATE FUNCTION billing.local_volume_settle(j jobs.local_volume_order,capture integer,cost integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF j.accepted_at IS NULL OR j.settled_at IS NOT NULL OR (capture BETWEEN 0 AND j.price AND cost BETWEEN 0 AND j.price) IS NOT TRUE
   OR (capture+cost>0 AND j.sent_at IS NULL) THEN RAISE check_violation; END IF;
 IF billing.market_wallet(j.plan) AND NOT billing.wallet_settle(j.organization_id,'local_volume',j.id,capture,at_ms)
   THEN RAISE check_violation; END IF;
 FOR h IN SELECT l.*,b.period FROM billing.local_volume_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+CASE WHEN h.period='parallel' THEN 0 ELSE cost END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.local_volume_hold SET settled=true WHERE order_id=j.id AND NOT settled;
END $$;

CREATE FUNCTION jobs.local_volume_available(w uuid,team uuid,customer uuid,who text,plan jsonb,at_ms bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN greatest(0,least(billing.market_remaining(w,team,customer,who,at_ms),
   CASE WHEN billing.market_wallet(plan) THEN coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0)
     ELSE billing.direct_remaining(w,team,customer,(plan->>'dailyBudgetCents')::bigint,at_ms) END));
END $$;

-- Whether this account may not sell the product here at all. Asked before anything is offered.
CREATE FUNCTION jobs.local_volume_closed(plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 -- Data bought at Crawl Foundry has no such product yet, and its orders would miss their link.
 SELECT app.supply_source('data') IS NOT DISTINCT FROM 'connect'
   OR billing.local_volume_terms(plan,(plan->>'maximumCents')::integer,plan->>'scope') IS NOT TRUE
   OR (plan ? 'wallet' AND billing.purchase_block(plan#>>'{wallet,channel}','dataforseo','localKeywordMetrics',
     plan->>'scope') IS NOT NULL)
$$;

-- Freezes what would be bought. terms: {plan,market,language,place,refresh,phrases:[{key,phrase}]} with
-- the most searched keyword first. Everything known is free, then no order exists and id is null.
-- Keywords in open orders are left out and named.
CREATE FUNCTION jobs.offer_local_volume(w uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); plan jsonb:=terms->'plan'; at_ms bigint; expiry bigint;
 left_cents bigint; short text; busy boolean:=false;
 j jobs.local_volume_order; blocked text[]; waiting jsonb; stored integer:=0; since bigint; rest integer; asked integer:=jsonb_array_length(terms->'phrases');
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_purchase(w);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 expiry:=least(at_ms+300000,(plan->>'validUntil')::bigint);
 IF (asked BETWEEN 1 AND 10000 AND expiry>at_ms) IS NOT TRUE
   OR (SELECT count(DISTINCT x->>'key') FROM jsonb_array_elements(terms->'phrases') x)<>asked
   THEN RAISE check_violation; END IF;
 IF NOT EXISTS(SELECT FROM data.market_place p WHERE p.code=(terms->>'place')::integer AND p.country=terms->>'market'
   AND p.volume AND p.retired_at IS NULL) THEN RETURN '{"error":"place"}'::jsonb; END IF;
 SELECT gen_random_uuid(),w,team,s.customer_id,app.config('epoch')::uuid,who,app.session_digest(),app.config('stamp'),
   app.module_stamp(team),plan->>'scope',terms->>'market',terms->>'language',(terms->>'place')::integer,terms->'phrases'
   INTO STRICT j.id,j.workspace_id,j.organization_id,j.customer_id,j.epoch,j.actor,j.session_hash,j.access_stamp,
   j.modules_stamp,j.scope_key,j.market,j.language,j.place,j.phrases
   FROM app.workspace s WHERE s.id=w AND s.organization_id=team;
 IF NOT (terms->>'refresh')::boolean THEN
   SELECT count(*),min(v.measured_at) INTO stored,since FROM jsonb_array_elements(j.phrases) x
     JOIN data.local_volume v ON v.workspace_id=w AND v.market=j.market AND v.language=j.language AND v.place=j.place
       AND v.key=x->>'key' AND v.measured_at>at_ms-2592000000;
 END IF;
 blocked:=jobs.local_volume_overlap(j,NULL);
 SELECT coalesce(jsonb_agg(x->>'phrase' ORDER BY n) FILTER(WHERE n<=20),'[]') INTO waiting
   FROM (SELECT x,row_number() OVER (ORDER BY o) AS n FROM jsonb_array_elements(j.phrases) WITH ORDINALITY l(x,o)
     WHERE x->>'key'=ANY(blocked)) b;
 -- Cut to one order only here, so an order without an answer never blocks the keywords behind its own.
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',x->>'key','phrase',x->>'phrase') ORDER BY n) FILTER(WHERE n<=1000),'[]'),
   greatest(count(*)-1000,0) INTO j.phrases,rest
   FROM (SELECT x,row_number() OVER (ORDER BY o) AS n FROM jsonb_array_elements(j.phrases) WITH ORDINALITY l(x,o)
   WHERE NOT x->>'key'=ANY(blocked) AND ((terms->>'refresh')::boolean OR NOT EXISTS(SELECT FROM data.local_volume v
     WHERE v.workspace_id=w AND v.market=j.market AND v.language=j.language AND v.place=j.place
       AND v.key=x->>'key' AND v.measured_at>at_ms-2592000000))) b;
 j.ordered:=jsonb_array_length(j.phrases);
 IF j.ordered>0 THEN
   j.plan:=plan; j.price:=(plan->>'maximumCents')::integer; j.price_version:=(plan->>'priceVersion')::integer;
   IF jobs.local_volume_closed(plan) THEN RETURN '{"error":"closed"}'::jsonb; END IF;
   DELETE FROM jobs.local_volume_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
   IF (SELECT count(*) FROM jobs.local_volume_order WHERE workspace_id=w AND actor=who AND state='quoted')>=30
     THEN RETURN '{"error":"quotes_open"}'::jsonb; END IF;
   INSERT INTO jobs.local_volume_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
      modules_stamp,scope_key,market,language,place,phrases,ordered,plan,state,price,price_version,created_at,expires_at)
   VALUES(j.id,w,team,j.customer_id,j.epoch,who,j.session_hash,j.access_stamp,j.modules_stamp,j.scope_key,j.market,j.language,
      j.place,j.phrases,j.ordered,plan,'quoted',j.price,j.price_version,at_ms,expiry);
   -- Why it could not be confirmed right now: money, or an order for this place that is not done.
   left_cents:=jobs.local_volume_available(w,team,j.customer_id,who,plan,at_ms);
   IF left_cents<j.price THEN
     short:=CASE WHEN billing.market_wallet(plan)
       AND coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0)<j.price THEN 'balance' ELSE 'limit' END;
   END IF;
   busy:=EXISTS(SELECT FROM jobs.local_volume_order o WHERE o.workspace_id=w AND o.market=j.market AND o.language=j.language
     AND o.place=j.place AND o.state IN ('queued','sending'));
 END IF;
 RETURN jsonb_build_object('id',CASE WHEN j.ordered>0 THEN j.id END,'ordered',j.ordered,'stored',stored,'storedSince',since,
   'waiting',cardinality(blocked),'waitingPhrases',waiting,'rest',rest,'maximumCents',coalesce(j.price,0),'expiresAt',expiry,
   'availableCents',left_cents,'short',short,'busy',busy);
END $$;

-- The same confirmation twice answers the same order. Pattern: jobs.lock_market_request.
CREATE FUNCTION jobs.lock_local_volume_request(w uuid,oid uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.config('actor'); team uuid:=app.config('org')::uuid; prior jobs.request; j jobs.local_volume_order;
BEGIN
 SELECT o.* INTO j FROM jobs.local_volume_order o JOIN app.workspace a ON a.id=w AND a.customer_id=o.customer_id
   WHERE o.id=oid AND o.workspace_id=w AND o.actor=who AND o.organization_id=team AND o.epoch=app.config('epoch')::uuid;
 IF NOT FOUND OR app.module_site('keywords',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true' OR fingerprint !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 INSERT INTO jobs.request(organization_id,actor,command,key,hash) VALUES(team,'user:'||who,'local_volume.order',oid,fingerprint)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT prior FROM jobs.request r
   WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='local_volume.order' AND r.key=oid FOR UPDATE;
 IF prior.hash IS DISTINCT FROM fingerprint OR (prior.operation_id IS NOT NULL AND prior.operation_id<>oid)
   THEN RETURN NULL; END IF;
 PERFORM set_config('cf.local_volume_request',oid::text,true);
 RETURN jsonb_build_object('plan',j.plan,'replay',prior.operation_id IS NOT NULL,'denied',prior.rejected);
END $$;

-- Lock order of lock_order_payers.sql. app.supply_source is read after billing.direct_remaining, which
-- holds the lock a change of the source needs. The caller queues the delivery in this transaction.
CREATE FUNCTION jobs.accept_local_volume(w uuid,confirmed jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); oid uuid:=(confirmed->>'id')::uuid;
 j jobs.local_volume_order; at_ms bigint; available bigint;
BEGIN
 IF app.config('local_volume_request') IS DISTINCT FROM oid::text OR oid IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM jobs.request r WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='local_volume.order'
   AND r.key=oid AND NOT r.rejected AND r.operation_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.local_volume_order WHERE id=oid AND workspace_id=w AND organization_id=team AND actor=who;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM billing.lock_parents(w,team,j.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_purchase(w);
 SELECT * INTO j FROM jobs.local_volume_order WHERE id=oid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR j.state<>'quoted' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=at_ms
   OR j.created_at/86400000<>at_ms/86400000
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR confirmed IS DISTINCT FROM (jsonb_build_object('id',j.id,'confirmed',true,
      'priceVersion',j.price_version,'maximumCents',j.price) ||
      CASE WHEN billing.market_wallet(j.plan) THEN '{}'::jsonb
        ELSE jsonb_build_object('externalUsd',j.plan#>>'{pricing,externalUsd}') END)
   OR NOT EXISTS(SELECT FROM data.market_place p WHERE p.code=j.place AND p.volume AND p.retired_at IS NULL)
   OR EXISTS(SELECT FROM jobs.local_volume_order o WHERE o.workspace_id=w AND o.market=j.market AND o.language=j.language
      AND o.place=j.place AND o.state IN ('queued','sending'))
   OR cardinality(jobs.local_volume_overlap(j,j.created_at))>0
   THEN RETURN 'conflict'; END IF;
 available:=jobs.local_volume_available(w,team,j.customer_id,who,j.plan,at_ms);
 IF app.supply_source('data') IS NOT DISTINCT FROM 'connect' THEN RETURN 'conflict'; END IF;
 IF available<j.price OR NOT billing.local_volume_reserve(j,at_ms) THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='local_volume.order' AND key=oid;
   RETURN 'denied';
 END IF;
 UPDATE jobs.local_volume_order SET state='queued',accepted_at=at_ms,send_by=at_ms+1800000,next_check_at=at_ms WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='local_volume.order' AND key=oid;
 RETURN 'accepted';
END $$;

-- No accepted order without its money and its delivery, whoever writes the row.
CREATE FUNCTION jobs.check_local_volume_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF billing.local_volume_terms(NEW.plan,NEW.price,NEW.scope_key) IS NOT TRUE
 OR billing.market_wallet(NEW.plan) IS DISTINCT FROM EXISTS(SELECT FROM billing.ledger_event e
   WHERE e.organization_id=NEW.organization_id AND e.source='local_volume' AND e.source_id=NEW.id
     AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version AND e.beneficiary=NEW.actor)
 OR EXISTS(SELECT FROM billing.applies(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.actor) b
   WHERE b.unit='cents' AND NOT EXISTS(SELECT FROM billing.local_volume_hold h
     WHERE h.order_id=NEW.id AND h.budget=b.id AND NOT h.settled AND h.amount=NEW.price
       AND h."window"=CASE b.period WHEN 'daily' THEN (NEW.accepted_at/86400000)::text ELSE b.period END))
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='local-volume-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved local volume order' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER local_volume_admission AFTER UPDATE ON jobs.local_volume_order
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.check_local_volume_admission();

-- Asked again right before sending. A sent order is delivered in any case.
CREATE FUNCTION jobs.local_volume_allowed(j jobs.local_volume_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF billing.local_volume_lock(j) IS NOT NULL
   OR NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,j.price)
   OR jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
     AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit')) FOR SHARE OF m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
     AND j.modules_stamp=app.module_stamp(p.org)
     AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules));
END $$;

-- After a restore only settled orders of the former epoch are still looked at, to find a receipt or
-- to end the search. fence NULL: the claim itself.
CREATE FUNCTION jobs.lock_local_volume(oid uuid,fence integer) RETURNS jobs.local_volume_order
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.local_volume_order o WHERE o.id=oid AND o.next_check_at IS NOT NULL
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL);
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.local_volume_order o WHERE o.id=oid AND o.next_check_at IS NOT NULL
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL) FOR UPDATE;
 IF NOT FOUND OR (fence IS NOT NULL AND (j.generation<>fence
    OR coalesce(j.lease_until,0)<=extract(epoch FROM clock_timestamp())*1000)) THEN RETURN NULL; END IF;
 RETURN j;
END $$;

-- The only end of an order that was not settled yet. proof NULL and sent: nobody knows the cost.
CREATE FUNCTION jobs.close_local_volume(j jobs.local_volume_order,status text,why text,proof jsonb,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE wallet boolean:=billing.market_wallet(j.plan); cents integer:=coalesce((proof->>'chargedCents')::integer,0); cost integer;
BEGIN
 cost:=CASE WHEN status='unresolved' THEN CASE WHEN wallet THEN 0 ELSE j.price END
   WHEN status='complete' OR NOT wallet THEN cents ELSE 0 END;
 PERFORM billing.local_volume_settle(j,CASE WHEN wallet THEN cost ELSE 0 END,cost,at_ms);
 UPDATE jobs.local_volume_order SET state=status,failure=why,receipt=proof,settled_at=at_ms,lease_until=NULL,
   charged=CASE WHEN status<>'unresolved' THEN cost END,
   next_check_at=CASE WHEN status='unresolved' THEN at_ms+3600000 END WHERE id=j.id AND settled_at IS NULL;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
 PERFORM pg_notify('cf_changes','');
END $$;

-- Finds throttled, interrupted and open orders, at the start and then regularly. pg-boss alone repeats
-- twice at most. The first part knows no account: what ran out ends also after the supplier account was
-- changed or removed. The second is the rest of the own account, purchases before late receipts.
CREATE FUNCTION jobs.local_volume_due(profile text) RETURNS TABLE(id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH due AS NOT MATERIALIZED (
   SELECT o.id,o.next_check_at,o.scope_key,o.settled_at,
     jobs.local_volume_deadline(o.sent_at,o.send_by,o.settled_at) AS deadline
   FROM jobs.local_volume_order o WHERE (o.settled_at IS NOT NULL OR o.epoch=app.config('epoch')::uuid)
     AND o.next_check_at<=at_ms AND coalesce(o.lease_until,0)<=at_ms
 )
 (SELECT d.id FROM due d WHERE d.deadline<=at_ms ORDER BY d.next_check_at,d.id LIMIT 16)
 UNION ALL
 (SELECT d.id FROM due d WHERE d.scope_key=profile AND d.deadline>at_ms
  ORDER BY d.settled_at IS NOT NULL,d.next_check_at,d.id LIMIT 16);
END $$;

-- Takes one order for 90 seconds, or ends it when its time is up. profile NULL never sends or looks up.
CREATE FUNCTION jobs.claim_local_volume(oid uuid,profile text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; at_ms bigint; deadline bigint; turn bigint;
BEGIN
 j:=jobs.lock_local_volume(oid,NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.id IS NULL OR j.lease_until>at_ms OR j.next_check_at>at_ms THEN RETURN NULL; END IF;
 deadline:=jobs.local_volume_deadline(j.sent_at,j.send_by,j.settled_at);
 IF deadline<=at_ms THEN
   IF j.settled_at IS NOT NULL THEN
     UPDATE jobs.local_volume_order SET next_check_at=NULL,lease_until=NULL,answer=NULL WHERE id=oid;
     UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
     PERFORM pg_notify('cf_changes','');
   ELSIF j.sent_at IS NOT NULL THEN PERFORM jobs.close_local_volume(j,'unresolved',NULL,NULL,at_ms);
   ELSE PERFORM jobs.close_local_volume(j,'failed','expired',NULL,at_ms); END IF;
   RETURN NULL;
 END IF;
 IF j.sent_at IS NULL AND jobs.local_volume_allowed(j) IS NOT TRUE THEN
   PERFORM jobs.close_local_volume(j,'failed','revoked',NULL,at_ms);
   RETURN NULL;
 END IF;
 IF profile IS DISTINCT FROM j.scope_key THEN
   UPDATE jobs.local_volume_order SET next_check_at=least(deadline,at_ms+60000) WHERE id=oid;
   RETURN NULL;
 END IF;
 IF j.sent_at IS NULL THEN
   turn:=jobs.supplier_turn(oid,j.accepted_at,at_ms);
   IF turn=0 THEN PERFORM jobs.close_local_volume(j,'failed','busy',NULL,at_ms); RETURN NULL; END IF;
   IF turn IS NOT NULL THEN
     UPDATE jobs.local_volume_order SET next_check_at=least(send_by,turn) WHERE id=oid;
     RETURN NULL;
   END IF;
 END IF;
 UPDATE jobs.local_volume_order SET state=CASE WHEN sent_at IS NULL THEN 'queued' ELSE 'unresolved' END,
   generation=generation+1,lease_until=least(deadline,at_ms+90000),next_check_at=least(deadline,at_ms+90000)
   WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('id',oid,'generation',j.generation,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'plan',j.plan,'market',j.market,'language',j.language,
   'place',j.place,'ordered',j.ordered,'sentAt',j.sent_at,'phrases',CASE WHEN j.sent_at IS NULL THEN j.phrases ELSE '[]'::jsonb END);
END $$;

-- At most ten calls per minute and account, across processes. The supplier allows twelve. Every try
-- counts, also a refused one. An order is sent within 30 minutes of its acceptance, that bounds the search.
CREATE FUNCTION jobs.local_volume_slot(account text,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('local-volume-rate:'||account,0));
 RETURN (SELECT count(*) FROM jobs.local_volume_order o CROSS JOIN LATERAL unnest(o.tried_at) t
   WHERE o.scope_key=account AND o.accepted_at>at_ms-1860000 AND t>at_ms-60000)<10;
END $$;
-- True exactly once per try: sent_at is stored before the call leaves.
CREATE FUNCTION jobs.dispatch_local_volume(oid uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_local_volume(oid,fence);
 IF j.id IS NULL OR j.sent_at IS NOT NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF jobs.local_volume_allowed(j) IS NOT TRUE THEN
   PERFORM jobs.close_local_volume(j,'failed','revoked',NULL,at_ms);
   RETURN false;
 END IF;
 IF j.send_by<=at_ms THEN PERFORM jobs.close_local_volume(j,'failed','expired',NULL,at_ms); RETURN false; END IF;
 IF NOT jobs.local_volume_slot(j.scope_key,at_ms) THEN
   UPDATE jobs.local_volume_order SET lease_until=NULL,next_check_at=least(send_by,at_ms+10000) WHERE id=oid;
   RETURN false;
 END IF;
 -- The lease ended with send_by at the latest. A paid answer needs its full time from here.
 UPDATE jobs.local_volume_order SET state='sending',sent_at=at_ms,tried_at=tried_at||at_ms,
   lease_until=at_ms+90000,next_check_at=at_ms+90000 WHERE id=oid;
 RETURN true;
END $$;

-- The receipt this order may be settled with. The amount is computed here, never by the caller, and is
-- never above the confirmed maximum. One supplier task pays for one order only.
CREATE FUNCTION jobs.local_volume_receipt(j jobs.local_volume_order,evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE usd text:=evidence->>'externalUsd'; task text:=evidence->>'taskId';
BEGIN
 IF (evidence=jsonb_build_object('taskId',task,'externalUsd',usd) AND usd ~ '^(0|[1-9][0-9]{0,8})([.][0-9]{1,18})?$'
   AND pg_input_is_valid(task,'uuid') AND task::uuid::text=task
   AND task<>'00000000-0000-0000-0000-000000000000') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('market-receipt:'||task,0));
 IF EXISTS(SELECT FROM jobs.local_volume_order o WHERE o.id<>j.id AND o.receipt->>'taskId'=task)
   THEN RAISE insufficient_privilege; END IF;
 RETURN evidence||jsonb_build_object('chargedCents',least(j.price,billing.market_charge(j.plan,usd::numeric)));
END $$;

-- The only way into data.local_volume, for jobs.save_local_volume and the later reading. rows:
-- [{key,volume,competition,cpc,trend,spelled,unread}], unread: this row could not be used and counts as
-- undelivered, never as 'none' or 'omitted'. measured_at is the time of sending, a newer value is
-- never overwritten. The caller holds the locks and checked organization, customer and website.
CREATE FUNCTION jobs.store_local_volume(j jobs.local_volume_order,rows jsonb,
 OUT delivered integer,OUT undelivered integer,OUT ignored integer,OUT without_value integer,OUT only_similar integer)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH ordered AS MATERIALIZED (
  SELECT x->>'key' AS key,x->>'phrase' AS phrase,data.volume_phrase(x->>'phrase',j.language) AS kin,
   data.volume_phrase(x->>'phrase','simple') AS whole
  FROM jsonb_array_elements(j.phrases) x),
 answered AS MATERIALIZED (
  SELECT r.*,count(*) OVER (PARTITION BY r.key) AS copies
  FROM jsonb_to_recordset(rows) r(key text,volume bigint,competition smallint,cpc integer,trend jsonb,spelled text,
   unread boolean)),
 single AS MATERIALIZED (
  SELECT o.key,o.phrase,o.kin,o.whole,a.volume,a.spelled,
   CASE WHEN a.volume IS NOT NULL THEN a.competition END AS competition,
   CASE WHEN a.volume IS NOT NULL THEN a.cpc END AS cpc,
   CASE WHEN a.volume IS NOT NULL THEN coalesce(a.trend,'[]') ELSE '[]' END AS trend
  FROM ordered o JOIN answered a ON a.key=o.key AND a.copies=1 AND a.unread IS NOT TRUE),
 -- No row of its own, but Google answered a similar spelling.
 omitted AS MATERIALIZED (
  SELECT o.key,o.kin FROM ordered o WHERE NOT EXISTS (SELECT FROM answered a WHERE a.key=o.key)
   AND EXISTS (SELECT FROM single s WHERE (s.kin=o.kin OR s.whole=o.whole)
     AND data.volume_alike(s.phrase,o.phrase,j.language))),
 result AS (
  SELECT key,CASE WHEN volume IS NULL THEN 'none' ELSE 'value' END AS outcome,volume,competition,cpc,trend,spelled,
   data.volume_series(volume,cpc,competition,trend) AS series_key,
   CASE WHEN spelled IS NULL THEN kin ELSE data.volume_phrase(spelled,j.language) END AS phrase_key FROM single
  UNION ALL SELECT key,'omitted',NULL,NULL,NULL,'[]',NULL,NULL,kin FROM omitted),
 saved AS (
  INSERT INTO data.local_volume AS v(workspace_id,market,language,place,key,outcome,volume,competition,cpc_minor,
   trend,spelled,series_key,phrase_key,measured_at,order_id)
  SELECT j.workspace_id,j.market,j.language,j.place,r.key,r.outcome,r.volume,r.competition,r.cpc,
   r.trend,r.spelled,r.series_key,r.phrase_key,j.sent_at,j.id FROM result r
  ON CONFLICT (workspace_id,market,language,place,key) DO UPDATE SET outcome=excluded.outcome,volume=excluded.volume,
   competition=excluded.competition,cpc_minor=excluded.cpc_minor,trend=excluded.trend,spelled=excluded.spelled,
   series_key=excluded.series_key,phrase_key=excluded.phrase_key,measured_at=excluded.measured_at,order_id=excluded.order_id
   WHERE v.measured_at<excluded.measured_at)
 SELECT (SELECT count(*) FROM result)::integer,
  ((SELECT count(*) FROM ordered)-(SELECT count(*) FROM result))::integer,
  ((SELECT count(*) FROM answered)-(SELECT count(*) FROM single))::integer,
  (SELECT count(*) FROM result WHERE outcome='none')::integer,(SELECT count(*) FROM omitted)::integer
$$;
CREATE FUNCTION jobs.local_volume_homed(j jobs.local_volume_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s WHERE s.id=j.workspace_id AND s.organization_id=j.organization_id
   AND s.customer_id=j.customer_id)
$$;

-- The answer to the call that just left. Values and money in one transaction.
CREATE FUNCTION jobs.save_local_volume(oid uuid,fence integer,evidence jsonb,rows jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; n record; at_ms bigint; proof jsonb;
BEGIN
 IF fence IS NULL OR jsonb_typeof(rows) IS DISTINCT FROM 'array' THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_local_volume(oid,fence);
 IF j.id IS NULL OR j.state<>'sending' THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 proof:=jobs.local_volume_receipt(j,evidence);
 -- The website changed hands meanwhile: nothing is stored there, and the balance pays nothing.
 IF NOT jobs.local_volume_homed(j) THEN PERFORM jobs.close_local_volume(j,'lost',NULL,proof,at_ms); RETURN true; END IF;
 SELECT * INTO n FROM jobs.store_local_volume(j,rows);
 UPDATE jobs.local_volume_order SET delivered=n.delivered,undelivered=n.undelivered,ignored=n.ignored,
   without_value=n.without_value,only_similar=n.only_similar WHERE id=oid;
 PERFORM jobs.close_local_volume(j,'complete',NULL,proof,at_ms);
 RETURN true;
END $$;

-- Everything but a delivered answer. outcome:
--  waiting   nothing was sent, or no receipt yet. Asks again later. content: a paid answer without a readable cost
--  refused   certainly not charged. busy after a call may try again, up to three times and only before send_by.
--            Three minutes apart: the receipt search looks two minutes back, so it never meets an earlier try
--  lost      the receipt is known, the values are not. content: the answer we could not read
-- Returns null, 'done', or 'late' when a receipt reached an order that was settled before.
CREATE FUNCTION jobs.settle_local_volume(oid uuid,fence integer,outcome text,why text,evidence jsonb,content text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; h record; at_ms bigint; proof jsonb;
BEGIN
 IF fence IS NULL THEN RETURN NULL; END IF;
 j:=jobs.lock_local_volume(oid,fence);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF outcome='waiting' THEN
   IF num_nonnulls(why,evidence)<>0 OR (content IS NOT NULL AND j.sent_at IS NULL) THEN RAISE insufficient_privilege; END IF;
   UPDATE jobs.local_volume_order SET lease_until=NULL,state=CASE WHEN sent_at IS NULL THEN 'queued' ELSE 'unresolved' END,
     answer=coalesce(content,answer),answer_tried_at=CASE WHEN content IS NULL THEN answer_tried_at ELSE at_ms END,
     next_check_at=least(jobs.local_volume_deadline(sent_at,send_by,settled_at),
       at_ms+CASE WHEN settled_at IS NOT NULL THEN 3600000 WHEN sent_at IS NULL THEN 5000
         ELSE least(300000,1000*(1<<least(9,greatest(0,generation-1)))) END) WHERE id=oid;
   RETURN 'done';
 END IF;
 IF outcome='refused' THEN
   IF why IS NULL OR num_nonnulls(evidence,content)<>0 OR j.state NOT IN ('queued','sending') THEN RAISE insufficient_privilege; END IF;
   UPDATE jobs.local_volume_order SET state='queued',sent_at=NULL,next_check_at=least(send_by,at_ms+180000),lease_until=NULL
     WHERE id=oid;
   IF why='busy' AND j.sent_at IS NOT NULL AND cardinality(j.tried_at)<3 AND at_ms+180000<j.send_by THEN RETURN 'done'; END IF;
   j.sent_at:=NULL;
   PERFORM jobs.close_local_volume(j,'failed',why,NULL,at_ms);
   RETURN 'done';
 END IF;
 IF outcome IS DISTINCT FROM 'lost' OR why IS NOT NULL OR j.sent_at IS NULL THEN RAISE insufficient_privilege; END IF;
 proof:=jobs.local_volume_receipt(j,evidence);
 IF content IS NOT NULL THEN
   -- Not 'sending' any more: only an unclear or lost order may keep an answer.
   UPDATE jobs.local_volume_order SET state='unresolved',answer=content,answer_tried_at=at_ms WHERE id=oid;
 END IF;
 IF j.settled_at IS NULL THEN PERFORM jobs.close_local_volume(j,'lost',NULL,proof,at_ms); RETURN 'done'; END IF;
 -- The maximum already counted against the limits of the own account. Correct it, never the settlement time.
 IF NOT billing.market_wallet(j.plan) THEN
   FOR h IN SELECT l.* FROM billing.local_volume_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.unit='cents' AND b.period<>'parallel' ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR h.amount<>j.price THEN RAISE check_violation; END IF;
     PERFORM billing.correct_spend(h.budget,h."window",j.settled_at,h.amount,j.price-(proof->>'chargedCents')::integer);
   END LOOP;
 END IF;
 UPDATE jobs.local_volume_order SET state='lost',receipt=proof,next_check_at=NULL,lease_until=NULL,
   charged=CASE WHEN billing.market_wallet(plan) THEN 0 ELSE (proof->>'chargedCents')::integer END WHERE id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN 'late';
END $$;

-- A paid answer we could not read is tried again for free, once after every start (before is that time):
-- only an update changes how we read. No call to the supplier, so no account is needed.
CREATE FUNCTION jobs.local_volume_answer_due(before bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); j jobs.local_volume_order;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.local_volume_order SET answer=NULL WHERE answer IS NOT NULL AND sent_at<at_ms-2592000000;
 SELECT o.* INTO j FROM jobs.local_volume_order o WHERE o.answer IS NOT NULL AND o.state='lost'
   AND o.epoch=app.config('epoch')::uuid AND coalesce(o.answer_tried_at,0)<before
 ORDER BY o.answer_tried_at NULLS FIRST,o.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE jobs.local_volume_order SET answer_tried_at=at_ms WHERE id=j.id;
 RETURN jsonb_build_object('id',j.id,'language',j.language,'place',j.place,'phrases',j.phrases,'answer',j.answer);
END $$;
-- 'lost' becomes 'complete'. The booked amount stays: the balance paid nothing, the own account as billed.
CREATE FUNCTION jobs.deliver_local_volume_answer(oid uuid,evidence jsonb,rows jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; n record;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT o.* INTO j FROM jobs.local_volume_order o
 WHERE o.id=oid AND o.epoch=app.config('epoch')::uuid AND o.state='lost' AND o.answer IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 -- lock_parents fails for another organization. After a transfer there is simply nothing to do.
 IF NOT jobs.local_volume_homed(j) THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT o.* INTO j FROM jobs.local_volume_order o
 WHERE o.id=oid AND o.state='lost' AND o.answer IS NOT NULL FOR UPDATE;
 IF NOT FOUND OR NOT jobs.local_volume_homed(j) THEN RETURN false; END IF;
 IF jsonb_typeof(rows) IS DISTINCT FROM 'array' OR j.receipt->>'taskId' IS NULL
   OR evidence->>'taskId' IS DISTINCT FROM j.receipt->>'taskId'
   OR evidence->>'externalUsd' IS DISTINCT FROM j.receipt->>'externalUsd' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO n FROM jobs.store_local_volume(j,rows);
 UPDATE jobs.local_volume_order SET state='complete',answer=NULL,
   delivered_at=floor(extract(epoch FROM clock_timestamp())*1000),
   delivered=n.delivered,undelivered=n.undelivered,ignored=n.ignored,
   without_value=n.without_value,only_similar=n.only_similar WHERE id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- The words of the shared lists for a state of this table.
CREATE FUNCTION jobs.local_volume_status(o jobs.local_volume_order) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE o.state WHEN 'sending' THEN 'checking' WHEN 'complete' THEN 'completed' WHEN 'lost' THEN 'failed' ELSE o.state END
$$;
-- Only before it is sent. Pattern: jobs.cancel_market.
CREATE FUNCTION jobs.cancel_local_volume(w uuid,oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.local_volume_order; team uuid:=app.config('org')::uuid; who text:=app.config('actor'); at_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.local_volume_order WHERE id=oid AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF j.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(j.workspace_id,team,j.customer_id,j.actor);
 SELECT * INTO STRICT j FROM jobs.local_volume_order WHERE id=oid FOR UPDATE;
 IF j.state='quoted' OR (j.settled_at IS NULL AND j.sent_at IS NOT NULL) THEN
   RETURN jsonb_build_object('error','conflict','reason','already_sent');
 END IF;
 IF j.settled_at IS NULL THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   PERFORM billing.local_volume_settle(j,0,0,at_ms);
   UPDATE jobs.local_volume_order SET state='cancelled',charged=0,settled_at=at_ms,lease_until=NULL,next_check_at=NULL,
     cancelled_at=at_ms,cancelled_by=who WHERE id=oid RETURNING * INTO STRICT j;
   UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=team;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.cancellation('localVolume',j.id,jobs.local_volume_status(j),j.cancelled_at IS NOT NULL,j.charged,
   CASE WHEN j.state='unresolved' THEN 0 ELSE j.price-j.charged END,0);
END $$;

-- What the buyer reads of its cost. Paid from the balance, our own price stays out.
CREATE FUNCTION jobs.local_volume_charges(o jobs.local_volume_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('maximumCents',o.price,'chargedCents',o.charged)
   ||CASE WHEN billing.market_wallet(o.plan) THEN '{"externalUsd":null,"actualUsd":null}'::jsonb
     ELSE jsonb_build_object('externalUsd',o.plan#>>'{pricing,externalUsd}',
       'actualUsd',CASE WHEN o.state IN ('failed','cancelled') THEN '0' ELSE o.receipt->>'externalUsd' END) END
$$;
-- The newest orders of the website, only for who may buy there. selected: this one alone.
CREATE FUNCTION jobs.local_volume_orders(w uuid,selected uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',o.id,'state',o.state,'market',o.market,'language',o.language,
   'place',jsonb_build_object('code',p.code,'name',p.name,'kind',p.kind,'label',p.label_de),
   'ordered',o.ordered,'delivered',o.delivered,'undelivered',o.undelivered,
   'withoutValue',o.without_value,'onlySimilar',o.only_similar,'failure',o.failure,
   'acceptedAt',o.accepted_at,'sentAt',o.sent_at,'settledAt',o.settled_at,'searching',o.next_check_at IS NOT NULL,
   'simulated',o.plan->'simulated','priceVersion',o.price_version,'kept',o.answer IS NOT NULL,'mine',o.actor=app.config('actor'),
   'cancellable',jobs.purchase_cancellable(o.organization_id,o.actor,o.accepted_at,o.sent_at,o.settled_at))
   ||jobs.local_volume_charges(o)
 FROM jobs.local_volume_order o JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=o.organization_id
   AND s.customer_id=o.customer_id JOIN data.market_place p ON p.code=o.place
 WHERE o.workspace_id=w AND o.organization_id=app.config('org')::uuid AND app.module_site('keywords',false)=w
   AND app.preferences(w)->>'canBuy'='true' AND o.state<>'quoted' AND (selected IS NULL OR o.id=selected)
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL)
 ORDER BY o.accepted_at DESC,o.id LIMIT 20
$$;

REVOKE ALL ON FUNCTION jobs.local_volume_overlap(jobs.local_volume_order,bigint),jobs.local_volume_deadline(bigint,bigint,bigint),
 billing.local_volume_needs(uuid,uuid),billing.local_volume_lock(jobs.local_volume_order),
 billing.local_volume_terms(jsonb,integer,text),billing.local_volume_cost(jobs.local_volume_order),
 billing.local_volume_reserve(jobs.local_volume_order,bigint),
 billing.local_volume_settle(jobs.local_volume_order,integer,integer,bigint),
 jobs.local_volume_available(uuid,uuid,uuid,text,jsonb,bigint),jobs.local_volume_closed(jsonb),jobs.offer_local_volume(uuid,jsonb),
 jobs.lock_local_volume_request(uuid,uuid,text),jobs.accept_local_volume(uuid,jsonb),jobs.check_local_volume_admission(),
 jobs.local_volume_allowed(jobs.local_volume_order),jobs.lock_local_volume(uuid,integer),
 jobs.close_local_volume(jobs.local_volume_order,text,text,jsonb,bigint),jobs.local_volume_due(text),
 jobs.claim_local_volume(uuid,text),jobs.local_volume_slot(text,bigint),jobs.dispatch_local_volume(uuid,integer),
 jobs.local_volume_receipt(jobs.local_volume_order,jsonb),jobs.store_local_volume(jobs.local_volume_order,jsonb),
 jobs.local_volume_homed(jobs.local_volume_order),jobs.save_local_volume(uuid,integer,jsonb,jsonb),
 jobs.settle_local_volume(uuid,integer,text,text,jsonb,text),jobs.local_volume_answer_due(bigint),
 jobs.deliver_local_volume_answer(uuid,jsonb,jsonb),jobs.local_volume_status(jobs.local_volume_order),
 jobs.cancel_local_volume(uuid,uuid),jobs.local_volume_charges(jobs.local_volume_order),jobs.local_volume_orders(uuid,uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.local_volume_closed(jsonb),jobs.offer_local_volume(uuid,jsonb),jobs.lock_local_volume_request(uuid,uuid,text),
 jobs.accept_local_volume(uuid,jsonb),jobs.cancel_local_volume(uuid,uuid),jobs.local_volume_orders(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.local_volume_due(text),jobs.claim_local_volume(uuid,text),jobs.dispatch_local_volume(uuid,integer),
 jobs.save_local_volume(uuid,integer,jsonb,jsonb),jobs.settle_local_volume(uuid,integer,text,text,jsonb,text),
 jobs.local_volume_answer_due(bigint),jobs.deliver_local_volume_answer(uuid,jsonb,jsonb) TO cf_worker;
