-- One person hides everything that lets an AI write or work for them, on every device. Without a
-- row it shows. The organization keeps its own switches, and programs are not asked.
CREATE TABLE app.ai_opt_out (
 user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE
);
ALTER TABLE app.ai_opt_out ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ai_opt_out FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.ai_opt_out TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.ai_opt_out FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.ai_opt_out','erase',NULL,NULL,'user_id=$1','{}','Personal AI preference'
 FROM app.erasure_rule;

-- True or null, so the default adds no field to the session. Null for every program as well.
CREATE FUNCTION app.ai_hidden() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT true FROM app.ai_opt_out WHERE user_id=app.personal_actor()
$$;

-- Same session guard as the other personal choices. Other open tabs read again.
CREATE FUNCTION app.choose_ai_display(show boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor();
BEGIN
 IF subject IS NULL OR show IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
 LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND OR app.personal_actor() IS DISTINCT FROM subject THEN RAISE insufficient_privilege; END IF;
 IF show THEN DELETE FROM app.ai_opt_out WHERE user_id=subject;
 ELSE INSERT INTO app.ai_opt_out(user_id) VALUES(subject) ON CONFLICT DO NOTHING; END IF;
 PERFORM pg_notify('cf_changes','');
END $$;
REVOKE ALL ON FUNCTION app.ai_hidden(),app.choose_ai_display(boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.ai_hidden(),app.choose_ai_display(boolean) TO cf_app;
