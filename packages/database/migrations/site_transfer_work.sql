-- Compaction removes audit IDs from evidence after expiry. Retain the
-- immutable reference on the receiving team's package so a later reassignment
-- cannot expose even its expired placeholder. No snapshot is copied or revived.
UPDATE data.work_package p SET received_audit_id=e.audit_id
 FROM data.evidence e JOIN data.transferred_audit t
   ON (t.workspace_id,t.audit_id)=(e.workspace_id,e.audit_id)
 WHERE e.baseline AND (p.workspace_id,p.id)=(e.workspace_id,e.package_id)
   AND p.received_audit_id IS NULL;

CREATE FUNCTION data.bind_work_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM data.transferred_audit t
            WHERE (t.workspace_id,t.audit_id)=(NEW.workspace_id,NEW.audit_id)) THEN
   UPDATE data.work_package SET received_audit_id=NEW.audit_id
     WHERE (workspace_id,id)=(NEW.workspace_id,NEW.package_id) AND received_audit_id IS NULL;
   IF NOT FOUND THEN RAISE integrity_constraint_violation; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.bind_work_receipt() FROM PUBLIC;
CREATE TRIGGER work_receipt AFTER INSERT ON data.evidence
 FOR EACH ROW WHEN (NEW.baseline AND NEW.audit_id IS NOT NULL) EXECUTE FUNCTION data.bind_work_receipt();

CREATE OR REPLACE FUNCTION data.withheld_work(w uuid, task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.work_package p
   WHERE p.workspace_id=w AND p.id=task AND p.received_audit_id IS NOT NULL
     AND NOT (p.received_audit_id=ANY(data.received_audits(w))))
$$;
