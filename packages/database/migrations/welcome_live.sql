-- Opens the welcome gift for the hosted cloud. It stays off until the operator
-- switches it on. The old test-only functions keep their guard. A ceiling for
-- the whole campaign is optional, day and month always count.
ALTER TABLE billing.welcome_campaign ALTER COLUMN total DROP NOT NULL,
 ADD COLUMN free_audit boolean NOT NULL DEFAULT true,
 ADD COLUMN address_days integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT welcome_address_days CHECK (address_days BETWEEN 0 AND 3650);

-- One gift per address, also after the account is gone. Only a keyed hash, the
-- key never enters the database. expires_at is set when the account is erased.
-- With address_days=0, the default, the row goes together with the account.
CREATE TABLE billing.welcome_address (
 address_hash text PRIMARY KEY,
 beneficiary text NOT NULL UNIQUE,
 at bigint NOT NULL,
 expires_at bigint,
 CONSTRAINT welcome_address_shape CHECK (address_hash ~ '^[0-9a-f]{64}$' AND at>0 AND expires_at>at)
);
CREATE INDEX welcome_address_end ON billing.welcome_address(expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE billing.welcome_address ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.welcome_address FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.welcome_address TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.welcome_address FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The first audit of an organization is free while the gift budget is used up.
-- Such a run has no price at all, like on a self-hosted installation, so the
-- ledger never sees it. One row per organization and per person. Both unique
-- keys also decide between simultaneous starts.
CREATE TABLE billing.free_audit (
 organization_id uuid PRIMARY KEY REFERENCES app.organization(id),
 beneficiary text NOT NULL UNIQUE,
 operation_id uuid NOT NULL UNIQUE,
 at bigint NOT NULL CHECK (at>0)
);
ALTER TABLE billing.free_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.free_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.free_audit TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.free_audit FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Where the gift exists at all. What follows from a payment, a refund or a
-- dispute depends on this only and is booked while the installation is paused.
CREATE FUNCTION billing.welcome_sold() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() OR EXISTS(SELECT FROM app.installation WHERE service_mode='cloud')
$$;
-- A pause stops new gifts.
CREATE FUNCTION billing.welcome_live() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.welcome_sold() AND EXISTS(SELECT FROM app.installation WHERE enabled AND NOT paused)
$$;

-- Ends with the account, through app.forget_signin. Does nothing without a gift.
CREATE FUNCTION billing.retire_welcome_address(person text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE keep integer:=coalesce((SELECT address_days FROM billing.welcome_campaign),0);
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF keep=0 THEN DELETE FROM billing.welcome_address WHERE beneficiary=person;
 ELSE UPDATE billing.welcome_address SET expires_at=greatest(at,at_ms)+keep*86400000::bigint
  WHERE beneficiary=person AND expires_at IS NULL; END IF;
END $$;
CREATE OR REPLACE FUNCTION app.forget_signin(person text,mail text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.signup_request WHERE lower(email)=mail;
 DELETE FROM auth."twoFactor" WHERE "userId"=person;
 UPDATE auth."user" SET "twoFactorEnabled"=false WHERE id=person;
 PERFORM billing.retire_welcome_address(person);
END $$;
CREATE FUNCTION billing.sweep_welcome() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM billing.welcome_address WHERE expires_at<=extract(epoch FROM clock_timestamp())*1000;
END $$;

-- A payment is booked even when its gift could not be. The daily check of all
-- purchases calls this and grants what is missing. payment_changed decides
-- again under the locks of a payment, so nobody gets the second gift twice.
CREATE FUNCTION billing.catch_up_welcome() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE due record; c billing.checkout; n integer:=0;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.welcome_live() OR NOT EXISTS(SELECT FROM billing.welcome_campaign WHERE active) THEN RETURN 0; END IF;
 FOR due IN
   SELECT w.beneficiary,x.id,x.organization_id FROM billing.welcome_claim w CROSS JOIN LATERAL (
     SELECT p.id,p.organization_id FROM billing.checkout p WHERE p.organization_id=w.organization_id AND p.beneficiary=w.beneficiary
      AND p.paid_at<w.qualify_until AND billing.qualifying_payment(p) ORDER BY p.paid_at DESC,p.id LIMIT 1) x
   WHERE w.second_grant IS NULL AND w.qualify_until>extract(epoch FROM clock_timestamp())*1000
   ORDER BY x.organization_id LIMIT 100
 LOOP
   BEGIN
     PERFORM billing.lock_wallet(due.organization_id,due.beneficiary);
     SELECT * INTO STRICT c FROM billing.checkout WHERE id=due.id;
     PERFORM billing.payment_changed(c,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
     IF EXISTS(SELECT FROM billing.welcome_claim WHERE beneficiary=due.beneficiary AND checkout_id=c.id) THEN n:=n+1; END IF;
   EXCEPTION WHEN insufficient_privilege OR integrity_constraint_violation THEN
     RAISE WARNING 'welcome gift not booked for checkout %',due.id;
   END;
 END LOOP;
 IF n>0 THEN PERFORM pg_notify('cf_changes',''); END IF;
 RETURN n;
END $$;

-- Same person and organization checks as a purchase. checkout_access itself
-- stays closed outside the test profile until the payment templates open it.
CREATE FUNCTION billing.welcome_access(team uuid) RETURNS app.membership
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); m app.membership; cred jsonb:=app.config('credential')::jsonb;
BEGIN
 IF session_user<>'cf_app' OR billing.welcome_live() IS NOT TRUE OR cred->>'kind' IS DISTINCT FROM 'session'
    OR cred->>'expectedAccess' IS NULL OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess'
    OR info->>'billing' IS DISTINCT FROM 'true' OR info->>'level'='customer' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM billing.lock_book(team,cred->>'subject');
 m:=app.lock_org(team,cred->>'expectedAccess',(info->>'revision')::int);
 IF m.user_id IS NULL OR NOT m.active OR m.level='customer' OR (m.role='member' AND NOT m.billing)
   THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;

-- The server checks the address list and passes the keyed hash. A decision of
-- the operator is never replaced by this automatic one.
CREATE FUNCTION billing.start_welcome(team uuid,address text,risky boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; token uuid; outcome text; at_ms bigint;
BEGIN
 IF NOT billing.welcome_live() THEN RETURN 'off'; END IF;
 IF address IS NULL OR address !~ '^[0-9a-f]{64}$' OR risky IS NULL THEN RAISE insufficient_privilege; END IF;
 m:=billing.welcome_access(team);
 IF EXISTS(SELECT FROM billing.welcome_address WHERE address_hash=address AND beneficiary<>m.user_id) THEN RETURN 'used'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT EXISTS(SELECT FROM billing.welcome_claim WHERE beneficiary=m.user_id) THEN
   INSERT INTO billing.welcome_review AS r(organization_id,beneficiary,decision,at)
   VALUES(team,m.user_id,CASE WHEN risky THEN 'review' ELSE 'allow' END,at_ms)
   ON CONFLICT(beneficiary) DO UPDATE SET id=gen_random_uuid(),organization_id=team,at=at_ms RETURNING r.id INTO token;
 END IF;
 outcome:=billing.claim_welcome(team,coalesce(token,gen_random_uuid()),true);
 IF outcome='claimed' THEN
   INSERT INTO billing.welcome_address(address_hash,beneficiary,at) VALUES(address,m.user_id,at_ms)
   ON CONFLICT(beneficiary) DO NOTHING;
 END IF;
 RETURN outcome;
END $$;

-- Before the sign-in the page only learns whether the gift is open right now.
-- It must not announce five euros while a ceiling is reached.
CREATE FUNCTION billing.welcome_offer() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user<>'cf_app' OR app.ready() IS NOT TRUE OR NOT billing.welcome_live() THEN 'none' ELSE coalesce((
  SELECT CASE WHEN b.status='open' THEN 'gift' WHEN b.status IN ('total','day','month') AND c.free_audit THEN 'audit' END
  FROM billing.welcome_campaign c CROSS JOIN LATERAL (SELECT
   billing.welcome_budget(floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'status' AS status) b),'none') END
$$;

-- How many pages the free first audit of the signed-in person may have, NULL without one.
-- start_welcome has recorded the address check before, a person on hold waits.
-- The budget is the expensive part and comes last.
CREATE FUNCTION billing.free_audit_pages(team uuid) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cred jsonb:=app.config('credential')::jsonb; person text:=cred->>'subject';
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session' OR person IS NULL OR team IS NULL
   OR NOT EXISTS(SELECT FROM billing.welcome_campaign WHERE active AND free_audit) OR NOT billing.welcome_live()
   OR NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=person AND m.organization_id=team AND m.active)
   OR NOT EXISTS(SELECT FROM auth."user" u WHERE u.id=person AND u."emailVerified")
   OR NOT EXISTS(SELECT FROM billing.welcome_review r WHERE r.beneficiary=person AND r.decision='allow')
   OR EXISTS(SELECT FROM billing.welcome_claim w WHERE w.beneficiary=person)
   OR EXISTS(SELECT FROM billing.free_audit f WHERE f.organization_id=team OR f.beneficiary=person)
   OR EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind IN ('opening','paid','gift'))
   OR EXISTS(SELECT FROM jobs.operation o WHERE o.organization_id=team AND o.status='completed' AND o.input->>'mode'='http')
 THEN RETURN NULL; END IF;
 RETURN CASE WHEN billing.welcome_budget(floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'status'
  IN ('total','day','month') THEN 2000 END;
END $$;
-- Called by billing.reserve only, in the transaction that creates the order.
CREATE FUNCTION billing.claim_free_audit(j jobs.operation) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (j.input->>'pageLimit')::integer<=billing.free_audit_pages(j.organization_id) IS NOT TRUE
   THEN RETURN false; END IF;
 INSERT INTO billing.free_audit(organization_id,beneficiary,operation_id,at)
 VALUES(j.organization_id,app.config('credential')::jsonb->>'subject',j.id,j.created_at) ON CONFLICT DO NOTHING;
 RETURN FOUND;
END $$;

-- What the signed-in person sees about the own gift.
CREATE FUNCTION billing.welcome_state(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH me AS (SELECT p.actor,floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms FROM app.identity() p
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND p.granted_site IS NULL
    AND EXISTS(SELECT FROM app.membership m WHERE m.user_id=p.actor AND m.organization_id=team AND m.active))
 SELECT jsonb_build_object('state',CASE
   WHEN w.beneficiary IS NOT NULL THEN CASE WHEN w.organization_id=team THEN 'claimed' ELSE 'used' END
   WHEN NOT billing.welcome_live() THEN 'off' WHEN r.decision='deny' THEN 'deny' WHEN r.decision='review' THEN 'review'
   ELSE billing.welcome_budget(me.at_ms)->>'status' END,
  'freeAudit',billing.free_audit_pages(team) IS NOT NULL,'rates',billing.compute_rates(),
  'firstUntil',CASE WHEN w.organization_id=team THEN f.expires_at END,
  'secondUntil',CASE WHEN w.organization_id=team THEN s.expires_at END,
  -- Open until this time, missing once granted or over.
  'qualifyUntil',CASE WHEN w.organization_id=team AND s.id IS NULL AND w.qualify_until>me.at_ms THEN w.qualify_until END)
 FROM me LEFT JOIN billing.welcome_claim w ON w.beneficiary=me.actor LEFT JOIN billing.welcome_review r ON r.beneficiary=me.actor
 LEFT JOIN billing.ledger_event f ON f.id=w.first_grant LEFT JOIN billing.ledger_event s ON s.id=w.second_grant
$$;

-- Operator: ceilings, pause, retention and accounts put on hold.
CREATE FUNCTION billing.operator_welcome() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('available',billing.welcome_live(),'active',coalesce(c.active,false),'total',c.total,'daily',coalesce(c.daily,5000),
  'monthly',coalesce(c.monthly,50000),'freeAudit',coalesce(c.free_audit,true),'addressDays',coalesce(c.address_days,0),
  'budget',billing.welcome_budget(floor(extract(epoch FROM statement_timestamp())*1000)::bigint),
  'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('userId',u.id,'email',u.email,'organizationId',r.organization_id,
     'at',r.at,'claimed',r.claimed) ORDER BY r.at,u.id)
   FROM (SELECT v.*,EXISTS(SELECT FROM billing.welcome_claim w WHERE w.beneficiary=v.beneficiary) AS claimed
     FROM billing.welcome_review v WHERE v.decision='review' ORDER BY v.at LIMIT 200) r
   JOIN auth."user" u ON u.id=r.beneficiary),'[]'::jsonb))
 FROM app.mail_operator() who LEFT JOIN billing.welcome_campaign c ON true WHERE who IS NOT NULL
$$;
CREATE FUNCTION billing.set_welcome(total_cents integer,daily_cents integer,monthly_cents integer,enabled boolean,days integer,free boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT billing.welcome_live() THEN RETURN 'forbidden'; END IF;
 IF free IS NULL OR daily_cents IS NULL OR monthly_cents IS NULL OR enabled IS NULL OR days IS NULL
   OR daily_cents<1000 OR daily_cents>monthly_cents OR monthly_cents>total_cents OR days NOT BETWEEN 0 AND 3650
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.welcome_campaign(total,daily,monthly,active,address_days,free_audit)
 VALUES(total_cents,daily_cents,monthly_cents,false,days,free) ON CONFLICT(singleton) DO NOTHING;
 PERFORM FROM billing.welcome_campaign FOR UPDATE;
 -- What was promised stays covered.
 IF total_cents<(billing.welcome_budget(at_ms)->>'committedCents')::bigint THEN RETURN 'conflict'; END IF;
 UPDATE billing.welcome_campaign SET total=total_cents,daily=daily_cents,monthly=monthly_cents,active=enabled,address_days=days,free_audit=free;
 INSERT INTO app.system_event(at,event,actor) VALUES(at_ms,'welcome_changed',who);
 RETURN 'done';
END $$;
CREATE FUNCTION billing.decide_welcome(person text,allowed boolean,note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor();
BEGIN
 IF allowed IS NULL OR note IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.welcome_review SET id=gen_random_uuid(),decision=CASE WHEN allowed THEN 'allow' ELSE 'deny' END,
  at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE beneficiary=person AND decision='review';
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM app.operator_note(gen_random_uuid(),CASE WHEN allowed THEN 'giftAllow' ELSE 'giftDeny' END,who,person,NULL,NULL,note);
 PERFORM pg_notify('cf_changes','');
 RETURN 'done';
END $$;

REVOKE ALL ON FUNCTION billing.free_audit_pages(uuid),billing.claim_free_audit(jobs.operation),billing.welcome_access(uuid),billing.welcome_offer(),billing.welcome_live(),billing.welcome_sold(),billing.retire_welcome_address(text),
 billing.sweep_welcome(),billing.catch_up_welcome(),
 billing.start_welcome(uuid,text,boolean),billing.welcome_state(uuid),billing.operator_welcome(),
 billing.set_welcome(integer,integer,integer,boolean,integer,boolean),billing.decide_welcome(text,boolean,text)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.free_audit_pages(uuid),billing.welcome_offer(),billing.start_welcome(uuid,text,boolean),billing.welcome_state(uuid),billing.operator_welcome(),
 billing.set_welcome(integer,integer,integer,boolean,integer,boolean),billing.decide_welcome(text,boolean,text) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.sweep_welcome(),billing.catch_up_welcome() TO cf_worker;
-- Only start_welcome may enter a claim, so the address check cannot be skipped.
REVOKE EXECUTE ON FUNCTION billing.claim_welcome(uuid,uuid,boolean) FROM cf_app;

DO $$
DECLARE
 patch jsonb; step jsonb; source text; target regprocedure;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_object('name','billing.claim_welcome(uuid,uuid,boolean)','steps',jsonb_build_array(
   jsonb_build_array('billing.checkout_access(team)','billing.welcome_access(team)'))),
  jsonb_build_object('name','billing.admission_state(uuid,uuid,uuid,bigint)','steps',jsonb_build_array(
   jsonb_build_array('''compute'',billing.compute_rates()','''compute'',billing.compute_rates(),''freePages'',billing.free_audit_pages(payer)'))),
  jsonb_build_object('name','billing.reserve(uuid)','steps',jsonb_build_array(
   jsonb_build_array($a$EXISTS(SELECT FROM billing.compute_price WHERE active) THEN
   RAISE serialization_failure;$a$,$a$EXISTS(SELECT FROM billing.compute_price WHERE active) THEN
   IF NOT billing.claim_free_audit(j) THEN RAISE serialization_failure; END IF;$a$))),
  -- A run without a single page does not use up the free audit.
  jsonb_build_object('name','billing.settle(jobs.operation,integer,integer,bigint)','steps',jsonb_build_array(
   jsonb_build_array(' PERFORM billing.close_audit(j,capture,pages,at_ms,waiting);',$a$ IF pages IS NULL AND j.compute_version IS NULL AND (SELECT u.checked FROM billing.compute_usage(j,NULL) u)=0 THEN
   DELETE FROM billing.free_audit WHERE operation_id=j.id;
 END IF;
 PERFORM billing.close_audit(j,capture,pages,at_ms,waiting);$a$))),
  jsonb_build_object('name','billing.welcome_budget(bigint)','steps',jsonb_build_array(
   jsonb_build_array('coalesce(campaign.total-x.committed,0)','CASE WHEN campaign.singleton THEN campaign.total-x.committed ELSE 0 END'),
   jsonb_build_array('NOT billing.test_profile()','NOT billing.welcome_live()'))),
  jsonb_build_object('name','billing.welcome_return()','steps',jsonb_build_array(
   jsonb_build_array('NOT billing.test_profile()','NOT billing.welcome_sold()'))),
  -- tranche_state answers zero outside a test database, the bonus would survive every refund.
  jsonb_build_object('name','billing.sync_welcome_bonus(billing.welcome_claim,billing.checkout,bigint,boolean)','steps',jsonb_build_array(
   jsonb_build_array('(billing.tranche_state(team,g.tranche,at_ms)->>''availableCents'')::integer',
    'coalesce((SELECT f.available::integer FROM billing.funding(team) f WHERE f.grant_id=g.id AND f.eligible AND f.expires_at>at_ms),0)'))),
  jsonb_build_object('name','billing.payment_changed(billing.checkout,bigint)','steps',jsonb_build_array(
   jsonb_build_array($a$NOT billing.test_profile() OR (c.provider,c.mode,c.account) IS DISTINCT FROM
   ('sample'::text,'test'::text,'sample-eu'::text)$a$,'NOT billing.welcome_sold() OR NOT billing.purchase_posts(c)'),
   jsonb_build_array('NOT billing.has_qualified_payment(c.beneficiary,at_ms)','NOT billing.qualifying_payment(c)'),
   -- The operator enters the day of a transfer, not its hour. It may lie before the claim of that day.
   jsonb_build_array('c.paid_at<w.at OR','c.paid_at+(CASE c.provider WHEN ''bank'' THEN 86400000 ELSE 0 END)<w.at OR'))));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>'name')::regprocedure;
  source:=pg_get_functiondef(target);
  FOR step IN SELECT value FROM jsonb_array_elements(patch->'steps') LOOP
   IF cardinality(string_to_array(source,step->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,step->>0,step->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;
