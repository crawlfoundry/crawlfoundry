-- These names identify user-selected static files, never a network destination.
CREATE FUNCTION app.export_host(host text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
SET search_path=pg_catalog,pg_temp AS $$
 SELECT length(host) BETWEEN 3 AND 253 AND host ~ '\.[a-z][a-z0-9-]*$'
   AND host !~ '\.(localhost|local|internal|onion)$'
   AND NOT EXISTS (SELECT FROM unnest(string_to_array(host,'.')) part
     WHERE part !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
$$;

CREATE OR REPLACE FUNCTION app.complete_setup_site(ticket text,mail text,secret_hash text,team text,host text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor text:=gen_random_uuid()::text;
 org uuid:=gen_random_uuid();
 client uuid:=gen_random_uuid();
 site uuid:=gen_random_uuid();
BEGIN
 PERFORM FROM app.installation FOR UPDATE;
 IF NOT app.ready() THEN RETURN false; END IF;
 IF (host IS NOT NULL AND NOT app.export_host(host)) OR session_user<>'cf_app' OR length(team) NOT BETWEEN 1 AND 120 OR length(split_part(mail,'@',1)) NOT BETWEEN 1 AND 64
   OR length(mail) NOT BETWEEN 3 AND 254 OR length(secret_hash) NOT BETWEEN 64 AND 512
   THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET setup_hash=NULL,setup_until=NULL
   WHERE operator_id IS NULL AND setup_hash=ticket AND setup_until>extract(epoch FROM clock_timestamp())*1000
     AND NOT paused AND epoch::text=app.config('epoch');
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM auth."user") THEN RAISE insufficient_privilege; END IF;
 INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
 VALUES(actor,split_part(mail,'@',1),mail,false,now(),now());
 INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
 VALUES(gen_random_uuid()::text,actor,'credential',actor,secret_hash,now(),now());
 INSERT INTO app.organization(id,name) VALUES(org,team);
 INSERT INTO app.customer(id,organization_id) VALUES(client,org);
 INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES(actor,org,'owner','all','manage');
 INSERT INTO app.workspace(id,organization_id,customer_id,domain,offline) VALUES(site,org,client,coalesce(host,'garten.example'),host IS NOT NULL);
 INSERT INTO billing.wallet(organization_id) VALUES(org);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'installation','local','jobs','parallel',4),
       (gen_random_uuid(),'workspace',site::text,'jobs','parallel',1),
       (gen_random_uuid(),'person',actor,'jobs','daily',100);
 UPDATE app.installation SET operator_id=actor;
 INSERT INTO app.system_event(at,event,actor,target) VALUES
 (floor(extract(epoch FROM clock_timestamp())*1000),'owner_created',actor,org),
 (floor(extract(epoch FROM clock_timestamp())*1000),CASE WHEN host IS NULL THEN 'sample_created' ELSE 'site_created' END,actor,site);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION app.complete_setup(ticket text,mail text,secret_hash text,team text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.complete_setup_site(ticket,mail,secret_hash,team,NULL)
$$;
GRANT EXECUTE ON FUNCTION app.complete_setup_site(text,text,text,text,text) TO cf_app;

CREATE FUNCTION app.add_offline_site(w uuid,team uuid,host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid; client uuid:=gen_random_uuid(); subject_id text:=app.config('actor');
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
 site:=gen_random_uuid();
 INSERT INTO app.customer(id,organization_id) VALUES(client,team);
 INSERT INTO app.workspace(id,organization_id,customer_id,domain,offline)
 VALUES(site,team,client,host,true);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'workspace',site::text,'jobs','parallel',1);
 INSERT INTO app.system_event(at,event,actor,target)
 VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'site_created',subject_id,site);
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('workspaceId',site);
END $$;
GRANT EXECUTE ON FUNCTION app.add_offline_site(uuid,uuid,text) TO cf_app;
