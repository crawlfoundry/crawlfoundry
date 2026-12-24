-- Orders that never fail because of us, part two. One file, in this order:
--  A. what the supplier billed, delivered or not
--  B. waiting without a deadline, one pause for a supplier outage, free retries
--  C. a paid answer we could not read is kept and read again for free
--  D. one click is one entry in the order list
--
-- Changes these existing functions, each with an exact position check that stops
-- the migration when the text differs: billing.funds, billing.monthly_usage,
-- jobs.market_claim, jobs.claim_keyword_order, jobs.keyword_runnable,
-- jobs.market_allowed, jobs.keyword_access_valid, jobs.purchase_entries,
-- jobs.ranking_gaps. Replaces jobs.market_dispatch_window of order_continuity.
-- Of the accounts: app.end_access, app.change_account, app.end_session and
-- app.operator_change note when access ended, in the new column
-- app.account_state.access_ended_at (kept and deleted with its row).
--
-- New tables: jobs.supplier_pause (one row, no customer data, no tenant) and
-- jobs.market_answer (deleted with its order, else after 30 days). Both with row
-- level security, forced, reachable only through the functions below.
-- After a restore every open order belongs to an older epoch and is not sent
-- again. A pause that outlived the outage ends with the next free probe.

-- A. supplier costs --------------------------------------------------
-- What the supplier billed, apart from what a customer pays. An answer that was
-- billed but never delivered stays visible as a cost of the organization. The
-- limits already count it. No stored order, booking or counter changes here.

-- One row per direct order and outcome. A keyword order splits by supplier task,
-- since each task has its own invoice. An empty answer was delivered.
CREATE FUNCTION billing.supplier_invoices(team uuid,from_ms bigint,until_ms bigint)
RETURNS TABLE(customer uuid,at bigint,service text,price_version integer,outcome text,usd numeric,eur numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.customer_id,j.settled_at,'market',j.price_version,i.outcome,
   CASE WHEN i.outcome<>'unclear' THEN i.usd END,
   CASE WHEN i.outcome<>'unclear' THEN i.usd*(j.plan#>>'{pricing,eurPerUsd}')::numeric END
 FROM jobs.market_order j CROSS JOIN LATERAL (SELECT (j.receipt->>'externalUsd')::numeric AS usd,
   CASE WHEN j.state='unresolved' OR j.receipt->>'externalUsd' IS NULL THEN 'unclear'
        WHEN j.state='complete' THEN 'delivered' ELSE 'undelivered' END AS outcome) i
 WHERE j.organization_id=team AND j.settled_at>=from_ms AND j.settled_at<until_ms
   AND j.sent_at IS NOT NULL AND j.plan ? 'pricing' AND j.plan->'simulated'='false'::jsonb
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
$$;

-- The last 30 days of the usage page. Absent without a direct account.
CREATE FUNCTION billing.supplier_spend(team uuid,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)=0 THEN '{}'::jsonb ELSE jsonb_build_object('supplier',jsonb_build_object(
   'billedUsd',trim_scale(coalesce(sum(usd),0))::text,
   'undeliveredUsd',trim_scale(coalesce(sum(usd) FILTER(WHERE outcome='undelivered'),0))::text,
   'undelivered',count(*) FILTER(WHERE outcome='undelivered' AND usd>0),
   'unclear',count(*) FILTER(WHERE outcome='unclear'))) END
 FROM billing.supplier_invoices(team,(at_ms/86400000-29)*86400000,at_ms+1)
$$;
REVOKE ALL ON FUNCTION billing.supplier_invoices(uuid,bigint,bigint),
 billing.supplier_spend(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

DO $change$
DECLARE definition text; prior text; next text; fn regprocedure;
BEGIN
 FOR fn,prior,next IN VALUES
 ('billing.funds(uuid)'::regprocedure,
   $t$ RETURN jsonb_set(report,'{limits}',$t$,
   $t$ report:=report||billing.supplier_spend(team,at_ms);
 RETURN jsonb_set(report,'{limits}',$t$),
 -- A simulated purchase keeps its old rule. A direct one follows its invoice.
 ('billing.monthly_usage(uuid,uuid,text)'::regprocedure,
   $t$     AND b.created_at>=from_ms AND b.created_at<until_ms
   UNION ALL
   SELECT j.settled_at,j.price_version,'market',
     CASE WHEN (j.plan->>'simulated')::boolean THEN 'platform' ELSE 'direct' END,j.charged*0.01
   FROM jobs.market_order j
   WHERE j.organization_id=team AND j.customer_id=client AND j.state='complete'
     AND j.settled_at>=from_ms AND j.settled_at<until_ms$t$,
   $t$     AND b.created_at>=from_ms AND b.created_at<until_ms AND j.plan#>'{rates,direct}' IS NULL
   UNION ALL
   SELECT j.settled_at,j.price_version,'market',
     CASE WHEN (j.plan->>'simulated')::boolean THEN 'platform' ELSE 'direct' END,j.charged*0.01
   FROM jobs.market_order j
   WHERE j.organization_id=team AND j.customer_id=client AND j.state='complete'
     AND j.settled_at>=from_ms AND j.settled_at<until_ms
     AND (j.plan->'simulated'='true'::jsonb OR NOT j.plan ? 'pricing')
   UNION ALL
   SELECT i.at,i.price_version,i.service,
     CASE i.outcome WHEN 'delivered' THEN 'direct' WHEN 'undelivered' THEN 'undelivered' ELSE 'unpriced' END,i.eur
   FROM billing.supplier_invoices(team,from_ms,until_ms) i
   WHERE i.customer=client AND (i.outcome='unclear' OR i.usd>0)$t$)
 LOOP
   definition:=replace(pg_get_functiondef(fn),E'\r\n',E'\n');
   IF cardinality(string_to_array(definition,prior))<>2 THEN RAISE EXCEPTION 'Unexpected statement %',fn; END IF;
   EXECUTE replace(definition,prior,next);
 END LOOP;
END $change$;

-- B. order patience --------------------------------------------------
-- An accepted order never fails because of us. It waits for its turn without a
-- deadline, survives a logout, and a supplier outage pauses all orders at once.
-- Only an outage that outlasts three more tries ends an order, unbought.

-- 1. An unsent order on the operator's own account waits as long as the approval
-- of that account is valid. Its approved price stays. Replaces the one day limit.
CREATE OR REPLACE FUNCTION jobs.market_dispatch_window() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.expires_at:=greatest(NEW.expires_at,(NEW.plan->>'validUntil')::bigint);
 RETURN NEW;
END $$;
CREATE FUNCTION jobs.keyword_dispatch_window() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.plan#>'{rates,direct}' IS NOT NULL THEN
   NEW.expires_at:=greatest(NEW.expires_at,(NEW.plan#>>'{rates,validUntil}')::bigint);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER keyword_dispatch_window BEFORE UPDATE OF accepted_at ON jobs.keyword_order
 FOR EACH ROW WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL)
 EXECUTE FUNCTION jobs.keyword_dispatch_window();
CREATE TRIGGER keyword_dispatch_planned BEFORE INSERT ON jobs.keyword_order
 FOR EACH ROW WHEN (NEW.accepted_at IS NOT NULL AND NEW.settled_at IS NULL)
 EXECUTE FUNCTION jobs.keyword_dispatch_window();

-- 2. A keyword order names why it ended unsent, like a market order.
ALTER TABLE jobs.keyword_order ADD COLUMN failure text;
ALTER TABLE jobs.keyword_order ADD CONSTRAINT keyword_failure CHECK (failure IS NULL OR
 (state='blocked' AND failure IN ('tariff','balance','rates','account','busy','expired','revoked')));

-- 3. One pause for the whole supplier. It holds no customer data, so it has no
-- tenant. tries counts the failed probes. ended_at: orders accepted before it
-- end, later ones start over. A recovery deletes the row.
CREATE TABLE jobs.supplier_pause(
 provider text PRIMARY KEY CHECK (provider='dataforseo'),
 since bigint NOT NULL CHECK (since>0),
 until bigint NOT NULL,
 tries integer NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 3),
 probe uuid,
 ended_at bigint,
 CHECK ((ended_at IS NOT NULL)=(tries=3))
);
ALTER TABLE jobs.supplier_pause ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.supplier_pause FORCE ROW LEVEL SECURITY;
CREATE POLICY migration ON jobs.supplier_pause TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.supplier_pause FROM PUBLIC,cf_app,cf_worker;

-- NULL: go ahead. 0: the outage outlasted its tries, end the order. Otherwise the
-- time to ask again. After the pause exactly one order goes ahead as the probe.
CREATE FUNCTION jobs.supplier_turn(oid uuid,accepted bigint,at_ms bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.supplier_pause;
BEGIN
 SELECT * INTO p FROM jobs.supplier_pause FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p.ended_at IS NOT NULL THEN RETURN CASE WHEN accepted<=p.ended_at THEN 0 END; END IF;
 IF p.until>at_ms THEN RETURN p.until; END IF;
 -- A probe that never reports back, such as after a stop, passes its turn on.
 UPDATE jobs.supplier_pause SET probe=oid,until=at_ms+120000;
 RETURN NULL;
END $$;

-- Unsent orders that only waited look again now.
CREATE FUNCTION jobs.supplier_wake(at_ms bigint) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE jobs.market_order SET next_check_at=at_ms WHERE id IN (SELECT id FROM jobs.market_order
   WHERE settled_at IS NULL AND accepted_at IS NOT NULL AND sent_at IS NULL AND next_check_at>at_ms
     AND coalesce(lease_until,0)<=at_ms FOR UPDATE SKIP LOCKED);
 UPDATE jobs.keyword_order SET next_check_at=at_ms WHERE id IN (SELECT id FROM jobs.keyword_order
   WHERE settled_at IS NULL AND accepted_at IS NOT NULL AND sent_at IS NULL AND next_check_at>at_ms
     AND coalesce(lease_until,0)<=at_ms FOR UPDATE SKIP LOCKED);
$$;

-- The free account check of this order got no answer. The first report starts the
-- pause and returns who to tell, once. Afterwards only the probe counts: the next
-- tries follow after 5 minutes, 30 minutes and 3 hours.
CREATE FUNCTION jobs.supplier_down(oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p jobs.supplier_pause; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.supplier_pause'));
 SELECT * INTO p FROM jobs.supplier_pause FOR UPDATE;
 IF NOT FOUND OR p.ended_at IS NOT NULL THEN
   DELETE FROM jobs.supplier_pause;
   INSERT INTO jobs.supplier_pause(provider,since,until) VALUES('dataforseo',at_ms,at_ms+300000);
   PERFORM pg_notify('cf_changes','');
   RETURN jsonb_build_object('since',at_ms,
     'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id));
 END IF;
 IF p.probe IS DISTINCT FROM oid THEN RETURN NULL; END IF;
 UPDATE jobs.supplier_pause SET probe=NULL,tries=p.tries+1,
   until=at_ms+CASE p.tries WHEN 0 THEN 1800000 WHEN 1 THEN 10800000 ELSE 0 END,
   ended_at=CASE WHEN p.tries=2 THEN at_ms END;
 IF p.tries=2 THEN PERFORM jobs.supplier_wake(at_ms); END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN NULL;
END $$;

-- Any answer of the supplier ends the pause for everybody.
CREATE FUNCTION jobs.supplier_up() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.supplier_pause WHERE ended_at IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM jobs.supplier_wake(at_ms);
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- What the order list says once: since when, and when the next try follows.
CREATE FUNCTION jobs.supplier_outage() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('since',since,'nextAt',until) FROM jobs.supplier_pause
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND ended_at IS NULL
$$;

-- 4. An unsent keyword order goes back into the queue instead of ending.
CREATE FUNCTION jobs.requeue_keyword_order(oid uuid,w uuid,team uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL OR j.sent_at IS NOT NULL OR j.state<>'running' THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE jobs.keyword_order SET state='queued',lease_until=NULL,
   next_check_at=at_ms+least(60000,1000*(1<<least(6,j.generation-1))) WHERE id=oid;
 RETURN true;
END $$;
CREATE FUNCTION jobs.keyword_order_failure(oid uuid,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.keyword_order SET failure=reason WHERE id=oid AND state='blocked' AND sent_at IS NULL
   AND failure IS NULL;
 RETURN FOUND;
END $$;

-- The supplier answered with its own error and a cost of zero, so nothing was
-- bought. The order is unsent again and tries up to three more times, after
-- 5 minutes, 30 minutes and 3 hours. Then it ends unbought. An answer that never
-- came is no proof and keeps the order in review.
ALTER TABLE jobs.market_order ADD COLUMN retries integer NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 3);
ALTER TABLE jobs.keyword_order ADD COLUMN retries integer NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 3);
CREATE FUNCTION jobs.retry_delay(retries integer) RETURNS bigint LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,pg_temp AS $$ SELECT (ARRAY[300000,1800000,10800000])[retries+1]::bigint $$;
CREATE FUNCTION jobs.retry_market_order(oid uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL OR j.sent_at IS NULL OR j.receipt IS NOT NULL OR NOT j.plan ? 'pricing' THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.retries=3 THEN
   UPDATE jobs.market_order SET sent_at=NULL WHERE id=oid;
   j.sent_at:=NULL;
   PERFORM jobs.close_market_order(j,'failed',at_ms);
   UPDATE jobs.market_order SET failure='busy' WHERE id=oid;
 ELSE
   UPDATE jobs.market_order SET state='queued',sent_at=NULL,lease_until=NULL,retries=retries+1,
     next_check_at=least(expires_at,at_ms+jobs.retry_delay(j.retries)) WHERE id=oid;
 END IF;
 RETURN true;
END $$;
CREATE FUNCTION jobs.retry_keyword_order(oid uuid,w uuid,team uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL OR j.sent_at IS NULL OR j.receipt IS NOT NULL OR j.plan#>'{rates,direct}' IS NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.retries=3 THEN
   j.sent_at:=NULL; j.tags:=NULL;
   PERFORM billing.settle_keyword(j,0,at_ms,false);
   UPDATE jobs.keyword_order SET state='blocked',failure='busy',charged=0,settled_at=at_ms,sent_at=NULL,tags=NULL,
     lease_until=NULL,next_check_at=NULL WHERE id=oid;
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 ELSE
   UPDATE jobs.keyword_order SET state='queued',sent_at=NULL,tags=NULL,lease_until=NULL,retries=retries+1,
     next_check_at=least(expires_at,at_ms+jobs.retry_delay(j.retries)) WHERE id=oid;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.retry_delay(integer),jobs.retry_market_order(uuid,integer),
 jobs.retry_keyword_order(uuid,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.retry_market_order(uuid,integer),
 jobs.retry_keyword_order(uuid,uuid,uuid,integer) TO cf_worker;

REVOKE ALL ON FUNCTION jobs.keyword_dispatch_window(),jobs.supplier_turn(uuid,bigint,bigint),
 jobs.supplier_wake(bigint),jobs.supplier_down(uuid),jobs.supplier_up(),jobs.supplier_outage(),
 jobs.requeue_keyword_order(uuid,uuid,uuid,integer),jobs.keyword_order_failure(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.supplier_down(uuid),jobs.supplier_up(),
 jobs.requeue_keyword_order(uuid,uuid,uuid,integer),jobs.keyword_order_failure(uuid,text) TO cf_worker;
GRANT EXECUTE ON FUNCTION jobs.supplier_outage() TO cf_app;

-- Withdrawing the allowance of the buyer withdraws what is not sent yet.
CREATE FUNCTION jobs.buyer_may_spend(w uuid,team uuid,client uuid,buyer text,cents integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM billing.applies(w,team,client,buyer) b
  WHERE b.kind='member' AND b.unit='cents' AND b.maximum<cents)
$$;

-- A new password or ended sessions protect a taken over account. Both also stop
-- what an ended session ordered and what is not sent yet. Signing out does not.
ALTER TABLE app.account_state ADD COLUMN access_ended_at bigint CHECK (access_ended_at>0);
CREATE FUNCTION app.withdraw_orders(person text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.account_state(user_id,access_ended_at)
 VALUES(person,floor(extract(epoch FROM clock_timestamp())*1000))
 ON CONFLICT (user_id) DO UPDATE SET access_ended_at=excluded.access_ended_at
$$;
CREATE FUNCTION jobs.buyer_signed_off(buyer text,session_hash text,accepted_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.account_state a WHERE a.user_id=buyer AND a.access_ended_at>=accepted_ms)
  AND NOT EXISTS(SELECT FROM auth.session s WHERE s."userId"=buyer
    AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=session_hash)
$$;
-- Covers every way to a new password, also the recovery on the server.
CREATE FUNCTION app.password_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.withdraw_orders(NEW."userId");
 RETURN NULL;
END $$;
CREATE TRIGGER password_changed AFTER UPDATE OF password ON auth.account
 FOR EACH ROW WHEN (OLD.password IS DISTINCT FROM NEW.password) EXECUTE FUNCTION app.password_changed();
REVOKE ALL ON FUNCTION jobs.buyer_may_spend(uuid,uuid,uuid,text,integer),app.withdraw_orders(text),
 jobs.buyer_signed_off(text,text,bigint),app.password_changed() FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE definition text; prior text; next text; fn regprocedure;
BEGIN
 FOR fn,prior,next IN VALUES
 -- Every claim of an unsent order asks for its turn first.
 ('jobs.market_claim(uuid,text)'::regprocedure,
   $t$ -- An unsent order that waited past midnight (UTC) reads the day it is sent.$t$,
   $t$ IF NOT lookup AND j.plan ? 'pricing' THEN
   lease:=jobs.supplier_turn(oid,j.accepted_at,at_ms);
   IF lease=0 THEN
     PERFORM jobs.close_market_order(j,'failed',at_ms);
     UPDATE jobs.market_order SET failure='busy' WHERE id=oid;
     RETURN NULL;
   ELSIF lease IS NOT NULL THEN
     UPDATE jobs.market_order SET next_check_at=least(deadline,lease) WHERE id=oid;
     RETURN NULL;
   END IF;
 END IF;
 -- An unsent order that waited past midnight (UTC) reads the day it is sent.$t$),
 ('jobs.claim_keyword_order(uuid,uuid,uuid,jsonb)'::regprocedure,
   $t$DECLARE j jobs.keyword_order; now_ms bigint;$t$,
   $t$DECLARE j jobs.keyword_order; turn bigint; now_ms bigint;$t$),
 ('jobs.claim_keyword_order(uuid,uuid,uuid,jsonb)'::regprocedure,
   $t$ UPDATE jobs.keyword_order SET generation=generation+1,lease_until=now_ms+90000,$t$,
   $t$ IF allowed AND j.sent_at IS NULL AND j.expires_at>now_ms AND j.plan#>'{rates,direct}' IS NOT NULL THEN
   turn:=jobs.supplier_turn(oid,j.accepted_at,now_ms);
   IF turn=0 THEN
     PERFORM billing.settle_keyword(j,0,now_ms,false);
     UPDATE jobs.keyword_order SET state='blocked',failure='busy',charged=0,settled_at=now_ms,
       lease_until=NULL,next_check_at=NULL WHERE id=oid;
     UPDATE app.workspace SET revision=revision+1 WHERE id=w;
     PERFORM pg_notify('cf_changes','');
     RETURN NULL;
   ELSIF turn IS NOT NULL THEN
     UPDATE jobs.keyword_order SET next_check_at=least(expires_at,turn) WHERE id=oid;
     RETURN NULL;
   END IF;
 END IF;
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=now_ms+90000,$t$),
 -- An order whose tariff changed is claimed too, so it ends with that reason
 -- instead of waiting for a tariff that never returns.
 ('jobs.keyword_runnable(jobs.keyword_order,jsonb,bigint)'::regprocedure,
   $t$j.plan->'rates'=card
$t$,
   $t$j.plan->'rates'=card
     OR (j.plan#>>'{rates,direct,workspaceId}'=card#>>'{direct,workspaceId}'
       AND j.plan#>>'{rates,direct,organizationId}'=card#>>'{direct,organizationId}')
$t$),
 -- 5. Signing out does not withdraw an approved purchase. The person still has
 -- to be an active member with the right to manage, checked before every step.
 -- app.authority refuses a blocked account. What is already sent is delivered,
 -- only an unsent order ends with the allowance or the ended session.
 ('jobs.market_allowed(jobs.market_order)'::regprocedure,
   'IF j.series_id IS NOT NULL THEN',
   $t$IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,j.price)
   THEN RETURN false; END IF;
 IF j.series_id IS NOT NULL THEN$t$),
 ('jobs.keyword_access_valid(jobs.keyword_order)'::regprocedure,
   'IF j.campaign_id IS NOT NULL THEN',
   -- An order paid directly to the supplier has no price here and still spends.
   $t$IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,
     greatest(j.price,(j.plan#>'{rates,direct}' IS NOT NULL)::integer)) THEN RETURN false; END IF;
 IF j.campaign_id IS NOT NULL THEN$t$),
 ('jobs.market_allowed(jobs.market_order)'::regprocedure,
   $t$ PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
   WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash
     AND s."expiresAt">clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF s,m;$t$,
   $t$ IF j.sent_at IS NULL AND jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
     AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF m;$t$),
 ('jobs.keyword_access_valid(jobs.keyword_order)'::regprocedure,
   $t$ PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
   WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash
    AND s."expiresAt">clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF s,m;$t$,
   $t$ IF j.sent_at IS NULL AND jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
    AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF m;$t$),
 ('app.end_access(text)'::regprocedure,
   $t$ DELETE FROM app.password_reset WHERE user_id=person;$t$,
   $t$ SELECT app.withdraw_orders(person);
 DELETE FROM app.password_reset WHERE user_id=person;$t$),
 ('app.change_account(text,text,text,text)'::regprocedure,
   $t$DELETE FROM auth.session WHERE "userId"=subject AND id<>current_id;$t$,
   $t$DELETE FROM auth.session WHERE "userId"=subject AND id<>current_id;
   PERFORM app.withdraw_orders(subject);$t$),
 ('app.end_session(text)'::regprocedure,
   $t$IF NOT FOUND THEN RETURN 'conflict'; END IF;$t$,
   $t$IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM app.withdraw_orders(subject);$t$),
 ('app.operator_change(text,integer,text,text,text)'::regprocedure,
   $t$ELSIF op='endSessions' THEN$t$,
   $t$ELSIF op='endSessions' THEN
   PERFORM app.withdraw_orders(person);$t$),
 -- 6. The order list names the stored reason of a keyword order.
 ('jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure,
   $t$'delivered',j.delivered,'campaignId',j.campaign_id,$t$,
   $t$'delivered',j.delivered,'failure',j.failure,'campaignId',j.campaign_id,$t$),
 -- A ranking order that ended unsent is missing too.
 ('jobs.ranking_gaps(uuid,bigint)'::regprocedure,
   $t$(j).state IN ('partial','failed')$t$,
   $t$((j).state IN ('partial','failed') OR (j).failure IS NOT NULL)$t$)
 LOOP
   definition:=replace(pg_get_functiondef(fn),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(definition,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition %',fn; END IF;
   EXECUTE replace(definition,prior,replace(next,E'\r\n',E'\n'));
 END LOOP;
END $change$;

-- C. paid answers --------------------------------------------------
-- A paid answer we could not read stays for 30 days. A supplier Live answer cannot
-- be fetched again, so after the next start, usually an update, it is read once
-- more for free instead of being bought again.
CREATE TABLE jobs.market_answer(
 order_id uuid PRIMARY KEY REFERENCES jobs.market_order(id) ON DELETE CASCADE,
 day date NOT NULL,
 answer jsonb NOT NULL CHECK (jsonb_typeof(answer)='object' AND octet_length(answer::text)<=16777216),
 kept_at bigint NOT NULL CHECK (kept_at>0),
 tried_at bigint NOT NULL
);
ALTER TABLE jobs.market_answer ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.market_answer FORCE ROW LEVEL SECURITY;
CREATE POLICY migration ON jobs.market_answer TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.market_answer FROM PUBLIC,cf_app,cf_worker;

-- Runs in the transaction that closes the order.
CREATE FUNCTION jobs.keep_market_answer(oid uuid,read_day date,content jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO jobs.market_answer(order_id,day,answer,kept_at,tried_at)
 SELECT o.id,read_day,content,at_ms,at_ms FROM jobs.market_order o
 WHERE o.id=oid AND o.epoch=app.config('epoch')::uuid AND o.state='failed'
   AND o.failure IN ('unreadable','oversized') AND o.receipt->>'taskId'=content->>'id'
   AND octet_length(content::text)<=16777216
 ON CONFLICT DO NOTHING;
 RETURN FOUND;
END $$;

-- One kept answer nobody tried since before. A restored database holds answers of
-- another epoch. Consent to publish them ended there.
CREATE FUNCTION jobs.market_answer_due(profile text,before bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); found_id uuid;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.market_answer WHERE kept_at<at_ms-30::bigint*86400000;
 SELECT a.order_id INTO found_id FROM jobs.market_answer a JOIN jobs.market_order o ON o.id=a.order_id
 WHERE a.tried_at<before AND o.scope_key=profile AND o.epoch=app.config('epoch')::uuid AND o.state='failed'
 ORDER BY a.tried_at,a.order_id LIMIT 1 FOR UPDATE OF a SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE jobs.market_answer SET tried_at=at_ms WHERE order_id=found_id;
 RETURN (SELECT jsonb_build_object('id',o.id,'plan',o.plan,'sentAt',o.sent_at,'day',a.day,'answer',a.answer)
   FROM jobs.market_answer a JOIN jobs.market_order o ON o.id=a.order_id WHERE a.order_id=found_id);
END $$;

-- The kept answer became readable. The order is delivered at the amount already
-- billed. Limits counted it when it failed, so no counter changes.
CREATE FUNCTION jobs.deliver_market_answer(oid uuid,profile text,evidence jsonb,doc uuid,fingerprint text,payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
   charged=CASE WHEN plan->'simulated'='false'::jsonb THEN (evidence->>'chargedCents')::integer ELSE charged END
 WHERE id=oid;
 DELETE FROM jobs.market_answer WHERE order_id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.keep_market_answer(uuid,date,jsonb),jobs.market_answer_due(text,bigint),
 jobs.deliver_market_answer(uuid,text,jsonb,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.keep_market_answer(uuid,date,jsonb),jobs.market_answer_due(text,bigint),
 jobs.deliver_market_answer(uuid,text,jsonb,uuid,text,jsonb) TO cf_worker;

-- The order list says that a paid answer is kept.
DO $entries$
DECLARE definition text:=pg_get_functiondef('jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure);
 prior text:=$t$'documentId',d.id,'failure',j.failure)$t$;
BEGIN
 IF cardinality(string_to_array(definition,prior))<>2 THEN RAISE EXCEPTION 'Unexpected purchase entries'; END IF;
 EXECUTE replace(definition,prior,$t$'documentId',d.id,'failure',j.failure,
     'kept',EXISTS(SELECT FROM jobs.market_answer a WHERE a.order_id=j.id))$t$);
END $entries$;

-- D. order bundles --------------------------------------------------
-- One click is one entry in the order list, even when it orders many reports.
-- The client names the click. The parts stay independent orders with their own
-- price, limits and receipt. Rows from before keep NULL and are listed alone.
ALTER TABLE jobs.market_order ADD COLUMN bundle_id uuid, ADD COLUMN bundle_kind text,
 ADD CONSTRAINT market_bundle CHECK ((bundle_id IS NULL)=(bundle_kind IS NULL)
   AND bundle_kind IN ('domain','links','competitors','missing') AND (bundle_id IS NULL OR accepted_at IS NOT NULL));
CREATE INDEX market_bundle_parts ON jobs.market_order(workspace_id,bundle_id) WHERE bundle_id IS NOT NULL;

-- Only the person who just approved an order may put it into a click, once. A part
-- ordered again joins the first click, whose kind stays.
CREATE FUNCTION jobs.bundle_market(w uuid,oid uuid,bundle uuid,label text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('market_request') IS DISTINCT FROM oid::text OR oid IS NULL
   OR bundle IS NULL OR label IS NULL THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM jobs.market_order WHERE workspace_id=w AND bundle_id=bundle)>=200 THEN RETURN false; END IF;
 UPDATE jobs.market_order SET bundle_id=bundle,
   bundle_kind=coalesce((SELECT p.bundle_kind FROM jobs.market_order p WHERE p.workspace_id=w AND p.bundle_id=bundle LIMIT 1),label)
 WHERE id=oid AND workspace_id=w AND organization_id=app.config('org')::uuid AND actor=app.config('actor') AND epoch=app.config('epoch')::uuid
   AND state='queued' AND accepted_at IS NOT NULL AND bundle_id IS NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.bundle_market(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.bundle_market(uuid,uuid,uuid,text) TO cf_app;

DO $entries$
DECLARE definition text:=pg_get_functiondef('jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure);
 prior text:=$t$   || CASE WHEN j.plan ? 'report' THEN$t$;
BEGIN
 IF cardinality(string_to_array(definition,prior))<>2 THEN RAISE EXCEPTION 'Unexpected purchase entries'; END IF;
 EXECUTE replace(definition,prior,$t$   || CASE WHEN j.bundle_id IS NOT NULL
        THEN jsonb_build_object('bundle',jsonb_build_object('id',j.bundle_id,'kind',j.bundle_kind)) ELSE '{}'::jsonb END
$t$||prior);
END $entries$;
