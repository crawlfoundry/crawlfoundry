CREATE FUNCTION app.make_org_site(team uuid,host text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=gen_random_uuid(); client uuid:=gen_random_uuid();
BEGIN
 IF app.export_host(host) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.customer(id,organization_id) VALUES(client,team);
 INSERT INTO app.workspace(id,organization_id,customer_id,domain,offline) VALUES(w,team,client,host,true);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'workspace',w::text,'jobs','parallel',1);
 RETURN w;
END $$;

CREATE FUNCTION app.create_org(label text,host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=(SELECT actor FROM app.identity() WHERE granted_site IS NULL); team uuid:=gen_random_uuid(); w uuid;
BEGIN
 IF who IS NULL OR label IS NULL OR length(label) NOT BETWEEN 1 AND 120 OR label~'[[:cntrl:]]'
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation WHERE enabled AND allow_organizations FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth."user" WHERE id=who FOR NO KEY UPDATE;
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership WHERE user_id=who AND active FOR SHARE;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM app.installation WHERE operator_id=who) THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM app.membership WHERE user_id=who AND role='owner' AND active)>=100
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.organization(id,name) VALUES(team,label);
 INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES(who,team,'owner','all','manage');
 INSERT INTO billing.wallet(organization_id) VALUES(team);
 w:=app.make_org_site(team,host);
 PERFORM app.org_event(team,'created',who,team::text,label,NULL,NULL);
 PERFORM app.org_event(team,'addSite',who,w::text,host,NULL,NULL);
 RETURN jsonb_build_object('organizationId',team,'workspaceId',w);
END $$;

CREATE FUNCTION app.organization_command(team uuid, expected text, version integer, cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; op text:=cmd->>'action'; label text:=cmd->>'name'; old_value text; entity uuid; host text:=cmd->>'domain';
 result jsonb:=jsonb_build_object('organizationId',team);
BEGIN
 IF op='addSite' THEN
  IF coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin') OR app.export_host(host) IS NOT TRUE
     OR cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM billing.wallet WHERE organization_id=team AND price=0 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 IF op<>'addSite' AND (label IS NULL OR length(label) NOT BETWEEN 1 AND 120 OR label~'[[:cntrl:]]')
 THEN RAISE insufficient_privilege; END IF;
 IF op='rename' THEN
  entity:=team;
  SELECT name INTO old_value FROM app.organization WHERE id=team;
  IF label=old_value THEN RETURN result; END IF;
  UPDATE app.organization SET name=label WHERE id=team;
 ELSIF op='addSite' THEN
  SELECT id INTO entity FROM app.workspace WHERE organization_id=team AND domain=host AND offline;
  IF FOUND THEN RETURN result||jsonb_build_object('workspaceId',entity); END IF;
  IF EXISTS(SELECT FROM app.workspace WHERE organization_id=team AND domain=host)
    THEN RETURN jsonb_build_object('error','conflict'); END IF;
  IF (SELECT count(*) FROM app.workspace WHERE organization_id=team)>=100
    THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
  entity:=app.make_org_site(team,host);
  INSERT INTO app.system_event(at,event,actor,target) VALUES (floor(extract(epoch FROM clock_timestamp())*1000),'site_created',m.user_id,entity);
  label:=host;
  result:=result||jsonb_build_object('workspaceId',entity);
 ELSIF op='addCustomer' THEN
  IF (SELECT count(*) FROM app.customer WHERE organization_id=team AND name IS NOT NULL)>=500
    THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
  entity:=gen_random_uuid();
  INSERT INTO app.customer(id,organization_id,name) VALUES(entity,team,label);
  result:=result||jsonb_build_object('customerId',entity);
 ELSIF op='renameCustomer' THEN
  entity:=(cmd->>'customerId')::uuid;
  SELECT name INTO old_value FROM app.customer WHERE id=entity AND organization_id=team AND name IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF label=old_value THEN RETURN result; END IF;
  UPDATE app.customer SET name=label WHERE id=entity;
 ELSE RAISE insufficient_privilege;
 END IF;
 PERFORM app.org_event(team,op,m.user_id,entity::text,label,old_value,CASE WHEN old_value IS NOT NULL THEN label END);
 RETURN result;
END $$;

CREATE FUNCTION app.organization_creation(allowed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=(SELECT actor FROM app.identity() WHERE granted_site IS NULL);
BEGIN
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET allow_organizations=allowed WHERE enabled AND operator_id=who;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN allowed;
END $$;
GRANT EXECUTE ON FUNCTION app.organization_command(uuid,text,integer,jsonb),app.create_org(text,text),app.organization_creation(boolean) TO cf_app;

-- Keep the website-scoped API and the organization directory in sync.
CREATE OR REPLACE FUNCTION app.add_offline_site(w uuid,team uuid,host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid; subject_id text:=app.config('actor');
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR app.export_host(host) IS NOT TRUE
    OR app.permits(w,true) IS NOT TRUE OR app.preferences(w)->>'owner' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team AND price=0 FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 PERFORM app.lock_management(w,true);
 IF NOT EXISTS(SELECT FROM app.membership WHERE organization_id=team AND user_id=subject_id AND scope='all')
 THEN RAISE insufficient_privilege; END IF;
 SELECT id INTO site FROM app.workspace WHERE organization_id=team AND domain=host AND offline;
 IF FOUND THEN RETURN jsonb_build_object('workspaceId',site); END IF;
 IF EXISTS(SELECT FROM app.workspace WHERE organization_id=team AND domain=host)
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF (SELECT count(*) FROM app.workspace WHERE organization_id=team)>=100
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 site:=app.make_org_site(team,host);
 INSERT INTO app.system_event(at,event,actor,target)
 VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'site_created',subject_id,site);
 PERFORM app.org_event(team,'addSite',subject_id,site::text,host,NULL,NULL);
 RETURN jsonb_build_object('workspaceId',site);
END $$;
