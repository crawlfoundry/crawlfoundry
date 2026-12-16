ALTER TABLE app.site_transfer FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.site_transfer TO cf_migrate USING (true) WITH CHECK(true);

-- A restored installation has a fresh epoch. Expired and restored offers must
-- never freeze the original website, even before the next owner signs in.
CREATE FUNCTION app.transfer_pending(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.site_transfer t WHERE t.workspace_id=w
   AND t.epoch=app.config('epoch')::uuid
   AND t.expires_at>floor(extract(epoch FROM statement_timestamp())*1000))
$$;

-- Keep read access and all pre-existing identities intact until acceptance.
CREATE OR REPLACE FUNCTION app.authority(subject text, requested uuid DEFAULT NULL)
RETURNS TABLE(site uuid, org uuid, customer uuid, domain text, organization text, stamp text, writable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id,w.organization_id,w.customer_id,w.domain,o.name,
   encode(sha256(convert_to(jsonb_build_array(i.epoch,i.policy,m.incarnation,m.revision,m.role,m.level,m.scope,
   w.id,w.organization_id,w.customer_id,w.access_revision,subject)::text,'UTF8')),'hex'),
   i.policy::jsonb->'start' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
     AND NOT app.transfer_pending(w.id)
 FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id
 JOIN app.membership m ON m.organization_id=w.organization_id AND m.user_id=subject
 CROSS JOIN app.installation i
 WHERE i.enabled AND app.ready() AND m.active AND (requested IS NULL OR w.id=requested)
   AND i.policy::jsonb->'read' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
   AND (m.role IN ('owner','admin') OR m.scope='all' OR EXISTS (
      SELECT FROM app.assignment a WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id
      AND ((m.scope='site' AND a.target=w.id) OR (m.scope='customer' AND a.target=w.customer_id))))
$$;

-- Ordinary writers share the lock. A handover takes the exclusive lock before
-- any wallets, organizations or sites, then rechecks the full inventory.
CREATE FUNCTION app.pin_site_for_work(w uuid, expected text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 IF NOT EXISTS(SELECT FROM app.sites(w) s WHERE s.writable AND s.stamp=expected)
 THEN RAISE insufficient_privilege; END IF;
END $$;

-- The marker alone grants nothing. It must match the pending, two-sided
-- transfer, the current receiving owner and the exact old and new tenants.
CREATE FUNCTION app.accepting_site(w uuid, previous uuid, destination uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND EXISTS(
   SELECT FROM app.site_transfer t
   JOIN app.identity() p ON p.actor=t.recipient AND p.granted_site IS NULL
   JOIN app.membership m ON m.organization_id=t.target AND m.user_id=p.actor
     AND m.active AND m.role='owner' AND app.org_stamp(m)=t.target_stamp
   JOIN app.membership sender ON sender.organization_id=t.source AND sender.user_id=t.sender
     AND sender.active AND sender.role='owner' AND app.org_stamp(sender.*)=t.source_stamp
   WHERE t.workspace_id=w AND t.source=previous AND t.target=destination
     AND t.id::text=app.config('site_transfer') AND t.epoch=app.config('epoch')::uuid)
$$;

CREATE OR REPLACE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id THEN
   IF NEW.id=OLD.id AND NEW.domain=OLD.domain AND NEW.customer_id<>OLD.customer_id
     AND app.accepting_site(OLD.id,OLD.organization_id,NEW.organization_id) THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514';
 END IF;
 IF (NEW.customer_id<>OLD.customer_id OR NEW.domain<>OLD.domain) AND app.transfer_pending(OLD.id)
 THEN RAISE insufficient_privilege; END IF;
 IF (NEW.domain<>OLD.domain OR (
   NEW.customer_id<>OLD.customer_id AND NOT (
    session_user='cf_app' AND app.config('moving_site') IS NOT DISTINCT FROM OLD.id::text
    AND coalesce(app.org_info(OLD.organization_id)->>'role','') IN ('owner','admin')
   ))) AND (
    EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.document WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=OLD.id)
 ) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

-- Removing a now-detached site assignment must not rotate its member's stamp
-- or revoke valid keys to sibling websites. All ordinary edits still do both.
CREATE FUNCTION app.detached_assignment(team uuid, w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s WHERE s.id=w AND s.organization_id<>team
    AND app.accepting_site(w,team,s.organization_id))
$$;
CREATE OR REPLACE TRIGGER assignment_change AFTER INSERT OR UPDATE ON app.assignment
 FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE OR REPLACE TRIGGER invalidate_assignment AFTER INSERT ON app.assignment
 FOR EACH ROW EXECUTE FUNCTION app.invalidate_grants();
CREATE TRIGGER assignment_removed AFTER DELETE ON app.assignment FOR EACH ROW
 WHEN (NOT app.detached_assignment(OLD.organization_id,OLD.target)) EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER invalidate_removed AFTER DELETE ON app.assignment FOR EACH ROW
 WHEN (NOT app.detached_assignment(OLD.organization_id,OLD.target)) EXECUTE FUNCTION app.invalidate_grants();

REVOKE ALL ON FUNCTION app.transfer_pending(uuid),app.pin_site_for_work(uuid,text),
 app.accepting_site(uuid,uuid,uuid),app.detached_assignment(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pin_site_for_work(uuid,text) TO cf_app;
