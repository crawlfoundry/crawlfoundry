-- Only a digest of a random one-use link is stored. The link proves
-- possession for a new identity, never ownership of an existing account.
CREATE FUNCTION app.invitation_info(ticket text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organization',o.name,'email',v.email,'expiresAt',v.expires_at,'permission',v.permission-'targets',
    'mode',CASE WHEN p.actor IS NOT NULL AND u.id IS DISTINCT FROM p.actor THEN 'switch'
      WHEN u.id IS NULL THEN 'register' WHEN p.actor IS NULL THEN 'login'
      WHEN EXISTS(SELECT FROM app.membership a WHERE a.organization_id=v.organization_id AND a.user_id=p.actor AND a.active)
      THEN 'member' ELSE 'accept' END)
 FROM app.invitation v JOIN app.organization o ON o.id=v.organization_id
 JOIN app.membership issuer ON issuer.organization_id=v.organization_id AND issuer.user_id=v.issuer AND issuer.active
 LEFT JOIN auth."user" u ON lower(u.email)=v.email
 LEFT JOIN app.identity() p ON p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready() AND v.epoch=app.config('epoch')::uuid AND v.token_hash=ticket
   AND (app.config('credential') IS NULL OR p.actor IS NOT NULL)
   AND v.expires_at>extract(epoch FROM statement_timestamp())*1000
   AND v.issuer_stamp=app.org_stamp(issuer.*) AND app.delegable(issuer.*,v.permission)
$$;
CREATE FUNCTION app.join_organization(ticket text,display_name text,credential_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v app.invitation; grantor app.membership; subject_id text; team uuid; registered boolean:=credential_hash IS NOT NULL;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR (registered AND app.config('credential') IS NOT NULL)
 THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO team FROM app.invitation WHERE token_hash=ticket AND epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT registered THEN
   SELECT p.actor INTO subject_id FROM app.identity() p WHERE p.granted_site IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=subject_id FOR SHARE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 SELECT * INTO v FROM app.invitation WHERE token_hash=ticket AND organization_id=team AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO grantor FROM app.membership WHERE organization_id=team AND user_id=v.issuer AND active FOR SHARE;
 IF NOT FOUND OR app.org_stamp(grantor) IS DISTINCT FROM v.issuer_stamp OR app.delegable(grantor,v.permission) IS NOT TRUE
 THEN RETURN NULL; END IF;
 -- Serialize two registrations for the same address made with different invitations.
 PERFORM pg_advisory_xact_lock(hashtext('cf.invitation'),hashtext(v.email));
 IF v.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN NULL; END IF;
 IF registered THEN
   IF length(credential_hash) NOT BETWEEN 64 AND 512 OR display_name IS NULL OR length(display_name) NOT BETWEEN 1 AND 120
      OR display_name ~ '[[:cntrl:]]' THEN RAISE insufficient_privilege; END IF;
   IF EXISTS(SELECT FROM auth."user" WHERE lower(email)=v.email) THEN RETURN NULL; END IF;
   subject_id:=gen_random_uuid()::text;
   INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
   VALUES(subject_id,display_name,v.email,false,now(),now()) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN NULL; END IF;
   INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
   VALUES(gen_random_uuid()::text,subject_id,'credential',subject_id,credential_hash,now(),now());
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'person',subject_id,'jobs','daily',100);
 ELSE
   PERFORM FROM auth."user" u JOIN auth.session s ON s."userId"=u.id
    WHERE u.id=subject_id AND lower(u.email)=v.email AND s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">clock_timestamp();
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   IF EXISTS(SELECT FROM app.membership WHERE organization_id=team AND user_id=subject_id AND active)
    THEN RETURN NULL; END IF;
 END IF;
 DELETE FROM app.invitation WHERE id=v.id;
 PERFORM app.assign_member(team,subject_id,v.permission);
 PERFORM app.org_event(team,'join',subject_id,subject_id,v.email,NULL,app.permission_note(v.permission));
 RETURN jsonb_build_object('organizationId',team);
END $$;
GRANT EXECUTE ON FUNCTION app.invitation_info(text),app.join_organization(text,text,text) TO cf_app;
