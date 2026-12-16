-- Sites assigned to one customer still require distinct request preconditions.
CREATE OR REPLACE FUNCTION app.authority(subject text, requested uuid DEFAULT NULL)
RETURNS TABLE(site uuid, org uuid, customer uuid, domain text, organization text, stamp text, writable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id,w.organization_id,w.customer_id,w.domain,o.name,
   encode(sha256(convert_to(jsonb_build_array(i.epoch,i.policy,m.incarnation,m.revision,m.role,m.level,m.scope,
   w.id,w.organization_id,w.customer_id,w.access_revision,subject)::text,'UTF8')),'hex'),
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
