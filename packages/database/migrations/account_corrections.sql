-- A blocked person must not come back through an invitation of their own, and
-- what an owner allows meanwhile has to count once the account is open again.

-- Earlier addresses of an account. Deleting the account clears the history of
-- the time in which each address belonged to it.
ALTER TABLE app.account_state ADD COLUMN former_emails jsonb NOT NULL DEFAULT '[]';

-- What the organization allows this person. While the account is blocked the
-- limit itself stays at zero and the allowance waits in account_state.
CREATE FUNCTION billing.member_allowance(team uuid, who text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT (s.allowances->>billing.member_subject(team,who))::integer FROM app.account_state s
   WHERE s.user_id=who AND s.blocked_at IS NOT NULL),(SELECT maximum FROM billing.member_state(team,who,0)))
$$;
REVOKE ALL ON FUNCTION billing.member_allowance(uuid,text) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE
 patch jsonb; source text; target regprocedure; step jsonb;
 patches constant jsonb:=jsonb_build_array(
  jsonb_build_object('name','app.invitation_info(text)','steps',jsonb_build_array(jsonb_build_array(
   'ELSE issuer.active IS TRUE AND','ELSE issuer.active IS TRUE AND app.account_open(v.issuer) AND'))),
  jsonb_build_object('name','app.join_organization(text,text,text)','steps',jsonb_build_array(jsonb_build_array(
   'ELSIF grantor.user_id IS NULL OR','ELSIF grantor.user_id IS NULL OR NOT app.account_open(v.issuer) OR'))),
  -- Organizations before people, in the order every membership command uses.
  jsonb_build_object('name','app.operator_change(text,integer,text,text,text)','steps',jsonb_build_array(
   jsonb_build_array(' s:=app.operator_target(person);',$b$ IF op='block' THEN
   PERFORM FROM app.organization WHERE id IN (SELECT organization_id FROM app.membership WHERE user_id=person) ORDER BY id FOR UPDATE;
 END IF;
 s:=app.operator_target(person);$b$),
   jsonb_build_array('   UPDATE app.account_state SET blocked_at=at_ms,',$b$   PERFORM app.org_event(v.organization_id,'revoke',who,v.id::text,v.email,app.permission_note(v.permission),NULL)
    FROM app.invitation v WHERE v.issuer=person ORDER BY v.id;
   DELETE FROM app.invitation WHERE issuer=person;
   UPDATE app.account_state SET blocked_at=at_ms,$b$))),
  -- The row lock makes a change and a block of the same person wait for each other.
  jsonb_build_object('name','billing.member_limit(uuid,text,integer)','steps',jsonb_build_array(jsonb_build_array(
   $a$IF ceiling_cents IS NULL OR ceiling_cents<0 THEN RAISE check_violation; END IF;$a$,
   $b$IF ceiling_cents IS NULL OR ceiling_cents<0 THEN RAISE check_violation; END IF;
 PERFORM FROM app.account_state WHERE user_id=who FOR UPDATE;
 UPDATE app.account_state SET allowances=allowances||jsonb_build_object(billing.member_subject(team,who),ceiling_cents)
  WHERE user_id=who AND blocked_at IS NOT NULL;$b$))),
  jsonb_build_object('name','app.set_spending(uuid,text,integer,text,integer)','steps',jsonb_build_array(jsonb_build_array(
   'prior:=(SELECT s.maximum FROM billing.member_state(team,member_id,at_ms) s);','prior:=billing.member_allowance(team,member_id);'))),
  jsonb_build_object('name','app.org_team(uuid)','steps',jsonb_build_array(jsonb_build_array(
   '(SELECT app.spending(s.maximum) FROM billing.member_state(team,m.user_id,p.at_ms) s)',
   'app.spending(billing.member_allowance(team,m.user_id))'))),
  jsonb_build_object('name','app.confirm_email(text)','steps',jsonb_build_array(jsonb_build_array(
   ' DELETE FROM app.email_change WHERE user_id=person;',$b$ DELETE FROM app.email_change WHERE user_id=person;
 INSERT INTO app.account_state(user_id) VALUES(person) ON CONFLICT DO NOTHING;
 UPDATE app.account_state SET former_emails=former_emails||jsonb_build_array(jsonb_build_object(
   'email',lower(previous),'until',floor(extract(epoch FROM clock_timestamp())*1000)::bigint)) WHERE user_id=person;$b$))),
  jsonb_build_object('name','app.operator_delete(text,integer,text,text)','steps',jsonb_build_array(
   jsonb_build_array(' UPDATE app.organization_event SET target=gone WHERE lower(target)=mail;',
    $b$ UPDATE app.organization_event SET target=gone WHERE lower(target)=mail;
 UPDATE app.organization_event e SET target=gone FROM jsonb_to_recordset(s.former_emails) AS f(email text,"until" bigint)
  WHERE lower(e.target)=f.email AND e.at<=f."until";$b$),
   jsonb_build_array('allowances=NULL,last_login_at=NULL,',$b$allowances=NULL,last_login_at=NULL,former_emails='[]',$b$))),
  -- An operator's invitation stays valid when the website changes its customer.
  jsonb_build_object('name','app.move_customer(uuid,text,integer,uuid,uuid,uuid,jsonb)','steps',jsonb_build_array(jsonb_build_array(
   $a$i.permission->>'scope'='site'$a$,$b$i.permission->>'scope'='site' AND app.operator_invitation(i) IS NOT TRUE$b$))));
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
