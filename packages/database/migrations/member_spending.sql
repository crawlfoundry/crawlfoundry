-- Every person has their own monthly allowance per organization. It is one more
-- billing.budget row, so the existing reservation, settlement and month close
-- of every paid purchase enforce it. maximum 0 may not spend, 2147483647 is
-- without a personal limit. The organization's limits still apply.

CREATE FUNCTION billing.member_subject(team uuid, who text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT team::text||':'||who $$;

CREATE OR REPLACE FUNCTION billing.applies(w uuid, payer uuid, client uuid, subject_id text)
RETURNS SETOF billing.budget LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.* FROM billing.budget b WHERE b.subject=CASE b.kind
   WHEN 'installation' THEN 'local'
   WHEN 'person' THEN subject_id
   WHEN 'organization' THEN payer::text
   WHEN 'member' THEN billing.member_subject(payer,subject_id)
   WHEN 'customer' THEN client::text
   WHEN 'workspace' THEN w::text
   WHEN 'host' THEN (SELECT domain FROM app.workspace WHERE id=w) END
 ORDER BY b.id
$$;

-- Sets the allowance and returns the previous one, NULL when it is new. The
-- month follows the time zone of the organization's monthly limit.
CREATE FUNCTION billing.member_limit(team uuid, who text, ceiling_cents integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.budget; fresh uuid:=gen_random_uuid(); area text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
 IF ceiling_cents IS NULL OR ceiling_cents<0 THEN RAISE check_violation; END IF;
 SELECT * INTO prior FROM billing.budget WHERE kind='member' AND subject=billing.member_subject(team,who)
   AND unit='cents' AND period='monthly' FOR UPDATE;
 IF FOUND THEN
   UPDATE billing.budget SET maximum=ceiling_cents WHERE id=prior.id AND maximum<>ceiling_cents;
   RETURN prior.maximum;
 END IF;
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(fresh,'member',billing.member_subject(team,who),'cents','monthly',ceiling_cents);
 SELECT p.zone INTO area FROM billing.period_state p JOIN billing.budget b ON b.id=p.budget
  WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly';
 IF area IS NOT NULL THEN
   UPDATE billing.period_state SET zone=area,started_at=billing.month_start(at_ms,area) WHERE budget=fresh AND zone<>area;
 END IF;
 RETURN NULL;
END $$;

-- Existing people keep what they can do today. Former members start at zero.
SELECT billing.member_limit(organization_id,user_id,CASE WHEN active THEN 2147483647 ELSE 0 END)
FROM app.membership ORDER BY organization_id,user_id;

-- New and returning people may not spend until someone allows it. Owners are
-- never limited. A former owner keeps the allowance as an admin.
CREATE FUNCTION app.member_allowance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.active AND NEW.role='owner' THEN
   PERFORM billing.member_limit(NEW.organization_id,NEW.user_id,2147483647);
 ELSIF TG_OP='INSERT' OR NOT NEW.active OR NOT OLD.active THEN
   PERFORM billing.member_limit(NEW.organization_id,NEW.user_id,0);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER member_allowance AFTER INSERT OR UPDATE OF active,role ON app.membership
 FOR EACH ROW EXECUTE FUNCTION app.member_allowance();

CREATE FUNCTION app.spending(cents integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN cents>=2147483647 THEN '{"mode":"unlimited"}'::jsonb
  WHEN cents>0 THEN jsonb_build_object('mode','limited','maximumCents',cents)
  ELSE '{"mode":"none"}'::jsonb END
$$;
CREATE FUNCTION app.spending_note(cents integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN cents>=2147483647 THEN 'unlimited' WHEN cents>0 THEN cents::text ELSE 'none' END
$$;
CREATE FUNCTION billing.member_state(team uuid, who text, at_ms bigint, OUT maximum integer, OUT used bigint, OUT zone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(max(b.maximum),0),coalesce(max(billing.used(b,at_ms)),0),coalesce(max(p.zone),'UTC')
 FROM billing.budget b LEFT JOIN billing.period_state p ON p.budget=b.id
 WHERE b.kind='member' AND b.subject=billing.member_subject(team,who) AND b.unit='cents' AND b.period='monthly'
$$;

-- The most a person may allow someone of this role. Admins never give more than
-- they have themselves and never decide about other admins.
CREATE FUNCTION app.spending_grant(m app.membership, target_role text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN m.active IS NOT TRUE THEN 0
  WHEN m.role='owner' THEN 2147483647
  WHEN m.role='admin' AND target_role='member' THEN
   (SELECT s.maximum FROM billing.member_state(m.organization_id,m.user_id,0) s)
  ELSE 0 END
$$;

-- What the current person has left this month. NULL without a personal limit.
CREATE FUNCTION billing.member_remaining() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.maximum<2147483647 THEN greatest(0,s.maximum-s.used) END
 FROM billing.member_state(app.config('org')::uuid,app.config('actor'),
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint) s
 WHERE session_user='cf_app' AND app.permits(app.config('site')::uuid,false) AND EXISTS(
  SELECT FROM billing.budget b WHERE b.kind='member'
   AND b.subject=billing.member_subject(app.config('org')::uuid,app.config('actor')))
$$;

-- A free action never fails because a money limit is used up or was lowered.
CREATE OR REPLACE FUNCTION billing.hold_counter(b billing.budget, time_key text, amount integer) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF amount IS NULL OR amount<0 OR (amount>0 AND amount>b.maximum) THEN RETURN false; END IF;
 INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,time_key,amount)
 ON CONFLICT (budget,"window") DO UPDATE SET reserved=c.reserved+amount
 WHERE amount=0 OR b.maximum::bigint-c.consumed-c.reserved>=amount;
 RETURN FOUND;
END $$;

-- Holds the money of one Connect sale in the organization's month. The sale
-- remembers the limit, so a sale from before this change releases nothing.
CREATE FUNCTION billing.connect_month(team uuid, sale uuid, cents integer, at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget;
BEGIN
 SELECT * INTO b FROM billing.budget WHERE kind='organization' AND subject=team::text
   AND unit='cents' AND period='monthly' FOR UPDATE;
 IF NOT FOUND THEN RETURN true; END IF;
 PERFORM billing.roll_period(b.id,at_ms);
 IF NOT billing.hold_counter(b,'monthly',cents) THEN RETURN false; END IF;
 UPDATE billing.connect_sale SET monthly_budget=b.id WHERE id=sale;
 RETURN true;
END $$;

DO $$
DECLARE
 patch jsonb; source text; target regprocedure; step jsonb;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_object('name','billing.budget_state(uuid,uuid,uuid,bigint)','steps',jsonb_build_array(jsonb_build_array(
   $a$'remaining',b.maximum-c.reserved-c.consumed)$a$,
   $b$'remaining',greatest(0,b.maximum::bigint-c.reserved-c.consumed))$b$))),
  jsonb_build_object('name','jobs.slot_budget(app.public_https_approval,integer,bigint)','steps',jsonb_build_array(jsonb_build_array(
   'IF b.maximum-c.reserved-c.consumed<amount THEN',
   'IF amount>0 AND b.maximum::bigint-c.reserved-c.consumed<amount THEN'))),
  -- Schedules reach this without an earlier look at the limits. A limit that is used up
  -- declines the run instead of failing and retrying it.
  jsonb_build_object('name','jobs.reserve_keywords(jobs.keyword_order,uuid,boolean,bigint)','steps',jsonb_build_array(jsonb_build_array(
   ' -- Retain the rolling risk cap, all budget counters and idempotent denial.',
   $b$ IF admit AND j.price>0 AND EXISTS(SELECT FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) b
     WHERE b.unit='cents' AND billing.used(b,at_ms)+j.price>b.maximum) THEN admit:=false; END IF;
 -- Retain the rolling risk cap, all budget counters and idempotent denial.$b$))),
  -- Purchases paid directly to the supplier count against every limit that
  -- applies: person, organization, customer and website. An order from before
  -- this change has empty holds for the added ones and leaves them alone.
  jsonb_build_object('name','jobs.reserve_keyword_limits(jobs.keyword_order,uuid,boolean,bigint)','steps',jsonb_build_array(jsonb_build_array(
   $a$SELECT * FROM billing.budget WHERE kind='organization' AND subject=j.organization_id::text
       AND unit='cents' AND period IN ('daily','monthly') ORDER BY id FOR UPDATE LOOP$a$,
   $b$SELECT x.* FROM billing.budget x JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) y
       ON y.id=x.id WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP$b$))),
  jsonb_build_object('name','billing.direct_consumption()','steps',jsonb_build_array(jsonb_build_array(
   $a$b.kind='organization' AND b.subject=NEW.organization_id::text AND b.unit='cents'
     AND b.period IN ('daily','monthly')$a$,
   $b$b.unit='cents' AND b.period<>'parallel'
     AND (h.amount>0 OR (b.kind='organization' AND b.period IN ('daily','monthly')))$b$))),
  jsonb_build_object('name','jobs.reconcile_keywords(uuid,integer,text,jsonb,jsonb)','steps',jsonb_build_array(jsonb_build_array(
   $a$b.kind='organization' AND b.subject=j.organization_id::text
         AND b.period IN ('daily','monthly') AND b.unit='cents'$a$,
   $b$b.unit='cents' AND b.period<>'parallel'
         AND (l.amount>0 OR (b.kind='organization' AND b.period IN ('daily','monthly')))$b$))),
  jsonb_build_object('name','jobs.keyword_base_availability(uuid,uuid[])','steps',jsonb_build_array(
   jsonb_build_array($a$ AND kind='organization' AND period IN ('daily','monthly')$a$,''),
   jsonb_build_array($a$b.maximum::bigint-billing.used(b,at_ms) AS leftover$a$,
     $b$greatest(0,b.maximum::bigint-billing.used(b,at_ms)) AS leftover$b$))),
  -- A purchase through Connect counts against the month of the paying organization.
  -- Market data and every later kind of sale reserve their money here.
  jsonb_build_object('name','billing.wallet_reserve(uuid,text,uuid,text,integer,integer,integer,bigint)','steps',jsonb_build_array(jsonb_build_array(
   $a$ PERFORM billing.record_event(team,op,'reserve'$a$,
   $b$ IF origin='connect' AND NOT billing.connect_month(team,reference_id,cents,at_ms) THEN RETURN false; END IF;
 PERFORM billing.record_event(team,op,'reserve'$b$))),
  jsonb_build_object('name','billing.connect_close(billing.connect_sale,text,bigint,jsonb)','steps',jsonb_build_array(jsonb_build_array(
   $a$AND b.unit='cents' AND b.period='daily' AND c."window"=(s.sent_at/86400000)::text;$a$,
   $b$AND b.unit='cents' AND b.period='daily' AND c."window"=(s.sent_at/86400000)::text;
   IF s.monthly_budget IS NOT NULL THEN
     PERFORM billing.roll_period(s.monthly_budget,at_ms);
     UPDATE billing.counter SET reserved=reserved-s.maximum,consumed=consumed+amount
       WHERE budget=s.monthly_budget AND "window"='monthly';
   END IF;$b$))),
  -- The smallest remainder of every limit that applies, not only of the day.
  jsonb_build_object('name','billing.visibility_wallet_info(uuid,text,bigint)','steps',jsonb_build_array(
   jsonb_build_array($a$'dailyRemainingCents'$a$,$b$'limitRemainingCents'$b$),
   jsonb_build_array($a$SELECT min(greatest(0,b.maximum-coalesce(c.reserved,0)-coalesce(c.consumed,0)))::integer$a$,
     $b$SELECT min(greatest(0,b.maximum::bigint-billing.used(b,at_ms)))::integer$b$),
   jsonb_build_array($a$     LEFT JOIN billing.counter c ON c.budget=b.id AND c."window"=(at_ms/86400000)::text
     WHERE b.unit='cents' AND b.period='daily'$a$,$b$     WHERE b.unit='cents' AND b.maximum<2147483647$b$))),
  -- Everyone's month follows the organization's time zone.
  jsonb_build_object('name','billing.monthly_limit(uuid,text,integer,integer,text)','steps',jsonb_build_array(jsonb_build_array(
   'UPDATE billing.period_state SET zone=zone_name,started_at=billing.month_start(at_ms,zone_name) WHERE budget=prior.id;',
   'UPDATE billing.period_state SET zone=zone_name,started_at=billing.month_start(at_ms,zone_name) WHERE budget=prior.id;
     PERFORM billing.member_zone(team,zone_name,at_ms);'))));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>'name')::regprocedure;
  source:=pg_get_functiondef(target);
  FOR step IN SELECT value FROM jsonb_array_elements(patch->'steps') LOOP
   IF cardinality(string_to_array(source,step->>0))<>2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
   END IF;
   source:=replace(source,step->>0,step->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

CREATE FUNCTION billing.member_zone(team uuid, zone_name text, at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid;
BEGIN
 FOR b IN SELECT x.id FROM billing.budget x JOIN app.membership m ON x.subject=billing.member_subject(team,m.user_id)
   WHERE m.organization_id=team AND x.kind='member' AND x.period='monthly' ORDER BY x.id FOR UPDATE OF x LOOP
   PERFORM billing.roll_period(b,at_ms);
   UPDATE billing.period_state SET zone=zone_name,started_at=billing.month_start(at_ms,zone_name) WHERE budget=b;
 END LOOP;
END $$;

-- An invitation carries the allowance that applies once it is accepted.

DO $$
DECLARE source text;
BEGIN
 source:=pg_get_functiondef('app.membership_command(uuid,text,integer,jsonb,text)'::regprocedure);
 IF cardinality(string_to_array(source,'at_ms bigint; expiry bigint;'))<>2
  OR cardinality(string_to_array(source,$a$     expiry:=at_ms+604800000;
$a$))<>2
  OR cardinality(string_to_array(source,$a$epoch=app.config('epoch')::uuid WHERE id=invite.id;$a$))<>2
  OR cardinality(string_to_array(source,'email,permission,created_at,expires_at)'))<>2
  OR cardinality(string_to_array(source,'ticket,addr,v,at_ms,expiry) RETURNING'))<>2
  OR cardinality(string_to_array(source,$a$ PERFORM app.org_event(team,op,who,subject_id,event_target,before_val,after_val);
$a$))<>2
 THEN RAISE EXCEPTION 'Unexpected app.membership_command'; END IF;
 source:=replace(source,'at_ms bigint; expiry bigint;','at_ms bigint; expiry bigint; money integer:=0; allowed integer;');
 source:=replace(source,$a$     expiry:=at_ms+604800000;
$a$,$b$     expiry:=at_ms+604800000;
     allowed:=app.spending_grant(m,v->>'role');
     IF op='invite' THEN
       money:=coalesce((cmd->>'spendCents')::integer,0);
       IF money<0 OR money>allowed THEN RAISE insufficient_privilege; END IF;
     ELSE money:=least(invite.spend_cents,allowed); END IF;
$b$);
 source:=replace(source,$a$epoch=app.config('epoch')::uuid WHERE id=invite.id;$a$,
  $b$epoch=app.config('epoch')::uuid,spend_cents=money WHERE id=invite.id;$b$);
 source:=replace(source,'email,permission,created_at,expires_at)','email,permission,created_at,expires_at,spend_cents)');
 source:=replace(source,'ticket,addr,v,at_ms,expiry) RETURNING','ticket,addr,v,at_ms,expiry,money) RETURNING');
 source:=replace(source,$a$ PERFORM app.org_event(team,op,who,subject_id,event_target,before_val,after_val);
$a$,$b$ PERFORM app.org_event(team,op,who,subject_id,event_target,before_val,after_val);
 IF op IN ('invite','renew') AND money<>coalesce(invite.spend_cents,0) THEN
   PERFORM app.org_event(team,'spending',who,subject_id,event_target,app.spending_note(invite.spend_cents),app.spending_note(money));
 END IF;
$b$);
 EXECUTE source;

 source:=pg_get_functiondef('app.join_organization(text,text,text)'::regprocedure);
 IF cardinality(string_to_array(source,$a$ PERFORM app.assign_member(team,subject_id,v.permission);
$a$))<>2 THEN RAISE EXCEPTION 'Unexpected app.join_organization'; END IF;
 -- The person who invited may have lost part of their own allowance meanwhile.
 EXECUTE replace(source,$a$ PERFORM app.assign_member(team,subject_id,v.permission);
$a$,$b$ PERFORM app.assign_member(team,subject_id,v.permission);
 IF least(v.spend_cents,app.spending_grant(grantor,v.permission->>'role'))>0 THEN
   PERFORM billing.member_limit(team,subject_id,least(v.spend_cents,app.spending_grant(grantor,v.permission->>'role')));
 END IF;
 IF v.spend_cents>app.spending_grant(grantor,v.permission->>'role') THEN
   PERFORM app.org_event(team,'spending',v.issuer,subject_id,v.email,app.spending_note(v.spend_cents),
     app.spending_note(app.spending_grant(grantor,v.permission->>'role')));
 END IF;
$b$);

 source:=pg_get_functiondef('app.org_team(uuid)'::regprocedure);
 IF cardinality(string_to_array(source,$a$'billing',m.role<>'member' OR m.billing,$a$))<>2
  OR cardinality(string_to_array(source,$a$'permission',v.permission,$a$))<>2
  OR cardinality(string_to_array(source,$a$ FROM app.identity() p JOIN app.membership m$a$))<>2
  OR cardinality(string_to_array(source,$a$m.level='manage' AND m.scope<>'none' AS manager$a$))<>2
 THEN RAISE EXCEPTION 'Unexpected app.org_team'; END IF;
 source:=replace(source,$a$m.level='manage' AND m.scope<>'none' AS manager$a$,
  $b$m.level='manage' AND m.scope<>'none' AS manager,m AS self,
   floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms$b$);
 source:=replace(source,$a$'billing',m.role<>'member' OR m.billing,$a$,$b$'billing',m.role<>'member' OR m.billing,
    'spending',(SELECT app.spending(s.maximum) FROM billing.member_state(team,m.user_id,p.at_ms) s),
    'spentCents',(SELECT least(s.used,2147483647) FROM billing.member_state(team,m.user_id,p.at_ms) s),
    'canSetSpending',m.user_id<>p.actor AND m.role<>'owner' AND ((p.self).role='owner' OR ((p.self).role='admin' AND m.role='member')),$b$);
 source:=replace(source,$a$'permission',v.permission,$a$,$b$'permission',v.permission,'spending',app.spending(v.spend_cents),$b$);
 EXECUTE source;
END $$;

-- Requests for an allowance share the table, limits and bell of access requests.
-- level has no meaning for them and stays 'read'. amount_cents NULL asks for no limit.
DO $$
DECLARE source text;
BEGIN
 source:=pg_get_functiondef('app.decide_access_request(uuid,text,integer,uuid,jsonb)'::regprocedure);
 IF cardinality(string_to_array(source,'WHERE r.id=request AND r.organization_id=team FOR UPDATE'))<>2
  OR cardinality(string_to_array(source,$a$r.state='open' AND r.id<>ask.id$a$))<>2
 THEN RAISE EXCEPTION 'Unexpected app.decide_access_request'; END IF;
 source:=replace(source,'WHERE r.id=request AND r.organization_id=team FOR UPDATE',
  $b$WHERE r.id=request AND r.organization_id=team AND r.kind<>'spending' FOR UPDATE$b$);
 EXECUTE replace(source,$a$r.state='open' AND r.id<>ask.id$a$,$b$r.state='open' AND r.id<>ask.id AND r.kind<>'spending'$b$);

 source:=pg_get_functiondef('app.access_request_notices()'::regprocedure);
 IF cardinality(string_to_array(source,$a$r.approver_id=who AND r.state='open'$a$))<>2
  OR cardinality(string_to_array(source,$a$r.requester_id=who AND r.state IN$a$))<>2
  OR cardinality(string_to_array(source,$a$'unread',(SELECT count(*) FROM every WHERE NOT seen)));$a$))<>2
 THEN RAISE EXCEPTION 'Unexpected app.access_request_notices'; END IF;
 source:=replace(source,$a$r.approver_id=who AND r.state='open'$a$,$b$r.approver_id=who AND r.kind<>'spending' AND r.state='open'$b$);
 source:=replace(source,$a$r.requester_id=who AND r.state IN$a$,$b$r.requester_id=who AND r.kind<>'spending' AND r.state IN$b$);
 EXECUTE replace(source,$a$'unread',(SELECT count(*) FROM every WHERE NOT seen)));$a$,
  $b$'unread',(SELECT count(*) FROM every WHERE NOT seen))||app.spending_notices(who,at_ms));$b$);
END $$;

-- Changing an admin's access must not drop that admin's request for an allowance.
CREATE OR REPLACE FUNCTION app.withdraw_access_requests() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.active IS NOT TRUE OR NEW.role<>'member' THEN
   UPDATE app.access_request SET state='withdrawn',updated_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE organization_id=NEW.organization_id AND requester_id=NEW.user_id AND state='open'
    AND (kind<>'spending' OR NEW.active IS NOT TRUE OR NEW.role='owner');
 END IF;
 RETURN NEW;
END $$;

-- The person who can allow any amount. The owner always can.
CREATE FUNCTION app.spending_approver(req app.membership) RETURNS TABLE(user_id text, name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.user_id,u.name,c.role FROM app.membership c JOIN auth."user" u ON u.id=c.user_id
 WHERE c.organization_id=req.organization_id AND c.active AND c.role IN ('owner','admin') AND c.user_id<>req.user_id
  AND req.role<>'owner' AND app.spending_grant(c,req.role)=2147483647
 ORDER BY (SELECT max(e.at) FROM app.organization_event e WHERE e.actor=c.user_id AND e.organization_id=c.organization_id)
   DESC NULLS LAST,c.role='owner' DESC,c.user_id
 LIMIT 1
$$;

CREATE FUNCTION app.my_spending(team uuid, expected text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE me app.membership; s record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 me:=app.request_actor(team,expected);
 SELECT * INTO s FROM billing.member_state(team,me.user_id,at_ms);
 RETURN jsonb_build_object('organizationId',team,'spending',app.spending(s.maximum),
  'usedCents',least(s.used,2147483647),
  'remainingCents',CASE WHEN s.maximum<2147483647 THEN greatest(0,s.maximum-s.used) END,
  'windowEnd',billing.month_end(billing.month_start(at_ms,s.zone),s.zone),
  'approver',(SELECT jsonb_build_object('name',a.name,'role',a.role) FROM app.spending_approver(me) a),
  'request',(SELECT jsonb_build_object('requestId',r.id,'maximumCents',r.amount_cents,'createdAt',r.created_at,'expiresAt',r.expires_at)
    FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id AND r.kind='spending'
     AND r.state='open' AND r.expires_at>at_ms));
END $$;

-- Closes open requests that the new allowance already covers.
CREATE FUNCTION app.settle_spending_requests(team uuid, member_id text, who text, cents integer, at_ms bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.access_request SET state='approved',decided_by=who,decided_at=at_ms,updated_at=at_ms,requester_seen_at=NULL,
  granted=app.spending(cents)
 WHERE organization_id=team AND requester_id=member_id AND kind='spending' AND state='open'
  AND cents>0 AND coalesce(amount_cents,2147483647)<=cents
$$;

-- Lock order of every change: wallet, organization, membership, budget. A
-- purchase takes wallet, membership and budget in the same order.
CREATE FUNCTION app.set_spending(team uuid, expected text, version integer, member_id text, cents integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; dest app.membership; prior integer; allowed integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin') OR cents IS NULL OR cents<0
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 SELECT * INTO dest FROM app.membership WHERE organization_id=team AND user_id=member_id AND active FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF dest.user_id=m.user_id OR dest.role='owner' OR m.role NOT IN ('owner','admin') OR (m.role='admin' AND dest.role<>'member')
 THEN RAISE insufficient_privilege; END IF;
 allowed:=app.spending_grant(m,dest.role);
 prior:=(SELECT s.maximum FROM billing.member_state(team,member_id,at_ms) s);
 -- An admin may always lower an allowance, but never raise it above their own.
 IF cents>allowed AND cents>prior THEN RAISE insufficient_privilege; END IF;
 IF cents<>prior THEN
   PERFORM billing.member_limit(team,member_id,cents);
   PERFORM app.org_event(team,'spending',m.user_id,member_id,(SELECT u.email FROM auth."user" u WHERE u.id=member_id),
     app.spending_note(prior),app.spending_note(cents));
 END IF;
 PERFORM app.settle_spending_requests(team,member_id,m.user_id,cents,at_ms);
 RETURN jsonb_build_object('organizationId',team);
END $$;

CREATE FUNCTION app.request_spending(team uuid, expected text, cents integer, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE me app.membership; pick record; prior app.access_request; fresh uuid:=gen_random_uuid(); own integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); expiry bigint:=at_ms+2592000000;
BEGIN
 me:=app.request_actor(team,expected);
 PERFORM pg_advisory_xact_lock(hashtext('cf.access_request'),hashtext(team::text||':'||me.user_id));
 IF note IS NOT NULL AND (length(note) NOT BETWEEN 1 AND 280 OR note ~ '[[:cntrl:]]') OR cents NOT BETWEEN 1 AND 2147483646
   OR (me.role='member' AND (me.level='customer' OR me.scope='none'))
 THEN RAISE insufficient_privilege; END IF;
 own:=(SELECT s.maximum FROM billing.member_state(team,me.user_id,at_ms) s);
 IF own>=coalesce(cents,2147483647) THEN RETURN jsonb_build_object('error','conflict'); END IF;
 UPDATE app.access_request SET state='expired',updated_at=at_ms
  WHERE organization_id=team AND state='open' AND expires_at<=at_ms;
 SELECT * INTO pick FROM app.spending_approver(me);
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT * INTO prior FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id
   AND r.kind='spending' AND r.state='open' FOR UPDATE;
 IF FOUND THEN
   IF prior.last_asked_at>at_ms-60000 THEN RETURN jsonb_build_object('error','rate_limited'); END IF;
   UPDATE app.access_request SET amount_cents=cents,reason=coalesce(note,reason),last_asked_at=at_ms,updated_at=at_ms,
     approver_id=pick.user_id,approver_seen_at=NULL,expires_at=expiry WHERE id=prior.id;
   RETURN jsonb_build_object('requestId',prior.id,'merged',true,'approver',pick.name,'expiresAt',expiry);
 END IF;
 IF (SELECT count(*) FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id
     AND r.created_at>at_ms-86400000)>=10 THEN RETURN jsonb_build_object('error','rate_limited'); END IF;
 IF (SELECT count(*) FROM app.access_request r WHERE r.organization_id=team AND r.state='open')>=200
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.access_request(id,organization_id,requester_id,approver_id,kind,level,amount_cents,reason,state,
   created_at,last_asked_at,expires_at,updated_at)
 VALUES(fresh,team,me.user_id,pick.user_id,'spending','read',cents,note,'open',at_ms,at_ms,expiry,at_ms);
 RETURN jsonb_build_object('requestId',fresh,'merged',false,'approver',pick.name,'expiresAt',expiry);
END $$;

-- Whether this person can answer at all: an admin with an allowance of their own
-- may allow part of the amount.
CREATE FUNCTION app.spending_decider(m app.membership, req app.membership) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.active IS TRUE AND req.active IS TRUE AND m.user_id<>req.user_id AND m.organization_id=req.organization_id
  AND req.role<>'owner' AND app.spending_grant(m,req.role)>0
$$;

CREATE FUNCTION app.spending_requests(team uuid, expected text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 m:=app.request_actor(team,expected);
 RETURN jsonb_build_object('requests',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,
   'requester',jsonb_build_object('id',u.id,'name',u.name,'email',u.email),
   'maximumCents',r.amount_cents,'reason',r.reason,'spending',app.spending(s.maximum),'spentCents',least(s.used,2147483647),
   'approver',a.name,'mine',r.approver_id=m.user_id,'createdAt',r.created_at,'expiresAt',r.expires_at)
   ORDER BY r.created_at DESC,r.id)
  FROM app.access_request r JOIN app.membership req ON req.user_id=r.requester_id AND req.organization_id=team
  JOIN auth."user" u ON u.id=r.requester_id JOIN auth."user" a ON a.id=r.approver_id
  CROSS JOIN LATERAL billing.member_state(team,r.requester_id,at_ms) s
  WHERE r.organization_id=team AND r.kind='spending' AND r.state='open' AND r.expires_at>at_ms
   AND app.spending_decider(m,req)),'[]'::jsonb));
END $$;

CREATE FUNCTION app.decide_spending_request(team uuid, expected text, version integer, request uuid, cents integer, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; req app.membership; ask app.access_request; result jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF note IS NOT NULL AND (cents IS NOT NULL OR length(note) NOT BETWEEN 1 AND 280 OR note ~ '[[:cntrl:]]') OR cents<=0
 THEN RAISE insufficient_privilege; END IF;
 IF cents IS NOT NULL THEN
   SELECT * INTO ask FROM app.access_request r WHERE r.id=request AND r.organization_id=team AND r.kind='spending'
     AND r.state='open' AND r.expires_at>at_ms;
   IF NOT FOUND THEN
     PERFORM app.request_actor(team,expected);
     RETURN jsonb_build_object('error','not_found');
   END IF;
   -- Takes every lock and checks the deciding person again.
   result:=app.set_spending(team,expected,version,ask.requester_id,cents);
   IF result ? 'error' THEN RETURN result; END IF;
   SELECT * INTO m FROM app.membership WHERE organization_id=team AND active
     AND user_id=(SELECT p.actor FROM app.identity() p WHERE p.granted_site IS NULL);
 ELSE m:=app.request_actor(team,expected); END IF;
 SELECT * INTO ask FROM app.access_request r WHERE r.id=request AND r.organization_id=team AND r.kind='spending' FOR UPDATE;
 -- An allowance that covers the request has closed it as approved already.
 IF cents IS NOT NULL AND ask.state='approved' AND ask.decided_by=m.user_id AND ask.decided_at>=at_ms THEN
   RETURN jsonb_build_object('organizationId',team,'requestId',request,'state','approved');
 END IF;
 IF ask.id IS NULL OR ask.state<>'open' OR ask.expires_at<=at_ms THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT * INTO req FROM app.membership WHERE organization_id=team AND user_id=ask.requester_id;
 IF app.spending_decider(m,req) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.access_request SET state=CASE WHEN cents IS NULL THEN 'declined' ELSE 'approved' END,decided_by=m.user_id,
   decided_at=at_ms,updated_at=at_ms,decision_reason=note,requester_seen_at=NULL,
   granted=CASE WHEN cents IS NOT NULL THEN app.spending(cents) END WHERE id=ask.id;
 RETURN jsonb_build_object('organizationId',team,'requestId',request,
   'state',CASE WHEN cents IS NULL THEN 'declined' ELSE 'approved' END);
END $$;

-- Part of app.access_request_notices, which has verified the person.
CREATE FUNCTION app.spending_notices(who text, at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH every AS (
  SELECT r.id,r.organization_id,'asked' AS notice,u.name AS person,r.amount_cents AS cents,r.reason,r.last_asked_at AS at,
   r.approver_seen_at IS NOT NULL AS seen
  FROM app.access_request r JOIN auth."user" u ON u.id=r.requester_id
  JOIN app.membership req ON req.user_id=r.requester_id AND req.organization_id=r.organization_id
  JOIN app.membership mine ON mine.user_id=who AND mine.organization_id=r.organization_id
  WHERE r.kind='spending' AND r.approver_id=who AND r.state='open' AND r.expires_at>at_ms AND app.spending_decider(mine,req)
  UNION ALL
  SELECT r.id,r.organization_id,r.state,u.name,(r.granted->>'maximumCents')::integer,r.decision_reason,r.decided_at,
   r.requester_seen_at IS NOT NULL
  FROM app.access_request r JOIN auth."user" u ON u.id=r.decided_by
  JOIN app.membership mine ON mine.user_id=who AND mine.organization_id=r.organization_id AND mine.active
  WHERE r.kind='spending' AND r.requester_id=who AND r.state IN ('approved','declined') AND r.decided_at>at_ms-2592000000)
 SELECT jsonb_build_object('spending',coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC,x.id) FROM (
   SELECT e.at,e.id,jsonb_build_object('id',e.id,'organizationId',e.organization_id,'organization',o.name,'kind',e.notice,
    'person',e.person,'maximumCents',e.cents,'reason',e.reason,'at',e.at,'read',e.seen) AS item
   FROM every e JOIN app.organization o ON o.id=e.organization_id ORDER BY e.at DESC,e.id LIMIT 50) x),'[]'::jsonb),
  'spendingUnread',(SELECT count(*) FROM every WHERE NOT seen))
$$;

REVOKE ALL ON FUNCTION billing.connect_month(uuid,uuid,integer,bigint),billing.member_subject(uuid,text),billing.member_limit(uuid,text,integer),app.member_allowance(),
 app.spending(integer),app.spending_note(integer),billing.member_state(uuid,text,bigint),app.spending_grant(app.membership,text),
 billing.member_remaining(),billing.member_zone(uuid,text,bigint),app.spending_approver(app.membership),app.my_spending(uuid,text),
 app.settle_spending_requests(uuid,text,text,integer,bigint),app.set_spending(uuid,text,integer,text,integer),
 app.request_spending(uuid,text,integer,text),app.spending_decider(app.membership,app.membership),app.spending_requests(uuid,text),
 app.decide_spending_request(uuid,text,integer,uuid,integer,text),app.spending_notices(text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.member_remaining(),app.my_spending(uuid,text),app.set_spending(uuid,text,integer,text,integer),
 app.request_spending(uuid,text,integer,text),app.spending_requests(uuid,text),
 app.decide_spending_request(uuid,text,integer,uuid,integer,text) TO cf_app;
