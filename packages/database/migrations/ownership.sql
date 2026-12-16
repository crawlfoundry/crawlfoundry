-- Reassigning a site is not a data transfer. The tenant stays immutable.
-- A pending first job may lose its customer allocation and be blocked by
-- its authorization stamp. Published history must never follow a new one.
DO $$
BEGIN
 IF EXISTS(
   SELECT FROM app.workspace w JOIN jobs.operation j ON j.workspace_id=w.id
   WHERE j.organization_id<>w.organization_id OR (j.status='completed' AND j.customer_id<>w.customer_id)
 ) THEN RAISE EXCEPTION 'Workspace history needs ownership review' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id OR (NEW.customer_id<>OLD.customer_id AND EXISTS(
    SELECT FROM data.audit a WHERE a.workspace_id=OLD.id
 )) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bound_history BEFORE UPDATE OF organization_id,customer_id ON app.workspace
 FOR EACH ROW EXECUTE FUNCTION app.protect_history();
