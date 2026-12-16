-- Historical grants and ledgers reference the same membership row. An
-- invitation reactivates it using ON CONFLICT UPDATE, not a second INSERT.
-- Joining again is a new authorization, even with the same role and revision.
-- The old stamp may not publish or charge. Only a new membership gets a nonce.
CREATE OR REPLACE FUNCTION app.membership_identity() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.user_id,OLD.organization_id,OLD.incarnation)
    IS DISTINCT FROM (NEW.user_id,NEW.organization_id,NEW.incarnation)
 THEN RAISE EXCEPTION 'Replace membership explicitly' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NOT OLD.active AND NEW.active) THEN
   NEW.incarnation=gen_random_uuid();
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN coalesce(NEW,OLD);
END $$;
CREATE OR REPLACE TRIGGER membership_identity BEFORE INSERT OR DELETE OR UPDATE OF user_id,organization_id,incarnation,active
 ON app.membership FOR EACH ROW EXECUTE FUNCTION app.membership_identity();

-- A name is a current directory lookup. Leaving and rejoining does not
-- restore authorship. Imported or older reports have no inferred author.
CREATE FUNCTION data.report_author() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.module_site('reports',true) IS DISTINCT FROM NEW.workspace_id THEN RAISE insufficient_privilege; END IF;
 SELECT m.incarnation INTO STRICT NEW.author_incarnation
 FROM app.membership m
 WHERE m.organization_id=app.config('org')::uuid AND m.user_id=app.config('actor') AND m.active;
 RETURN NEW;
END $$;
CREATE TRIGGER report_author BEFORE INSERT ON data.document
 FOR EACH ROW WHEN (NEW.kind='report' AND session_user='cf_app') EXECUTE FUNCTION data.report_author();

-- Keep the membership key private. Team members may see themselves, and
-- directory administrators may see authors who still have site access.
CREATE FUNCTION data.report_listing(w uuid,docs uuid[]) RETURNS TABLE(id uuid,author text,released bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE manager boolean; directory boolean;
BEGIN
 IF w IS NULL OR cardinality(docs) NOT BETWEEN 1 AND 25 OR app.module_site('reports',false) IS DISTINCT FROM w
 THEN RAISE insufficient_privilege; END IF;
 manager:=app.preferences(w)->>'canManage'='true';
 directory:=app.admin_session();
 -- Match the active version in app.report_state without loading recipients or projecting report bodies.
 RETURN QUERY
 SELECT d.id,u.name,r.at
 FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id
 LEFT JOIN app.membership m ON m.incarnation=d.author_incarnation AND m.organization_id=s.organization_id AND m.active
    AND (directory OR m.user_id=app.config('actor'))
 LEFT JOIN auth."user" u ON u.id=m.user_id AND EXISTS(SELECT FROM app.authority(m.user_id,w))
 LEFT JOIN app.report_release r ON manager AND r.workspace_id=s.id AND r.document_id=d.id
    AND r.organization_id=s.organization_id AND r.customer_id=s.customer_id
    AND r.access_revision=s.access_revision AND r.revision=d.version AND r.epoch::text=app.config('epoch')
 WHERE d.workspace_id=w AND d.id=ANY(docs) AND d.kind='report';
END $$;

-- Invalidate in-flight reads and open lists for the affected sites only.
-- A revision bump from the assignment trigger is not itself a role change.
CREATE FUNCTION data.refresh_report_authors() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text; team uuid; assigned uuid;
BEGIN
 IF TG_TABLE_NAME='membership' THEN
   subject:=OLD.user_id;
   team:=OLD.organization_id;
 ELSIF TG_TABLE_NAME='assignment' THEN
   subject:=coalesce(NEW.user_id,OLD.user_id);
   team:=coalesce(NEW.organization_id,OLD.organization_id);
   assigned:=coalesce(NEW.target,OLD.target);
 ELSE
   subject:=OLD.id;
 END IF;
 -- Source refreshes may already hold a website lock while validating a
 -- shared account. Retry at the transaction boundary instead of inverting
 -- their lock order or losing the invalidation.
 WITH affected AS (
   SELECT s.id FROM app.workspace s
   WHERE (team IS NULL OR s.organization_id=team)
     AND (assigned IS NULL OR assigned=s.id OR assigned=s.customer_id)
     AND EXISTS(
       SELECT FROM app.membership m JOIN data.document d ON d.author_incarnation=m.incarnation
       WHERE m.user_id=subject AND m.organization_id=s.organization_id
         AND d.kind='report' AND d.workspace_id=s.id)
   ORDER BY s.id FOR NO KEY UPDATE OF s NOWAIT
 )
 UPDATE app.workspace s SET revision=s.revision+1 FROM affected a WHERE s.id=a.id;
 IF FOUND THEN PERFORM pg_notify('cf_changes',''); END IF;
 RETURN NULL;
EXCEPTION WHEN lock_not_available THEN
 RAISE serialization_failure;
END $$;
CREATE TRIGGER report_member AFTER UPDATE OF active,role,scope,level ON app.membership
 FOR EACH ROW WHEN ((OLD.active,OLD.role,OLD.scope,OLD.level) IS DISTINCT FROM (NEW.active,NEW.role,NEW.scope,NEW.level))
 EXECUTE FUNCTION data.refresh_report_authors();
CREATE TRIGGER report_assignment AFTER INSERT OR DELETE ON app.assignment
 FOR EACH ROW EXECUTE FUNCTION data.refresh_report_authors();
CREATE TRIGGER report_profile AFTER UPDATE OF name ON auth."user"
 FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION data.refresh_report_authors();

REVOKE ALL ON FUNCTION data.report_author(),data.refresh_report_authors(),data.report_listing(uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.report_listing(uuid,uuid[]) TO cf_app;
