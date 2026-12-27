-- Discovery and delivery use the same live identity as the individual reads.
CREATE FUNCTION app.own_agent_catalog()
RETURNS TABLE(agent_id uuid,type text,org uuid,site uuid,domain text,organization_slug text,site_slug text,areas text[],modules text[])
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.agent_id,a.type,o.id,w.id,w.domain,o.slug,w.slug,ARRAY(
   SELECT DISTINCT g.area FROM app.own_agent_rights() g
   WHERE g.type=a.type AND app.own_agent_feature(g.area)=ANY(app.features()||ARRAY[''])
     AND NOT app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules)
   ORDER BY g.area),ARRAY(SELECT m FROM unnest(app.features()) m
     WHERE NOT m=ANY(i.disabled_modules||o.disabled_modules) ORDER BY m)
 FROM app.own_agent() a JOIN jobs.agent_run r ON r.id=a.run_id
 JOIN app.workspace w ON w.id=a.workspace_id AND w.organization_id=a.organization_id
 JOIN app.organization o ON o.id=a.organization_id CROSS JOIN app.installation i
 WHERE session_user='cf_app' AND r.environment='crawlfoundry'
   AND NOT EXISTS(SELECT FROM billing.agent_connect WHERE wake_id=r.wake_id)
   AND NOT EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id)
$$;
REVOKE ALL ON FUNCTION app.own_agent_catalog() FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.own_agent_catalog() TO cf_app;
