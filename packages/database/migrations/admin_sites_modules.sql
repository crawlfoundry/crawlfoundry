-- Admins do everything except deciding about the owner and other admins
-- (docs/public/account.md). Two leftovers still asked for the owner: registering a
-- website that takes uploads and switching the modules of the organization.
CREATE FUNCTION app.lock_administration(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 IF NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=app.config('actor')
   AND m.organization_id=app.config('org')::uuid AND m.active AND m.role IN ('owner','admin'))
 THEN RAISE insufficient_privilege; END IF;
END $$;
REVOKE ALL ON FUNCTION app.lock_administration(uuid) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE step text[]; source text; target regprocedure;
BEGIN
 FOREACH step SLICE 1 IN ARRAY ARRAY[
  -- "owner" tells the page who may switch the modules of the organization.
  ['app.module_settings(uuid)',$a$'owner',m.role='owner'$a$,$b$'owner',m.role IN ('owner','admin')$b$],
  ['app.toggle_module(uuid,text,boolean,boolean,integer)','PERFORM app.lock_management(w,NOT system_wide);',
   'IF system_wide THEN PERFORM app.lock_management(w,false); ELSE PERFORM app.lock_administration(w); END IF;'],
  ['app.add_offline_site(uuid,uuid,text)',$a$ OR app.preferences(w)->>'owner' IS DISTINCT FROM 'true'$a$,''],
  ['app.add_offline_site(uuid,uuid,text)','PERFORM app.lock_management(w,true);','PERFORM app.lock_administration(w);'],
  -- Admins reach every website, whatever scope their membership still names.
  ['app.add_offline_site(uuid,uuid,text)',$a$user_id=subject_id AND scope='all'$a$,$b$user_id=subject_id AND role IN ('owner','admin')$b$]
 ] LOOP
  target:=step[1]::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step[2]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,step[2],step[3]);
 END LOOP;
END $$;
