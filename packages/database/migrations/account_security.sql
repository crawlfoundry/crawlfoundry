-- People end single sessions of their own and change their own address. The
-- new address counts only after its mailed link was opened.

CREATE TABLE app.email_change (
 user_id text PRIMARY KEY REFERENCES auth."user"(id),
 email text NOT NULL,
 token_hash text NOT NULL UNIQUE,
 epoch uuid NOT NULL,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CONSTRAINT email_change_shape CHECK (token_hash ~ '^[0-9a-f]{64}$' AND expires_at>created_at
  AND length(email) BETWEEN 3 AND 254 AND email=lower(email))
);
ALTER TABLE app.email_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.email_change FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.email_change TO cf_migrate USING (true) WITH CHECK (true);

ALTER TABLE app.operator_event DROP CONSTRAINT operator_event_shape;
ALTER TABLE app.operator_event ADD CONSTRAINT operator_event_shape CHECK (at>0 AND length(reason) BETWEEN 1 AND 500
 AND (cents IS NOT NULL)=(action='credit') AND cents>0
 AND action IN ('block','unblock','endSessions','resetPassword','passwordSet','delete','invite','credit','endSession','changeEmail')
 AND num_nonnulls(subject,organization_id)=1);

-- A block, a deletion or a new password also ends an open change of address.
CREATE OR REPLACE FUNCTION app.end_access(person text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM auth.session WHERE "userId"=person;
 DELETE FROM app.password_reset WHERE user_id=person;
 DELETE FROM app.email_change WHERE user_id=person;
 UPDATE app.access_grant SET revoked=true WHERE user_id=person AND NOT revoked;
$$;
DO $$
DECLARE
 source text:=pg_get_functiondef('app.change_account(text,text,text,text)'::regprocedure);
 mark constant text:=$a$   IF NOT FOUND THEN RETURN 'conflict'; END IF;$a$;
BEGIN
 -- The line ends with the update of the password.
 IF cardinality(string_to_array(source,ltrim(mark)))<>2 THEN RAISE EXCEPTION 'Unexpected definition of app.change_account'; END IF;
 EXECUTE replace(source,ltrim(mark),ltrim(mark)||$b$
     DELETE FROM app.password_reset WHERE user_id=subject;
     DELETE FROM app.email_change WHERE user_id=subject;$b$);
END $$;

-- Locks the person of the live session for one change.
CREATE FUNCTION app.hold_person() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor();
BEGIN
 IF subject IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth."user" u WHERE u.id=subject FOR UPDATE;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
  WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
  LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND OR app.personal_actor() IS DISTINCT FROM subject THEN RAISE insufficient_privilege; END IF;
 RETURN subject;
END $$;

-- The hash names a session without leading to it. No address of the device is returned.
CREATE FUNCTION app.session_handle(session_id text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to('cf.session:'||session_id,'UTF8')),'hex')
$$;
CREATE FUNCTION app.personal_sessions() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH me AS (SELECT app.personal_actor() AS who,app.config('credential')::jsonb->>'sessionId' AS current)
 SELECT jsonb_agg(jsonb_build_object('id',app.session_handle(x.id),'current',x.id=me.current,
   'createdAt',floor(extract(epoch FROM x."createdAt")*1000)::bigint,'usedAt',floor(extract(epoch FROM x."updatedAt")*1000)::bigint,
   'expiresAt',floor(extract(epoch FROM x."expiresAt")*1000)::bigint,'agent',left(x."userAgent",1000))
   ORDER BY x.id=me.current DESC,x."updatedAt" DESC,x.id)
 FROM me JOIN LATERAL (SELECT * FROM auth.session s WHERE s."userId"=me.who AND s."expiresAt">statement_timestamp()
   ORDER BY s.id=me.current DESC,s."updatedAt" DESC,s.id LIMIT 100) x ON true
$$;
-- The session in use ends by signing out.
CREATE FUNCTION app.end_session(handle text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.hold_person();
BEGIN
 DELETE FROM auth.session WHERE "userId"=subject AND app.session_handle(id)=handle
  AND id<>app.config('credential')::jsonb->>'sessionId';
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM app.operator_note(gen_random_uuid(),'endSession',subject,subject,NULL,NULL,NULL);
 RETURN 'saved';
END $$;

CREATE FUNCTION app.personal_email() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('mail',EXISTS(SELECT FROM app.mail_setting),'pendingEmail',(
  SELECT jsonb_build_object('email',c.email,'expiresAt',c.expires_at) FROM app.email_change c WHERE c.user_id=app.personal_actor()
   AND c.epoch::text=app.config('epoch') AND c.expires_at>extract(epoch FROM statement_timestamp())*1000)))
$$;
-- 'taken' is for the mail only. The person who asked never learns that the
-- address belongs to somebody else, its owner does.
CREATE FUNCTION app.request_email(address text, previous_hash text, ticket text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.hold_person(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF address IS NULL OR length(address) NOT BETWEEN 3 AND 254 OR address<>lower(address)
   OR address !~ '^[^@[:space:]]+@[^@[:space:]]+$' OR ticket IS NULL OR ticket !~ '^[0-9a-f]{64}$'
   OR previous_hash IS NULL OR NOT EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL)
 THEN RAISE insufficient_privilege; END IF;
 IF app.personal_password() IS DISTINCT FROM previous_hash THEN RETURN 'conflict'; END IF;
 IF NOT EXISTS(SELECT FROM app.mail_setting) THEN RETURN 'mail_unavailable'; END IF;
 IF EXISTS(SELECT FROM auth."user" WHERE id=subject AND lower(email)=address) THEN RETURN 'same'; END IF;
 IF EXISTS(SELECT FROM app.email_change WHERE user_id=subject AND created_at>at_ms-60000) THEN RETURN 'rate_limited'; END IF;
 DELETE FROM app.email_change WHERE expires_at<=at_ms AND created_at<=at_ms-60000;
 INSERT INTO app.email_change(user_id,email,token_hash,epoch,created_at,expires_at)
 VALUES(subject,address,ticket,app.config('epoch')::uuid,at_ms,at_ms+3600000)
 ON CONFLICT (user_id) DO UPDATE SET email=excluded.email,token_hash=excluded.token_hash,epoch=excluded.epoch,
   created_at=excluded.created_at,expires_at=excluded.expires_at;
 RETURN CASE WHEN EXISTS(SELECT FROM auth."user" WHERE lower(email)=address) THEN 'taken' ELSE 'sent' END;
END $$;
-- Keeps the time of the request, so cancelling does not lift the pause between two mails.
CREATE FUNCTION app.cancel_email() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.hold_person();
BEGIN
 UPDATE app.email_change SET expires_at=created_at+1 WHERE user_id=subject;
END $$;
-- Works without a session: the request proved the password, the link proves the address.
CREATE FUNCTION app.confirm_email(ticket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text; previous text; c app.email_change;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT user_id INTO person FROM app.email_change WHERE token_hash=ticket;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT email INTO STRICT previous FROM auth."user" WHERE id=person FOR UPDATE;
 SELECT * INTO c FROM app.email_change WHERE user_id=person AND token_hash=ticket AND epoch::text=app.config('epoch')
  AND expires_at>extract(epoch FROM clock_timestamp())*1000;
 IF NOT FOUND OR NOT app.account_open(person)
   OR EXISTS(SELECT FROM auth."user" WHERE lower(email)=c.email AND id<>person) THEN RETURN NULL; END IF;
 BEGIN
   UPDATE auth."user" SET email=c.email,"emailVerified"=true,"updatedAt"=clock_timestamp() WHERE id=person;
 EXCEPTION WHEN unique_violation THEN RETURN NULL;
 END;
 DELETE FROM app.email_change WHERE user_id=person;
 -- Links that went to the old address are worthless now.
 DELETE FROM app.password_reset WHERE user_id=person;
 DELETE FROM auth.verification WHERE lower(identifier)=lower(previous);
 PERFORM app.operator_note(gen_random_uuid(),'changeEmail',person,person,NULL,NULL,NULL);
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('email',c.email,'previous',previous);
END $$;

REVOKE ALL ON FUNCTION app.hold_person(),app.session_handle(text),app.personal_sessions(),app.end_session(text),app.personal_email(),
 app.request_email(text,text,text),app.cancel_email(),app.confirm_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.personal_sessions(),app.end_session(text),app.personal_email(),app.request_email(text,text,text),
 app.cancel_email(),app.confirm_email(text) TO cf_app;
