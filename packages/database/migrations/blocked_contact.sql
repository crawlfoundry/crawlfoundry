-- The person a blocked fetch names (Blocked.contact in cancellation.ts).
--
-- A missing data provider names the operator of the installation, a missing
-- right to buy names a person of the organization who may grant it, chosen as
-- for an access request (app.access_approver). Only signed-in members of the
-- organization see the name, never API keys or agents, and never the address.
-- app.provider_contact answers only whether the person is the operator now.
CREATE OR REPLACE FUNCTION app.provider_contact(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'operator',coalesce(i.operator_id=app.config('actor'),false)
     AND app.config('credential')::jsonb->>'kind'='session')
 FROM app.workspace s CROSS JOIN app.installation i
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND session_user='cf_app' AND app.permits(w,false)
$$;

CREATE FUNCTION app.blocked_contact(w uuid,reason text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.workspace; me app.membership; pick record;
BEGIN
 SELECT * INTO s FROM app.workspace x WHERE x.id=w AND x.organization_id=app.config('org')::uuid;
 IF NOT FOUND OR session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE
   OR reason IS NULL OR reason NOT IN ('provider','rights') THEN RAISE insufficient_privilege; END IF;
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RETURN NULL; END IF;
 SELECT * INTO me FROM app.membership m
 WHERE m.user_id=app.config('actor') AND m.organization_id=s.organization_id AND m.active;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF reason='provider' THEN
   RETURN (SELECT jsonb_build_object('name',u.name,'kind','operator')
     FROM app.installation i JOIN app.membership m ON m.user_id=i.operator_id
       AND m.organization_id=s.organization_id AND m.active
     JOIN auth."user" u ON u.id=m.user_id
     WHERE i.operator_id<>me.user_id);
 END IF;
 SELECT * INTO pick FROM app.access_approver(s.organization_id,me,'site',s.id,'manage');
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('name',pick.name,'kind','admin');
END $$;
REVOKE ALL ON FUNCTION app.blocked_contact(uuid,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.blocked_contact(uuid,text) TO cf_app;
