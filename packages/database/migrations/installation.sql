-- Only the offline controller may issue a setup ticket. The web role can consume it once.
REVOKE INSERT,UPDATE,DELETE ON auth."user",auth.account FROM cf_auth;
REVOKE ALL ON auth.verification FROM cf_auth;

CREATE FUNCTION app.needs_setup() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND NOT EXISTS (SELECT FROM auth."user")
   AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NULL)
$$;

CREATE FUNCTION app.valid_setup(ticket text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.needs_setup() AND EXISTS(SELECT FROM app.installation
   WHERE setup_hash=ticket AND setup_until>extract(epoch FROM statement_timestamp())*1000)
$$;

CREATE FUNCTION app.complete_setup(ticket text,mail text,secret_hash text,team text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor text:=gen_random_uuid()::text;
 org uuid:=gen_random_uuid();
 client uuid:=gen_random_uuid();
 site uuid:=gen_random_uuid();
BEGIN
 PERFORM FROM app.installation FOR UPDATE;
 IF NOT app.ready() THEN RETURN false; END IF;
 IF session_user<>'cf_app' OR length(team) NOT BETWEEN 1 AND 120 OR length(split_part(mail,'@',1)) NOT BETWEEN 1 AND 64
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
 INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES(site,org,client,'garten.example');
 INSERT INTO billing.wallet(organization_id) VALUES(org);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'installation','local','jobs','parallel',4),
       (gen_random_uuid(),'workspace',site::text,'jobs','parallel',1),
       (gen_random_uuid(),'person',actor,'jobs','daily',100);
 UPDATE app.installation SET operator_id=actor;
 INSERT INTO app.system_event(at,event,actor,target) VALUES
 (floor(extract(epoch FROM clock_timestamp())*1000),'owner_created',actor,org),
 (floor(extract(epoch FROM clock_timestamp())*1000),'sample_created',actor,site);
 RETURN true;
END $$;

CREATE FUNCTION app.beat(fetch_ready boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.service_check(name,seen,ready) VALUES('worker',at_ms,true),('browser',at_ms,fetch_ready)
 ON CONFLICT(name) DO UPDATE SET seen=EXCLUDED.seen,ready=EXCLUDED.ready;
END $$;

CREATE FUNCTION app.operator_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('backupAt',i.backup_at,'verifiedAt',i.verified_at,
  'worker',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='worker'),false),
  'browser',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='browser'),false),
  'events',coalesce((SELECT jsonb_agg(a ORDER BY a.at DESC) FROM
     (SELECT e.event,e.at FROM app.system_event e ORDER BY e.at DESC LIMIT 10) a),'[]'::jsonb))
 FROM app.installation i JOIN app.identity() p ON p.actor=i.operator_id AND p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready()
$$;

GRANT EXECUTE ON FUNCTION app.needs_setup(),app.valid_setup(text),app.complete_setup(text,text,text,text),
 app.operator_status() TO cf_app;
GRANT EXECUTE ON FUNCTION app.beat(boolean) TO cf_worker;

-- Sign-in and a concurrent restore must serialize even when a session is being issued.
CREATE FUNCTION app.login_allowed() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_auth' AND EXISTS(SELECT FROM app.installation i WHERE NOT paused
 AND i.epoch::text=app.config('epoch')
 AND encode(sha256(convert_to(i.policy,'UTF8')),'hex')=app.config('policy_hash'))
$$;
CREATE FUNCTION app.enforce_session() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 PERFORM FROM app.installation FOR SHARE;
 IF NOT app.login_allowed() THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER login_epoch BEFORE INSERT OR UPDATE ON auth.session FOR EACH ROW EXECUTE FUNCTION app.enforce_session();
GRANT USAGE ON SCHEMA app,cf_schema TO cf_auth;
GRANT EXECUTE ON FUNCTION app.login_allowed() TO cf_auth;
GRANT SELECT ON cf_schema.change TO cf_auth;

-- A replacement membership must never reactivate a previously issued credential.
CREATE FUNCTION app.invalidate_grants() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='installation' THEN
   IF NEW.policy IS DISTINCT FROM OLD.policy OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
     UPDATE app.access_grant SET revoked=true WHERE NOT revoked;
   END IF;
 ELSIF TG_TABLE_NAME='workspace' THEN
   UPDATE app.access_grant SET revoked=true WHERE workspace_id=OLD.id AND NOT revoked;
 ELSE
   UPDATE app.access_grant SET revoked=true WHERE user_id=coalesce(NEW.user_id,OLD.user_id)
     AND organization_id=coalesce(NEW.organization_id,OLD.organization_id) AND NOT revoked;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER invalidate_membership AFTER UPDATE OF active,role,scope,level ON app.membership
 FOR EACH ROW WHEN ((OLD.active,OLD.role,OLD.scope,OLD.level) IS DISTINCT FROM (NEW.active,NEW.role,NEW.scope,NEW.level))
 EXECUTE FUNCTION app.invalidate_grants();
CREATE TRIGGER invalidate_assignment AFTER DELETE OR INSERT ON app.assignment FOR EACH ROW EXECUTE FUNCTION app.invalidate_grants();
CREATE TRIGGER invalidate_workspace AFTER UPDATE OF domain,customer_id,organization_id ON app.workspace
 FOR EACH ROW EXECUTE FUNCTION app.invalidate_grants();
CREATE TRIGGER invalidate_rules AFTER UPDATE OF policy,enabled ON app.installation FOR EACH ROW EXECUTE FUNCTION app.invalidate_grants();
