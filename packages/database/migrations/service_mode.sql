-- The role belongs to the installation. Credentials, user settings and
-- provider profiles can never select it. Restore rotates only the epoch.
CREATE FUNCTION app.service_mode() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.service_mode FROM app.installation i WHERE i.epoch::text=app.config('epoch')
   AND (i.service_mode='selfhost' OR NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo'))
$$;
REVOKE ALL ON FUNCTION app.service_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.service_mode() TO cf_app,cf_worker;
DO $$
BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION app.service_mode() TO cf_agent;
 END IF;
END $$;

-- A managed installation can explicitly bind a self-host to one side of
-- Connect once. The migration role holds the schema lock and stops admission.
CREATE FUNCTION app.guard_service_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_migrate' OR OLD.service_mode<>'selfhost'
    OR NEW.service_mode NOT IN ('connect-local','connect-cloud')
    OR NEW.service_mode IS DISTINCT FROM app.config('bind_service_mode')
    OR NOT OLD.paused OR NOT NEW.paused OR NEW.epoch<>OLD.epoch
    OR EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo')
    OR EXISTS(SELECT FROM jobs.market_order WHERE settled_at IS NULL AND state<>'quoted')
    OR EXISTS(SELECT FROM jobs.keyword_order WHERE settled_at IS NULL AND state<>'quoted')
    OR EXISTS(SELECT FROM billing.keyword_hold WHERE NOT settled)
    OR EXISTS(SELECT FROM billing.market_hold WHERE NOT settled)
    OR EXISTS(SELECT FROM billing.connect_sale WHERE state='sent')
    OR EXISTS(SELECT FROM billing.connect_grant WHERE price_version>1)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_mode_fixed BEFORE UPDATE OF service_mode ON app.installation
 FOR EACH ROW WHEN (OLD.service_mode IS DISTINCT FROM NEW.service_mode) EXECUTE FUNCTION app.guard_service_mode();
REVOKE ALL ON FUNCTION app.guard_service_mode() FROM PUBLIC;

-- Protect all writers, including the operator's sealed CLI import and
-- privilege-bearing SQL functions. No credential may enter a hosted profile.
CREATE FUNCTION app.guard_direct_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM app.installation WHERE service_mode='selfhost' FOR SHARE)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER direct_account_only BEFORE INSERT OR UPDATE ON app.provider_setting
 FOR EACH ROW WHEN (NEW.kind='dataforseo') EXECUTE FUNCTION app.guard_direct_account();
REVOKE ALL ON FUNCTION app.guard_direct_account() FROM PUBLIC;

CREATE FUNCTION billing.guard_connect_side() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.price_version>1 AND ('connect-'||NEW.side IS DISTINCT FROM app.service_mode()
    OR NEW.epoch::text IS DISTINCT FROM app.config('epoch')) THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER connect_side_bound BEFORE INSERT OR UPDATE OF side,epoch,price_version ON billing.connect_grant
 FOR EACH ROW EXECUTE FUNCTION billing.guard_connect_side();
REVOKE ALL ON FUNCTION billing.guard_connect_side() FROM PUBLIC;

-- No fallback to self-hosting on upgrade when there is prior live Connect evidence.
DO $$
BEGIN
 IF EXISTS(SELECT FROM billing.connect_grant g CROSS JOIN app.installation i
    WHERE g.price_version>1 AND i.service_mode<>'connect-'||g.side)
   OR EXISTS(SELECT FROM app.provider_setting p CROSS JOIN app.installation i
    WHERE p.kind='dataforseo' AND i.service_mode<>'selfhost')
 THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE OR REPLACE FUNCTION app.provider_contact(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'operator',i.service_mode='selfhost' AND coalesce(i.operator_id=app.config('actor'),false)
     AND app.config('credential')::jsonb->>'kind'='session')
 FROM app.workspace s CROSS JOIN app.installation i
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND session_user='cf_app' AND app.permits(w,false)
$$;
