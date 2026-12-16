-- Day windows follow the original admission, including work settled later.
-- The wallet lock serializes changes with both reservations and settlements.
CREATE FUNCTION billing.daily_limit(team uuid,expected text,version integer,ceiling_cents integer)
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
 ELSE
   IF EXISTS(SELECT FROM billing.counter WHERE budget=prior.id AND "window"=bucket
       AND reserved::bigint+consumed>ceiling_cents) THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
   UPDATE billing.budget SET maximum=ceiling_cents WHERE id=prior.id;
 END IF;
 PERFORM app.org_event(team,'dailyLimit',m.user_id,team::text,NULL,prior.maximum::text,ceiling_cents::text);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION billing.daily_limit(uuid,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.daily_limit(uuid,text,integer,integer) TO cf_app;

-- Direct, self-hosted orders have a zero wallet price. Their supplier exposure
-- still consumes the organization's daily cap. Both the timer and interactive
-- confirmation already hold the same wallet lock and reserve through this path.
ALTER FUNCTION jobs.reserve_keywords(jobs.keyword_order,uuid,boolean,bigint) RENAME TO reserve_keyword_wallet;
REVOKE ALL ON FUNCTION jobs.reserve_keyword_wallet(jobs.keyword_order,uuid,boolean,bigint) FROM PUBLIC;
CREATE FUNCTION jobs.reserve_keywords(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cap billing.budget; bucket text:=(at_ms/86400000)::text; decision text;
BEGIN
 IF j.plan#>>'{quote,channel}'='selfhost' AND j.price=0 THEN
   SELECT * INTO cap FROM billing.budget WHERE kind='organization' AND subject=j.organization_id::text
     AND unit='cents' AND period='daily' FOR UPDATE;
   IF cap.id IS NOT NULL THEN
     admit:=admit AND EXISTS(SELECT FROM billing.counter WHERE budget=cap.id AND "window"=bucket
       AND cap.maximum-consumed-reserved>=j.exposure);
   END IF;
 END IF;
 decision:=jobs.reserve_keyword_wallet(j,idem,admit,at_ms);
 IF decision='queued' AND cap.id IS NOT NULL THEN
   UPDATE billing.counter SET reserved=reserved+j.exposure WHERE budget=cap.id AND "window"=bucket
     AND cap.maximum-consumed-reserved>=j.exposure;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   UPDATE billing.keyword_hold SET amount=j.exposure WHERE order_id=j.id AND budget=cap.id AND amount=0;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
 END IF;
 RETURN decision;
END $$;
REVOKE ALL ON FUNCTION jobs.reserve_keywords(jobs.keyword_order,uuid,boolean,bigint) FROM PUBLIC;

-- The existing settlement releases the hold and charges zero to the wallet.
-- Only the final order has the current receipt. Keep unknown dispatches at risk.
CREATE FUNCTION billing.direct_consumption() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE billing.counter c SET consumed=least(2147483647,c.consumed::bigint+coalesce((NEW.receipt->>'costCents')::bigint,h.amount))
   FROM billing.keyword_hold h JOIN billing.budget b ON h.budget=b.id
   WHERE h.order_id=NEW.id AND h.settled AND c.budget=b.id AND c."window"=h."window"
     AND b.kind='organization' AND b.subject=NEW.organization_id::text AND b.unit='cents' AND b.period='daily';
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.direct_consumption() FROM PUBLIC;
CREATE TRIGGER direct_consumption AFTER UPDATE OF settled_at ON jobs.keyword_order FOR EACH ROW
 WHEN (OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL AND NEW.sent_at IS NOT NULL
   AND NEW.price=0 AND NEW.plan#>>'{quote,channel}'='selfhost')
 EXECUTE FUNCTION billing.direct_consumption();

-- This is a read-only customer statement, independent of wallet activation.
-- Group all captures by UTC settlement day and original customer, never by
-- today's website assignment. Do not expose domains, actors or supplier data.
CREATE FUNCTION billing.monthly_usage(team uuid,client uuid,period text) RETURNS jsonb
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
REVOKE ALL ON FUNCTION billing.monthly_usage(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.monthly_usage(uuid,uuid,text) TO cf_app;
