-- The operator manages the people of this installation. Every command checks
-- the operator's live session here again, never only in the application.

-- No row means an ordinary account. A deleted account keeps its row, so its
-- purchases and history stay valid without naming the person.
CREATE TABLE app.account_state (
 user_id text PRIMARY KEY REFERENCES auth."user"(id),
 revision integer NOT NULL DEFAULT 0,
 last_login_at bigint,
 blocked_at bigint,
 blocked_by text REFERENCES auth."user"(id),
 reason text,
 -- What the person could spend before the block, by organization.
 allowances jsonb,
 deleted_at bigint,
 CONSTRAINT account_state_shape CHECK (revision>=0 AND last_login_at>0 AND blocked_at>0 AND deleted_at>0
  AND (blocked_at IS NULL)=(blocked_by IS NULL) AND (blocked_at IS NULL)=(reason IS NULL)
  AND (blocked_at IS NULL)=(allowances IS NULL) AND length(reason) BETWEEN 1 AND 500)
);
CREATE TABLE app.password_reset (
 user_id text PRIMARY KEY REFERENCES auth."user"(id),
 token_hash text NOT NULL UNIQUE,
 epoch uuid NOT NULL,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CONSTRAINT password_reset_shape CHECK (token_hash ~ '^[0-9a-f]{64}$' AND expires_at>created_at)
);
-- Who did what to which account or organization. The ID of a credit is the
-- client's request, so a repeated request finds its own entry.
CREATE TABLE app.operator_event (
 id uuid PRIMARY KEY,
 at bigint NOT NULL,
 action text NOT NULL,
 actor text NOT NULL REFERENCES auth."user"(id),
 subject text REFERENCES auth."user"(id),
 organization_id uuid REFERENCES app.organization(id),
 cents integer,
 reason text,
 CONSTRAINT operator_event_shape CHECK (at>0 AND length(reason) BETWEEN 1 AND 500 AND (cents IS NOT NULL)=(action='credit')
  AND cents>0 AND action IN ('block','unblock','endSessions','resetPassword','passwordSet','delete','invite','credit')
  AND num_nonnulls(subject,organization_id)=1)
);
CREATE INDEX operator_event_subject ON app.operator_event(subject,at DESC) WHERE subject IS NOT NULL;
ALTER TABLE app.invitation ADD COLUMN operator boolean NOT NULL DEFAULT false;

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['account_state','password_reset','operator_event'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
 END LOOP;
END $$;

-- False for blocked and deleted accounts.
CREATE FUNCTION app.account_open(who text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.account_state s WHERE s.user_id=who AND (s.blocked_at IS NOT NULL OR s.deleted_at IS NOT NULL))
$$;

-- Logout deletes the session, so the last sign-in is kept here.
INSERT INTO app.account_state(user_id,last_login_at)
SELECT "userId",floor(extract(epoch FROM max("createdAt"))*1000) FROM auth.session GROUP BY "userId";
CREATE FUNCTION app.note_login() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.account_state(user_id,last_login_at) VALUES(NEW."userId",floor(extract(epoch FROM NEW."createdAt")*1000))
 ON CONFLICT (user_id) DO UPDATE SET last_login_at=excluded.last_login_at;
 RETURN NULL;
END $$;
CREATE TRIGGER note_login AFTER INSERT ON auth.session FOR EACH ROW EXECUTE FUNCTION app.note_login();

-- While an account is blocked nothing can be spent in its name, neither by
-- schedules nor by agents, whatever path the purchase takes.
CREATE FUNCTION billing.closed_allowance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT app.account_open(substr(NEW.subject,38)) THEN NEW.maximum:=0; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER closed_allowance BEFORE INSERT OR UPDATE OF maximum ON billing.budget
 FOR EACH ROW WHEN (NEW.kind='member' AND NEW.maximum>0) EXECUTE FUNCTION billing.closed_allowance();

DO $$
DECLARE
 patch jsonb; source text; target regprocedure; step jsonb;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_object('name','app.identity()','steps',jsonb_build_array(
   jsonb_build_array($a$AND c.value->>'subject'=s."userId"$a$,$b$AND c.value->>'subject'=s."userId" AND app.account_open(s."userId")$b$),
   jsonb_build_array($a$AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp()$a$,
     $b$AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp() AND app.account_open(g.user_id)$b$),
   jsonb_build_array($a$AND m.active AND m.role='owner'$a$,$b$AND m.active AND m.role='owner' AND app.account_open(m.user_id)$b$))),
  jsonb_build_object('name','app.authority(text,uuid)','steps',jsonb_build_array(jsonb_build_array(
   'WHERE i.enabled AND app.ready() AND m.active','WHERE i.enabled AND app.ready() AND m.active AND app.account_open(subject)'))),
  jsonb_build_object('name','app.enforce_session()','steps',jsonb_build_array(jsonb_build_array(
   'IF NOT app.login_allowed() THEN','IF NOT app.login_allowed() OR NOT app.account_open(NEW."userId") THEN'))),
  jsonb_build_object('name','app.access_approver(uuid,app.membership,text,uuid,text)','steps',jsonb_build_array(jsonb_build_array(
   'WHERE c.organization_id=team AND c.active','WHERE c.organization_id=team AND c.active AND app.account_open(c.user_id)'))),
  jsonb_build_object('name','app.spending_approver(app.membership)','steps',jsonb_build_array(jsonb_build_array(
   'WHERE c.organization_id=req.organization_id AND c.active','WHERE c.organization_id=req.organization_id AND c.active AND app.account_open(c.user_id)'))),
  -- An operator's invitation needs no membership of the operator.
  jsonb_build_object('name','app.invitation_info(text)','steps',jsonb_build_array(
   jsonb_build_array('JOIN app.membership issuer ON','LEFT JOIN app.membership issuer ON'),
   jsonb_build_array('AND v.issuer_stamp=app.org_stamp(issuer.*) AND app.delegable(issuer.*,v.permission)',
    'AND CASE WHEN v.operator THEN app.operator_invitation(v)
      ELSE issuer.active IS TRUE AND v.issuer_stamp=app.org_stamp(issuer.*) AND app.delegable(issuer.*,v.permission) END'))),
  jsonb_build_object('name','app.join_organization(text,text,text)','steps',jsonb_build_array(jsonb_build_array(
   'IF NOT FOUND OR app.org_stamp(grantor) IS DISTINCT FROM v.issuer_stamp',
   'IF v.operator THEN
   IF app.operator_invitation(v) IS NOT TRUE THEN RETURN NULL; END IF;
   grantor.active:=true; grantor.role:=''owner''; grantor.organization_id:=team;
 ELSIF grantor.user_id IS NULL OR app.org_stamp(grantor) IS DISTINCT FROM v.issuer_stamp'))),
  -- Credit from the operator is not a welcome gift with its daily share.
  jsonb_build_object('name','billing.gift_remaining(text,bigint)','steps',jsonb_build_array(jsonb_build_array(
   'CASE WHEN billing.has_qualified_payment($1,$2)','CASE WHEN $1 LIKE ''operator:%'' OR billing.has_qualified_payment($1,$2)'))));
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
  -- invitation_info and join_organization refer to functions created below.
  PERFORM set_config('check_function_bodies','off',true);
  EXECUTE source;
 END LOOP;
 PERFORM set_config('check_function_bodies','on',true);
END $$;

-- Someone of the organization who renews the link takes it over.
CREATE FUNCTION app.adopt_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.operator:=false;
 RETURN NEW;
END $$;
CREATE TRIGGER adopt_invitation BEFORE UPDATE OF issuer ON app.invitation
 FOR EACH ROW WHEN (OLD.operator AND NEW.issuer_stamp<>'') EXECUTE FUNCTION app.adopt_invitation();

-- The same shape an owner could grant, without being one.
CREATE FUNCTION app.operator_permission(team uuid, v jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.membership; ids uuid[];
BEGIN
 g.active:=true; g.role:='owner'; g.organization_id:=team; g.user_id:='';
 IF v->>'scope' IS DISTINCT FROM 'site' THEN RETURN app.delegable(g,v); END IF;
 IF jsonb_typeof(v->'targets')<>'array' OR app.delegable(g,v||'{"scope":"all","targets":[]}'::jsonb) IS NOT TRUE THEN RETURN false; END IF;
 SELECT ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(v->'targets') x) INTO ids;
 RETURN cardinality(ids) BETWEEN 1 AND 100 AND cardinality(ids)=jsonb_array_length(v->'targets')
  AND (SELECT count(*) FROM app.workspace w WHERE w.organization_id=team AND w.id=ANY(ids))=cardinality(ids);
END $$;
CREATE FUNCTION app.operator_invitation(v app.invitation) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.operator AND EXISTS(SELECT FROM app.installation i WHERE i.operator_id=v.issuer AND i.enabled)
  AND app.operator_permission(v.organization_id,v.permission)
$$;

-- Holds the operator role and the session until the command is done.
CREATE FUNCTION app.operator_actor() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 PERFORM FROM app.installation FOR SHARE;
 who:=app.mail_operator();
 IF who IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who
  AND "expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN who;
END $$;
CREATE FUNCTION app.operator_note(entry uuid, op text, who text, person text, team uuid, amount integer, note text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.operator_event(id,at,action,actor,subject,organization_id,cents,reason)
 VALUES(entry,floor(extract(epoch FROM clock_timestamp())*1000),op,who,person,team,amount,note)
$$;

-- What the person reserved and spent this month in all organizations.
CREATE FUNCTION app.person_month(who text, at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(coalesce(sum(b.used),0),2147483647)::bigint FROM app.membership m
  CROSS JOIN LATERAL billing.member_state(m.organization_id,m.user_id,at_ms) b WHERE m.user_id=who
$$;
-- Without a value (never signed in) a row comes last in both directions.
CREATE FUNCTION app.operator_users(term text, wanted text, sorting text, falling boolean, page integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH me AS (SELECT app.mail_operator() AS who),
 n AS (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms,lower(btrim(coalesce(term,''))) AS needle),
 found AS MATERIALIZED (
  SELECT u.id,u.name,u.email,s.blocked_at IS NOT NULL AS blocked,s.last_login_at,u.id=me.who AS operator,
   CASE sorting WHEN 'lastLoginAt' THEN s.last_login_at WHEN 'monthCents' THEN app.person_month(u.id,n.at_ms) END AS rank
  FROM me CROSS JOIN n JOIN auth."user" u ON me.who IS NOT NULL LEFT JOIN app.account_state s ON s.user_id=u.id
  WHERE s.deleted_at IS NULL AND (wanted IS NULL OR (wanted='blocked')=(s.blocked_at IS NOT NULL))
   AND (n.needle='' OR position(n.needle IN lower(u.name))>0 OR position(n.needle IN lower(u.email))>0 OR EXISTS(
    SELECT FROM app.membership m JOIN app.organization o ON o.id=m.organization_id
    WHERE m.user_id=u.id AND m.active AND position(n.needle IN lower(o.name))>0))
 ), shown AS (SELECT *,row_number() OVER (ORDER BY CASE WHEN falling THEN rank END DESC NULLS LAST,rank NULLS LAST,
   CASE WHEN falling AND sorting='name' THEN lower(name) END DESC,lower(name),id) AS place
  FROM found ORDER BY place LIMIT 50 OFFSET (greatest(1,least(page,10000))-1)*50)
 SELECT jsonb_build_object('users',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'email',x.email,
   'state',CASE WHEN x.blocked THEN 'blocked' ELSE 'active' END,'operator',x.operator,'lastLoginAt',x.last_login_at,
   'organizations',(SELECT count(*) FROM app.membership m WHERE m.user_id=x.id AND m.active),
   'monthCents',app.person_month(x.id,n.at_ms))
   ORDER BY x.place) FROM shown x),'[]'::jsonb),
  'total',(SELECT count(*) FROM found),'more',(SELECT count(*) FROM found)>greatest(1,least(page,10000))*50)
 FROM me CROSS JOIN n WHERE me.who IS NOT NULL
$$;

-- What stands in the way of an action, NULL when it is possible.
CREATE FUNCTION app.operator_obstacle(who text, op text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN op IN ('block','delete') AND EXISTS(SELECT FROM app.installation WHERE operator_id=who) THEN 'operator'
  WHEN op='delete' AND EXISTS(SELECT FROM app.membership WHERE user_id=who AND active AND role='owner') THEN 'owner'
  WHEN op='resetPassword' AND NOT app.account_open(who) THEN 'blocked'
  WHEN op='resetPassword' AND NOT EXISTS(SELECT FROM app.mail_setting) THEN 'mail' END
$$;

CREATE FUNCTION app.operator_user(person text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH n AS (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms)
 SELECT jsonb_build_object('id',u.id,'name',u.name,'email',u.email,'emailVerified',u."emailVerified",
  'state',CASE WHEN s.blocked_at IS NULL THEN 'active' ELSE 'blocked' END,
  'operator',EXISTS(SELECT FROM app.installation WHERE operator_id=u.id),'revision',coalesce(s.revision,0),
  'createdAt',floor(extract(epoch FROM u."createdAt")*1000)::bigint,'lastLoginAt',s.last_login_at,
  'sessions',(SELECT count(*) FROM auth.session x WHERE x."userId"=u.id AND x."expiresAt">statement_timestamp()),
  'blocked',CASE WHEN s.blocked_at IS NOT NULL THEN jsonb_build_object('at',s.blocked_at,
    'by',(SELECT b.name FROM auth."user" b WHERE b.id=s.blocked_by),'reason',s.reason) END,
  'organizations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'role',m.role,'level',m.level,'scope',m.scope,
     'spending',app.spending(b.maximum),'monthCents',least(b.used,2147483647),
     'totalCents',(SELECT least(coalesce(sum(c.cents),0),2147483647) FROM billing.ledger_event r
        JOIN billing.ledger_event c ON c.link=r.id AND c.kind='capture'
        WHERE r.organization_id=o.id AND r.kind='reserve' AND r.beneficiary=u.id),
     'availableCents',greatest(0,w.balance-w.reserved))
     ORDER BY lower(o.name),o.id)
    FROM app.membership m JOIN app.organization o ON o.id=m.organization_id JOIN billing.wallet w ON w.organization_id=o.id
    CROSS JOIN LATERAL billing.member_state(o.id,u.id,n.at_ms) b WHERE m.user_id=u.id AND m.active),'[]'::jsonb),
  'events',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'at',e.at,'action',e.action,'actor',e.name,'reason',e.reason)
     ORDER BY e.at DESC,e.id) FROM (SELECT x.*,a.name FROM app.operator_event x JOIN auth."user" a ON a.id=x.actor
       WHERE x.subject=u.id ORDER BY x.at DESC,x.id LIMIT 50) e),'[]'::jsonb),
  'mail',EXISTS(SELECT FROM app.mail_setting),
  'obstacles',jsonb_build_object('block',app.operator_obstacle(u.id,'block'),'delete',app.operator_obstacle(u.id,'delete'),
    'resetPassword',app.operator_obstacle(u.id,'resetPassword')))
 FROM n JOIN auth."user" u ON u.id=person LEFT JOIN app.account_state s ON s.user_id=u.id
 WHERE app.mail_operator() IS NOT NULL AND s.deleted_at IS NULL
$$;

-- Locks the account for one command. NULL when it is unknown or was deleted.
CREATE FUNCTION app.operator_target(person text) RETURNS app.account_state
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.account_state;
BEGIN
 PERFORM FROM auth."user" WHERE id=person FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO app.account_state(user_id) VALUES(person) ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT s FROM app.account_state WHERE user_id=person FOR UPDATE;
 IF s.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
 RETURN s;
END $$;

CREATE FUNCTION app.end_access(person text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM auth.session WHERE "userId"=person;
 DELETE FROM app.password_reset WHERE user_id=person;
 UPDATE app.access_grant SET revoked=true WHERE user_id=person AND NOT revoked;
$$;

CREATE FUNCTION app.operator_change(person text, version integer, op text, note text, ticket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); s app.account_state; obstacle text; allowed record;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF op IS NULL OR op NOT IN ('block','unblock','endSessions','resetPassword') OR (op IN ('block','unblock')) IS DISTINCT FROM (note IS NOT NULL)
   OR (op='resetPassword') IS DISTINCT FROM (ticket IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
 s:=app.operator_target(person);
 IF s.user_id IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF s.revision IS DISTINCT FROM version OR (op='block' AND s.blocked_at IS NOT NULL)
   OR (op='unblock' AND s.blocked_at IS NULL) THEN RETURN jsonb_build_object('error','conflict'); END IF;
 obstacle:=app.operator_obstacle(person,op);
 IF obstacle='mail' THEN RETURN jsonb_build_object('error','mail_unavailable'); END IF;
 IF obstacle IS NOT NULL THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 IF op='block' THEN
   UPDATE app.account_state SET blocked_at=at_ms,blocked_by=who,reason=note,allowances=coalesce((
     SELECT jsonb_object_agg(b.subject,b.maximum) FROM billing.budget b JOIN app.membership m
      ON m.user_id=person AND b.subject=billing.member_subject(m.organization_id,person)
     WHERE b.kind='member' AND b.unit='cents' AND b.period='monthly'),'{}'::jsonb) WHERE user_id=person;
   UPDATE billing.budget b SET maximum=0 FROM app.membership m
    WHERE m.user_id=person AND b.kind='member' AND b.subject=billing.member_subject(m.organization_id,person);
   PERFORM app.end_access(person);
 ELSIF op='unblock' THEN
   UPDATE app.account_state SET blocked_at=NULL,blocked_by=NULL,reason=NULL,allowances=NULL WHERE user_id=person;
   -- Memberships that ended meanwhile stay at zero, a new owner is never limited.
   FOR allowed IN SELECT m.organization_id,m.role,(s.allowances->>billing.member_subject(m.organization_id,person))::integer AS cents
     FROM app.membership m WHERE m.user_id=person AND m.active ORDER BY m.organization_id LOOP
     PERFORM billing.member_limit(allowed.organization_id,person,
       CASE WHEN allowed.role='owner' THEN 2147483647 ELSE coalesce(allowed.cents,0) END);
   END LOOP;
   PERFORM app.end_access(person);
 ELSIF op='endSessions' THEN
   -- The operator keeps the session this command came from.
   DELETE FROM auth.session WHERE "userId"=person AND (person<>who OR id<>app.config('credential')::jsonb->>'sessionId');
 ELSE
   IF ticket !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM auth.account WHERE "userId"=person AND "providerId"='credential' AND "accountId"=person)
   THEN RETURN jsonb_build_object('error','forbidden'); END IF;
   IF EXISTS(SELECT FROM app.password_reset WHERE user_id=person AND created_at>at_ms-60000)
   THEN RETURN jsonb_build_object('error','rate_limited'); END IF;
   INSERT INTO app.password_reset AS r(user_id,token_hash,epoch,created_at,expires_at)
   VALUES(person,ticket,app.config('epoch')::uuid,at_ms,at_ms+3600000)
   ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash,epoch=excluded.epoch,
     created_at=excluded.created_at,expires_at=excluded.expires_at;
 END IF;
 UPDATE app.account_state SET revision=revision+1 WHERE user_id=person;
 PERFORM app.operator_note(gen_random_uuid(),op,who,person,NULL,NULL,note);
 PERFORM pg_notify('cf_changes','');
 RETURN (SELECT jsonb_build_object('email',u.email,'name',u.name) FROM auth."user" u WHERE u.id=person);
END $$;

-- Removes the person, not the records. Orders, receipts and history keep the
-- account ID, which no longer leads to a name or an address.
CREATE FUNCTION app.operator_delete(person text, version integer, note text, address text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); s app.account_state; mail text; teams uuid[]; team uuid;
 gone constant text:='Gelöschtes Konto'; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF note IS NULL OR address IS NULL THEN RAISE insufficient_privilege; END IF;
 -- Organizations before people, in the order every membership command uses.
 teams:=ARRAY(SELECT organization_id FROM app.membership WHERE user_id=person AND active ORDER BY organization_id);
 PERFORM FROM app.organization WHERE id=ANY(teams) ORDER BY id FOR UPDATE;
 s:=app.operator_target(person);
 IF s.user_id IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT lower(u.email) INTO STRICT mail FROM auth."user" u WHERE u.id=person;
 IF s.revision IS DISTINCT FROM version OR lower(btrim(address))<>mail
   OR teams IS DISTINCT FROM ARRAY(SELECT organization_id FROM app.membership WHERE user_id=person AND active ORDER BY organization_id)
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF app.operator_obstacle(person,'delete') IS NOT NULL THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 PERFORM app.end_access(person);
 FOREACH team IN ARRAY teams LOOP
   DELETE FROM app.invitation WHERE issuer=person AND organization_id=team;
   DELETE FROM app.assignment WHERE user_id=person AND organization_id=team;
   UPDATE app.membership SET active=false,billing=false WHERE user_id=person AND organization_id=team;
   PERFORM app.org_event(team,'remove',who,person,gone,NULL,NULL);
 END LOOP;
 DELETE FROM app.invitation WHERE email=mail;
 DELETE FROM auth.account WHERE "userId"=person;
 DELETE FROM auth.verification WHERE lower(identifier)=mail;
 DELETE FROM app.appearance WHERE user_id=person;
 DELETE FROM app.header_balance WHERE user_id=person;
 DELETE FROM app.purchase_preference WHERE user_id=person;
 DELETE FROM app.saved_view WHERE user_id=person;
 DELETE FROM app.mail_outbox WHERE lower(recipient)=mail;
 UPDATE app.access_request SET reason=NULL WHERE requester_id=person AND reason IS NOT NULL;
 UPDATE app.organization_event SET target=gone WHERE lower(target)=mail;
 UPDATE auth."user" SET name=gone,email='deleted-'||id||'@account.invalid',"emailVerified"=false,image=NULL,
   "updatedAt"=clock_timestamp() WHERE id=person;
 UPDATE app.account_state SET deleted_at=at_ms,blocked_at=NULL,blocked_by=NULL,reason=NULL,allowances=NULL,last_login_at=NULL,
   revision=revision+1 WHERE user_id=person;
 PERFORM app.operator_note(gen_random_uuid(),'delete',who,person,NULL,NULL,note);
 PERFORM pg_notify('cf_changes','');
 RETURN '{"deleted":true}'::jsonb;
END $$;

-- The link in the mail. The operator never sees it.
CREATE FUNCTION app.password_reset_open(ticket text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND EXISTS(SELECT FROM app.password_reset r WHERE r.token_hash=ticket
  AND r.epoch::text=app.config('epoch') AND r.expires_at>extract(epoch FROM statement_timestamp())*1000 AND app.account_open(r.user_id))
$$;
CREATE FUNCTION app.reset_password(ticket text, replacement text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL OR replacement IS NULL
   OR length(replacement) NOT BETWEEN 64 AND 512 THEN RAISE insufficient_privilege; END IF;
 -- A login with the old password must not finish after the reset.
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.schema')) THEN RETURN 'busy'; END IF;
 SELECT user_id INTO person FROM app.password_reset WHERE token_hash=ticket;
 IF NOT FOUND THEN RETURN 'gone'; END IF;
 PERFORM FROM auth."user" WHERE id=person FOR UPDATE;
 IF app.password_reset_open(ticket) IS NOT TRUE THEN RETURN 'gone'; END IF;
 UPDATE auth.account SET password=replacement,"updatedAt"=clock_timestamp()
  WHERE "userId"=person AND "providerId"='credential' AND "accountId"=person;
 IF NOT FOUND THEN RETURN 'gone'; END IF;
 PERFORM app.end_access(person);
 PERFORM app.operator_note(gen_random_uuid(),'passwordSet',person,person,NULL,NULL,NULL);
 RETURN 'done';
END $$;

CREATE FUNCTION app.operator_organizations(term text, sorting text, falling boolean, page integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH found AS MATERIALIZED (
  SELECT o.id,o.name,head.id AS owner_id,head.name AS owner,
   (SELECT count(*) FROM app.membership m WHERE m.organization_id=o.id AND m.active) AS members,
   (SELECT greatest(0,w.balance-w.reserved) FROM billing.wallet w WHERE w.organization_id=o.id) AS available,
   (SELECT least(coalesce(max(billing.used(b,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)),0),2147483647)
     FROM billing.budget b WHERE b.kind='organization' AND b.subject=o.id::text AND b.unit='cents' AND b.period='monthly') AS month
  FROM app.organization o LEFT JOIN LATERAL (SELECT u.id,u.name FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
    WHERE m.organization_id=o.id AND m.active AND m.role='owner' ORDER BY u.id LIMIT 1) head ON true
  WHERE app.mail_operator() IS NOT NULL AND position(lower(btrim(coalesce(term,''))) IN lower(o.name))>0
 ), ranked AS (SELECT *,CASE sorting WHEN 'members' THEN members WHEN 'monthCents' THEN month WHEN 'availableCents' THEN available END AS rank FROM found),
 shown AS (SELECT *,row_number() OVER (ORDER BY CASE WHEN falling THEN rank END DESC NULLS LAST,rank NULLS LAST,
   CASE WHEN falling AND sorting='name' THEN lower(name) END DESC,lower(name),id) AS place
  FROM ranked ORDER BY place LIMIT 50 OFFSET (greatest(1,least(page,10000))-1)*50)
 SELECT jsonb_build_object('organizations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,
   'owner',x.owner,'ownerId',x.owner_id,'members',x.members,'monthCents',x.month,'availableCents',x.available)
   ORDER BY x.place) FROM shown x),'[]'::jsonb),
  'total',(SELECT count(*) FROM found),'more',(SELECT count(*) FROM found)>greatest(1,least(page,10000))*50,
  'credit',billing.test_profile())
 WHERE app.mail_operator() IS NOT NULL
$$;

CREATE FUNCTION app.operator_invite(team uuid, address text, v jsonb, cents integer, ticket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); label text; invite uuid;
BEGIN
 SELECT name INTO label FROM app.organization WHERE id=team FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF app.operator_permission(team,v) IS NOT TRUE OR cents IS NULL OR cents<0 OR ticket IS NULL OR ticket !~ '^[0-9a-f]{64}$'
   OR address IS NULL OR length(address) NOT BETWEEN 3 AND 254 OR address<>lower(address)
   OR address !~ '^[^@[:space:]]+@[^@[:space:]]+$'
   -- The operator never lets themselves into someone's organization this way.
   OR EXISTS(SELECT FROM auth."user" WHERE id=who AND lower(email)=address) THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM app.mail_setting) THEN RETURN jsonb_build_object('error','mail_unavailable'); END IF;
 IF EXISTS(SELECT FROM auth."user" u JOIN app.membership m ON m.user_id=u.id AND m.active WHERE m.organization_id=team AND lower(u.email)=address)
   OR EXISTS(SELECT FROM app.invitation WHERE organization_id=team AND email=address) THEN RETURN jsonb_build_object('error','duplicate'); END IF;
 IF (SELECT count(*) FROM app.invitation WHERE organization_id=team)>=100 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.invitation(id,organization_id,epoch,issuer,issuer_stamp,token_hash,email,permission,created_at,expires_at,spend_cents,operator)
 VALUES(gen_random_uuid(),team,app.config('epoch')::uuid,who,'',ticket,address,v,at_ms,at_ms+604800000,cents,true) RETURNING id INTO invite;
 PERFORM app.org_event(team,'invite',who,invite::text,address,NULL,app.permission_note(v));
 IF cents>0 THEN PERFORM app.org_event(team,'spending',who,invite::text,address,'none',app.spending_note(cents)); END IF;
 PERFORM app.operator_note(gen_random_uuid(),'invite',who,NULL,team,NULL,NULL);
 RETURN jsonb_build_object('expiresAt',at_ms+604800000,'organization',label);
END $$;

-- Credit belongs to the organization. The request ID books once.
CREATE FUNCTION app.operator_credit(team uuid, request uuid, amount integer, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); prior app.operator_event; at_ms bigint; label text;
BEGIN
 IF request IS NULL OR note IS NULL OR amount IS NULL OR amount NOT BETWEEN 1 AND 50000 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.operator.credit'),hashtext(request::text));
 SELECT * INTO prior FROM app.operator_event WHERE id=request;
 IF FOUND THEN
   IF (prior.action,prior.organization_id,prior.cents,prior.reason,prior.actor) IS DISTINCT FROM ('credit',team,amount,note,who)
   THEN RETURN jsonb_build_object('error','conflict'); END IF;
 ELSE
   SELECT name INTO label FROM app.organization WHERE id=team FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
   -- The book is closed to real installations until billing is released.
   IF NOT billing.test_profile() THEN RETURN jsonb_build_object('error','forbidden'); END IF;
   IF (SELECT balance::bigint+amount>2147483647 FROM billing.wallet WHERE organization_id=team) THEN
     RETURN jsonb_build_object('error','limit_reached'); END IF;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   PERFORM billing.grant_gift(team,request,gen_random_uuid(),'operator:'||team::text,amount,at_ms,NULL);
   PERFORM app.operator_note(request,'credit',who,NULL,team,amount,note);
   PERFORM app.org_event(team,'credit',who,request::text,note,NULL,amount::text);
 END IF;
 RETURN (SELECT jsonb_build_object('availableCents',greatest(0,balance-reserved)) FROM billing.wallet WHERE organization_id=team);
END $$;

REVOKE ALL ON FUNCTION app.account_open(text),app.note_login(),billing.closed_allowance(),app.adopt_invitation(),
 app.operator_permission(uuid,jsonb),app.operator_invitation(app.invitation),app.operator_actor(),
 app.operator_note(uuid,text,text,text,uuid,integer,text),app.person_month(text,bigint),app.operator_users(text,text,text,boolean,integer),app.operator_obstacle(text,text),
 app.operator_user(text),app.operator_target(text),app.end_access(text),app.operator_change(text,integer,text,text,text),
 app.operator_delete(text,integer,text,text),app.password_reset_open(text),app.reset_password(text,text),
 app.operator_organizations(text,text,boolean,integer),app.operator_invite(uuid,text,jsonb,integer,text),
 app.operator_credit(uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_users(text,text,text,boolean,integer),app.operator_user(text),app.operator_change(text,integer,text,text,text),
 app.operator_delete(text,integer,text,text),app.password_reset_open(text),app.reset_password(text,text),
 app.operator_organizations(text,text,boolean,integer),app.operator_invite(uuid,text,jsonb,integer,text),
 app.operator_credit(uuid,uuid,integer,text) TO cf_app;
GRANT EXECUTE ON FUNCTION app.account_open(text) TO cf_auth;
