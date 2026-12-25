-- Second sign-in step (Better Auth plugin two-factor).
-- Secret and backup codes are encrypted by the plugin with the auth secret.
ALTER TABLE auth."user" ADD COLUMN "twoFactorEnabled" boolean NOT NULL DEFAULT false;
CREATE TABLE auth."twoFactor" (
 id text PRIMARY KEY,
 secret text NOT NULL,
 "backupCodes" text NOT NULL,
 "userId" text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
 verified boolean NOT NULL DEFAULT true,
 "failedVerificationCount" integer NOT NULL DEFAULT 0,
 "lockedUntil" timestamptz,
 CONSTRAINT "twoFactor_userId_unique" UNIQUE("userId")
);
CREATE INDEX "twoFactor_secret" ON auth."twoFactor"(secret);
REVOKE ALL ON auth."twoFactor" FROM PUBLIC,cf_app,cf_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON auth."twoFactor" TO cf_auth;
-- The pending second step lives in auth.verification for ten minutes. Of the
-- account itself the sign-in role may only switch this one mark.
GRANT SELECT,INSERT,UPDATE,DELETE ON auth.verification TO cf_auth;
GRANT UPDATE("twoFactorEnabled","updatedAt") ON auth."user" TO cf_auth;

-- The operator of a hosted installation works only with a second factor. In
-- self-hosting it stays a choice.
CREATE FUNCTION app.factor_required(who text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.installation WHERE operator_id=who AND service_mode<>'selfhost')
$$;
CREATE FUNCTION app.factor_due(who text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.factor_required(who) AND EXISTS(SELECT FROM auth."user" WHERE id=who AND NOT "twoFactorEnabled")
$$;
REVOKE ALL ON FUNCTION app.factor_required(text),app.factor_due(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.factor_required(text) TO cf_auth;

-- Somebody lost the device. Ends every session, the password stays.
CREATE FUNCTION app.operator_clear_factor(person text, version integer, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); s app.account_state;
BEGIN
 -- The operator's own way back is the reset command on the server.
 IF note IS NULL OR person=who THEN RAISE insufficient_privilege; END IF;
 s:=app.operator_target(person);
 IF s.user_id IS NULL THEN RETURN '{"error":"not_found"}'::jsonb; END IF;
 IF s.revision IS DISTINCT FROM version OR NOT EXISTS(SELECT FROM auth."user" WHERE id=person AND "twoFactorEnabled")
 THEN RETURN '{"error":"conflict"}'::jsonb; END IF;
 DELETE FROM auth."twoFactor" WHERE "userId"=person;
 UPDATE auth."user" SET "twoFactorEnabled"=false,"updatedAt"=now() WHERE id=person;
 PERFORM app.end_access(person);
 UPDATE app.account_state SET revision=revision+1 WHERE user_id=person;
 PERFORM app.operator_note(gen_random_uuid(),'resetFactor',who,person,NULL,NULL,note);
 PERFORM pg_notify('cf_changes','');
 RETURN '{"cleared":true}'::jsonb;
END $$;
CREATE FUNCTION app.operator_factor(person text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT "twoFactorEnabled" FROM auth."user" WHERE id=person AND app.mail_operator() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app.operator_clear_factor(text,integer,text),app.operator_factor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_clear_factor(text,integer,text),app.operator_factor(text) TO cf_app;

-- What registration and second step know about a person ends with the account.
-- mail is the address before it is replaced. welcome_live.sql adds the gift.
CREATE FUNCTION app.forget_signin(person text,mail text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.signup_request WHERE lower(email)=mail;
 DELETE FROM auth."twoFactor" WHERE "userId"=person;
 UPDATE auth."user" SET "twoFactorEnabled"=false WHERE id=person;
END $$;
REVOKE ALL ON FUNCTION app.forget_signin(text,text) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE
 patch jsonb; source text; target regprocedure;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_array('app.mail_operator()','session_user=''cf_app'' AND app.ready()',
   'session_user=''cf_app'' AND app.ready() AND NOT app.factor_due(p.actor)'),
  jsonb_build_array('app.operator_delete(text,integer,text,text)',
   $a$ IF app.operator_obstacle(person,'delete') IS NOT NULL THEN RETURN jsonb_build_object('error','forbidden'); END IF;$a$,
   $b$ IF app.operator_obstacle(person,'delete') IS NOT NULL THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 PERFORM app.forget_signin(person,mail);$b$));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,patch->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,patch->>1,patch->>2);
 END LOOP;
END $$;
