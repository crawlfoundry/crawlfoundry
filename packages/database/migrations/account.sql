-- Personal settings have no workspace parameter. An API or MCP grant is never a session.
CREATE FUNCTION app.personal_actor() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.actor FROM app.identity() p
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND p.granted_site IS NULL AND EXISTS(SELECT FROM app.installation WHERE enabled)
   AND EXISTS(SELECT FROM app.membership m WHERE m.user_id=p.actor AND m.active)
$$;

-- Only the server-side verifier needs this. Keep it separate from the public projection.
CREATE FUNCTION app.personal_password() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.password FROM auth.account a WHERE a."userId"=app.personal_actor()
   AND a."providerId"='credential' AND a."accountId"=a."userId"
   AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL)
$$;

CREATE FUNCTION app.personal_account() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('name',u.name,'email',u.email,
   'createdAt',floor(extract(epoch FROM s."createdAt")*1000),
   'expiresAt',floor(extract(epoch FROM s."expiresAt")*1000),
   'otherSessions',(SELECT count(*) FROM auth.session other WHERE other."userId"=u.id
      AND other.id<>s.id AND other."expiresAt">statement_timestamp()),
   'passwordEnabled',app.personal_password() IS NOT NULL)
 FROM auth."user" u JOIN auth.session s ON s."userId"=u.id
 WHERE u.id=app.personal_actor() AND s.id=app.config('credential')::jsonb->>'sessionId'
$$;

CREATE FUNCTION app.change_account(action text,display_name text,previous_hash text,replacement text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 subject text:=app.personal_actor();
 current_id text:=app.config('credential')::jsonb->>'sessionId';
BEGIN
 IF subject IS NULL OR action IS NULL OR action NOT IN ('profile','password','revoke')
 THEN RAISE insufficient_privilege; END IF;
 -- duringLogin holds the shared schema gate until Better Auth has issued its session.
 -- Never wait to upgrade a shared lock. Retry in a fresh transaction without a held lock.
 IF action<>'profile' AND NOT pg_try_advisory_xact_lock(hashtext('cf.schema')) THEN RETURN 'busy'; END IF;
 PERFORM FROM auth."user" u WHERE u.id=subject FOR UPDATE;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=current_id AND s."userId"=subject LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND OR app.personal_actor() IS DISTINCT FROM subject THEN RAISE insufficient_privilege; END IF;
 IF action='profile' THEN
   IF display_name IS NULL OR length(display_name) NOT BETWEEN 1 AND 150
      OR display_name<>btrim(display_name) OR display_name ~ '[[:cntrl:]]'
   THEN RAISE insufficient_privilege; END IF;
   UPDATE auth."user" SET name=display_name,"updatedAt"=clock_timestamp()
    WHERE id=subject AND name<>display_name;
 ELSE
   IF action='password' THEN
     IF previous_hash IS NULL OR replacement IS NULL OR length(replacement) NOT BETWEEN 64 AND 512
        OR previous_hash=replacement OR NOT EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL)
     THEN RAISE insufficient_privilege; END IF;
     UPDATE auth.account SET password=replacement,"updatedAt"=clock_timestamp()
      WHERE "userId"=subject AND "providerId"='credential' AND "accountId"=subject AND password=previous_hash;
     IF NOT FOUND THEN RETURN 'conflict'; END IF;
   END IF;
   DELETE FROM auth.session WHERE "userId"=subject AND id<>current_id;
 END IF;
 IF NOT EXISTS(SELECT FROM auth.session WHERE id=current_id AND "userId"=subject AND "expiresAt">clock_timestamp())
 THEN RAISE insufficient_privilege; END IF;
 RETURN 'saved';
END $$;

GRANT EXECUTE ON FUNCTION app.personal_account(),app.personal_password(),
 app.change_account(text,text,text,text) TO cf_app;
