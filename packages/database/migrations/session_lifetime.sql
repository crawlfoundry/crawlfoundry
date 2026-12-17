-- Session lifetime (17 Dec 2026). A sign-in slides to seven days after its last use
-- (apps/server/src/auth.ts) and ends no later than 30 days after it began. Every
-- write clamps the end to that cap, so each expiresAt check in SQL also enforces it.
CREATE FUNCTION app.cap_session() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW."expiresAt" := least(NEW."expiresAt", NEW."createdAt" + interval '30 days');
 RETURN NEW;
END $$;
CREATE TRIGGER session_lifetime BEFORE INSERT OR UPDATE ON auth.session
FOR EACH ROW EXECUTE FUNCTION app.cap_session();

UPDATE auth.session SET "expiresAt"="createdAt" + interval '30 days'
WHERE "expiresAt">"createdAt" + interval '30 days';
ALTER TABLE auth.session ADD CONSTRAINT session_lifetime
 CHECK ("expiresAt"<="createdAt" + interval '30 days');
