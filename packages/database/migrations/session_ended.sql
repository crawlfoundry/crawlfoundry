-- An ended session stays ended (18 Dec 2026). Besides the check in live()
-- (packages/database/src/auth.ts), SQL refuses to move the end of a session
-- forward once the database clock has passed it. Lowering the end, the 30-day
-- cap and every other column of an ended session stay writable.
CREATE OR REPLACE FUNCTION app.cap_session() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW."expiresAt">OLD."expiresAt" AND OLD."expiresAt"<=clock_timestamp() THEN
   RAISE EXCEPTION 'session ended' USING ERRCODE='check_violation';
 END IF;
 NEW."expiresAt" := least(NEW."expiresAt", NEW."createdAt" + interval '30 days');
 RETURN NEW;
END $$;
