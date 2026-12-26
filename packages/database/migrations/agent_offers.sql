-- Purchases of programs (docs/adr/0020-agent-access.md). A stored preview is the only
-- way to buy: it names the connection, the website and the price, becomes at most
-- one purchase and is checked against the budget of the connection when it is
-- confirmed and again before anything leaves the installation.
CREATE TABLE jobs.agent_offer(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 grant_id uuid NOT NULL REFERENCES app.access_grant(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 epoch uuid NOT NULL,
 -- The access of the person behind the connection when the price was shown.
 stamp text NOT NULL,
 -- 'keywords.data'. The part before the dot is the area of the connection and the group in its budget.
 kind text NOT NULL CONSTRAINT agent_offer_kind CHECK(kind ~ '^[a-z_]{2,40}\.[a-z][a-z_]{1,39}$'),
 area text GENERATED ALWAYS AS (split_part(kind,'.',1)) STORED,
 fingerprint text NOT NULL CONSTRAINT agent_offer_fingerprint CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 input jsonb NOT NULL,
 -- order: what the area gets back to buy. quotes and needs: whose data it is.
 terms jsonb NOT NULL,
 -- Lines, free reuse and payer as the program saw them.
 shown jsonb NOT NULL,
 payer text NOT NULL,
 maximum_cents integer NOT NULL,
 supplier_usd text,
 fresh boolean NOT NULL,
 -- Limits of a schedule: perRunCents, perMonthCents, totalCents, endsAt.
 plan jsonb,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 state text NOT NULL DEFAULT 'offered',
 -- Why the budget did not cover it.
 reason text CONSTRAINT agent_offer_reason CHECK(reason IN ('no_budget','ended','paused','payer_changed','not_included','per_purchase','per_period','total','per_day','fresh','schedule')),
 -- Question to a person. number is part of the address of its page.
 number integer,
 note text,
 asked_at bigint,
 open_until bigint,
 -- The price of today for the person who opened that page.
 answer jsonb,
 decided_by text,
 decided_at bigint,
 accepted_at bigint,
 -- Set when the budget allowed it, empty when a person did.
 mandate_id uuid REFERENCES app.grant_mandate(id) ON DELETE CASCADE,
 CONSTRAINT agent_offer_size CHECK(octet_length(input::text)<=1048576 AND octet_length(terms::text)<=1048576
   AND octet_length(shown::text)<=65536 AND octet_length(answer::text)<=1048576),
 CONSTRAINT agent_offer_price CHECK(payer IN ('wallet','connect','supplier') AND maximum_cents>=0
   AND expires_at>created_at AND expires_at<=created_at+300000),
 CONSTRAINT agent_offer_asked CHECK((number IS NULL)=(asked_at IS NULL) AND (number IS NULL)=(open_until IS NULL)
   AND number>0 AND length(note) BETWEEN 1 AND 500),
 CONSTRAINT agent_offer_state CHECK(state IN ('offered','waiting','accepted','declined','withdrawn') AND (state='accepted')=(accepted_at IS NOT NULL) AND (state IN ('offered','accepted') OR number IS NOT NULL)
   AND (mandate_id IS NULL OR state='accepted'))
);
CREATE UNIQUE INDEX agent_offer_number ON jobs.agent_offer(workspace_id,number) WHERE number IS NOT NULL;
CREATE INDEX agent_offer_purchases ON jobs.agent_offer(grant_id,(coalesce(asked_at,accepted_at)) DESC,id) WHERE state<>'offered';
CREATE INDEX agent_offer_grant ON jobs.agent_offer(grant_id,created_at) WHERE state='offered';
CREATE INDEX agent_offer_day ON jobs.agent_offer(grant_id,accepted_at) WHERE accepted_at IS NOT NULL;
CREATE INDEX agent_offer_same ON jobs.agent_offer(workspace_id,fingerprint,accepted_at) WHERE accepted_at IS NOT NULL;
CREATE INDEX agent_offer_mandate ON jobs.agent_offer(mandate_id) WHERE mandate_id IS NOT NULL;
-- The orders that a purchase became. source is named as in billing.order_needs.
CREATE TABLE jobs.agent_order(
 source text NOT NULL,
 order_id uuid NOT NULL,
 offer_id uuid NOT NULL REFERENCES jobs.agent_offer(id) ON DELETE CASCADE,
 created_at bigint NOT NULL,
 CONSTRAINT agent_order_source_order_id_pk PRIMARY KEY(source,order_id)
);
CREATE INDEX agent_order_offer ON jobs.agent_order(offer_id,created_at);
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['agent_offer','agent_order'] LOOP
   EXECUTE format('ALTER TABLE jobs.%I ENABLE ROW LEVEL SECURITY',name);
   EXECUTE format('ALTER TABLE jobs.%I FORCE ROW LEVEL SECURITY',name);
   EXECUTE format('CREATE POLICY maintenance ON jobs.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
   EXECUTE format('REVOKE ALL ON jobs.%I FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,v.team,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'jobs.agent_order','cascade',NULL,NULL,'with jobs.agent_offer'),
 (2,'jobs.agent_offer','erase','workspace_id=$1','organization_id=$1','otherwise with app.access_grant. The orders keep the receipts')) v(n,relation,mode,site,team,note);

-- cf.agent_purchase names the confirmed preview that a transaction buys for. Only
-- jobs.use_agent_purchase sets it. Another connection gets nothing out of it, and
-- its own budget (kind purchase) ends every purchase at the confirmed maximum.
CREATE FUNCTION jobs.agent_purchase() RETURNS jobs.agent_offer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT o FROM jobs.agent_offer o WHERE o.id=app.config('agent_purchase')::uuid AND o.state='accepted'
   AND (session_user='cf_worker' OR EXISTS(SELECT FROM app.identity() i
     WHERE i.binding='grant:'||o.grant_id::text OR (app.channel()='app' AND i.actor=o.decided_by))) $$;
CREATE FUNCTION jobs.use_agent_purchase(o jobs.agent_offer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.grant_mandate; period text;
BEGIN
 PERFORM set_config('cf.agent_purchase',coalesce(o.id::text,''),true);
 IF o.id IS NULL THEN RETURN; END IF;
 PERFORM billing.open_budget('purchase',o.id::text,o.maximum_cents);
 IF o.mandate_id IS NULL THEN RETURN; END IF;
 SELECT * INTO STRICT m FROM app.grant_mandate WHERE id=o.mandate_id;
 period:=app.mandate_period(m,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)::text;
 PERFORM billing.open_budget('grant',m.id::text,m.total_cents);
 PERFORM billing.open_budget('grant',m.id||':'||period,m.per_period_cents);
 PERFORM set_config('cf.agent_period',period,true);
END $$;
-- For work that follows an order later, such as a second measurement: it counts
-- against the same purchase. Any other order ends the assignment.
CREATE FUNCTION jobs.follow_agent_order(origin text,order_key uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.use_agent_purchase((SELECT o FROM jobs.agent_order l JOIN jobs.agent_offer o ON o.id=l.offer_id
   WHERE l.source=origin AND l.order_id=order_key)) $$;
-- One place names every limit that counts. Written as a join, so it stays fast
-- with one budget for every purchase.
CREATE OR REPLACE FUNCTION billing.applies(w uuid,payer uuid,client uuid,subject_id text) RETURNS SETOF billing.budget
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.* FROM (
   SELECT v.kind,v.subject FROM (VALUES ('installation','local'),('person',subject_id),('organization',payer::text),
     ('member',billing.member_subject(payer,subject_id)),('customer',client::text),('workspace',w::text),
     ('host',(SELECT domain FROM app.workspace WHERE id=w))) v(kind,subject)
   UNION ALL
   SELECT v.kind,v.subject FROM jobs.agent_purchase() o CROSS JOIN LATERAL (VALUES ('purchase',o.id::text),
     ('grant',o.mandate_id::text),('grant',o.mandate_id::text||':'||app.config('agent_period'))) v(kind,subject)) k
 JOIN billing.budget b ON b.kind=k.kind AND b.subject=k.subject
 ORDER BY b.id $$;

-- Every table of orders tells here that it accepted one. A program without a
-- confirmed preview cannot get past it, whatever way it took.
CREATE FUNCTION jobs.note_agent_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.agent_purchase(); origin text:=TG_ARGV[0];
BEGIN
 IF o.id IS NULL THEN
   -- Without a sign-in only the timers of the server get here. Their functions check that.
   IF app.config('credential') IS NOT NULL AND app.channel()<>'app' THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.workspace_id IS DISTINCT FROM o.workspace_id THEN RAISE insufficient_privilege; END IF;
 IF origin='check' THEN origin:=billing.check_source(to_jsonb(NEW)->>'kind'); END IF;
 INSERT INTO jobs.agent_order(source,order_id,offer_id,created_at)
 VALUES(origin,NEW.id,o.id,floor(extract(epoch FROM clock_timestamp())*1000));
 RETURN NULL;
END $$;
CREATE TRIGGER note_agent_order AFTER UPDATE OF accepted_at ON jobs.keyword_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('keyword');
CREATE TRIGGER note_agent_order_planned AFTER INSERT ON jobs.keyword_order FOR EACH ROW
 WHEN (NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('keyword');
CREATE TRIGGER note_agent_order AFTER UPDATE OF accepted_at ON jobs.market_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('market');
CREATE TRIGGER note_agent_order_planned AFTER INSERT ON jobs.market_order FOR EACH ROW
 WHEN (NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('market');
CREATE TRIGGER note_agent_order AFTER UPDATE OF accepted_at ON jobs.local_volume_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('local_volume');
CREATE TRIGGER note_agent_order AFTER UPDATE OF accepted_at ON data.discovery_task FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL AND NEW.kind<>'collect') EXECUTE FUNCTION jobs.note_agent_order('discovery');
CREATE TRIGGER note_agent_order AFTER INSERT ON jobs.visibility_batch FOR EACH ROW
 WHEN (NEW.maximum_cents>0) EXECUTE FUNCTION jobs.note_agent_order('visibility');
CREATE TRIGGER note_agent_order AFTER INSERT ON data.visibility_run FOR EACH ROW
 WHEN (NEW.plan IS NULL AND NEW.provider<>'local') EXECUTE FUNCTION jobs.note_agent_order('visibility');
CREATE TRIGGER note_agent_order AFTER INSERT ON data.visibility_exploration FOR EACH ROW EXECUTE FUNCTION jobs.note_agent_order('visibility');
CREATE TRIGGER note_agent_order AFTER INSERT ON jobs.area_run FOR EACH ROW EXECUTE FUNCTION jobs.note_agent_order('area');
CREATE TRIGGER note_agent_order AFTER UPDATE OF accepted_at ON jobs.check_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('check');
CREATE TRIGGER note_agent_order AFTER INSERT ON jobs.company_brief FOR EACH ROW EXECUTE FUNCTION jobs.note_agent_order('brief');

-- Whether an order holds example data. Nobody's agreement is needed for it.
CREATE FUNCTION jobs.order_simulated(origin text,order_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE origin
   WHEN 'keyword' THEN (SELECT j.plan#>'{quote,simulated}'='true'::jsonb AND NOT j.plan->'rates' ? 'direct' FROM jobs.keyword_order j WHERE j.id=order_key)
   WHEN 'market' THEN coalesce((SELECT j.plan->'simulated'='true'::jsonb AND NOT j.plan ? 'pricing' FROM jobs.market_order j WHERE j.id=order_key),
     (SELECT c.simulated FROM jobs.check_order c WHERE c.id=order_key))
   WHEN 'visibility' THEN (SELECT c.simulated FROM jobs.check_order c WHERE c.id=order_key)
   WHEN 'local_volume' THEN (SELECT (j.plan->>'simulated')::boolean FROM jobs.local_volume_order j WHERE j.id=order_key) END,false) $$;
-- A program never buys what it may not read afterwards. Only data of the market
-- supplier needs an agreement for this way out (billing.supplier_permitted).
CREATE FUNCTION jobs.agent_shares(g app.access_grant,w uuid,quotes jsonb,needs jsonb) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT quotes IS NOT NULL AND needs IS NOT NULL AND NOT EXISTS(SELECT FROM (
   SELECT n.supplier,n.product,n.account_hash FROM jsonb_array_elements(quotes) q
     CROSS JOIN LATERAL billing.order_needs(q->>'source',g.organization_id,(q->>'id')::uuid) n
     WHERE NOT jobs.order_simulated(q->>'source',(q->>'id')::uuid)
   UNION ALL SELECT n->>'supplier',n->>'product',n->>'account' FROM jsonb_array_elements(needs) n) x
  WHERE coalesce(x.supplier,'dataforseo')='dataforseo' AND billing.supplier_permitted(g.organization_id,w,app.config('epoch')::uuid,
    coalesce(x.account_hash,''),x.product,g.kind,g.id) IS NOT TRUE) $$;

-- The connection of this call when it may buy on this website.
CREATE FUNCTION jobs.agent_buyer(w uuid) RETURNS app.access_grant
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 IF session_user='cf_app' AND app.config('credential')::jsonb->>'right'='buy' AND app.permits(w,true) IS TRUE THEN
   SELECT x.* INTO g FROM app.identity() i JOIN app.access_grant x ON i.binding='grant:'||x.id::text
   WHERE i.granted_site=app.grant_marker();
 END IF;
 IF g.id IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;
-- Why the budget does not cover this preview. NULL: it does.
CREATE FUNCTION jobs.budget_refusal(o jobs.agent_offer,m app.grant_mandate,at_ms bigint) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE room jsonb:=app.mandate_left(m,at_ms);
BEGIN
 RETURN CASE
  WHEN m.id IS NULL THEN 'no_budget'
  WHEN m.ended_at IS NOT NULL OR m.ends_at<=at_ms THEN 'ended'
  WHEN m.paused_at IS NOT NULL THEN 'paused'
  WHEN o.payer<>m.payer OR m.supply IS DISTINCT FROM app.supply_source('data') THEN 'payer_changed'
  WHEN NOT o.workspace_id=ANY(m.sites) OR NOT o.area=ANY(m.groups) THEN 'not_included'
  WHEN o.fresh THEN 'fresh'
  WHEN o.plan IS NOT NULL THEN CASE WHEN coalesce((o.plan->>'perRunCents')::bigint>m.per_purchase_cents
    OR (o.plan->>'perMonthCents')::bigint>m.per_period_cents OR o.maximum_cents>(room->>'totalLeftCents')::bigint
    OR (o.plan->>'endsAt')::bigint>m.ends_at,true) THEN 'schedule' END
  WHEN o.maximum_cents>m.per_purchase_cents THEN 'per_purchase'
  WHEN o.maximum_cents>(room->>'periodLeftCents')::bigint THEN 'per_period'
  WHEN o.maximum_cents>(room->>'totalLeftCents')::bigint THEN 'total'
  WHEN (SELECT count(*) FROM jobs.agent_offer x WHERE x.grant_id=o.grant_id AND x.mandate_id IS NOT NULL
    AND x.accepted_at>=at_ms/86400000*86400000)>=50 THEN 'per_day' END;
END $$;
-- A purchase as the program and the person see it.
CREATE FUNCTION jobs.agent_purchase_view(o jobs.agent_offer,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',o.id,'workspaceId',o.workspace_id,'kind',o.kind,'payer',o.payer,'maximumCents',o.maximum_cents,'reason',o.reason,
   'state',CASE WHEN o.state='offered' AND o.expires_at<=at_ms OR o.state='waiting' AND (o.open_until<=at_ms
     OR NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=o.grant_id AND app.live_grant(g))) THEN 'expired' WHEN o.state='waiting' THEN 'waiting_approval' ELSE o.state END,
   'number',o.number,'openUntil',o.open_until,'note',o.note,
   'chargedCents',CASE WHEN o.state<>'accepted' THEN 0 ELSE (SELECT CASE WHEN u.held=0 THEN u.charged END FROM billing.budget_use('purchase',o.id::text) u) END,
   'runs',coalesce((SELECT jsonb_agg(l.order_id ORDER BY l.created_at DESC,l.order_id) FROM
     (SELECT x.* FROM jobs.agent_order x WHERE x.offer_id=o.id ORDER BY x.created_at DESC,x.order_id LIMIT 50) l),'[]'::jsonb),
   'budget',app.mandate_left(app.newest_mandate(o.grant_id),at_ms)) $$;

-- Stores a preview. offer: kind, fingerprint, input, order, quotes, needs, shown,
-- payer, maximumCents, supplierUsd, fresh, plan and expiresAt. Without an order
-- there is nothing to buy or it is impossible at the moment, and nothing is stored.
CREATE FUNCTION jobs.save_agent_offer(w uuid,offer jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=jobs.agent_buyer(w); m app.grant_mandate:=app.newest_mandate(g.id); o jobs.agent_offer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF split_part(offer->>'kind','.',1) IS DISTINCT FROM app.config('credential')::jsonb->>'area' THEN RAISE insufficient_privilege; END IF;
 IF jobs.agent_shares(g,w,offer->'quotes',offer->'needs') IS NOT TRUE THEN RETURN '{"error":"not_shared"}'; END IF;
 IF coalesce(offer->'order','null')='null'::jsonb THEN RETURN jsonb_build_object('budget',app.mandate_left(m,at_ms)); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-offers:'||g.id,0));
 DELETE FROM jobs.agent_offer x WHERE x.grant_id=g.id AND x.state='offered' AND x.created_at<at_ms-86400000;
 -- One preview may hold thousands of keywords. The oldest ones make room.
 DELETE FROM jobs.agent_offer x WHERE x.state='offered' AND x.id IN (SELECT y.id FROM jobs.agent_offer y WHERE y.grant_id=g.id AND y.state='offered' ORDER BY y.created_at DESC,y.id OFFSET 99);
 INSERT INTO jobs.agent_offer(grant_id,workspace_id,organization_id,customer_id,epoch,stamp,kind,fingerprint,input,terms,shown,
   payer,maximum_cents,supplier_usd,fresh,plan,created_at,expires_at)
 VALUES(g.id,w,g.organization_id,g.customer_id,g.epoch,app.config('stamp'),offer->>'kind',offer->>'fingerprint',offer->'input',
   jsonb_build_object('order',offer->'order','quotes',offer->'quotes','needs',offer->'needs'),offer->'shown',offer->>'payer',
   (offer->>'maximumCents')::integer,offer->>'supplierUsd',(offer->>'fresh')::boolean,nullif(offer->'plan','null'::jsonb),
   at_ms,least((offer->>'expiresAt')::bigint,at_ms+300000)) RETURNING * INTO o;
 UPDATE jobs.agent_offer SET reason=jobs.budget_refusal(o,m,at_ms) WHERE id=o.id RETURNING * INTO o;
 RETURN jsonb_build_object('id',o.id,'reason',o.reason,'expiresAt',o.expires_at,'budget',app.mandate_left(m,at_ms));
END $$;
-- The area of a stored preview, before the connection is opened in it.
CREATE FUNCTION jobs.agent_offer_place(offer_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('area',o.area,'workspaceId',o.workspace_id,'kind',o.kind,'input',o.input) FROM jobs.agent_offer o
 JOIN app.identity() i ON i.binding='grant:'||o.grant_id::text WHERE session_user='cf_app' AND o.id=offer_id $$;
-- Locks what a confirmation touches, in the order of every purchase: the payer
-- (billing.lock_buyer), the website, the connection, the preview and its budget.
CREATE FUNCTION jobs.lock_agent_offer(w uuid,offer_id uuid) RETURNS jobs.agent_offer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=jobs.agent_buyer(w); o jobs.agent_offer;
BEGIN
 PERFORM billing.lock_buyer(w);
 PERFORM FROM app.workspace x WHERE x.id=w FOR UPDATE;
 PERFORM FROM app.access_grant x WHERE x.id=g.id AND app.live_grant(x) FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO o FROM jobs.agent_offer x WHERE x.id=offer_id AND x.grant_id=g.id AND x.workspace_id=w FOR UPDATE;
 IF o.id IS NOT NULL AND o.area IS DISTINCT FROM app.config('credential')::jsonb->>'area' THEN RAISE insufficient_privilege; END IF;
 RETURN o;
END $$;
-- Asks a person. The same question is asked once per connection and website.
CREATE FUNCTION jobs.ask_person(o jobs.agent_offer,why text,words text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior jobs.agent_offer;
BEGIN
 SELECT * INTO prior FROM jobs.agent_offer x WHERE x.grant_id=o.grant_id AND x.workspace_id=o.workspace_id
   AND x.fingerprint=o.fingerprint AND x.state='waiting' AND x.open_until>at_ms FOR UPDATE;
 IF FOUND THEN o:=prior;
 ELSIF (SELECT count(*) FROM jobs.agent_offer x WHERE x.grant_id=o.grant_id AND x.state='waiting' AND x.open_until>at_ms)>=20
 THEN RETURN '{"error":"limit_reached"}'; END IF;
 UPDATE jobs.agent_offer SET state='waiting',reason=why,note=coalesce(words,note),asked_at=coalesce(asked_at,at_ms),
   open_until=coalesce(open_until,at_ms+86400000),number=coalesce(number,(SELECT coalesce(max(x.number),0)+1 FROM jobs.agent_offer x WHERE x.workspace_id=o.workspace_id))
   WHERE id=o.id RETURNING * INTO o;
 PERFORM app.changed(o.workspace_id);
 RETURN jobs.agent_purchase_view(o,at_ms);
END $$;
-- Somebody confirmed the same thing for this website after that price was made. The price and
-- its free reuse are old then, and the same data would be bought twice.
CREATE FUNCTION jobs.offer_overtaken(o jobs.agent_offer,since bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT since IS NULL OR EXISTS(SELECT FROM jobs.agent_offer x WHERE x.workspace_id=o.workspace_id AND x.fingerprint=o.fingerprint
   AND x.id<>o.id AND x.state='accepted' AND x.accepted_at>=since) $$;
-- Confirms a preview. With "take" the caller places the order in the same transaction
-- and closes with jobs.agent_purchase_done. Everything else is already the answer.
CREATE FUNCTION jobs.take_agent_offer(w uuid,offer_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_agent_offer(w,offer_id); m app.grant_mandate; why text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF o.id IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 -- Sent twice: the first purchase or question is the answer.
 IF o.state<>'offered' THEN RETURN jobs.agent_purchase_view(o,at_ms); END IF;
 IF o.expires_at<=at_ms OR o.stamp IS DISTINCT FROM app.config('stamp') OR o.epoch::text IS DISTINCT FROM app.config('epoch')
 THEN RETURN '{"error":"expired"}'; END IF;
 -- The agreement with the supplier may have changed since the preview.
 IF jobs.agent_shares((SELECT g FROM app.access_grant g WHERE g.id=o.grant_id),w,o.terms->'quotes',o.terms->'needs') IS NOT TRUE
 THEN RETURN '{"error":"not_shared"}'; END IF;
 IF jobs.offer_overtaken(o,o.created_at) IS NOT FALSE THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO m FROM app.grant_mandate x WHERE x.id=(app.newest_mandate(o.grant_id)).id FOR UPDATE;
 why:=jobs.budget_refusal(o,m,at_ms);
 IF why IS NOT NULL THEN RETURN jobs.ask_person(o,why,NULL,at_ms); END IF;
 UPDATE jobs.agent_offer SET state='accepted',reason=NULL,accepted_at=at_ms,mandate_id=m.id WHERE id=o.id RETURNING * INTO o;
 PERFORM jobs.use_agent_purchase(o);
 RETURN jsonb_build_object('take',o.terms->'order','input',o.input,'kind',o.kind);
END $$;
-- After the order: something was bought, and the program may read all of it.
CREATE FUNCTION jobs.agent_purchase_done(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.agent_purchase(); g app.access_grant; list jsonb;
BEGIN
 IF o.id IS NULL OR o.workspace_id IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT g FROM app.access_grant x WHERE x.id=o.grant_id;
 SELECT jsonb_agg(jsonb_build_object('source',l.source,'id',l.order_id)) INTO list FROM jobs.agent_order l WHERE l.offer_id=o.id AND l.source<>'schedule';
 IF NOT EXISTS(SELECT FROM jobs.agent_order l WHERE l.offer_id=o.id) OR jobs.agent_shares(g,w,coalesce(list,'[]'),o.terms->'needs') IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.changed(w);
 RETURN jobs.agent_purchase_view(o,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
END $$;
-- The program asks with its own words or takes its question back.
CREATE FUNCTION jobs.ask_agent_approval(w uuid,offer_id uuid,words text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_agent_offer(w,offer_id); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF o.id IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF o.state='waiting' AND o.open_until>at_ms OR o.state='offered' AND o.expires_at>at_ms THEN
   RETURN jobs.ask_person(o,coalesce(jobs.budget_refusal(o,app.newest_mandate(o.grant_id),at_ms),o.reason),words,at_ms); END IF;
 IF o.state='offered' THEN RETURN '{"error":"expired"}'; END IF;
 RETURN jobs.agent_purchase_view(o,at_ms);
END $$;
CREATE FUNCTION jobs.withdraw_agent_approval(w uuid,offer_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_agent_offer(w,offer_id); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF o.id IS NULL OR o.state='offered' THEN RETURN '{"error":"not_found"}'; END IF;
 IF o.state='waiting' THEN
   UPDATE jobs.agent_offer SET state='withdrawn',decided_at=at_ms WHERE id=o.id RETURNING * INTO o;
   PERFORM app.changed(w);
 END IF;
 RETURN jobs.agent_purchase_view(o,at_ms);
END $$;

-- The page of a question in the app (/approvals/<number>). Only people get here.
CREATE FUNCTION jobs.approval_view(o jobs.agent_offer,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.agent_purchase_view(o,at_ms)||jsonb_build_object('shown',o.shown,'expiresAt',o.expires_at,'requestedAt',o.asked_at,'supplierUsd',o.supplier_usd,
   'plan',o.plan,'connection',(SELECT jsonb_build_object('id',g.id,'label',g.label) FROM app.access_grant g WHERE g.id=o.grant_id),
   'person',(SELECT u.name FROM auth."user" u WHERE u.id=o.decided_by),
   'decides',o.state='waiting' AND o.open_until>at_ms AND coalesce(app.preferences(o.workspace_id)->>'canBuy'='true',false)) $$;
CREATE FUNCTION jobs.agent_approvals(w uuid,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app' OR app.permits(w,false) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM app.membership m WHERE m.user_id=app.config('actor') AND m.organization_id::text=app.config('org') AND m.active
     AND (m.role<>'member' OR m.level<>'customer')) THEN RAISE insufficient_privilege; END IF;
 -- The input only with a single question, which is then priced again.
 RETURN coalesce((SELECT jsonb_agg(jobs.approval_view(o,at_ms)||CASE WHEN n IS NULL THEN '{}' ELSE jsonb_build_object('input',o.input) END ORDER BY o.state='waiting' AND o.open_until>at_ms DESC,o.asked_at DESC,o.id)
   FROM (SELECT x.* FROM jobs.agent_offer x WHERE x.workspace_id=w AND x.number IS NOT NULL AND (n IS NULL OR x.number=n)
     ORDER BY x.state='waiting' AND x.open_until>at_ms DESC,x.asked_at DESC,x.id LIMIT 200) o),'[]'::jsonb);
END $$;
-- A person who may buy here and the open question. NULL: no such question.
CREATE FUNCTION jobs.lock_approval(w uuid,n integer) RETURNS jobs.agent_offer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer;
BEGIN
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app' OR app.permits(w,true) IS NOT TRUE
   OR app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_buyer(w);
 PERFORM FROM app.workspace x WHERE x.id=w FOR UPDATE;
 PERFORM FROM app.access_grant g JOIN jobs.agent_offer x ON x.grant_id=g.id WHERE x.workspace_id=w AND x.number=n FOR SHARE OF g;
 SELECT * INTO o FROM jobs.agent_offer x WHERE x.workspace_id=w AND x.number=n FOR UPDATE;
 RETURN o;
END $$;
-- Whether the program may still get what it asked for.
CREATE FUNCTION jobs.connection_buys(o jobs.agent_offer) RETURNS app.access_grant
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g FROM app.access_grant g JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=o.workspace_id AND t.customer_id=o.customer_id
 JOIN app.grant_right r ON r.grant_id=g.id AND r.area=o.area AND r.need='buy'
 WHERE g.id=o.grant_id AND app.live_grant(g) AND app.grant_owner(g) AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
   AND EXISTS(SELECT FROM app.authority(g.user_id,o.workspace_id) a WHERE a.org=o.organization_id AND a.customer=o.customer_id AND a.writable) $$;
-- The price of today for the person who opened the page. offer: as in jobs.save_agent_offer.
CREATE FUNCTION jobs.price_agent_approval(w uuid,n integer,offer jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_approval(w,n); g app.access_grant; price uuid:=gen_random_uuid(); until bigint;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF o.id IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF o.state<>'waiting' THEN RETURN '{"error":"conflict"}'; END IF;
 IF o.open_until<=at_ms THEN RETURN '{"error":"expired"}'; END IF;
 g:=jobs.connection_buys(o);
 IF g.id IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
 IF jobs.agent_shares(g,w,offer->'quotes',offer->'needs') IS NOT TRUE THEN RETURN '{"error":"not_shared"}'; END IF;
 IF coalesce(offer->'order','null')='null'::jsonb THEN RETURN '{"id":null}'; END IF;
 until:=least((offer->>'expiresAt')::bigint,at_ms+300000);
 UPDATE jobs.agent_offer SET answer=offer||jsonb_build_object('id',price,'actor',app.config('actor'),'pricedAt',at_ms,'expiresAt',until) WHERE id=o.id;
 RETURN jsonb_build_object('id',price,'expiresAt',until);
END $$;
CREATE FUNCTION jobs.take_agent_approval(w uuid,n integer,price uuid,cents integer,usd text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_approval(w,n); who text:=app.config('actor'); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF o.id IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF o.state='accepted' AND o.answer->>'id'=price::text AND o.decided_by=who THEN RETURN '{"done":true}'; END IF;
 IF o.state<>'waiting' THEN RETURN '{"error":"conflict"}'; END IF;
 IF o.open_until<=at_ms THEN RETURN '{"error":"expired"}'; END IF;
 IF o.answer->>'id' IS DISTINCT FROM price::text OR o.answer->>'actor' IS DISTINCT FROM who OR (o.answer->>'expiresAt')::bigint<=at_ms
   OR (o.answer->>'maximumCents')::integer IS DISTINCT FROM cents OR o.answer->>'supplierUsd' IS DISTINCT FROM usd
   OR (jobs.connection_buys(o)).id IS NULL OR jobs.offer_overtaken(o,(o.answer->>'pricedAt')::bigint) IS NOT FALSE
 THEN RETURN '{"error":"conflict"}'; END IF;
 IF jobs.agent_shares(jobs.connection_buys(o),w,o.answer->'quotes',o.answer->'needs') IS NOT TRUE THEN RETURN '{"error":"not_shared"}'; END IF;
 UPDATE jobs.agent_offer SET state='accepted',accepted_at=at_ms,decided_at=at_ms,decided_by=who,payer=o.answer->>'payer',maximum_cents=cents,
   supplier_usd=usd,plan=nullif(o.answer->'plan','null'::jsonb),terms=jsonb_build_object('order',o.answer->'order','quotes',o.answer->'quotes','needs',o.answer->'needs')
   WHERE id=o.id RETURNING * INTO o;
 PERFORM jobs.use_agent_purchase(o);
 RETURN jsonb_build_object('id',o.id,'take',o.terms->'order','input',o.input,'kind',o.kind);
END $$;
CREATE FUNCTION jobs.decline_agent_approval(w uuid,n integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer:=jobs.lock_approval(w,n);
BEGIN
 IF o.id IS NULL THEN RETURN 'not_found'; END IF;
 IF o.state='declined' THEN RETURN 'ok'; END IF;
 IF o.state<>'waiting' THEN RETURN 'conflict'; END IF;
 UPDATE jobs.agent_offer SET state='declined',decided_at=floor(extract(epoch FROM clock_timestamp())*1000),decided_by=app.config('actor') WHERE id=o.id;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- For the page of a connection. Owners only (app.connection_owner).
CREATE FUNCTION app.purchase_payer(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('payer',app.current_payer(),'payerName',o.name,
   'availableCents',CASE WHEN app.current_payer()='wallet' THEN billing.available(team)->'availableCents' END)
 FROM app.organization o WHERE o.id=team $$;
CREATE FUNCTION app.payer_now(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 RETURN app.purchase_payer(team);
END $$;
CREATE FUNCTION app.connection_budget(team uuid,key_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); m app.grant_mandate; started bigint; p record; t record;
BEGIN
 PERFORM app.connection_owner(team,false);
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL) THEN RETURN NULL; END IF;
 m:=app.newest_mandate(key_id);
 started:=m.starts_at+app.mandate_period(m,least(at_ms,m.ends_at-1))*2592000000;
 SELECT * INTO p FROM billing.budget_use('grant',m.id||':'||app.mandate_period(m,least(at_ms,m.ends_at-1)));
 SELECT * INTO t FROM billing.budget_use('grant',m.id::text);
 RETURN app.purchase_payer(team)||jsonb_build_object('connectionId',key_id,
  'budget',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('id',m.id,
    'state',CASE WHEN m.ended_at IS NOT NULL OR m.ends_at<=at_ms THEN 'ended' WHEN m.paused_at IS NOT NULL THEN 'paused'
      WHEN m.supply IS DISTINCT FROM app.supply_source('data') THEN 'resting' ELSE 'active' END,
    'groups',m.groups,'payer',m.payer,'perPurchaseCents',m.per_purchase_cents,'perPeriodCents',m.per_period_cents,'totalCents',m.total_cents,
    'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'domain',w.domain) ORDER BY w.domain,w.id) FROM app.grant_site s
      JOIN app.workspace w ON w.id=s.workspace_id WHERE s.grant_id=key_id AND w.id=ANY(m.sites)),'[]'::jsonb),
    'period',jsonb_build_object('startsAt',started,'endsAt',least(m.ends_at,started+2592000000),'chargedCents',p.charged,'reservedCents',p.held),
    'total',jsonb_build_object('chargedCents',t.charged,'reservedCents',t.held),'confirmedAt',m.starts_at,
    'confirmedBy',(SELECT u.name FROM auth."user" u WHERE u.id=m.confirmed_by),'wording',m.wording,'endsAt',m.ends_at,'pausedAt',m.paused_at) END,
  'daily',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'cents',d.cents) ORDER BY d.day) FROM (
    SELECT to_char(to_timestamp(o.accepted_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,sum(u.charged+u.held)::bigint AS cents
    FROM jobs.agent_offer o CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
    WHERE o.grant_id=key_id AND o.mandate_id IS NOT NULL AND o.accepted_at>=(at_ms/86400000-29)*86400000 GROUP BY 1) d),'[]'::jsonb));
END $$;
CREATE FUNCTION jobs.connection_purchases(team uuid,key_id uuid,before_ms bigint,before_id uuid,most integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.connection_owner(team,false);
 IF (most BETWEEN 1 AND 101) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL) THEN RETURN NULL; END IF;
 RETURN coalesce((SELECT jsonb_agg(jobs.agent_purchase_view(o,at_ms)-'budget'||jsonb_build_object('at',coalesce(o.asked_at,o.accepted_at),
     'site',jsonb_build_object('id',w.id,'domain',w.domain),'person',(SELECT u.name FROM auth."user" u WHERE u.id=o.decided_by),
     'allowedBy',CASE WHEN o.state='accepted' THEN CASE WHEN o.mandate_id IS NULL THEN 'person' ELSE 'budget' END END)
     ORDER BY coalesce(o.asked_at,o.accepted_at) DESC,o.id)
   FROM (SELECT x.* FROM jobs.agent_offer x WHERE x.grant_id=key_id AND x.state<>'offered' AND (before_ms IS NULL
     OR coalesce(x.asked_at,x.accepted_at)<before_ms OR (coalesce(x.asked_at,x.accepted_at)=before_ms AND x.id>before_id))
     ORDER BY coalesce(x.asked_at,x.accepted_at) DESC,x.id LIMIT most) o JOIN app.workspace w ON w.id=o.workspace_id),'[]'::jsonb);
END $$;
DO $$
DECLARE r record;
BEGIN
 -- Nothing here is callable from outside but the entries of the services.
 FOR r IN SELECT p.oid::regprocedure AS routine,p.proname=ANY(ARRAY['confirm_mandate','lower_mandate','set_mandate','payer_now','connection_budget',
    'connection_purchases','save_agent_offer','agent_offer_place','take_agent_offer','agent_purchase_done','ask_agent_approval','withdraw_agent_approval',
    'agent_approvals','price_agent_approval','take_agent_approval','decline_agent_approval']) AS open
   FROM pg_proc p WHERE p.pronamespace IN ('app'::regnamespace,'billing'::regnamespace,'jobs'::regnamespace) AND p.proname=ANY(ARRAY[
    'guard_mandate','open_budget','budget_use','mandate_period','newest_mandate','mandate_left','write_mandate','lock_connection','mandate_changed',
    'confirm_mandate','lower_mandate','set_mandate','current_payer','purchase_payer','payer_now','connection_budget','connection_purchases','agent_purchase',
    'use_agent_purchase','follow_agent_order','note_agent_order','order_simulated','agent_shares','agent_buyer','budget_refusal','agent_purchase_view',
    'save_agent_offer','agent_offer_place','lock_agent_offer','offer_overtaken','ask_person','take_agent_offer','agent_purchase_done','ask_agent_approval',
    'withdraw_agent_approval','approval_view','agent_approvals','lock_approval','connection_buys','price_agent_approval','take_agent_approval',
    'decline_agent_approval']) LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',r.routine);
   IF r.open THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_app',r.routine); END IF;
 END LOOP;
END $$;
