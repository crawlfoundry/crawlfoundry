-- Parallel job slots protect a crawled host (19 Dec 2026, docs/backlinks.md).
-- Purchased data (market reports, link lists, ranking checks) never reaches the
-- host, so it no longer takes or waits for a workspace, host or installation slot.
-- One backlink fetch is up to a dozen orders and a ranking check may stay open for
-- a day. Money budgets, daily job counts and the wallet still apply unchanged.

CREATE OR REPLACE FUNCTION billing.market_reserve(j jobs.market_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; bucket text; amount integer;
BEGIN
 IF j.state IS DISTINCT FROM 'quoted' OR j.accepted_at IS NOT NULL
   OR jsonb_typeof(j.plan->'simulated') IS DISTINCT FROM 'boolean' THEN RAISE check_violation; END IF;
 IF (j.plan->>'simulated')::boolean THEN
   IF NOT billing.wallet_reserve(j.organization_id,'market',j.id,j.actor,j.price,j.price,j.price_version,at_ms)
     THEN RETURN false; END IF;
 END IF;
 FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor)
     WHERE unit<>'pages' AND period<>'parallel' ORDER BY id LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
     ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
     WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
   IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.market_hold(order_id,budget,"window",amount) VALUES(j.id,b.id,bucket,amount);
 END LOOP;
 RETURN true;
EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION jobs.check_market_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (CASE NEW.plan->'simulated'
   WHEN 'true'::jsonb THEN billing.test_profile() AND EXISTS(SELECT FROM billing.ledger_event e
     WHERE e.organization_id=NEW.organization_id AND e.source='market' AND e.source_id=NEW.id
       AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version
       AND e.beneficiary=NEW.actor)
   WHEN 'false'::jsonb THEN NEW.price BETWEEN 1 AND (NEW.plan->>'dailyBudgetCents')::integer
     AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=NEW.organization_id
       AND e.source='market' AND e.source_id=NEW.id AND e.kind='reserve')
 END) IS NOT TRUE
 OR EXISTS(SELECT FROM billing.applies(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.actor) b
   WHERE b.unit<>'pages' AND b.period<>'parallel' AND NOT EXISTS(SELECT FROM billing.market_hold h
     WHERE h.order_id=NEW.id AND h.budget=b.id AND NOT h.settled
       AND h.amount=CASE b.unit WHEN 'cents' THEN NEW.price ELSE 1 END
       AND h."window"=CASE b.period WHEN 'daily' THEN (NEW.accepted_at/86400000)::text ELSE b.period END))
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='market-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved market order' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION jobs.market_available_standard(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,least(
   (terms->>'dailyBudgetCents')::bigint-coalesce((
     SELECT sum(CASE WHEN o.settled_at IS NULL THEN o.price ELSE billing.market_cost(o) END)
     FROM jobs.market_order o WHERE o.workspace_id=w AND o.organization_id=team AND o.accepted_at IS NOT NULL
       AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)),0),
   CASE WHEN (terms->>'simulated')::boolean THEN (billing.reconciliation(team,at_ms)->>'availableCents')::bigint END,
   (SELECT min(CASE WHEN b.unit='cents' THEN b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0)
      WHEN coalesce(c.reserved,0)::bigint+coalesce(c.consumed,0)>=b.maximum THEN 0 END)
    FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
     AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
    WHERE b.unit<>'pages' AND b.period<>'parallel')
 ))
$$;

CREATE OR REPLACE FUNCTION jobs.market_available(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN terms#>>'{pricing,externalUsd}' IS NULL
   THEN jobs.market_available_standard(w,team,customer,who,terms,at_ms)
   ELSE greatest(0,least(
     billing.direct_remaining(w,team,customer,(terms->>'dailyBudgetCents')::bigint,at_ms),
     (SELECT min(CASE WHEN b.unit='cents' THEN b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0)
        WHEN coalesce(c.reserved,0)::bigint+coalesce(c.consumed,0)>=b.maximum THEN 0 END)
      FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
        AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
      WHERE b.unit<>'pages' AND b.period<>'parallel')
   )) END
$$;

CREATE OR REPLACE FUNCTION jobs.reserve_keyword_wallet(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=j.organization_id; who text:=j.actor; w uuid:=j.workspace_id; oid uuid:=j.id;
 b billing.budget; q jsonb:=j.plan->'quote'; bucket text; amount integer; risk bigint;
BEGIN
 -- An in-flight or unresolved effect cannot be purchased under another key.
 -- Do not let a second tab use a stale quote after the first one settled.
 IF EXISTS (
   SELECT FROM jobs.keyword_order other
   WHERE other.workspace_id=w AND other.customer_id=j.customer_id AND other.scope_key=j.scope_key AND other.id<>oid
     AND ((other.plan#>>'{quote,kind}'='metrics')=(q->>'kind'='metrics'))
     AND other.accepted_at IS NOT NULL AND (other.settled_at IS NULL OR other.state='unresolved' OR other.settled_at>=j.created_at)
     AND EXISTS(SELECT FROM jsonb_array_elements_text(j.plan->'purchases') p
       WHERE jobs.keyword_blocks(other,p.value))
 ) THEN RETURN 'conflict'; END IF;
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO risk
 FROM jobs.keyword_order o WHERE o.scope_key=j.scope_key AND o.accepted_at IS NOT NULL AND (
   o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 IF admit IS TRUE AND risk+j.exposure<=(j.plan#>>'{rates,riskLimitCents}')::integer THEN
   admit:=billing.keyword_reserve(j,at_ms);
 ELSE admit:=false; END IF;
 IF admit IS NOT TRUE THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
   RETURN 'denied';
 END IF;
 FOR b IN SELECT * FROM billing.applies(w,team,j.customer_id,who)
     WHERE unit<>'pages' AND period<>'parallel' ORDER BY id LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=bucket
    AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.keyword_hold(order_id,budget,"window",amount) VALUES(oid,b.id,bucket,amount);
 END LOOP;
 INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at) VALUES (oid,'reserve',j.price,at_ms);
 UPDATE jobs.keyword_order SET accepted_at=at_ms,state='queued',next_check_at=at_ms+30000 WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
 RETURN 'queued';
END $$;

CREATE OR REPLACE FUNCTION jobs.keyword_availability(w uuid,selected uuid[])
RETURNS TABLE(offer_id uuid,availability jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); customer uuid;
 at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 profile text:=app.config('keyword_scope'); channel text:=app.config('keyword_channel');
 wallet bigint; liquid bigint; spending bigint; daily bigint; slots bigint; exposure bigint;
 disclose boolean;
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('keywords',false)
    OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
    OR cardinality(selected) NOT BETWEEN 1 AND 30 THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 -- Billing access is separate from permission to manage keywords. Never expose
 -- shared supplier capacity or the balances of a different payer.
 disclose:=billing.available(team) IS NOT NULL;
 IF channel<>'selfhost' THEN
   wallet:=coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0);
   IF disclose AND wallet>0 THEN
     SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
       WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   END IF;
 END IF;
 SELECT min(leftover) FILTER (WHERE unit='jobs'),min(leftover) FILTER (WHERE unit='cents'),
        min(leftover) FILTER (WHERE unit='cents' AND kind='organization' AND period='daily')
 INTO slots,spending,daily
 FROM (
   SELECT b.kind,b.period,b.unit,b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0) AS leftover
   FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
    AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
   WHERE b.unit<>'pages' AND b.period<>'parallel'
 ) limits;
 -- Match jobs.reserve_keyword_wallet, including unsettled and unresolved work.
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO exposure
 FROM jobs.keyword_order o WHERE o.scope_key=profile AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 RETURN QUERY
 WITH targets AS (
   SELECT j.id,j.plan,j.price,j.exposure AS needed,j.created_at
   FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.organization_id=team AND j.customer_id=customer
     AND j.id=ANY(selected) AND j.actor=who AND j.session_hash=app.session_digest()
     AND j.state='quoted' AND j.epoch=app.config('epoch')::uuid AND j.scope_key=profile
     AND j.plan#>>'{quote,channel}'=channel AND j.access_stamp=app.config('stamp')
     AND j.modules_stamp=app.module_stamp(team) AND w=app.module_site('keywords',true)
   UNION ALL
   SELECT r.id,r.plan,(r.plan#>>'{quote,maximumCents}')::integer,(r.plan->>'exposureCents')::integer,at_ms
   FROM jobs.visible_campaigns(w) r WHERE r.id=ANY(selected) AND r.actor=who
     AND r.state IN ('active','paused','blocked') AND r.plan->>'scope'=profile
     AND r.plan#>>'{quote,channel}'=channel AND jobs.campaign_valid(r)
 ), costs AS (
   SELECT t.*,coalesce(t.plan#>>'{rates,connectTest}'='true',false) AS remote,
     CASE WHEN channel='selfhost' AND t.plan#>'{rates,direct}' IS NOT NULL
       THEN billing.direct_remaining(w,team,customer,(t.plan#>>'{rates,riskLimitCents}')::bigint,at_ms)
     END AS shared_remaining
   FROM targets t WHERE jobs.keyword_direct_allowed(w,team,customer,t.plan)
 )
 SELECT t.id,jsonb_build_object('checkedAt',at_ms,
   'availableCents',CASE WHEN disclose AND NOT t.remote THEN
     CASE WHEN channel='selfhost' THEN CASE WHEN least(daily,t.shared_remaining) IS NOT NULL
          THEN greatest(0,least(daily,t.shared_remaining)) END
          ELSE greatest(0,least(wallet,spending)) END END,
   'giftCents',CASE WHEN disclose AND NOT t.remote AND liquid IS NOT NULL
     THEN least(t.price,greatest(0,wallet-liquid)) END,
   'reason',CASE
     WHEN EXISTS(SELECT FROM jobs.keyword_order o
       WHERE o.workspace_id=w AND o.customer_id=customer AND o.scope_key=profile AND o.id<>t.id
        AND (o.plan#>>'{quote,kind}'='metrics')=(t.plan#>>'{quote,kind}'='metrics')
        AND o.accepted_at IS NOT NULL AND (o.settled_at IS NULL OR o.state='unresolved' OR o.settled_at>=t.created_at)
        AND EXISTS(SELECT FROM jsonb_array_elements_text(t.plan->'purchases') p WHERE jobs.keyword_blocks(o,p.value)))
       THEN 'overlap'
     WHEN slots<1 OR spending<t.price OR (channel='selfhost' AND least(daily,t.shared_remaining)<t.needed) THEN 'limit'
     WHEN NOT t.remote AND wallet<t.price THEN 'balance'
     WHEN exposure+t.needed>(t.plan#>>'{rates,riskLimitCents}')::bigint THEN 'capacity'
   END)
   || CASE WHEN t.shared_remaining IS NOT NULL THEN jsonb_build_object('budget',
       jsonb_build_object('maximumCents',t.needed,'eurPerUsd',t.plan#>>'{rates,eurPerUsd}'))
      ELSE '{}'::jsonb END
 FROM costs t;
END $$;

-- One competitor purchase opens 17 offers and a backlink fetch 12, each valid for five
-- minutes. A person may hold 100 open offers per website. Beyond that the answer names
-- the full cap itself instead of the general job limit.
CREATE OR REPLACE FUNCTION jobs.offer_market(w uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb:=terms->'selection'; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 customer uuid; at_ms bigint; expiry bigint; doc uuid; pending boolean; oid uuid:=gen_random_uuid(); price integer:=0;
BEGIN
 PERFORM app.lock_module(w,data.document_module(s->>'kind'));
 PERFORM app.lock_management(w,false);
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 expiry:=least(at_ms+300000,(terms->>'validUntil')::bigint);
 IF expiry<=at_ms OR ((terms->>'simulated')::boolean AND NOT billing.test_profile()) THEN RETURN NULL; END IF;
 SELECT EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=customer
    AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')) INTO pending;
 IF NOT (terms->>'refresh')::boolean THEN doc:=jobs.reusable_market(w,terms); END IF;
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
   || CASE WHEN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc
     AND ((d.kind='marketLinks' AND d.body->'globalLinks'='true'::jsonb) OR d.kind='linkReport'))
     THEN '{"globalLinks":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN terms ? 'report' THEN jsonb_build_object('report',terms->'report') ELSE '{}'::jsonb END;
END $$;

-- Release the slots that open purchases still hold. Settlement skips settled holds.
WITH freed AS (
  UPDATE billing.market_hold h SET settled=true FROM billing.budget b
  WHERE h.budget=b.id AND b.period='parallel' AND NOT h.settled
  RETURNING h.budget,h."window",h.amount
), keyword AS (
  UPDATE billing.keyword_hold h SET settled=true FROM billing.budget b
  WHERE h.budget=b.id AND b.period='parallel' AND NOT h.settled
  RETURNING h.budget,h."window",h.amount
), total AS (
  SELECT budget,"window",sum(amount) AS amount FROM (SELECT * FROM freed UNION ALL SELECT * FROM keyword) x
  GROUP BY budget,"window"
)
UPDATE billing.counter c SET reserved=greatest(0,c.reserved-t.amount)
FROM total t WHERE c.budget=t.budget AND c."window"=t."window";
