-- Only the owner decides who is an admin. Admins cannot appoint, change or
-- remove each other, so nobody can push the others out of an organization.
-- Leaving stays possible for every admin. An open admin invitation issued by
-- an admin stops working until the owner renews it.
DO $$
DECLARE
 patch jsonb; source text; target regprocedure; step jsonb;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_object('name','app.delegable(app.membership,jsonb)','steps',jsonb_build_array(jsonb_build_array(
   $a$IF tier='admin' THEN RETURN admin AND$a$,$b$IF tier='admin' THEN RETURN m.role='owner' AND$b$))),
  jsonb_build_object('name','app.membership_command(uuid,text,integer,jsonb,text)','steps',jsonb_build_array(
   jsonb_build_array($a$IF dest.role='owner' THEN RAISE insufficient_privilege; END IF;$a$,
    $b$IF dest.role='owner' OR (dest.role='admin' AND op<>'leave' AND m.role<>'owner') THEN RAISE insufficient_privilege; END IF;$b$),
   jsonb_build_array($a$     addr:=invite.email;$a$,
    $b$     IF invite.permission->>'role'='admin' AND m.role<>'owner' THEN RAISE insufficient_privilege; END IF;
     addr:=invite.email;$b$))),
  -- Without a session the preview never tells whether the address has an account.
  jsonb_build_object('name','app.invitation_info(text)','steps',jsonb_build_array(jsonb_build_array(
   $a$WHEN u.id IS NULL THEN 'register' WHEN p.actor IS NULL THEN 'login'$a$,$b$WHEN p.actor IS NULL THEN 'guest'$b$))));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>'name')::regprocedure;
  source:=pg_get_functiondef(target);
  FOR step IN SELECT value FROM jsonb_array_elements(patch->'steps') LOOP
   IF cardinality(string_to_array(source,step->>0))<>2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
   END IF;
   source:=replace(source,step->>0,step->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;
