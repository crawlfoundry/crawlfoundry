-- Domain overview, competitors and backlinks paid from the balance. The plan
-- names the channel and its markup. `pricing` stays the supplier's own price,
-- `maximumCents` and every charge are the customer price.
CREATE FUNCTION billing.channel_markup(channel text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE channel WHEN 'cloud' THEN 50 WHEN 'connect' THEN 40 WHEN 'selfhost' THEN 0 END
$$;
CREATE FUNCTION billing.market_wallet(plan jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (plan->>'simulated')::boolean OR plan ? 'wallet'
$$;
-- Round once, up, on the full amount.
CREATE FUNCTION billing.market_charge(plan jsonb,usd numeric) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ceil(usd*(plan#>>'{pricing,eurPerUsd}')::numeric
   *(100+CASE WHEN plan ? 'wallet' THEN billing.channel_markup(plan#>>'{wallet,channel}') ELSE 0 END))::bigint
$$;
CREATE FUNCTION billing.market_terms(j jobs.market_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.plan->'simulated'='false'::jsonb
   AND j.plan->'wallet'=jsonb_build_object('channel',j.plan#>'{wallet,channel}',
     'markupPercent',billing.channel_markup(j.plan#>>'{wallet,channel}'))
   AND j.plan#>>'{wallet,channel}' IN ('cloud','connect')
   AND (billing.test_profile() OR j.plan#>>'{wallet,channel}'=billing.sales_channel(app.service_mode()))
   AND j.price=billing.market_charge(j.plan,(j.plan#>>'{pricing,externalUsd}')::numeric)
   AND j.price=(j.plan->>'maximumCents')::integer AND j.scope_key=j.plan->>'scope',false)
$$;
CREATE FUNCTION billing.market_lock(j jobs.market_order) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.purchase_lock(j.plan#>>'{wallet,channel}','dataforseo',j.kind,j.scope_key)
$$;
CREATE OR REPLACE FUNCTION billing.market_cost(j jobs.market_order)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT CASE WHEN billing.market_wallet(j.plan) THEN j.charged
   WHEN j.state='unresolved' THEN j.price
   ELSE coalesce((j.receipt->>'chargedCents')::integer,j.charged) END
$function$;

CREATE OR REPLACE FUNCTION billing.market_reserve(j jobs.market_order, at_ms bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE b billing.budget; bucket text; check_ms bigint;
BEGIN
 IF j.state IS DISTINCT FROM 'quoted' OR j.accepted_at IS NOT NULL
   OR jsonb_typeof(j.plan->'simulated') IS DISTINCT FROM 'boolean' THEN RAISE check_violation; END IF;
 IF j.plan ? 'wallet' AND (NOT billing.market_terms(j) OR billing.market_lock(j) IS NOT NULL) THEN RETURN false; END IF;
 IF billing.market_wallet(j.plan) THEN
   IF NOT billing.wallet_reserve(j.organization_id,'market',j.id,j.actor,j.price,j.price,j.price_version,at_ms)
     THEN RETURN false; END IF;
 END IF;
 FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) k ON k.id=x.id
   WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   IF NOT billing.hold_counter(b,bucket,j.price) THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.market_hold(order_id,budget,"window",amount) VALUES(j.id,b.id,bucket,j.price);
 END LOOP;
 -- Waiting for a budget lock must not extend an expired approval.
 check_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.expires_at<=check_ms OR (j.plan ? 'pricing' AND j.created_at/86400000<>check_ms/86400000)
   THEN RAISE SQLSTATE 'CF001'; END IF;
 RETURN true;
EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN false;
END $function$;

CREATE OR REPLACE FUNCTION billing.market_settle(j jobs.market_order, capture integer, at_ms bigint)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE h record; cost integer;
BEGIN
 IF j.accepted_at IS NULL OR capture IS NULL OR capture NOT BETWEEN 0 AND j.price
   OR (capture>0 AND j.sent_at IS NULL) THEN RAISE check_violation; END IF;
 IF billing.market_wallet(j.plan) THEN
   IF NOT billing.wallet_settle(j.organization_id,'market',j.id,capture,at_ms) THEN RAISE check_violation; END IF;
 END IF;
 j.charged:=capture;
 cost:=billing.market_cost(j);
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.market_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0
       WHEN h.unit='jobs' AND j.sent_at IS NOT NULL THEN 1 WHEN h.unit='cents' THEN cost ELSE 0 END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.market_hold SET settled=true WHERE order_id=j.id AND NOT settled;
END $function$;

CREATE OR REPLACE FUNCTION billing.market_permitted(w uuid, doc uuid, channel text, recipient uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE team uuid; customer uuid; target uuid:=recipient; mode text; purchased boolean; j jobs.market_order;
BEGIN
 SELECT s.organization_id,s.customer_id,app.service_mode() INTO team,customer,mode
 FROM app.workspace s WHERE s.id=w AND app.ready();
 IF NOT FOUND OR mode IS NULL THEN RETURN false; END IF;
 -- A compacted local observation is still the owner's own analysis. The
 -- authorized session and workspace are checked before this exception.
 IF channel='app' AND mode IN ('selfhost','connect-local') THEN
   RETURN coalesce(session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false),false);
 END IF;
 IF doc IS NULL THEN RETURN false; END IF;
 SELECT d.body->>'delivery'='purchase' INTO purchased FROM data.document d WHERE d.workspace_id=w AND d.id=doc;
 IF NOT FOUND THEN RETURN false; END IF;
 IF purchased IS NOT TRUE THEN
   RETURN NOT EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc);
 END IF;
 IF channel='app' THEN
   IF (session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
       AND app.permits(w,false)) IS NOT TRUE THEN RETURN false; END IF;
   target:=w;
 ELSIF channel IN ('api','mcp') THEN
   SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=team AND g.kind=channel;
   IF NOT FOUND OR (recipient IS NOT NULL AND recipient<>target) THEN RETURN false; END IF;
 ELSIF channel NOT IN ('report','export','reuse') OR channel IS NULL THEN RETURN false;
 END IF;
 FOR j IN SELECT * FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc LOOP
   IF (j.organization_id=team AND j.customer_id=customer AND j.state='complete'
      AND j.plan->>'scope'=j.scope_key AND j.plan#>>'{selection,kind}'=j.kind
      AND j.receipt->>'id'=j.id::text AND j.settled_at IS NOT NULL) IS NOT TRUE THEN RETURN false; END IF;
   IF j.plan->'simulated'='true'::jsonb AND NOT (j.plan ? 'pricing') THEN CONTINUE; END IF;
   IF (j.plan->'simulated'='false'::jsonb AND j.plan ? 'pricing'
      AND j.receipt ?& ARRAY['taskId','externalUsd'] AND (j.receipt->>'chargedCents'=j.charged::text OR (j.plan ? 'wallet' AND j.charged=0))
      AND billing.supplier_permitted(team,w,j.epoch,j.scope_key,j.kind,channel,target)) IS NOT TRUE
   THEN RETURN false; END IF;
 END LOOP;
 RETURN FOUND;
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_available(w uuid, team uuid, customer uuid, who text, terms jsonb, at_ms bigint)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT CASE WHEN terms#>>'{pricing,externalUsd}' IS NULL OR terms ? 'wallet'
   THEN jobs.market_available_standard(w,team,customer,who,terms,at_ms)
   ELSE greatest(0,least(
     billing.direct_remaining(w,team,customer,(terms->>'dailyBudgetCents')::bigint,at_ms),
     billing.market_remaining(w,team,customer,who,at_ms)
   )) END
$function$;

CREATE OR REPLACE FUNCTION jobs.market_available_standard(w uuid, team uuid, customer uuid, who text, terms jsonb, at_ms bigint)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT greatest(0,least(
   CASE WHEN NOT terms ? 'wallet' THEN (terms->>'dailyBudgetCents')::bigint-coalesce((
     SELECT sum(CASE WHEN o.settled_at IS NULL THEN o.price ELSE billing.market_cost(o) END)
     FROM jobs.market_order o WHERE o.workspace_id=w AND o.organization_id=team AND o.accepted_at IS NOT NULL
       AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)),0) END,
   CASE WHEN billing.market_wallet(terms) THEN coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0) END,
   billing.market_remaining(w,team,customer,who,at_ms)
 ))
$function$;

CREATE OR REPLACE FUNCTION jobs.check_market_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (CASE NEW.plan->'simulated'
   WHEN 'true'::jsonb THEN billing.test_profile() AND NOT NEW.plan ? 'wallet' AND EXISTS(SELECT FROM billing.ledger_event e
     WHERE e.organization_id=NEW.organization_id AND e.source='market' AND e.source_id=NEW.id
       AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version
       AND e.beneficiary=NEW.actor)
   WHEN 'false'::jsonb THEN NEW.price BETWEEN 1 AND (NEW.plan->>'dailyBudgetCents')::integer
     AND CASE WHEN NEW.plan ? 'wallet' THEN billing.market_terms(NEW) AND EXISTS(SELECT FROM billing.ledger_event e
         WHERE e.organization_id=NEW.organization_id AND e.source='market' AND e.source_id=NEW.id
           AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version AND e.beneficiary=NEW.actor)
       -- The own supplier account pays only on a self-hosted installation.
       ELSE (billing.test_profile() OR app.service_mode()='selfhost')
         AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=NEW.organization_id
           AND e.source='market' AND e.source_id=NEW.id AND e.kind='reserve') END
 END) IS NOT TRUE
 OR EXISTS(SELECT FROM billing.applies(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.actor) b
   WHERE b.unit='cents' AND NOT EXISTS(SELECT FROM billing.market_hold h
     WHERE h.order_id=NEW.id AND h.budget=b.id AND NOT h.settled
       AND h.amount=CASE b.unit WHEN 'cents' THEN NEW.price ELSE 1 END
       AND h."window"=CASE b.period WHEN 'daily' THEN (NEW.accepted_at/86400000)::text ELSE b.period END))
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='market-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved market order' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.offer_market(w uuid, terms jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE s jsonb:=terms->'selection'; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 customer uuid; at_ms bigint; expiry bigint; doc uuid; pending boolean; oid uuid:=gen_random_uuid(); price integer:=0;
BEGIN
 PERFORM app.lock_module(w,data.document_module(s->>'kind'));
 PERFORM app.lock_purchase(w);
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 expiry:=least(at_ms+300000,(terms->>'validUntil')::bigint);
 IF expiry<=at_ms OR ((terms->>'simulated')::boolean AND NOT billing.test_profile()) THEN RETURN NULL; END IF;
 IF terms ? 'wallet' AND billing.purchase_block(terms#>>'{wallet,channel}','dataforseo',s->>'kind',terms->>'scope') IS NOT NULL
   THEN RETURN '{"error":"closed"}'::jsonb; END IF;
 SELECT EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=customer
    AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')) INTO pending;
 doc:=jobs.reusable_market(w,CASE WHEN (terms->>'refresh')::boolean THEN terms||'{"sameDay":true}'::jsonb ELSE terms END);
 IF NOT pending AND doc IS NULL THEN
   DELETE FROM jobs.market_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
   IF (SELECT count(*) FROM jobs.market_order WHERE workspace_id=w AND actor=who AND state='quoted')>=100
     THEN RETURN '{"error":"quotes_open"}'::jsonb; END IF;
   price:=(terms->>'maximumCents')::integer;
   INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
      modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
   VALUES(oid,w,team,customer,app.config('epoch')::uuid,who,app.session_digest(),app.config('stamp'),
      app.module_stamp(team),terms->>'scope',terms->>'key',terms,s->>'kind','quoted',price,
      (terms->>'priceVersion')::int,at_ms,expiry);
 END IF;
 RETURN jsonb_build_object('id',oid,'domain',s->'domain','kind',s->'kind','host',terms->'host',
   'simulated',terms->'simulated','priceVersion',terms->'priceVersion','maximumCents',price,
   'expiresAt',expiry,'rows',terms->'rows','documentId',doc,'pending',pending,
   'availableCents',jobs.market_available(w,team,customer,who,terms,at_ms))
   || CASE WHEN EXISTS(SELECT FROM data.domain_observation o JOIN app.workspace a ON a.id=o.workspace_id
       AND a.organization_id=team AND a.customer_id=customer
     WHERE o.document_id=doc AND o.market_key='global' AND o.kind IN ('marketLinks','linkReport'))
     THEN '{"globalLinks":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN terms ? 'report' THEN jsonb_build_object('report',terms->'report') ELSE '{}'::jsonb END;
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_allowed(j jobs.market_order)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 -- Closing the channel stops everything not sent yet. A sent order is delivered.
 IF j.sent_at IS NULL AND j.plan ? 'wallet' AND billing.market_lock(j) IS NOT NULL THEN RETURN false; END IF;
 IF j.session_hash='schedule' THEN RETURN jobs.link_schedule_allows(j); END IF;
 IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,j.price)
   THEN RETURN false; END IF;
 IF j.series_id IS NOT NULL THEN
   RETURN EXISTS(SELECT FROM jobs.market_series c WHERE c.id=j.series_id
     AND c.workspace_id=j.workspace_id AND c.organization_id=j.organization_id AND c.customer_id=j.customer_id
     AND c.actor=j.actor AND c.epoch=j.epoch AND c.state IN ('active','complete')
     AND c.consent::text=j.session_hash AND j.scheduled_at=ANY(c.slots)
     AND j.plan=jobs.series_plan(c,j.scheduled_at) AND j.kind='domainSnapshot'
     AND j.price=(c.plan->>'maximumCents')::int AND j.price_version=(c.plan->>'priceVersion')::int
     AND j.purchase_key=c.plan->>'key' AND j.scope_key=c.plan->>'scope' AND jobs.series_authorized(c));
 END IF;
 IF j.sent_at IS NULL AND jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
     AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   FOR SHARE OF m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
     AND j.modules_stamp=app.module_stamp(p.org)
     AND NOT data.document_module(j.kind)=ANY(i.disabled_modules||o.disabled_modules));
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_evidence(j jobs.market_order, evidence jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE usd text:=evidence->>'externalUsd'; proof jsonb;
BEGIN
 IF jsonb_typeof(evidence->'chargedCents') IS DISTINCT FROM 'number'
    OR (evidence->>'chargedCents') !~ '^[0-9]{1,10}$'
    OR (evidence->>'chargedCents')::bigint>j.price THEN RETURN false; END IF;
 proof:=jsonb_build_object('id',j.id,'chargedCents',evidence->'chargedCents');
 IF j.plan ? 'pricing' THEN
   IF j.plan->>'simulated' IS DISTINCT FROM 'false'
      OR jsonb_typeof(evidence->'externalUsd') IS DISTINCT FROM 'string'
      OR usd !~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
      OR pg_input_is_valid(evidence->>'taskId','uuid') IS NOT TRUE
      OR (evidence->>'taskId')::uuid::text IS DISTINCT FROM evidence->>'taskId'
      OR evidence->>'taskId'='00000000-0000-0000-0000-000000000000' THEN RETURN false; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('market-receipt:'||(evidence->>'taskId'),0));
   IF EXISTS(SELECT FROM jobs.market_order prior WHERE prior.id<>j.id
      AND prior.receipt->>'taskId'=evidence->>'taskId') THEN RETURN false; END IF;
   IF (usd::numeric<=(j.plan#>>'{pricing,externalUsd}')::numeric AND
     billing.market_charge(j.plan,usd::numeric)=(evidence->>'chargedCents')::integer)
     IS NOT TRUE THEN RETURN false; END IF;
   proof:=proof||jsonb_build_object('externalUsd',usd,'taskId',evidence->>'taskId');
 END IF;
 RETURN evidence=proof;
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_reconcile(oid uuid, profile text, evidence jsonb, doc uuid, fingerprint text, payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE j jobs.market_order; h record; difference integer; delivered boolean:=false; at_ms bigint;
BEGIN
 IF jobs.market_review(oid,profile) IS NULL THEN RETURN false; END IF;
 SELECT * INTO STRICT j FROM jobs.market_order WHERE id=oid;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.market_order o WHERE o.id=oid AND o.state='unresolved'
   AND o.organization_id=j.organization_id AND o.workspace_id=j.workspace_id
   AND o.customer_id=j.customer_id AND o.actor=j.actor FOR UPDATE;
 IF NOT FOUND OR jobs.market_review(oid,profile) IS NULL THEN RETURN false; END IF;
 IF jobs.market_evidence(j,evidence,payload) IS NOT TRUE OR num_nonnulls(doc,fingerprint,payload) NOT IN (0,3)
   THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 -- A restored order can prove the original expense, but a new epoch can
 -- never inherit consent to publish a payload from the old installation.
 IF payload IS NOT NULL AND j.epoch=app.config('epoch')::uuid THEN
   SELECT r.doc_id,r.token INTO doc,fingerprint FROM jobs.market_successor(j,doc,fingerprint) r;
   delivered:=jobs.publish_market(j,doc,fingerprint,payload,at_ms);
 END IF;

 -- Settlement released the wallet and recorded the maximum direct expense.
 -- Correct only the original non-parallel cents counters, including any
 -- organization limit added while the order was still pending.
 IF NOT billing.market_wallet(j.plan) THEN
   difference:=j.price-(evidence->>'chargedCents')::integer;
   FOR h IN SELECT l.* FROM billing.market_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.unit='cents' AND b.period<>'parallel'
       ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR h.amount<>j.price THEN RAISE check_violation; END IF;
     PERFORM billing.correct_spend(h.budget,h."window",j.settled_at,h.amount,difference);
   END LOOP;
 END IF;
 -- Keep the original settlement time and the released test wallet charge.
 UPDATE jobs.market_order SET state=CASE WHEN delivered THEN 'complete' ELSE 'failed' END,
   failure=CASE WHEN payload IS NOT NULL AND NOT delivered
     THEN CASE WHEN jobs.market_allowed(j) THEN 'undelivered' ELSE 'revoked' END END,
   receipt=evidence,next_check_at=NULL,document_id=CASE WHEN delivered THEN doc END,
   charged=CASE WHEN delivered AND NOT billing.market_wallet(j.plan)
                THEN (evidence->>'chargedCents')::integer ELSE 0 END
 WHERE id=oid AND state='unresolved';
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id
   AND organization_id=j.organization_id AND customer_id=j.customer_id;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION jobs.deliver_market_answer(oid uuid, profile text, evidence jsonb, doc uuid, fingerprint text, payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE j jobs.market_order; at_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT o.* INTO j FROM jobs.market_order o JOIN jobs.market_answer a ON a.order_id=o.id
 WHERE o.id=oid AND o.scope_key=profile AND o.epoch=app.config('epoch')::uuid AND o.state='failed';
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.market_order o WHERE o.id=oid AND o.state='failed'
   AND o.organization_id=j.organization_id AND o.workspace_id=j.workspace_id
   AND o.customer_id=j.customer_id AND o.actor=j.actor FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF payload IS NULL OR evidence-'backlinkRows' IS DISTINCT FROM j.receipt-'backlinkRows'
   OR jobs.market_evidence(j,evidence,payload) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT r.doc_id,r.token INTO doc,fingerprint FROM jobs.market_successor(j,doc,fingerprint) r;
 IF NOT jobs.publish_market(j,doc,fingerprint,payload,at_ms) THEN RETURN false; END IF;
 UPDATE jobs.market_order SET state='complete',failure=NULL,document_id=doc,receipt=evidence,
   charged=CASE WHEN NOT billing.market_wallet(plan) THEN (evidence->>'chargedCents')::integer ELSE charged END
 WHERE id=oid;
 DELETE FROM jobs.market_answer WHERE order_id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION jobs.accept_market(w uuid, confirmed jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); oid uuid:=(confirmed->>'id')::uuid;
 j jobs.market_order; at_ms bigint;
BEGIN
 IF app.config('market_request') IS DISTINCT FROM oid::text OR oid IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM jobs.request r WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='market.order'
   AND r.key=oid AND NOT r.rejected AND r.operation_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND workspace_id=w AND organization_id=team AND actor=who;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM billing.lock_parents(w,team,j.customer_id,who);
 PERFORM app.lock_module(w,data.document_module(j.kind));
 PERFORM app.lock_purchase(w);
 SELECT * INTO j FROM jobs.market_order WHERE id=oid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR j.state<>'quoted' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=at_ms
   OR (j.plan ? 'pricing' AND j.created_at/86400000<>at_ms/86400000)
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR confirmed IS DISTINCT FROM (jsonb_build_object('id',j.id,'confirmed',true,
      'priceVersion',j.price_version,'maximumCents',j.price) ||
      CASE WHEN j.plan ? 'pricing' AND NOT j.plan ? 'wallet' THEN jsonb_build_object(
        'externalUsd',j.plan#>>'{pricing,externalUsd}') ELSE '{}'::jsonb END)
   OR EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=j.customer_id
       AND o.purchase_key=j.purchase_key AND o.id<>j.id
       AND (o.state IN ('queued','checking','unresolved') OR o.settled_at>=j.created_at))
   OR jobs.reusable_market(w,CASE WHEN (j.plan->>'refresh')::boolean
       THEN j.plan||'{"sameDay":true}'::jsonb ELSE j.plan END) IS NOT NULL
   THEN RETURN 'conflict'; END IF;
 IF jobs.market_available(w,team,j.customer_id,who,j.plan,at_ms)<j.price OR NOT billing.market_reserve(j,at_ms) THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
   RETURN 'denied';
 END IF;
 UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
 RETURN 'accepted';
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_charges(j jobs.market_order)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('maximumCents',j.price,'chargedCents',amount)
   || CASE WHEN j.plan->>'simulated'='false' AND j.plan#>>'{pricing,externalUsd}' IS NOT NULL AND NOT j.plan ? 'wallet'
      THEN jsonb_build_object(
        'externalUsd',j.plan#>>'{pricing,externalUsd}',
        'actualUsd',CASE WHEN j.state='failed' AND j.sent_at IS NULL THEN '0' ELSE j.receipt->>'externalUsd' END,
        'budget',jsonb_build_object('maximumCents',j.price,'usedCents',amount,'eurPerUsd',j.plan#>>'{pricing,eurPerUsd}'))
      ELSE '{}'::jsonb END
 FROM (SELECT CASE WHEN j.state='unresolved' AND j.plan->>'simulated'='false' THEN NULL
                   ELSE billing.market_cost(j) END AS amount) invoice
$function$;

CREATE OR REPLACE FUNCTION jobs.series_ceiling(c jobs.market_series)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('totalCents',(c.plan->>'maximumCents')::integer*cardinality(c.slots),
   'totalExternalUsd',CASE WHEN NOT c.plan ? 'wallet' THEN trim_scale((c.plan#>>'{pricing,externalUsd}')::numeric*cardinality(c.slots))::text END)
$function$;

CREATE OR REPLACE FUNCTION jobs.series_summary(c jobs.market_series, profile_key text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT jsonb_build_object(
   'id',c.id,'version',c.version,'workspaceId',c.workspace_id,'selection',c.plan->'selection',
   'cadence',c.cadence,'firstAt',c.slots[1],'slots',c.slots,'nextAt',c.next_at,
   'maximumRuns',cardinality(c.slots),'admitted',count(j.id),'state',c.state,'reason',c.reason,
   'canResume',(c.state IN ('paused','blocked') AND c.actor=app.config('actor') AND c.profile=profile_key
     AND c.slots[cardinality(c.slots)]>now_ms AND jobs.series_authorized(c)) IS TRUE,
   'host',c.plan->'host','simulated',c.plan->'simulated','rows',c.plan->'rows',
   'priceVersion',c.plan->'priceVersion','maximumCents',c.plan->'maximumCents',
   'availableCents',jobs.market_available(c.workspace_id,c.organization_id,c.customer_id,app.config('actor'),c.plan,now_ms),
   'validUntil',c.plan->'validUntil','expiresAt',c.expires_at,
   'runs',coalesce(jsonb_agg(jsonb_build_object('scheduledAt',j.scheduled_at,
       'order',jobs.latest_market(c.workspace_id,j.kind,j.purchase_key,j.id))
       ORDER BY j.scheduled_at DESC) FILTER(WHERE j.id IS NOT NULL),'[]'::jsonb))
   || jobs.series_ceiling(c)
   || CASE WHEN c.plan ? 'pricing' AND NOT c.plan ? 'wallet' THEN jsonb_build_object('pricing',c.plan->'pricing') ELSE '{}'::jsonb END
   || CASE WHEN c.replace_id IS NOT NULL THEN jsonb_build_object('replace',
      jsonb_build_object('id',c.replace_id,'version',c.replace_version)) ELSE '{}'::jsonb END
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS now_ms) clock
 LEFT JOIN jobs.market_order j ON j.series_id=c.id AND j.workspace_id=c.workspace_id
   AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
   AND j.accepted_at IS NOT NULL
 GROUP BY now_ms
$function$;

CREATE OR REPLACE FUNCTION billing.supplier_invoices(team uuid, from_ms bigint, until_ms bigint)
 RETURNS TABLE(customer uuid, at bigint, service text, price_version integer, outcome text, usd numeric, eur numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT j.customer_id,j.settled_at,'market',j.price_version,i.outcome,
   CASE WHEN i.outcome<>'unclear' THEN i.usd END,
   CASE WHEN i.outcome<>'unclear' THEN i.usd*(j.plan#>>'{pricing,eurPerUsd}')::numeric END
 FROM jobs.market_order j CROSS JOIN LATERAL (SELECT (j.receipt->>'externalUsd')::numeric AS usd,
   CASE WHEN j.state='unresolved' OR j.receipt->>'externalUsd' IS NULL THEN 'unclear'
        WHEN j.state='complete' THEN 'delivered' ELSE 'undelivered' END AS outcome) i
 WHERE j.organization_id=team AND j.settled_at>=from_ms AND j.settled_at<until_ms
   AND j.sent_at IS NOT NULL AND j.plan ? 'pricing' AND NOT billing.market_wallet(j.plan)
 UNION ALL
 SELECT j.customer_id,j.settled_at,j.plan#>>'{quote,kind}',j.price_version,i.outcome,i.usd,
   i.usd*(j.plan#>>'{rates,eurPerUsd}')::numeric
 FROM jobs.keyword_order j CROSS JOIN LATERAL (
   SELECT 'unclear'::text AS outcome,NULL::numeric AS usd
   WHERE j.state='unresolved' OR j.receipt->>'costUsd' IS NULL
   UNION ALL
   SELECT CASE WHEN task.received THEN 'delivered' ELSE 'undelivered' END,sum(task.fee)
   FROM (
     SELECT coalesce(max(a.cost_usd),max((t->>'costUsd')::numeric)) AS fee,
       bool_or(coalesce(s->>'state' IN ('complete','partial','empty'),false) OR EXISTS(
         SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
           AND r.keyword_id=(t->>'id')::uuid AND r.order_id=j.id)) AS received
     FROM jsonb_array_elements(j.receipt->'tickets') t
     LEFT JOIN jsonb_array_elements(j.receipt->'statuses') s ON s->>'id'=t->>'id'
     LEFT JOIN jobs.keyword_adjustment a ON a.order_id=j.id AND a.keyword_id::text=t->>'id'
     GROUP BY t->>'taskId') task
   WHERE j.state<>'unresolved' AND j.receipt->>'costUsd' IS NOT NULL
   GROUP BY task.received
 ) i
 WHERE j.organization_id=team AND j.settled_at>=from_ms AND j.settled_at<until_ms
   AND j.sent_at IS NOT NULL AND j.plan#>'{rates,direct}' IS NOT NULL
   AND j.plan#>>'{quote,channel}'='selfhost'
$function$;

CREATE OR REPLACE FUNCTION billing.monthly_usage(team uuid, client uuid, period text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE label text; first_day date; from_ms bigint; until_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR period IS NULL OR period!~'^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'
 THEN RETURN NULL; END IF;
 SELECT c.name INTO label FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
   JOIN app.customer c ON c.organization_id=m.organization_id
   WHERE i.granted_site IS NULL AND i.granted_org IS NULL AND m.organization_id=team AND m.active
     AND m.level<>'customer' AND c.id=client AND c.name IS NOT NULL
     AND EXISTS(SELECT FROM app.installation WHERE enabled)
     AND (m.role IN ('owner','admin') OR (m.billing AND (m.scope='all' OR
       (m.scope='customer' AND EXISTS(SELECT FROM app.assignment a
        WHERE a.organization_id=team AND a.user_id=m.user_id AND a.target=client)))));
 IF label IS NULL THEN RETURN NULL; END IF;
 first_day:=(period||'-01')::date;
 from_ms:=(first_day-date '1970-01-01')::bigint*86400000;
 until_ms:=((first_day+interval '1 month')::date-date '1970-01-01')::bigint*86400000;
 RETURN (WITH deliveries AS (
   SELECT b.created_at,j.price_version,'audit' AS service,'platform' AS basis,b.amount*0.01 AS cost
   FROM billing.journal b JOIN jobs.operation j ON j.id=b.operation_id AND j.workspace_id=b.workspace_id
   WHERE j.organization_id=team AND j.customer_id=client AND b.entry='capture'
     AND b.created_at>=from_ms AND b.created_at<until_ms
   UNION ALL
   SELECT b.created_at,j.price_version,j.plan#>>'{quote,kind}',
     CASE WHEN j.plan#>>'{quote,channel}'<>'selfhost' THEN 'platform'
          WHEN j.state='completed' AND j.receipt->>'costCents' IS NOT NULL THEN 'direct' ELSE 'unpriced' END,
     CASE WHEN j.plan#>>'{quote,channel}'<>'selfhost' THEN b.amount*0.01
          WHEN j.state='completed' AND j.receipt->>'costCents' IS NOT NULL
          THEN (j.receipt->>'costUsd')::numeric*(j.plan#>>'{rates,eurPerUsd}')::numeric END
   FROM billing.keyword_journal b JOIN jobs.keyword_order j ON j.id=b.order_id
   WHERE j.organization_id=team AND j.customer_id=client AND b.entry='capture'
     AND b.created_at>=from_ms AND b.created_at<until_ms AND j.plan#>'{rates,direct}' IS NULL
   UNION ALL
   SELECT j.settled_at,j.price_version,'market',
     CASE WHEN billing.market_wallet(j.plan) THEN 'platform' ELSE 'direct' END,j.charged*0.01
   FROM jobs.market_order j
   WHERE j.organization_id=team AND j.customer_id=client AND j.state='complete'
     AND j.settled_at>=from_ms AND j.settled_at<until_ms
     AND (billing.market_wallet(j.plan) OR NOT j.plan ? 'pricing')
   UNION ALL
   SELECT i.at,i.price_version,i.service,
     CASE i.outcome WHEN 'delivered' THEN 'direct' WHEN 'undelivered' THEN 'undelivered' ELSE 'unpriced' END,i.eur
   FROM billing.supplier_invoices(team,from_ms,until_ms) i
   WHERE i.customer=client AND (i.outcome='unclear' OR i.usd>0)
 ), grouped AS (
   SELECT date '1970-01-01'+(created_at/86400000)::integer AS day,service,basis,price_version,count(*) AS jobs,sum(cost) AS amount
   FROM deliveries GROUP BY 1,2,3,4
 )
 SELECT jsonb_build_object('organizationId',team,'customer',jsonb_build_object('id',client,'name',label),
   'lines',coalesce(jsonb_agg(jsonb_build_object('date',day,'service',service,'basis',basis,
     'priceVersion',price_version,'count',jobs,'costEur',trim_scale(amount)::text)
     ORDER BY day,service,basis,price_version),'[]'::jsonb))
 FROM grouped);
END $function$;


REVOKE ALL ON FUNCTION billing.channel_markup(text),billing.market_wallet(jsonb),billing.market_charge(jsonb,numeric),
 billing.market_terms(jobs.market_order),billing.market_lock(jobs.market_order)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
