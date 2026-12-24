-- One person hides the amount in the header on every device. Without a row the
-- amount shows. The choice has no version: the last one wins, and language and
-- theme keep their own row and version.
CREATE TABLE app.header_balance (
 user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE,
 visible boolean NOT NULL
);
ALTER TABLE app.header_balance ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.header_balance FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.header_balance TO cf_migrate USING (true) WITH CHECK (true);

-- True or null, so a shown amount adds no field to the session.
CREATE FUNCTION app.header_balance_hidden() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT true FROM app.header_balance WHERE user_id=app.personal_actor() AND NOT visible
$$;

-- Same session guard as the appearance choice. Other open tabs read again.
CREATE FUNCTION app.choose_header_balance(show boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor();
BEGIN
 IF subject IS NULL OR show IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
 LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.header_balance(user_id,visible) VALUES(subject,show)
   ON CONFLICT (user_id) DO UPDATE SET visible=excluded.visible;
 PERFORM pg_notify('cf_changes','');
END $$;

-- The provider account pays for the whole installation and belongs to its
-- operator. Billing access alone is not enough: the operator must also run the
-- organization, so another agency on the same server learns nothing about it.
CREATE FUNCTION billing.supplier_balance_visible(team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND EXISTS(
   SELECT FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
   JOIN app.installation n ON n.epoch::text=app.config('epoch') AND n.enabled AND n.service_mode='selfhost'
   JOIN app.membership o ON o.user_id=n.operator_id AND o.organization_id=m.organization_id
     AND o.active AND o.role IN ('owner','admin')
   WHERE i.granted_site IS NULL AND i.granted_org IS NULL
     AND m.organization_id=team AND m.active AND m.level<>'customer'
     AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing)))
$$;
REVOKE ALL ON FUNCTION app.header_balance_hidden(),app.choose_header_balance(boolean),
 billing.supplier_balance_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.header_balance_hidden(),app.choose_header_balance(boolean),
 billing.supplier_balance_visible(uuid) TO cf_app;
