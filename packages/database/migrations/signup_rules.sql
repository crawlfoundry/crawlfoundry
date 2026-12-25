-- The final deletion of a person also removes what registration.sql, second_factor.sql and
-- welcome_live.sql know about them, whoever asked for it. Until now only the operator's way did.
DO $$
DECLARE
 patch jsonb; source text; target regprocedure;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_array('app.operator_delete(text,integer,text,text)',
   E' PERFORM app.forget_signin(person,mail);\n',''),
  jsonb_build_array('app.forget_person(text,text)',
   E' SELECT lower(u.email) INTO STRICT mail FROM auth."user" u WHERE u.id=person;\n',
   E' SELECT lower(u.email) INTO STRICT mail FROM auth."user" u WHERE u.id=person;\n PERFORM app.forget_signin(person,mail);\n'));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,patch->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,patch->>1,patch->>2);
 END LOOP;
END $$;

-- Deletion rules of the tables from registration.sql, second_factor.sql and welcome_live.sql.
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,NULL,v.organization,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'app.signup_request','shared',NULL,'expires after 7 days, at once with the account'),
 (2,'app.attempt_limit','shared',NULL,'expires'),
 (3,'billing.welcome_address','shared',NULL,'only a hash of the address, expires'),
 (4,'auth.twoFactor','shared',NULL,'at once with the account'),
 (5,'billing.free_audit','keep','organization_id=$1','the one free audit, identifiers only')) v(n,relation,mode,organization,note);
