ALTER TABLE billing.market_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.market_hold TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.market_hold FROM PUBLIC,cf_app,cf_worker;

-- Extend the existing wallet's origin allowlist. Settlement already uses the
-- original reservation's source, price version and grant allocation.
CREATE OR REPLACE FUNCTION billing.wallet_reserve(team uuid,origin text,reference_id uuid,actor_id text,
 cents integer,paid_ceiling integer,price_version integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect','market') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 PERFORM billing.lock_book(team);
 -- The deterministic event identity also binds the paid portion of consent.
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 state:=billing.reconciliation(team,at_ms);
 payable:=(state->>'availableCents')::bigint;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms)
     AND (f.expires_at IS NULL OR f.expires_at>at_ms)
   ORDER BY (f.kind='gift') DESC,f.expires_at NULLS LAST,f.granted_at,f.grant_id LOOP
   share:=least(g.available,remaining);
   IF g.kind='gift' THEN share:=least(share,billing.gift_remaining(g.beneficiary,at_ms));
   ELSE cash:=cash+share; END IF;
   PERFORM billing.post(team,op,g.grant_id,'available','reserved',share);
   remaining:=remaining-share;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 OR cash>paid_ceiling THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(team,0,cents);
 RETURN true;
END $$;

-- The caller locks the parent resources and the quote. A limit refusal rolls
-- back every hold in this block, including the wallet posting.
CREATE FUNCTION billing.market_reserve(j jobs.market_order,at_ms bigint) RETURNS boolean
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
     WHERE unit<>'pages' ORDER BY id LOOP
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

-- A direct invoice can cost the operator money even after access to the
-- delivery was revoked. Unknown supplier outcomes keep the full exposure.
CREATE FUNCTION billing.market_cost(j jobs.market_order) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (j.plan->>'simulated')::boolean THEN j.charged
   WHEN j.state='unresolved' THEN j.price
   ELSE coalesce((j.receipt->>'chargedCents')::integer,j.charged) END
$$;

CREATE FUNCTION billing.market_settle(j jobs.market_order,capture integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; cost integer;
BEGIN
 IF j.accepted_at IS NULL OR capture IS NULL OR capture NOT BETWEEN 0 AND j.price
   OR (capture>0 AND j.sent_at IS NULL) THEN RAISE check_violation; END IF;
 IF (j.plan->>'simulated')::boolean THEN
   IF NOT billing.wallet_settle(j.organization_id,'market',j.id,capture,at_ms) THEN RAISE check_violation; END IF;
 END IF;
 j.charged:=capture;
 cost:=billing.market_cost(j);
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.market_hold l JOIN billing.budget b ON b.id=l.budget
     WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0
       WHEN h.unit='jobs' AND j.sent_at IS NOT NULL THEN 1 WHEN h.unit='cents' THEN cost ELSE 0 END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.market_hold SET settled=true WHERE order_id=j.id AND NOT settled;
END $$;
REVOKE ALL ON FUNCTION billing.market_cost(jobs.market_order),billing.market_reserve(jobs.market_order,bigint),
 billing.market_settle(jobs.market_order,integer,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Keep the Connect wrapper. Turning on a limit mid-day must also count market
-- orders already admitted in this UTC window, including outstanding holds.
CREATE OR REPLACE FUNCTION billing.daily_limit_direct(team uuid,expected text,version integer,ceiling_cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 m app.membership; prior billing.budget; bucket text; day_start bigint; committed bigint; spent bigint;
 result jsonb:=jsonb_build_object('organizationId',team);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team)->>'role' IS DISTINCT FROM 'owner' OR ceiling_cents IS NULL OR ceiling_cents<0
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role<>'owner' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM billing.budget WHERE kind='organization' AND subject=team::text
    AND unit='cents' AND period='daily' FOR UPDATE;
 IF prior.maximum=ceiling_cents THEN RETURN result; END IF;
 bucket:=floor(extract(epoch FROM clock_timestamp())/86400)::bigint::text;
 day_start:=bucket::bigint*86400000;
 IF prior.id IS NULL THEN
   -- Initial setup must include the whole current window. Attach existing
   -- open holds so that a later release or partial capture still reconciles.
   WITH admitted AS (
     SELECT r.amount AS amount,c.amount AS charge,c.operation_id IS NULL AND l.operation_id IS NULL AS pending
     FROM jobs.operation j JOIN billing.journal r ON r.operation_id=j.id AND r.entry='reserve'
     LEFT JOIN billing.journal c ON c.operation_id=j.id AND c.entry='capture'
     LEFT JOIN billing.journal l ON l.operation_id=j.id AND l.entry='release'
     WHERE j.organization_id=team AND r.created_at>=day_start AND r.created_at<day_start+86400000
     UNION ALL
     SELECT CASE WHEN j.plan#>>'{quote,channel}'='selfhost' THEN j.exposure ELSE j.price END,
        CASE WHEN j.plan#>>'{quote,channel}'='selfhost' AND j.sent_at IS NOT NULL
          THEN coalesce((j.receipt->>'costCents')::integer,j.exposure) ELSE j.charged END,
        j.settled_at IS NULL
     FROM jobs.keyword_order j WHERE j.organization_id=team
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000
     UNION ALL
     SELECT j.price,billing.market_cost(j),j.settled_at IS NULL
     FROM jobs.market_order j WHERE j.organization_id=team
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000
   )
   SELECT coalesce(sum(amount) FILTER(WHERE pending),0),coalesce(sum(charge) FILTER(WHERE NOT pending),0)
     INTO committed,spent FROM admitted;
   IF committed+spent>ceiling_cents THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'organization',team::text,'cents','daily',ceiling_cents) RETURNING id INTO prior.id;
   INSERT INTO billing.counter(budget,"window",reserved,consumed) VALUES(prior.id,bucket,committed,spent);
   INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     SELECT j.workspace_id,j.id,prior.id,bucket,r.amount
     FROM jobs.operation j JOIN billing.journal r ON r.operation_id=j.id AND r.entry='reserve'
     WHERE j.organization_id=team AND r.created_at>=day_start AND r.created_at<day_start+86400000
       AND NOT EXISTS(SELECT FROM billing.journal b WHERE b.operation_id=j.id AND b.entry<>'reserve');
   INSERT INTO billing.keyword_hold(order_id,budget,"window",amount)
     SELECT j.id,prior.id,bucket,CASE WHEN j.plan#>>'{quote,channel}'='selfhost' THEN j.exposure ELSE j.price END
     FROM jobs.keyword_order j WHERE j.organization_id=team AND j.settled_at IS NULL
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000;
   INSERT INTO billing.market_hold(order_id,budget,"window",amount)
     SELECT j.id,prior.id,bucket,j.price
     FROM jobs.market_order j WHERE j.organization_id=team AND j.settled_at IS NULL
       AND j.accepted_at>=day_start AND j.accepted_at<day_start+86400000;
 ELSE
   IF EXISTS(SELECT FROM billing.counter WHERE budget=prior.id AND "window"=bucket
       AND reserved::bigint+consumed>ceiling_cents) THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
   UPDATE billing.budget SET maximum=ceiling_cents WHERE id=prior.id;
 END IF;
 PERFORM app.org_event(team,'dailyLimit',m.user_id,team::text,NULL,prior.maximum::text,ceiling_cents::text);
 RETURN result;
END $$;

-- Only delivered orders reach the customer statement. Direct invoices are
-- separate from wallet bookings and keep the original customer.
CREATE OR REPLACE FUNCTION billing.monthly_usage(team uuid,client uuid,period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
     AND b.created_at>=from_ms AND b.created_at<until_ms
   UNION ALL
   SELECT j.settled_at,j.price_version,'market',
     CASE WHEN (j.plan->>'simulated')::boolean THEN 'platform' ELSE 'direct' END,j.charged*0.01
   FROM jobs.market_order j
   WHERE j.organization_id=team AND j.customer_id=client AND j.state='complete'
     AND j.settled_at>=from_ms AND j.settled_at<until_ms
 ), grouped AS (
   SELECT date '1970-01-01'+(created_at/86400000)::integer AS day,service,basis,price_version,count(*) AS jobs,sum(cost) AS amount
   FROM deliveries GROUP BY 1,2,3,4
 )
 SELECT jsonb_build_object('organizationId',team,'customer',jsonb_build_object('id',client,'name',label),
   'lines',coalesce(jsonb_agg(jsonb_build_object('date',day,'service',service,'basis',basis,
     'priceVersion',price_version,'count',jobs,'costEur',trim_scale(amount)::text)
     ORDER BY day,service,basis,price_version),'[]'::jsonb))
 FROM grouped);
END $$;

CREATE OR REPLACE FUNCTION billing.wallet_history(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH caller AS MATERIALIZED (
   SELECT i.actor, m.role IN ('owner','admin') AS admin, m.scope
   FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND i.granted_site IS NULL AND i.granted_org IS NULL
     AND m.organization_id=team AND m.active AND m.level<>'customer'
     AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing))
     AND EXISTS(SELECT FROM app.installation WHERE enabled)
 ), snapshot AS (
   SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms
 ), visible AS MATERIALIZED (
   SELECT p.site,p.customer,p.domain
   FROM caller c CROSS JOIN LATERAL app.authority(c.actor) p
   WHERE p.org=team AND (c.admin OR c.scope<>'none')
 ), ledger AS NOT MATERIALIZED (
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,NULL::text AS purpose
   FROM jobs.operation o JOIN billing.journal b ON b.operation_id=o.id AND b.workspace_id=o.workspace_id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
   UNION ALL
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,'keywords'
   FROM jobs.keyword_order o JOIN billing.keyword_journal b ON b.order_id=o.id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
   UNION ALL
   SELECT e.at,CASE e.kind WHEN 'return' THEN 'release' ELSE e.kind END,e.cents,
     o.id,e.price_version,o.workspace_id,o.customer_id,'market'
   FROM billing.ledger_event e JOIN jobs.market_order o ON o.id=e.source_id AND o.organization_id=e.organization_id
   WHERE e.organization_id=team AND e.source='market' AND e.at<=(SELECT at_ms FROM snapshot)
 ), recent AS MATERIALIZED (
   SELECT * FROM ledger ORDER BY created_at DESC,id DESC,entry LIMIT 501
 ), budgets AS (
   SELECT b.id,b.unit,b.period,b.maximum,v.domain
   FROM billing.budget b LEFT JOIN visible v ON b.kind='workspace' AND b.subject=v.site::text
   WHERE (b.kind='organization' AND b.subject=team::text) OR v.site IS NOT NULL
 )
 SELECT jsonb_build_object(
   'organizationId',team,'asOf',s.at_ms,
   'wallet',CASE WHEN w.price>0 OR w.balance>0 OR w.reserved>0 THEN
      jsonb_build_object('balanceCents',w.balance,'reservedCents',w.reserved) END,
   'usage',(SELECT jsonb_build_object(
      'from',(s.at_ms/86400000-29)*86400000,
      'reservations',count(*) FILTER(WHERE entry='reserve'),
      'captures',count(*) FILTER(WHERE entry='capture'),
      'releases',count(*) FILTER(WHERE entry='release'),
      'chargedCents',coalesce(sum(amount) FILTER(WHERE entry='capture'),0))
      FROM ledger WHERE created_at>=(s.at_ms/86400000-29)*86400000),
   'limits',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'domain',b.domain,'unit',b.unit,'period',b.period,'maximum',b.maximum,
      'reserved',coalesce(k.reserved,0),'consumed',coalesce(k.consumed,0))
      ORDER BY b.domain NULLS FIRST,b.period,b.unit)
      FROM budgets b LEFT JOIN billing.counter k ON k.budget=b.id
        AND k."window"=CASE WHEN b.period='daily' THEN (s.at_ms/86400000)::text ELSE b.period END),'[]'),
   'bookings',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'reference',r.id,'entry',r.entry,'at',r.created_at,'amountCents',r.amount,
      'priceVersion',r.price_version,'domain',v.domain)
      || CASE WHEN r.purpose IS NOT NULL AND v.domain IS NOT NULL THEN jsonb_build_object('purpose',r.purpose) ELSE '{}'::jsonb END
      ORDER BY r.created_at DESC,r.id DESC,r.entry)
      FROM (SELECT * FROM recent ORDER BY created_at DESC,id DESC,entry LIMIT 500) r
      LEFT JOIN visible v ON v.site=r.workspace_id AND (c.admin OR v.customer=r.customer_id)),'[]'),
   'more',(SELECT count(*)>500 FROM recent))
 FROM caller c CROSS JOIN snapshot s JOIN billing.wallet w ON w.organization_id=team
$$;

CREATE OR REPLACE FUNCTION app.transfer_blocks(s app.workspace,destination uuid,subject text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_remove(ARRAY[
   CASE WHEN EXISTS(SELECT FROM app.workspace WHERE organization_id=destination AND domain=s.domain)
     THEN 'domain' END,
   CASE WHEN (SELECT count(*) FROM app.workspace WHERE organization_id=destination)>=100
     THEN 'capacity' END,
   CASE WHEN EXISTS(SELECT FROM jobs.operation WHERE workspace_id=s.id AND status IN
                          ('queued','running','acceptance_unknown','unresolved'))
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id AND (settled_at IS NULL OR state='unresolved'))
     OR EXISTS(SELECT FROM jobs.market_order WHERE workspace_id=s.id AND state IN ('queued','checking','unresolved'))
     OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
     THEN 'jobs' END,
   CASE WHEN EXISTS(SELECT FROM billing.hold WHERE workspace_id=s.id AND NOT settled)
     OR EXISTS(SELECT FROM jobs.keyword_order j JOIN billing.keyword_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM jobs.market_order j JOIN billing.market_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM billing.budget b WHERE b.kind='workspace' AND b.subject=s.id::text AND
       ((b.unit,b.period,b.maximum)<>('jobs','parallel',1) OR EXISTS(
         SELECT FROM billing.counter c WHERE c.budget=b.id AND (c.reserved>0 OR c.consumed>0))))
     OR EXISTS(SELECT FROM billing.wallet WHERE organization_id=destination AND price<>0)
     THEN 'funds' END,
   CASE WHEN s.origin IS NOT NULL OR s.sample_title IS NOT NULL OR s.sample_description IS NOT NULL
     OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.google_request WHERE workspace_id=s.id AND expires_at>extract(epoch FROM statement_timestamp())*1000)
     OR EXISTS(SELECT FROM app.https_approval WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.public_https_approval WHERE workspace_id=s.id)
     THEN 'connections' END,
   CASE WHEN EXISTS(SELECT FROM jobs.rank_campaign WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_plan WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)
     THEN 'schedules' END,
   CASE WHEN EXISTS(SELECT FROM app.invitation i WHERE i.organization_id=s.organization_id
       AND i.permission->>'scope'='site' AND i.permission->'targets' ? s.id::text
       AND jsonb_array_length(i.permission->'targets')>1
       AND i.epoch=app.config('epoch')::uuid AND i.expires_at>extract(epoch FROM statement_timestamp())*1000)
     THEN 'invitations' END,
   CASE WHEN EXISTS(SELECT FROM data.document WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)
     THEN 'documents' END,
   CASE WHEN EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=s.id AND source='provider')
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)
     OR (EXISTS(SELECT FROM data.keyword WHERE workspace_id=s.id) AND EXISTS(
         SELECT FROM app.organization o CROSS JOIN app.installation i
         WHERE o.id IN (s.organization_id,destination) AND (NOT 'keywords'=ANY(app.features())
           OR 'keywords'=ANY(o.disabled_modules||i.disabled_modules))))
     THEN 'rankings' END,
   CASE WHEN app.transfer_audits_ready(s,subject) IS NOT TRUE THEN 'audits' END
 ],NULL)
$$;
