-- Every command on a website holds the website and then checks its organization for each row that
-- names it (FOR KEY SHARE of a foreign key). FOR UPDATE on the organization refuses that check, so
-- a release and such a command waited for each other in a circle. FOR NO KEY UPDATE still keeps out
-- every other change of the organization, its members and its customers, and lets the check pass.
-- The order stays the one of app.lock_org: first the organization, then the website.
DO $$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
  ('app.change_report_release(uuid,uuid,integer,integer,text,boolean)'::regprocedure,
   ' info:=app.org_info(team);
 manager:=app.lock_org(team,info->>''accessRevision'',(info->>''revision'')::int);
 IF manager.user_id IS NULL THEN RETURN ''conflict''; END IF;
 PERFORM app.lock_module(w,''reports'');
',' PERFORM FROM app.organization WHERE id=team FOR NO KEY UPDATE;
 -- Session, membership and website. It asks again whether they still allow a change.
 PERFORM app.lock_module(w,''reports'');
 IF app.report_manager(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
'),
  ('app.change_report_release(uuid,uuid,integer,integer,text,boolean)'::regprocedure,
   ' info jsonb; manager app.membership;
',''),
  -- Leaving with the own account only has to keep the owner of each organization. Every handover
  -- locks the organization itself. The person stays FOR UPDATE: a new membership is only known by
  -- its reference to the person, and it could make them the owner of one more organization.
  ('app.account_closure(jsonb,text)'::regprocedure,
   'ORDER BY o.id FOR UPDATE;','ORDER BY o.id FOR NO KEY UPDATE;')
 ) steps(target,place,replacement) LOOP
   source:=pg_get_functiondef(step.target);
   IF cardinality(string_to_array(source,step.place)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',step.target;
   END IF;
   EXECUTE replace(source,step.place,step.replacement);
 END LOOP;
END $$;
