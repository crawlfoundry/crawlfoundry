-- Self-service accounts and shared attempt limits.
-- Registration is closed until the operator opens it. With a mail server the
-- address is proven by a code, without one the operator approves each account.
-- No answer of these functions may reach a visitor unchanged when it says
-- whether an address already has an account ("known").
ALTER TABLE app.installation ADD COLUMN allow_registration boolean NOT NULL DEFAULT false,
 -- Shown beside the registration. The operator enters both in the admin area.
 ADD COLUMN terms_url text CHECK(terms_url ~ '^https://[^[:space:]<>"]{3,}$' AND length(terms_url)<=508),
 ADD COLUMN privacy_url text CHECK(privacy_url ~ '^https://[^[:space:]<>"]{3,}$' AND length(privacy_url)<=508);

-- One row per open attempt, bound to the browser that started it. Several
-- people may try the same address, only the owner of the mailbox gets a code.
CREATE TABLE app.signup_request (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL,
 -- NULL when the address already had an account. Nothing can come of it then.
 password text,
 step text NOT NULL,
 ticket_hash text NOT NULL UNIQUE,
 -- Set when somebody new accepts an invitation. No own organization then.
 invitation text,
 name text,
 code_hash text,
 code_until bigint,
 attempts smallint NOT NULL DEFAULT 0,
 epoch uuid NOT NULL,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CONSTRAINT signup_request_shape CHECK (step IN ('code','approval','approved')
  AND (step='code')=(code_hash IS NOT NULL) AND (code_hash IS NULL)=(code_until IS NULL)
  AND ticket_hash ~ '^[0-9a-f]{64}$' AND code_hash ~ '^[0-9a-f]{64}$'
  AND email=lower(email) AND length(email) BETWEEN 3 AND 254 AND email !~ '[[:cntrl:][:space:]<>"]'
  AND (invitation IS NULL)=(name IS NULL) AND (invitation IS NULL OR step='code') AND length(name) BETWEEN 1 AND 120
  AND length(password) BETWEEN 64 AND 512 AND (step<>'approved' OR password IS NULL)
  AND attempts BETWEEN 0 AND 5 AND expires_at>created_at)
);
CREATE INDEX signup_request_end ON app.signup_request(expires_at);
CREATE INDEX signup_request_waiting ON app.signup_request(created_at) WHERE step='approval';

-- Counts attempts per hashed subject. No address and no IP is stored.
CREATE TABLE app.attempt_limit (
 kind text NOT NULL,
 subject text NOT NULL,
 hits integer NOT NULL DEFAULT 0,
 blocked_until bigint NOT NULL DEFAULT 0,
 ends_at bigint NOT NULL,
 PRIMARY KEY (kind,subject),
 CONSTRAINT attempt_limit_shape CHECK (subject ~ '^[0-9a-f]{64}$' AND hits>=0 AND blocked_until>=0 AND ends_at>0)
);
CREATE INDEX attempt_limit_end ON app.attempt_limit(ends_at);

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['signup_request','attempt_limit'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
  EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;

-- Adds to the list that is there, so other additions to it stay.
DO $$
DECLARE rule text:=(SELECT pg_get_constraintdef(oid) FROM pg_constraint
  WHERE conrelid='app.operator_event'::regclass AND conname='operator_event_shape');
BEGIN
 IF cardinality(string_to_array(rule,$a$'changeEmail'::text$a$))<>2 THEN RAISE EXCEPTION 'Unexpected definition of operator_event_shape'; END IF;
 ALTER TABLE app.operator_event DROP CONSTRAINT operator_event_shape;
 EXECUTE 'ALTER TABLE app.operator_event ADD CONSTRAINT operator_event_shape '||replace(rule,$a$'changeEmail'::text$a$,
  $b$'changeEmail'::text, 'approveSignup'::text, 'giftAllow'::text, 'giftDeny'::text, 'resetFactor'::text$b$);
END $$;

-- Every rule in one place. Returns the seconds to wait, 0 when this attempt may
-- go ahead. The last allowed attempt starts the pause. Only sign-in grows its
-- pause and forgets after a quiet window, the others count in fixed windows.
CREATE FUNCTION app.count_attempt(area text, key text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); r app.attempt_limit; top integer; span bigint;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR key IS NULL OR key !~ '^[0-9a-f]{64}$'
 THEN RAISE insufficient_privilege; END IF;
 SELECT x.top,x.span INTO top,span FROM (VALUES
  ('signup_ip',5,3600000::bigint),   -- new registrations from one IP
  ('mail_ip',20,3600000),            -- requests for mails from one IP
  ('mail_minute',1,60000),           -- mails to one address
  ('mail_day',5,86400000),
  ('code_ip',30,3600000),            -- codes entered from one IP
  ('proof',1,1200000),               -- one solved ALTCHA challenge, valid once
  ('login',10,900000),               -- one address from one IP
  ('login_ip',100,900000)            -- one IP, any address
 ) x(area,top,span) WHERE x.area=$1;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.attempt_limit(kind,subject,ends_at) VALUES(area,key,at_ms+span) ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT r FROM app.attempt_limit a WHERE a.kind=area AND a.subject=key FOR UPDATE;
 IF r.blocked_until>at_ms THEN RETURN ceil((r.blocked_until-at_ms)/1000.0); END IF;
 IF r.ends_at<=at_ms THEN r.hits:=0; r.ends_at:=at_ms+span; END IF;
 r.hits:=r.hits+1;
 IF area='login' THEN
   IF r.hits>=top THEN r.blocked_until:=at_ms+least(3600000,60000*(2^least(r.hits-top,6))::bigint); END IF;
   r.ends_at:=greatest(at_ms,r.blocked_until)+span;
 ELSIF r.hits>=top THEN r.blocked_until:=r.ends_at;
 END IF;
 UPDATE app.attempt_limit a SET hits=r.hits,blocked_until=r.blocked_until,ends_at=r.ends_at
  WHERE a.kind=area AND a.subject=key;
 RETURN 0;
END $$;
-- After a correct password. Other counters keep running.
CREATE FUNCTION app.forget_attempts(key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.attempt_limit WHERE kind='login' AND subject=key;
END $$;

-- closed, code or approval. Both open ways need organizations to be open too.
CREATE FUNCTION app.registration() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN NOT (i.allow_registration AND i.allow_organizations AND i.operator_id IS NOT NULL) THEN 'closed'
   WHEN EXISTS(SELECT FROM app.mail_setting) THEN 'code' ELSE 'approval' END
  FROM app.installation i WHERE i.enabled AND app.ready()),'closed')
$$;
CREATE FUNCTION app.mail_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND EXISTS(SELECT FROM app.mail_setting)
$$;
CREATE FUNCTION app.visitor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() IS TRUE AND app.config('credential') IS NULL
$$;

-- An account with its password and an own, still empty organization.
-- NULL when somebody was faster with the same address.
CREATE FUNCTION app.open_account(mail text, secret_hash text, verified boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text:=gen_random_uuid()::text; team uuid:=gen_random_uuid(); label text:=split_part(mail,'@',1);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('app.open_account'),hashtext(mail));
 IF EXISTS(SELECT FROM auth."user" WHERE lower(email)=mail) THEN RETURN NULL; END IF;
 INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES(person,label,mail,verified,now(),now());
 INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
 VALUES(gen_random_uuid()::text,person,'credential',person,secret_hash,now(),now());
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'person',person,'jobs','daily',100);
 INSERT INTO app.organization(id,name) VALUES(team,label);
 INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES(person,team,'owner','all','manage');
 INSERT INTO billing.wallet(organization_id) VALUES(team);
 PERFORM app.org_event(team,'created',person,team::text,label,NULL,NULL);
 RETURN person;
END $$;

-- The first account of a new installation. The first website follows in the app,
-- the same way as for everybody else.
CREATE FUNCTION app.complete_setup_account(ticket text, mail text, secret_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text;
BEGIN
 PERFORM FROM app.installation FOR UPDATE;
 IF NOT app.ready() THEN RETURN false; END IF;
 IF session_user<>'cf_app' OR length(split_part(mail,'@',1)) NOT BETWEEN 1 AND 64
   OR length(mail) NOT BETWEEN 3 AND 254 OR length(secret_hash) NOT BETWEEN 64 AND 512
   THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET setup_hash=NULL,setup_until=NULL
   WHERE operator_id IS NULL AND setup_hash=ticket AND setup_until>extract(epoch FROM clock_timestamp())*1000
     AND NOT paused AND epoch::text=app.config('epoch');
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM auth."user") THEN RAISE insufficient_privilege; END IF;
 person:=app.open_account(mail,secret_hash,false);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'installation','local','jobs','parallel',4);
 UPDATE app.installation SET operator_id=person;
 INSERT INTO app.system_event(at,event,actor)
 VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'owner_created',person);
 RETURN true;
END $$;

-- The server creates ticket and code and passes only their hashes.
CREATE FUNCTION app.request_signup(mail text, secret_hash text, ticket text, code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE way text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); known boolean;
BEGIN
 IF app.visitor() IS NOT TRUE OR secret_hash IS NULL OR code IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation FOR SHARE;
 way:=app.registration();
 IF way='closed' THEN RETURN '{"error":"not_found"}'::jsonb; END IF;
 IF (SELECT count(*) FROM app.signup_request)>=10000 THEN RETURN '{"error":"limit_reached"}'::jsonb; END IF;
 known:=EXISTS(SELECT FROM auth."user" WHERE lower(email)=mail);
 INSERT INTO app.signup_request(email,password,step,ticket_hash,code_hash,code_until,epoch,created_at,expires_at)
 VALUES(mail,CASE WHEN known THEN NULL ELSE secret_hash END,way,ticket,CASE WHEN way='code' THEN code END,
  CASE WHEN way='code' THEN at_ms+900000 END,app.config('epoch')::uuid,at_ms,at_ms+604800000);
 RETURN jsonb_build_object('step',way,'known',known);
END $$;

-- In a hosted installation the link of an invitation alone proves nothing about
-- the mailbox, because the inviting person sees it too. direct or code.
CREATE FUNCTION app.invitation_way() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM app.installation WHERE service_mode<>'selfhost')
   AND EXISTS(SELECT FROM app.mail_setting) THEN 'code' ELSE 'direct' END
$$;
CREATE FUNCTION app.request_invited(invite text, person_name text, secret_hash text, ticket text, code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mail text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); known boolean;
BEGIN
 IF app.visitor() IS NOT TRUE OR secret_hash IS NULL OR code IS NULL OR person_name IS NULL OR person_name ~ '[[:cntrl:]]'
 THEN RAISE insufficient_privilege; END IF;
 mail:=lower(app.invitation_info(invite)->>'email');
 IF mail IS NULL OR app.invitation_way()<>'code' THEN RETURN '{"error":"not_found"}'::jsonb; END IF;
 IF (SELECT count(*) FROM app.signup_request)>=10000 THEN RETURN '{"error":"limit_reached"}'::jsonb; END IF;
 known:=EXISTS(SELECT FROM auth."user" WHERE lower(email)=mail);
 INSERT INTO app.signup_request(email,password,step,ticket_hash,invitation,name,code_hash,code_until,epoch,created_at,expires_at)
 VALUES(mail,CASE WHEN known THEN NULL ELSE secret_hash END,'code',ticket,invite,person_name,code,at_ms+900000,
  app.config('epoch')::uuid,at_ms,at_ms+604800000);
 RETURN jsonb_build_object('step','code','known',known,'email',mail);
END $$;

-- What the browser that holds the ticket may see. Never whether the address was known.
CREATE FUNCTION app.signup_state(ticket text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('email',r.email,'step',r.step,'codeUntil',r.code_until)
 FROM app.signup_request r WHERE app.visitor() AND r.ticket_hash=ticket AND r.epoch::text=app.config('epoch')
  AND r.expires_at>extract(epoch FROM statement_timestamp())*1000 AND (r.invitation IS NOT NULL OR app.registration()<>'closed')
$$;

-- A new code replaces the old one. The mail limits bound how often that happens.
CREATE FUNCTION app.renew_signup(ticket text, code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r app.signup_request; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.visitor() IS NOT TRUE OR code IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE app.signup_request SET code_hash=code,code_until=at_ms+900000,attempts=0
  WHERE ticket_hash=ticket AND step='code' AND epoch::text=app.config('epoch') AND expires_at>at_ms
   AND (invitation IS NOT NULL OR app.registration()='code') RETURNING * INTO r;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'::jsonb; END IF;
 RETURN jsonb_build_object('email',r.email,'known',r.password IS NULL);
END $$;

-- wrong and spent look the same for a known and an unknown address. The caller
-- must commit these answers, otherwise the attempt would not count.
CREATE FUNCTION app.confirm_signup(ticket text, code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r app.signup_request; person text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.visitor() IS NOT TRUE OR code IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation FOR SHARE;
 SELECT * INTO r FROM app.signup_request WHERE ticket_hash=ticket AND step='code'
  AND epoch::text=app.config('epoch') AND expires_at>at_ms FOR UPDATE;
 IF NOT FOUND OR (r.invitation IS NULL AND app.registration()<>'code') THEN RETURN '{"result":"gone"}'::jsonb; END IF;
 IF r.attempts>=5 OR r.code_until<=at_ms THEN RETURN '{"result":"spent"}'::jsonb; END IF;
 IF r.code_hash<>code OR r.password IS NULL THEN
   UPDATE app.signup_request SET attempts=attempts+1 WHERE id=r.id;
   RETURN jsonb_build_object('result',CASE WHEN r.attempts=4 THEN 'spent' ELSE 'wrong' END);
 END IF;
 IF r.invitation IS NOT NULL THEN
   -- Everything the invitation allows is checked again here. The code proves the mailbox.
   IF app.join_organization(r.invitation,r.name,r.password) IS NOT NULL THEN
     UPDATE auth."user" SET "emailVerified"=true WHERE lower(email)=r.email RETURNING id INTO person;
   END IF;
 ELSE person:=app.open_account(r.email,r.password,true);
 END IF;
 -- Every other attempt for this address is void now.
 DELETE FROM app.signup_request WHERE email=r.email;
 IF person IS NULL THEN RETURN '{"result":"gone"}'::jsonb; END IF;
 RETURN jsonb_build_object('result','done','email',r.email);
END $$;

-- Operator: open or close, and the accounts that wait for approval.
CREATE FUNCTION app.set_registration(allowed boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor();
BEGIN
 IF allowed IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET allow_registration=allowed WHERE allow_registration<>allowed;
 IF FOUND THEN
   INSERT INTO app.system_event(at,event,actor) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),
    CASE WHEN allowed THEN 'registration_opened' ELSE 'registration_closed' END,who);
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.registration();
END $$;
CREATE FUNCTION app.registration_links() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('terms',terms_url,'privacy',privacy_url) FROM app.installation
  WHERE session_user='cf_app' AND enabled),'{"terms":null,"privacy":null}'::jsonb)
$$;
CREATE FUNCTION app.set_registration_links(terms text,privacy text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 UPDATE app.installation SET terms_url=terms,privacy_url=privacy;
END $$;
CREATE FUNCTION app.signup_requests() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('allowed',i.allow_registration,'way',app.registration(),'links',app.registration_links(),
  'requests',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'email',r.email,'createdAt',r.created_at,
     'known',EXISTS(SELECT FROM auth."user" u WHERE lower(u.email)=r.email)) ORDER BY r.created_at,r.id)
   FROM (SELECT * FROM app.signup_request WHERE step='approval' AND epoch=i.epoch
     AND expires_at>extract(epoch FROM statement_timestamp())*1000 ORDER BY created_at,id LIMIT 200) r),'[]'::jsonb))
 FROM app.installation i WHERE app.mail_operator() IS NOT NULL
$$;
CREATE FUNCTION app.decide_signup(request uuid, approve boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); r app.signup_request; person text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF approve IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM app.signup_request WHERE id=request AND step='approval' AND epoch::text=app.config('epoch')
  AND expires_at>at_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'::jsonb; END IF;
 IF NOT approve THEN
   DELETE FROM app.signup_request WHERE id=r.id;
   INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'signup_declined',who,r.id);
 ELSE
   -- Not confirmed by the mailbox. A second request must not take the account over.
   IF r.password IS NOT NULL THEN person:=app.open_account(r.email,r.password,false); END IF;
   IF person IS NULL THEN RETURN '{"error":"conflict"}'::jsonb; END IF;
   DELETE FROM app.signup_request WHERE email=r.email AND id<>r.id;
   UPDATE app.signup_request SET step='approved',password=NULL WHERE id=r.id;
   PERFORM app.operator_note(gen_random_uuid(),'approveSignup',who,person,NULL,NULL,NULL);
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN '{"decided":true}'::jsonb;
END $$;

-- Part of the worker's cleanup every minute.
CREATE FUNCTION app.sweep_registration() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.signup_request WHERE id IN (SELECT id FROM app.signup_request
  WHERE expires_at<=at_ms OR epoch::text<>app.config('epoch') LIMIT 500 FOR UPDATE SKIP LOCKED);
 DELETE FROM app.attempt_limit a USING (SELECT kind,subject FROM app.attempt_limit
  WHERE ends_at<=at_ms AND blocked_until<=at_ms LIMIT 2000 FOR UPDATE SKIP LOCKED) o
  WHERE a.kind=o.kind AND a.subject=o.subject;
END $$;

-- "Forgot password" for everybody. NULL covers every reason not to send, so
-- the route can always give the same answer.
CREATE FUNCTION app.request_reset(mail text, ticket text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text; address text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.visitor() IS NOT TRUE OR mail IS NULL OR ticket IS NULL OR ticket !~ '^[0-9a-f]{64}$'
 THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM app.mail_setting) THEN RETURN NULL; END IF;
 SELECT u.id,u.email INTO person,address FROM auth."user" u JOIN auth.account a ON a."userId"=u.id
  WHERE lower(u.email)=mail AND a."providerId"='credential' AND a."accountId"=u.id FOR UPDATE OF u;
 IF NOT FOUND OR app.account_open(person) IS NOT TRUE
   OR EXISTS(SELECT FROM app.password_reset WHERE user_id=person AND created_at>at_ms-60000) THEN RETURN NULL; END IF;
 INSERT INTO app.password_reset AS r(user_id,token_hash,epoch,created_at,expires_at)
 VALUES(person,ticket,app.config('epoch')::uuid,at_ms,at_ms+3600000)
 ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash,epoch=excluded.epoch,
  created_at=excluded.created_at,expires_at=excluded.expires_at;
 RETURN address;
END $$;

REVOKE ALL ON FUNCTION app.complete_setup_account(text,text,text),app.count_attempt(text,text),app.forget_attempts(text),app.registration(),app.visitor(),
 app.mail_ready(),app.open_account(text,text,boolean),app.request_signup(text,text,text,text),app.signup_state(text),
 app.invitation_way(),app.request_invited(text,text,text,text,text),
 app.renew_signup(text,text),app.confirm_signup(text,text),app.set_registration(boolean),app.signup_requests(),
 app.registration_links(),app.set_registration_links(text,text),
 app.decide_signup(uuid,boolean),app.sweep_registration(),app.request_reset(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.complete_setup_account(text,text,text),app.count_attempt(text,text),app.forget_attempts(text),app.registration(),
 app.mail_ready(),app.invitation_way(),app.request_invited(text,text,text,text,text),
 app.request_signup(text,text,text,text),app.signup_state(text),app.renew_signup(text,text),app.confirm_signup(text,text),
 app.registration_links(),app.set_registration_links(text,text),
 app.set_registration(boolean),app.signup_requests(),app.decide_signup(uuid,boolean),app.request_reset(text,text) TO cf_app;
GRANT EXECUTE ON FUNCTION app.sweep_registration() TO cf_worker;
