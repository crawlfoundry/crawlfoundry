-- Purchase preference of one person: small paid discovery orders up to a
-- chosen amount start without a second question. The server still requires
-- the confirmation call with the quoted maximum. Without a row the default
-- applies: quiet, up to 10 cents.
CREATE TABLE app.purchase_preference (
 user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE,
 quiet boolean NOT NULL,
 limit_cents integer NOT NULL CHECK (limit_cents BETWEEN 0 AND 1000),
 version uuid NOT NULL DEFAULT gen_random_uuid()
);
ALTER TABLE app.purchase_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_preference FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.purchase_preference TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.personal_purchases() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('quiet',coalesce(p.quiet,true),'limitCents',coalesce(p.limit_cents,10))
 FROM (SELECT app.personal_actor() AS subject) a
 LEFT JOIN app.purchase_preference p ON p.user_id=a.subject
 WHERE a.subject IS NOT NULL
$$;

-- Same session guard as the appearance choice: only the signed-in person with
-- a live session and an active membership changes their own preference.
CREATE FUNCTION app.choose_purchases(quiet_choice boolean,limit_choice integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor();
BEGIN
 IF subject IS NULL OR quiet_choice IS NULL OR limit_choice IS NULL
    OR limit_choice NOT BETWEEN 0 AND 1000 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
 LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.purchase_preference(user_id,quiet,limit_cents) VALUES(subject,quiet_choice,limit_choice)
   ON CONFLICT (user_id) DO UPDATE SET quiet=excluded.quiet,limit_cents=excluded.limit_cents,version=excluded.version;
 RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION app.personal_purchases(),app.choose_purchases(boolean,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.personal_purchases(),app.choose_purchases(boolean,integer) TO cf_app;
