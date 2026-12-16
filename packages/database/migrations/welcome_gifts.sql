-- No campaign is seeded. The central claim and all receipts are private even
-- inside the disposable billing harness. The application cannot set a budget.
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['welcome_campaign','welcome_review','welcome_attempt','welcome_claim','welcome_cost'] LOOP
   EXECUTE format('ALTER TABLE billing.%I FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY maintenance ON billing.%I TO cf_migrate USING (true) WITH CHECK(true)',relation);
   EXECUTE format('REVOKE ALL ON billing.%I FROM PUBLIC,cf_app,cf_worker',relation);
 END LOOP;
END $$;

CREATE TRIGGER immutable_welcome_cost BEFORE UPDATE OR DELETE ON billing.welcome_cost
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER immutable_welcome_attempt BEFORE UPDATE OR DELETE ON billing.welcome_attempt
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- Only a maintainer of a disposable cluster can fix the three ceilings. A
-- pause affects new claims, never previously funded promises or purchases.
CREATE FUNCTION billing.configure_welcome(total_cents int,daily_cents int,monthly_cents int,enabled boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT billing.test_profile() OR session_user<>'cf_migrate' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.welcome_campaign AS c(total,daily,monthly,active)
 VALUES(total_cents,daily_cents,monthly_cents,enabled)
 ON CONFLICT(singleton) DO UPDATE SET active=excluded.active
 WHERE (c.total,c.daily,c.monthly)=(excluded.total,excluded.daily,excluded.monthly);
 IF NOT FOUND THEN RAISE check_violation; END IF;
END $$;

-- A manual recheck replaces the challenge, never the central claim or its
-- attempt history. The caller cannot self-attest a successful bot/risk check.
CREATE FUNCTION billing.review_welcome(team uuid,person text,result text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid; stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT billing.test_profile() OR session_user<>'cf_migrate' OR NOT EXISTS(
   SELECT FROM app.membership WHERE user_id=person AND organization_id=team AND active AND level<>'customer'
 ) THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_book(team,person);
 INSERT INTO billing.welcome_review(organization_id,beneficiary,decision,at)
 VALUES(team,person,result,stamp)
 ON CONFLICT(beneficiary) DO UPDATE SET organization_id=team,id=excluded.id,decision=result,at=stamp
 RETURNING id INTO token;
 INSERT INTO billing.welcome_attempt(organization_id,beneficiary,at,outcome) VALUES(team,person,stamp,'check_'||result);
 RETURN token;
END $$;

-- A supplier may still invoice an order after the customer's reservation
-- must be returned. Keep room for that separate liability until settlement.
-- After settlement count it OR the charged gift share, never both.
CREATE FUNCTION billing.welcome_orders()
RETURNS TABLE(reservation uuid,team uuid,origin text,ref uuid,ceiling integer,settled boolean,
 risk bigint,pending bigint,actual bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH funded AS (
   SELECT e.id,e.organization_id,e.source,e.source_id,e.cents,sum(t.cents) AS gift
   FROM billing.ledger_event e JOIN billing.ledger_transfer t ON t.event_id=e.id
   JOIN billing.welcome_claim w ON t.grant_id IN (w.first_grant,w.second_grant)
   WHERE e.kind='reserve' GROUP BY e.id
 ), orders AS (
   SELECT f.*,cap.id IS NOT NULL OR ret.id IS NOT NULL AS closed,
     coalesce(cap.cents,0) AS charged,spent.used,c.cents AS landed,
     CASE WHEN k.settled_at IS NOT NULL AND k.sent_at IS NULL THEN 0
          ELSE coalesce(k.exposure,s.exposure,0) END AS exposure
   FROM funded f
   LEFT JOIN billing.ledger_event cap ON cap.organization_id=f.organization_id AND cap.link=f.id AND cap.kind='capture'
   LEFT JOIN billing.ledger_event ret ON ret.organization_id=f.organization_id AND ret.link=f.id AND ret.kind='return'
   LEFT JOIN billing.welcome_cost c ON c.reservation=f.id
   LEFT JOIN jobs.keyword_order k ON f.source='keyword' AND k.id=f.source_id AND k.organization_id=f.organization_id
   LEFT JOIN billing.connect_sale s ON f.source='connect' AND s.id=f.source_id
   CROSS JOIN LATERAL (
     SELECT coalesce(sum(t.cents),0) AS used FROM billing.ledger_transfer t
     JOIN billing.welcome_claim w ON t.grant_id IN (w.first_grant,w.second_grant)
     WHERE t.event_id=cap.id
   ) spent
 )
 SELECT id,organization_id,source,source_id,greatest(charged,exposure),closed,
   CASE WHEN NOT closed THEN liability ELSE 0 END,
   CASE WHEN closed AND landed IS NULL THEN greatest(used,liability) ELSE 0 END,
   CASE WHEN landed IS NULL THEN 0
        WHEN charged>0 AND landed<=charged THEN (landed*used+charged-1)/charged
        ELSE greatest(used,(landed*gift+cents-1)/cents) END
 FROM orders CROSS JOIN LATERAL (SELECT (exposure*gift+cents-1)/cents AS liability) r
$$;

-- Book the full landed purchase ceiling, in EUR cents including fees and FX.
-- Immutable gift transfers move a promise into a reservation, then into an
-- unsettled expense. Only a final cost receipt can release the difference.
-- A disputed bonus can be restored until its original expiry.
CREATE FUNCTION billing.welcome_budget(at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH today AS (
   SELECT (to_timestamp(at_ms/1000) AT TIME ZONE 'Europe/Berlin')::date AS d
 ), promises AS (
   SELECT count(*) FILTER(WHERE second_grant IS NULL AND qualify_until>at_ms)*500 AS future,
     count(*) FILTER(WHERE local_day=d)*1000 AS today,
     count(*) FILTER(WHERE date_trunc('month',local_day)=date_trunc('month',d))*1000 AS month
   FROM billing.welcome_claim w CROSS JOIN today
   CROSS JOIN LATERAL (SELECT (to_timestamp(w.at/1000) AT TIME ZONE 'Europe/Berlin')::date AS local_day) t
 ), funds AS MATERIALIZED (
   -- A refund below the threshold already ended the bonus. A later dispute
   -- over the smaller remaining purchase cannot revive that old commitment.
   SELECT g.id,g.expires_at,loss.cents>=1000 AS reversible
   FROM billing.welcome_claim w JOIN billing.ledger_event g ON g.id IN (w.first_grant,w.second_grant)
   LEFT JOIN billing.checkout c ON c.id=w.checkout_id AND g.id=w.second_grant
   LEFT JOIN billing.ledger_event loss ON loss.id=c.loss AND c.dispute='lost'
 ), balances AS (
   SELECT coalesce(sum(CASE WHEN f.expires_at<=at_ms THEN 0
      ELSE (CASE WHEN t.credit IN ('available','blocked') OR (t.credit='reversed' AND f.reversible) THEN t.cents ELSE 0 END)-
           (CASE WHEN t.debit IN ('available','blocked') OR (t.debit='reversed' AND f.reversible) THEN t.cents ELSE 0 END)
      END),0) AS free,
     coalesce(sum(CASE WHEN t.credit='reserved' THEN t.cents WHEN t.debit='reserved' THEN -t.cents ELSE 0 END),0) AS bound
   FROM funds f JOIN billing.ledger_transfer t ON t.grant_id=f.id
 ), costs AS (
   SELECT coalesce(sum(risk),0) AS risk,coalesce(sum(pending),0) AS pending,coalesce(sum(actual),0) AS actual
   FROM billing.welcome_orders()
 ), exposure AS (
   SELECT p.*,b.bound,b.free+p.future AS promised,c.*,
     b.free+p.future+b.bound+c.risk+c.pending+c.actual AS committed
   FROM promises p CROSS JOIN balances b CROSS JOIN costs c
 )
 SELECT jsonb_build_object('status',CASE WHEN campaign.active IS NOT TRUE OR NOT billing.test_profile() THEN 'off'
   WHEN x.committed+1000>campaign.total THEN 'total'
   WHEN x.today+1000>campaign.daily THEN 'day' WHEN x.month+1000>campaign.monthly THEN 'month' ELSE 'open' END,
   'committedCents',x.committed,'promisedCents',x.promised,'reservedCents',x.bound,
   'riskCents',x.risk,'pendingCents',x.pending,'actualCents',x.actual,'todayCents',x.today,'monthCents',x.month,
   'remainingCents',coalesce(campaign.total-x.committed,0))
 FROM exposure x LEFT JOIN billing.welcome_campaign campaign ON true
$$;

-- A receipt covers the entire mixed payment. Attribute the gift fraction
-- once, rounding up. Unknown purchases remain fully encumbered.
CREATE FUNCTION billing.welcome_receipt(team uuid,origin text,ref uuid,proof uuid,landed_cents integer)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r uuid;
BEGIN
 IF NOT billing.test_profile() OR session_user<>'cf_migrate' THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_book(team);
 SELECT o.reservation INTO r FROM billing.welcome_orders() o WHERE o.team=$1 AND o.origin=$2 AND o.ref=$3
   AND o.settled AND landed_cents BETWEEN 0 AND o.ceiling;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 INSERT INTO billing.welcome_cost(reservation,receipt,cents,at)
 VALUES(r,proof,landed_cents,floor(extract(epoch FROM clock_timestamp())*1000))
 ON CONFLICT(reservation) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM billing.welcome_cost WHERE reservation=r AND receipt=proof AND cents=landed_cents)
   THEN RAISE unique_violation; END IF;
END $$;

-- checkout_access validates the signed-in billing principal and current team
-- revision. Its wallet and cross-team person locks precede the campaign row.
CREATE FUNCTION billing.claim_welcome(team uuid,challenge uuid,confirmed boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.checkout_access(team); prior billing.welcome_claim;
 checkup billing.welcome_review; stamp bigint; outcome text; first_id uuid;
BEGIN
 IF confirmed IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM billing.welcome_claim WHERE beneficiary=m.user_id;
 IF FOUND THEN RETURN CASE WHEN prior.organization_id=team THEN 'claimed' ELSE 'used' END; END IF;
 -- Write the singleton so a transaction using an older repeatable-read
 -- snapshot must retry before it can admit a second last-place claim.
 UPDATE billing.welcome_campaign SET active=active WHERE active;
 IF NOT FOUND THEN RETURN 'off'; END IF;
 stamp:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF (SELECT count(*) FROM billing.welcome_attempt a WHERE a.beneficiary=m.user_id
     AND a.at>stamp-3600000 AND a.outcome NOT LIKE 'check_%')>=5 THEN RETURN 'limited'; END IF;
 SELECT * INTO checkup FROM billing.welcome_review r WHERE r.beneficiary=m.user_id
   AND r.id=challenge AND r.organization_id=team AND r.at<=stamp AND r.at>stamp-900000;
 IF NOT EXISTS(SELECT FROM auth."user" WHERE id=m.user_id AND "emailVerified" FOR SHARE) THEN
   outcome:='unverified';
 ELSIF checkup.id IS NULL THEN outcome:='challenge';
 ELSIF checkup.decision<>'allow' THEN outcome:=checkup.decision;
 ELSE
   outcome:=billing.welcome_budget(stamp)->>'status';
   IF outcome='open' THEN
     first_id:=billing.grant_gift(team,gen_random_uuid(),gen_random_uuid(),m.user_id,500,stamp,stamp+2592000000);
     INSERT INTO billing.welcome_claim(beneficiary,organization_id,at,qualify_until,first_grant)
     VALUES(m.user_id,team,stamp,stamp+2592000000,first_id);
     outcome:='claimed';
   END IF;
 END IF;
 INSERT INTO billing.welcome_attempt(beneficiary,organization_id,at,outcome) VALUES(m.user_id,team,stamp,outcome);
 RETURN outcome;
END $$;

-- Charge day and month on new order reservations as well as on new claims.
-- A released order cannot be used to circumvent a period's gross ceiling.
CREATE FUNCTION billing.welcome_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE campaign billing.welcome_campaign; day_key date; today bigint; month_total bigint;
BEGIN
 IF NOT EXISTS(SELECT FROM billing.welcome_claim WHERE NEW.grant_id IN (first_grant,second_grant))
   THEN RETURN NEW; END IF;
 UPDATE billing.welcome_campaign SET active=active RETURNING * INTO STRICT campaign;
 SELECT (to_timestamp(at/1000) AT TIME ZONE 'Europe/Berlin')::date INTO STRICT day_key
 FROM billing.ledger_event WHERE id=NEW.event_id;
 SELECT coalesce(sum(t.cents) FILTER(WHERE local_day=day_key),0),coalesce(sum(t.cents),0)
 INTO today,month_total FROM billing.ledger_transfer t JOIN billing.ledger_event e ON e.id=t.event_id
 JOIN billing.welcome_claim w ON t.grant_id IN (w.first_grant,w.second_grant)
 CROSS JOIN LATERAL (SELECT (to_timestamp(e.at/1000) AT TIME ZONE 'Europe/Berlin')::date AS local_day) d
 WHERE t.credit='reserved' AND date_trunc('month',local_day)=date_trunc('month',day_key);
 IF today>campaign.daily OR month_total>campaign.monthly OR
   EXISTS(SELECT FROM billing.welcome_orders() o JOIN billing.ledger_event e ON e.id=o.reservation
          WHERE e.id=NEW.event_id AND o.ceiling>e.cents) OR
   (billing.welcome_budget(floor(extract(epoch FROM clock_timestamp())*1000)::bigint)->>'committedCents')::bigint>campaign.total
 THEN RAISE check_violation; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER welcome_reservation AFTER INSERT ON billing.ledger_transfer
 FOR EACH ROW WHEN(NEW.credit='reserved') EXECUTE FUNCTION billing.welcome_reservation();

REVOKE ALL ON FUNCTION billing.configure_welcome(integer,integer,integer,boolean),billing.review_welcome(uuid,text,text),
 billing.welcome_orders(),billing.welcome_budget(bigint),billing.welcome_receipt(uuid,text,uuid,uuid,integer),
 billing.claim_welcome(uuid,uuid,boolean),billing.welcome_reservation() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.claim_welcome(uuid,uuid,boolean) TO cf_app;

-- Only an unused second-stage cent can be held or reversed. A later win
-- restores that same amount on its original grant, including its expiry.
CREATE FUNCTION billing.sync_welcome_bonus(w billing.welcome_claim,c billing.checkout,at_ms bigint,hold_only boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.ledger_event; open_cents integer; held integer:=0; token uuid:=w.bonus_hold;
 team uuid:=w.organization_id; revoked boolean:=c.net-billing.refunded_net(c)<1000; reversal record;
BEGIN
 SELECT * INTO STRICT g FROM billing.ledger_event WHERE id=w.second_grant AND organization_id=team AND kind='gift';
 open_cents:=(billing.tranche_state(team,g.tranche,at_ms)->>'availableCents')::integer;
 IF token IS NOT NULL THEN held:=billing.held_cents(team,token); END IF;
 IF revoked OR c.dispute='open' THEN
   -- A late release from a job may enlarge the existing hold. Combine under
   -- the wallet lock so no other reservation can observe the interim release.
   IF open_cents>0 THEN
     IF held>0 THEN PERFORM billing.release(team,gen_random_uuid(),token,held,at_ms); END IF;
     held:=held+open_cents;
     token:=billing.hold(team,gen_random_uuid(),g.tranche,held,at_ms);
   END IF;
   IF revoked AND held>0 AND NOT hold_only THEN
     PERFORM billing.reverse(team,gen_random_uuid(),g.tranche,held,at_ms,token);
     token:=NULL;
   END IF;
 ELSE
   IF held>0 THEN
     PERFORM billing.release(team,gen_random_uuid(),token,held,at_ms);
     token:=NULL;
   END IF;
   IF c.dispute='won' AND c.loss IS NOT NULL THEN
     FOR reversal IN
       SELECT e.id,e.cents FROM billing.ledger_event e
       WHERE e.organization_id=team AND e.tranche=g.tranche AND e.kind='reverse' AND NOT e.forced
         AND NOT EXISTS(SELECT FROM billing.ledger_event s WHERE s.link=e.id AND s.kind='reinstate')
     LOOP
       PERFORM billing.reinstate(team,gen_random_uuid(),reversal.id,reversal.cents,at_ms);
     END LOOP;
   END IF;
 END IF;
 IF token IS DISTINCT FROM w.bonus_hold THEN
   UPDATE billing.welcome_claim SET bonus_hold=token WHERE beneficiary=w.beneficiary;
 END IF;
END $$;

-- The verified test receipt has been applied to both checkout and ledger
-- before this hook. No redirect, admin grant or unrelated payment qualifies.
CREATE OR REPLACE FUNCTION billing.payment_changed(c billing.checkout,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w billing.welcome_claim; bonus uuid;
BEGIN
 IF NOT billing.test_profile() OR (c.provider,c.mode,c.account) IS DISTINCT FROM
   ('sample'::text,'test'::text,'sample-eu'::text) OR c.paid_at IS NULL THEN RETURN; END IF;
 SELECT * INTO w FROM billing.welcome_claim WHERE beneficiary=c.beneficiary AND organization_id=c.organization_id FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 IF w.second_grant IS NULL THEN
   IF c.paid_at<w.at OR c.paid_at>=w.qualify_until OR at_ms>=w.qualify_until OR c.dispute NOT IN ('none','won')
     OR c.net-billing.refunded_net(c)<1000 OR NOT billing.has_qualified_payment(c.beneficiary,at_ms)
     OR NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=c.organization_id AND e.kind='paid'
       AND e.tranche=c.id AND e.beneficiary=c.beneficiary AND e.cents=c.net) THEN RETURN; END IF;
   -- Serialize the deadline with a claim that could reuse the expiring
   -- promise. Never let a delayed delivery spend that same capacity twice.
   UPDATE billing.welcome_campaign SET active=active;
   IF NOT FOUND OR floor(extract(epoch FROM clock_timestamp())*1000)>=w.qualify_until THEN RETURN; END IF;
   bonus:=billing.grant_gift(c.organization_id,gen_random_uuid(),gen_random_uuid(),c.beneficiary,
     500,at_ms,at_ms+2592000000,c.price_version);
   UPDATE billing.welcome_claim SET checkout_id=c.id,second_grant=bonus WHERE beneficiary=c.beneficiary;
 ELSIF w.checkout_id=c.id THEN
   PERFORM billing.sync_welcome_bonus(w,c,at_ms,false);
   IF c.net-billing.refunded_net(c)<1000 THEN
     UPDATE billing.welcome_review SET id=gen_random_uuid(),decision='review',at=at_ms
       WHERE beneficiary=c.beneficiary AND decision<>'review';
   END IF;
 END IF;
END $$;

-- The wallet posts the return before it reduces the reserved projection.
-- Block it immediately, then debit only after the projection is up to date.
CREATE FUNCTION billing.welcome_return() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w billing.welcome_claim; c billing.checkout; at_ms bigint;
BEGIN
 IF NOT billing.test_profile() THEN RETURN NULL; END IF;
 SELECT * INTO w FROM billing.welcome_claim WHERE second_grant=NEW.grant_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT c FROM billing.checkout WHERE id=w.checkout_id;
 IF c.dispute='open' OR c.net-billing.refunded_net(c)<1000 THEN
   SELECT greatest(at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint) INTO STRICT at_ms
   FROM billing.ledger_event WHERE id=NEW.event_id;
   PERFORM billing.sync_welcome_bonus(w,c,at_ms,TG_ARGV[0]='hold');
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER welcome_return_hold AFTER INSERT ON billing.ledger_transfer
 FOR EACH ROW WHEN(NEW.debit='reserved' AND NEW.credit='available') EXECUTE FUNCTION billing.welcome_return('hold');
CREATE CONSTRAINT TRIGGER welcome_return_close AFTER INSERT ON billing.ledger_transfer DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN(NEW.debit='reserved' AND NEW.credit='available') EXECUTE FUNCTION billing.welcome_return('close');
REVOKE ALL ON FUNCTION billing.sync_welcome_bonus(billing.welcome_claim,billing.checkout,bigint,boolean),
 billing.payment_changed(billing.checkout,bigint),billing.welcome_return() FROM PUBLIC,cf_app,cf_worker;
