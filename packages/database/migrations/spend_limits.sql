-- Monthly money limits and default limits, generic for every paid purchase
-- that admits through billing.applies.
--
-- A monthly budget keeps one counter window with the key 'monthly'. Every
-- existing admission and settlement path already treats that key like any
-- other window, so none of them changes. The calendar month is enforced by
-- rolling the window: at the start of a month (in the budget's time zone,
-- stored as UTC ms) the consumed amount is closed into billing.period_close and
-- set to zero. Open reservations stay and settle into the new month. Reads
-- below compute the rolled state at once. The worker rolls every minute, and
-- every reader that sees an unrolled month treats consumed as zero.

CREATE TABLE billing.limit_default (
 kind text NOT NULL,
 unit text NOT NULL,
 period text NOT NULL,
 maximum integer NOT NULL,
 PRIMARY KEY (kind,unit,period),
 CONSTRAINT limit_default_shape CHECK (kind='organization' AND unit='cents' AND period='monthly'
   AND maximum BETWEEN 0 AND 2147483646)
);
ALTER TABLE billing.limit_default ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.limit_default FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.limit_default TO cf_migrate USING (true) WITH CHECK (true);
-- The definition of the default: 50.00 EUR per organization and calendar month.
-- Owners and admins change or lift it for their organization.
INSERT INTO billing.limit_default(kind,unit,period,maximum) VALUES('organization','cents','monthly',5000);

CREATE TABLE billing.period_state (
 budget uuid PRIMARY KEY REFERENCES billing.budget(id) ON DELETE CASCADE,
 zone text NOT NULL,
 started_at bigint NOT NULL CHECK (started_at>=0)
);
ALTER TABLE billing.period_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.period_state FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.period_state TO cf_migrate USING (true) WITH CHECK (true);

CREATE TABLE billing.period_close (
 budget uuid NOT NULL REFERENCES billing.budget(id) ON DELETE CASCADE,
 started_at bigint NOT NULL,
 ended_at bigint NOT NULL,
 consumed bigint NOT NULL CHECK (consumed>=0),
 PRIMARY KEY (budget,started_at),
 CHECK (ended_at>started_at)
);
ALTER TABLE billing.period_close ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.period_close FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.period_close TO cf_migrate USING (true) WITH CHECK (true);

-- Start of the calendar month that contains at_ms in the zone, in UTC ms.
CREATE FUNCTION billing.month_start(at_ms bigint,zone text) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM (date_trunc('month',to_timestamp(at_ms/1000.0) AT TIME ZONE zone) AT TIME ZONE zone))*1000)::bigint
$$;
CREATE FUNCTION billing.month_end(start_ms bigint,zone text) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM ((date_trunc('month',to_timestamp(start_ms/1000.0) AT TIME ZONE zone)+interval '1 month')
   AT TIME ZONE zone))*1000)::bigint
$$;

-- Every monthly budget gets its window state, however it was created.
CREATE FUNCTION billing.monthly_state() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO billing.period_state(budget,zone,started_at)
 VALUES(NEW.id,'UTC',billing.month_start(floor(extract(epoch FROM clock_timestamp())*1000)::bigint,'UTC'))
 ON CONFLICT (budget) DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER budget_monthly_state AFTER INSERT ON billing.budget FOR EACH ROW
 WHEN (NEW.period='monthly') EXECUTE FUNCTION billing.monthly_state();

-- Closes the month of one budget when a new one has begun. The caller holds
-- the budget row lock, the same first lock every admission takes.
CREATE FUNCTION billing.roll_period(b uuid,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.period_state; start_ms bigint; used bigint;
BEGIN
 SELECT * INTO s FROM billing.period_state WHERE budget=b FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 start_ms:=billing.month_start(at_ms,s.zone);
 IF start_ms<=s.started_at THEN RETURN false; END IF;
 SELECT consumed INTO used FROM billing.counter WHERE budget=b AND "window"='monthly' FOR UPDATE;
 INSERT INTO billing.period_close(budget,started_at,ended_at,consumed)
 VALUES(b,s.started_at,start_ms,coalesce(used,0)) ON CONFLICT DO NOTHING;
 UPDATE billing.counter SET consumed=0 WHERE budget=b AND "window"='monthly';
 UPDATE billing.period_state SET started_at=start_ms WHERE budget=b;
 RETURN true;
END $$;

-- Rolls every monthly budget whose month has ended. Run by the worker.
CREATE FUNCTION billing.roll_periods() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid; n integer:=0; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
 FOR b IN SELECT p.budget FROM billing.period_state p
   WHERE p.started_at<billing.month_start(at_ms,p.zone) ORDER BY p.budget LIMIT 1000 LOOP
   PERFORM FROM billing.budget WHERE id=b FOR UPDATE;
   IF billing.roll_period(b,at_ms) THEN n:=n+1; END IF;
 END LOOP;
 RETURN n;
END $$;

-- Used amount of a budget in its current window, with an unrolled month read
-- as already rolled.
CREATE FUNCTION billing.used(b billing.budget,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(c.reserved,0)::bigint+CASE WHEN b.period='monthly'
     AND (SELECT p.started_at<billing.month_start(at_ms,p.zone) FROM billing.period_state p WHERE p.budget=b.id)
   THEN 0 ELSE coalesce(c.consumed,0) END
 FROM (SELECT 1) x LEFT JOIN billing.counter c ON c.budget=b.id
   AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
$$;

-- Default limits of one organization. Applied once, when it is created and by
-- this migration. A limit the owner lifted later is never added again.
CREATE FUNCTION billing.apply_default_limits(team uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 SELECT gen_random_uuid(),d.kind,team::text,d.unit,d.period,d.maximum FROM billing.limit_default d
 WHERE d.kind='organization'
 ON CONFLICT (kind,subject,unit,period) DO NOTHING;
END $$;
CREATE FUNCTION billing.organization_defaults() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.apply_default_limits(NEW.id);
 RETURN NULL;
END $$;
CREATE TRIGGER organization_default_limits AFTER INSERT ON app.organization FOR EACH ROW
 EXECUTE FUNCTION billing.organization_defaults();
SELECT billing.apply_default_limits(id) FROM app.organization ORDER BY id;

-- The monthly limit of an organization as its members see it. 2147483647
-- stores a lifted limit: admissions then never block on it.
CREATE FUNCTION billing.spend_limit(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE role text:=app.org_info(team)->>'role'; b billing.budget; s billing.period_state;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint; start_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR role IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO b FROM billing.budget WHERE kind='organization' AND subject=team::text AND unit='cents' AND period='monthly';
 SELECT * INTO s FROM billing.period_state WHERE budget=b.id;
 start_ms:=billing.month_start(at_ms,coalesce(s.zone,'UTC'));
 RETURN jsonb_build_object('organizationId',team,
   'maximumCents',CASE WHEN b.id IS NULL OR b.maximum>=2147483647 THEN NULL ELSE b.maximum END,
   'defaultCents',(SELECT maximum FROM billing.limit_default WHERE kind='organization' AND unit='cents' AND period='monthly'),
   'usedCents',CASE WHEN b.id IS NULL THEN 0 ELSE least(billing.used(b,at_ms),2147483647) END,
   'zone',coalesce(s.zone,'UTC'),'windowStart',start_ms,'windowEnd',billing.month_end(start_ms,coalesce(s.zone,'UTC')),
   'canChange',role IN ('owner','admin'));
END $$;

-- Owners and admins set, lower, raise or lift (NULL) the monthly limit, and may
-- choose the time zone of the month. The wallet lock serializes the change with
-- reservations and settlements like the daily limit. Logged as monthlyLimit.
CREATE FUNCTION billing.monthly_limit(team uuid,expected text,version integer,ceiling_cents integer,zone_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; prior billing.budget; s billing.period_state; next_max integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin')
    OR (ceiling_cents IS NOT NULL AND ceiling_cents NOT BETWEEN 0 AND 2147483646)
    OR (zone_name IS NOT NULL AND NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone_name))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 next_max:=coalesce(ceiling_cents,2147483647);
 SELECT * INTO prior FROM billing.budget WHERE kind='organization' AND subject=team::text
   AND unit='cents' AND period='monthly' FOR UPDATE;
 IF prior.id IS NULL THEN
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
   VALUES(gen_random_uuid(),'organization',team::text,'cents','monthly',next_max) RETURNING * INTO prior;
   prior.maximum:=NULL;
 ELSE
   PERFORM billing.roll_period(prior.id,at_ms);
   UPDATE billing.budget SET maximum=next_max WHERE id=prior.id;
 END IF;
 IF zone_name IS NOT NULL THEN
   SELECT * INTO s FROM billing.period_state WHERE budget=prior.id FOR UPDATE;
   IF s.zone IS DISTINCT FROM zone_name THEN
     UPDATE billing.period_state SET zone=zone_name,started_at=billing.month_start(at_ms,zone_name) WHERE budget=prior.id;
   END IF;
 END IF;
 IF prior.maximum IS DISTINCT FROM next_max THEN
   PERFORM app.org_event(team,'monthlyLimit',m.user_id,team::text,NULL,
     CASE WHEN prior.maximum IS NULL OR prior.maximum>=2147483647 THEN 'none' ELSE prior.maximum::text END,
     CASE WHEN next_max>=2147483647 THEN 'none' ELSE next_max::text END);
 END IF;
 RETURN jsonb_build_object('organizationId',team);
END $$;

REVOKE ALL ON FUNCTION billing.month_start(bigint,text),billing.month_end(bigint,text),billing.monthly_state(),
 billing.roll_period(uuid,bigint),billing.roll_periods(),billing.used(billing.budget,bigint),
 billing.apply_default_limits(uuid),billing.organization_defaults(),billing.spend_limit(uuid),
 billing.monthly_limit(uuid,text,integer,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.spend_limit(uuid),billing.monthly_limit(uuid,text,integer,integer,text) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.roll_periods() TO cf_worker;

-- Discovery admission rolls a monthly window before it reserves, so the new
-- month never counts the old month's spend. Unchanged otherwise.
CREATE OR REPLACE FUNCTION data.admit_discovery(w uuid,task uuid,idem uuid,confirm_max integer,price_version integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; prior data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 hash text; decision text; b billing.budget; bucket text; amount integer;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF w IS NULL OR task IS NULL OR idem IS NULL OR confirm_max IS NULL OR price_version IS NULL THEN RETURN 'conflict'; END IF;
 hash:=encode(sha256(convert_to(jsonb_build_array(w,task,confirm_max,price_version)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND OR t.kind='collect' THEN RETURN 'not_found'; END IF;
 PERFORM billing.lock_parents(w,team,t.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 -- A concurrent first use of the key commits while this call waits for the locks.
 IF prior.id IS NULL THEN
   SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 END IF;
 IF prior.id IS NOT NULL THEN
   RETURN CASE WHEN prior.id=task AND prior.request_hash=hash THEN 'replay' ELSE 'conflict' END;
 END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.idempotency IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF t.state<>'quoted' OR t.expires_at<=now_ms THEN RETURN 'expired'; END IF;
 IF t.maximum_cents<>confirm_max OR (t.plan->>'priceVersion')::int IS DISTINCT FROM price_version THEN
   RETURN 'conflict';
 END IF;
 IF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel'; END IF;
 BEGIN
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,t.customer_id,who) k ON k.id=x.id
     WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,now_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (now_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN t.maximum_cents ELSE 1 END;
     IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
       ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
       WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.discovery_hold(task_id,budget,"window",amount) VALUES(t.id,b.id,bucket,amount);
   END LOOP;
   IF t.plan->>'meter'='dataforseo' THEN
     decision:=app.reserve_provider_usage('dataforseo',t.id,t.maximum_cents);
     IF decision<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 END;
 UPDATE data.discovery_task SET state='queued',idempotency=idem,request_hash=hash,accepted_at=now_ms,actor=who
 WHERE id=t.id;
 RETURN 'ok';
END $$;

-- Registered money limits of a person in this workspace with their use in the
-- current window, and whether this person may change the limit (canRaise):
-- owners and admins for the monthly organization limit, owners for the daily
-- one. A lifted limit (2147483647) is left out.
CREATE OR REPLACE FUNCTION data.discovery_limits(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS (
   SELECT app.config('org')::uuid AS team,app.config('actor') AS who,
     floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at_ms,s.customer_id AS customer,
     app.org_info(app.config('org')::uuid)->>'role' AS role
   FROM app.workspace s WHERE s.id=w AND app.module_site('keywords',false)=w
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('scope',b.kind,'period',b.period,'maximumCents',b.maximum,
   'usedCents',least(billing.used(b,ctx.at_ms),2147483647),
   'canRaise',b.kind='organization' AND (ctx.role='owner' OR (ctx.role='admin' AND b.period='monthly')),
   'resetsAt',CASE b.period WHEN 'daily' THEN (ctx.at_ms/86400000+1)*86400000
     WHEN 'monthly' THEN billing.month_end(billing.month_start(ctx.at_ms,p.zone),p.zone) END) ORDER BY b.id),'[]'::jsonb)
 FROM ctx CROSS JOIN LATERAL billing.applies(w,ctx.team,ctx.customer,ctx.who) b
 LEFT JOIN billing.period_state p ON p.budget=b.id
 WHERE b.unit='cents' AND b.period<>'parallel' AND b.maximum<2147483647
$$;

-- The balance page lists the limits of the organization. A lifted monthly
-- limit is not a limit, and an organization month that ended but was not yet
-- rolled shows only its open reservations, like every other reader.
ALTER FUNCTION billing.funds(uuid) RENAME TO wallet_funds;
REVOKE ALL ON FUNCTION billing.wallet_funds(uuid) FROM PUBLIC,cf_app;
CREATE FUNCTION billing.funds(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE report jsonb:=billing.wallet_funds(team); at_ms bigint;
BEGIN
 at_ms:=(report->>'asOf')::bigint;
 RETURN jsonb_set(report,'{limits}',coalesce((
   SELECT jsonb_agg(CASE WHEN b.id IS NULL THEN l
       ELSE jsonb_set(l,'{consumed}',to_jsonb(billing.used(b,at_ms)-(l->>'reserved')::bigint)) END
     ORDER BY n)
   FROM jsonb_array_elements(report->'limits') WITH ORDINALITY e(l,n)
   LEFT JOIN billing.budget b ON l->>'period'='monthly' AND l->>'domain' IS NULL
     AND b.kind='organization' AND b.subject=team::text AND b.unit=l->>'unit' AND b.period='monthly'
   WHERE (l->>'maximum')::bigint<2147483647),'[]'::jsonb));
END $$;
GRANT EXECUTE ON FUNCTION billing.funds(uuid) TO cf_app;

-- Direct keyword orders paid with the operator's own account count their
-- supplier cost against the organization's monthly limit like the daily one.
CREATE OR REPLACE FUNCTION billing.direct_consumption() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE billing.counter c SET consumed=least(2147483647,c.consumed::bigint+
     CASE WHEN NEW.plan#>'{rates,direct}' IS NOT NULL THEN billing.keyword_commitment(NEW)
          ELSE coalesce((NEW.receipt->>'costCents')::bigint,h.amount) END)
   FROM billing.keyword_hold h JOIN billing.budget b ON h.budget=b.id
   WHERE h.order_id=NEW.id AND h.settled AND c.budget=b.id AND c."window"=h."window"
     AND b.kind='organization' AND b.subject=NEW.organization_id::text AND b.unit='cents'
     AND b.period IN ('daily','monthly');
 RETURN NEW;
END $$;
