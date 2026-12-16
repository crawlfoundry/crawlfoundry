-- An operator may turn a module off for everyone. An owner can only
-- narrow that set. Reader credentials do not inherit interactive features.
CREATE FUNCTION app.features() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ARRAY['keywords'] $$;

CREATE FUNCTION app.module_settings(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'owner',m.role='owner','operator',coalesce(i.operator_id=m.user_id,false),
   'installation',ARRAY(SELECT name FROM unnest(app.features()) name WHERE NOT name=ANY(i.disabled_modules)),
   'organization',ARRAY(SELECT name FROM unnest(app.features()) name WHERE NOT name=ANY(o.disabled_modules)),
   'installationVersion',i.modules_version,'organizationVersion',o.modules_version)
 FROM app.organization o JOIN app.membership m ON m.organization_id=o.id CROSS JOIN app.installation i
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND o.id=app.config('org')::uuid AND m.user_id=app.config('actor') AND m.active AND app.permits(w,false)
$$;
CREATE FUNCTION app.module_site(feature text,writing boolean) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.config('site')::uuid FROM app.organization o CROSS JOIN app.installation i
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND o.id=app.config('org')::uuid AND feature=ANY(app.features()) AND NOT feature=ANY(i.disabled_modules||o.disabled_modules)
   AND app.permits(app.config('site')::uuid,writing)
$$;
CREATE FUNCTION app.lock_module(w uuid,feature text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor');
BEGIN
 IF app.module_site(feature,true) IS DISTINCT FROM w OR w IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(app.config('org')));
 PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=subject AND m.organization_id=app.config('org')::uuid AND m.active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND OR app.module_site(feature,true) IS DISTINCT FROM w OR NOT EXISTS(
   SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">clock_timestamp()
 ) THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE FUNCTION app.toggle_module(w uuid,feature text,system_wide boolean,enable boolean,expected integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid;
BEGIN
 IF app.permits(w,true) IS NOT TRUE OR NOT coalesce(feature=ANY(app.features()),false)
     OR enable IS NULL OR system_wide IS NULL THEN RAISE insufficient_privilege; END IF;
 IF system_wide THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.modules'));
 ELSE
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
   PERFORM pg_advisory_xact_lock(hashtext('cf.modules'),hashtext(team::text));
   PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 END IF;
 PERFORM app.lock_management(w,NOT system_wide);
 IF system_wide THEN
   IF NOT EXISTS(SELECT FROM app.installation WHERE operator_id=app.config('actor')) THEN RAISE insufficient_privilege; END IF;
   UPDATE app.installation SET modules_version=modules_version+1,disabled_modules=array_remove(disabled_modules,feature)
       || CASE WHEN enable THEN '{}'::text[] ELSE ARRAY[feature] END
    WHERE modules_version=expected AND operator_id=app.config('actor');
 ELSE
   UPDATE app.organization SET modules_version=modules_version+1,disabled_modules=array_remove(disabled_modules,feature)
       || CASE WHEN enable THEN '{}'::text[] ELSE ARRAY[feature] END
    WHERE id=team AND modules_version=expected;
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE system_wide OR organization_id=team;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),
   CASE WHEN enable THEN 'module_enabled' ELSE 'module_disabled' END,app.config('actor'),CASE WHEN NOT system_wide THEN team END);
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION app.module_settings(uuid),app.module_site(text,boolean),app.lock_module(uuid,text),
 app.toggle_module(uuid,text,boolean,boolean,integer) TO cf_app;
