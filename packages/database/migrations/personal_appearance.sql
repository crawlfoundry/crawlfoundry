-- Account defaults follow the person. No site, organization or caller-supplied
-- user ID participates in this choice. Session grants cannot address it.
ALTER TABLE app.appearance FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.appearance TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION app.personal_appearance() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('version',version,
   'choice',CASE WHEN locale IS NOT NULL THEN jsonb_build_object('locale',locale,'theme',theme) END))
 FROM app.appearance WHERE user_id=app.personal_actor()
$$;

CREATE FUNCTION app.choose_appearance(language_code text,scheme text,expected uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor(); prior app.appearance;
BEGIN
 IF subject IS NULL OR (language_code IS NULL)<>(scheme IS NULL)
    OR language_code NOT IN ('de','en') OR scheme NOT IN ('dark','light')
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth."user" WHERE id=subject FOR UPDATE;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
 LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND OR app.personal_actor() IS DISTINCT FROM subject THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM app.appearance WHERE user_id=subject;
 IF (prior.locale,prior.theme) IS NOT DISTINCT FROM (language_code,scheme) THEN RETURN 'saved'; END IF;
 IF prior.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 -- Clearing removes both values, but retains a new version. A delayed
 -- first save must not recreate settings that were explicitly cleared.
 INSERT INTO app.appearance(user_id,locale,theme) VALUES(subject,language_code,scheme)
   ON CONFLICT (user_id) DO UPDATE SET locale=excluded.locale,theme=excluded.theme,version=excluded.version;
 PERFORM pg_notify('cf_changes','');
 RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION app.personal_appearance(),app.choose_appearance(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.personal_appearance(),app.choose_appearance(text,text,uuid) TO cf_app;
