-- Joining again is a new authorization, even with the same role and revision.
-- The old stamp may not publish or charge. Only a new membership gets a nonce.
CREATE FUNCTION app.membership_identity() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.user_id,OLD.organization_id,OLD.incarnation)
    IS DISTINCT FROM (NEW.user_id,NEW.organization_id,NEW.incarnation)
 THEN RAISE EXCEPTION 'Replace membership explicitly' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN NEW.incarnation=gen_random_uuid(); END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER membership_identity BEFORE INSERT OR DELETE OR UPDATE OF user_id,organization_id,incarnation
 ON app.membership FOR EACH ROW EXECUTE FUNCTION app.membership_identity();

CREATE OR REPLACE FUNCTION app.authority(subject text, requested uuid DEFAULT NULL)
RETURNS TABLE(site uuid, org uuid, customer uuid, domain text, organization text, stamp text, writable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id,w.organization_id,w.customer_id,w.domain,o.name,
   encode(sha256(convert_to(jsonb_build_array(i.epoch,i.policy,m.incarnation,m.revision,m.role,m.level,m.scope,
   w.organization_id,w.customer_id,w.access_revision,subject)::text,'UTF8')),'hex'),
   i.policy::jsonb->'start' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
 FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id
 JOIN app.membership m ON m.organization_id=w.organization_id AND m.user_id=subject
 CROSS JOIN app.installation i
 WHERE i.enabled AND app.ready() AND m.active AND (requested IS NULL OR w.id=requested)
   AND i.policy::jsonb->'read' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
   AND (m.role IN ('owner','admin') OR m.scope='all' OR EXISTS (
      SELECT FROM app.assignment a WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id
      AND ((m.scope='site' AND a.target=w.id) OR (m.scope='customer' AND a.target=w.customer_id))))
$$;

-- Check the bound actor once per statement. A new customer must not see
-- earlier operations. An organization administrator may resolve blocked
-- work from the dashboard, never via a site-bound key.
CREATE FUNCTION app.admin_session() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM app.identity() i JOIN app.membership m ON i.actor=m.user_id
   WHERE i.granted_site IS NULL AND m.organization_id=app.config('org')::uuid AND m.active
    AND m.role IN ('owner','admin') AND i.actor=app.config('actor'))
$$;
GRANT EXECUTE ON FUNCTION app.admin_session() TO cf_app;
ALTER POLICY operation_read ON jobs.operation USING (
 workspace_id=(SELECT app.config('site')::uuid) AND organization_id=(SELECT app.config('org')::uuid)
 AND (SELECT app.permits(app.config('site')::uuid,false))
 AND ((SELECT app.admin_session()) OR customer_id=(SELECT customer FROM app.sites(app.config('site')::uuid)))
);

-- The invoker is still subject to the operation policy. A point lookup
-- avoids hashing the entire history to read the most recent audit.
CREATE FUNCTION jobs.published(w uuid,op uuid,result uuid) RETURNS boolean LANGUAGE sql STABLE
SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND j.id=op
    AND j.result_id=result AND j.status='completed')
$$;
GRANT EXECUTE ON FUNCTION jobs.published(uuid,uuid,uuid) TO cf_app;
ALTER POLICY result_read ON data.audit USING (
 workspace_id=(SELECT app.config('site')::uuid)
 AND (SELECT app.permits(app.config('site')::uuid,false))
 AND jobs.published(workspace_id,operation_id,id)
);
