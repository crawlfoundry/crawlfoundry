-- Permission is a closed structure. Never trust a list of IDs supplied by
-- the browser, even when the caller can manage every site in the selection.
CREATE FUNCTION app.delegable(m app.membership, permission jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE tier text:=permission->>'role'; area text:=permission->>'scope'; access_level text:=permission->>'level';
 money boolean; admin boolean:=m.role IN ('owner','admin'); ids uuid[]; team uuid:=m.organization_id;
BEGIN
 IF m.active IS NOT TRUE OR m.role IS NULL OR permission IS NULL OR jsonb_typeof(permission)<>'object'
  OR NOT permission ?& ARRAY['role','level','scope','targets','billing']
  OR permission-ARRAY['role','level','scope','targets','billing']<>'{}'::jsonb
  OR jsonb_typeof(permission->'billing')<>'boolean' OR jsonb_typeof(permission->'targets')<>'array'
  OR tier IS NULL OR area IS NULL OR access_level IS NULL
  OR tier NOT IN ('admin','member') OR area NOT IN ('all','customer','site','none') OR access_level NOT IN ('manage','edit','read','customer')
 THEN RETURN false; END IF;
 money:=(permission->>'billing')::boolean;
 SELECT ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(permission->'targets') x) INTO ids;
 IF cardinality(ids)<>jsonb_array_length(permission->'targets') OR cardinality(ids)>100 OR array_position(ids,NULL) IS NOT NULL
   OR (area IN ('all','none'))<>(cardinality(ids)=0) OR (access_level='customer' AND money)
 THEN RETURN false; END IF;
 IF tier='admin' THEN RETURN admin AND area='all' AND access_level='manage' AND money; END IF;
 IF area='none' THEN RETURN admin AND money AND access_level='read'; END IF;
 IF NOT admin AND (m.scope='none' OR m.level<>'manage' OR money OR access_level='manage') THEN RETURN false; END IF;
 IF area='all' THEN RETURN admin OR m.scope='all'; END IF;
 IF area='customer' THEN
  RETURN NOT EXISTS(SELECT FROM unnest(ids) target_id WHERE NOT EXISTS(
   SELECT FROM app.customer c WHERE c.organization_id=team AND c.id=target_id AND c.name IS NOT NULL
    AND (admin OR m.scope='all' OR (m.scope='customer' AND EXISTS(
     SELECT FROM app.assignment a WHERE a.organization_id=team AND a.user_id=m.user_id AND a.target=c.id)))));
 END IF;
 RETURN NOT EXISTS(SELECT FROM unnest(ids) target_id WHERE NOT EXISTS(
   SELECT FROM app.authority(m.user_id,target_id) s WHERE s.org=team AND s.site=target_id AND s.writable));
END $$;

-- A revoked Google binding invalidates any refresh already in flight.
-- It may no longer publish even if the actor still holds another connection.
CREATE FUNCTION data.cancel_google_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.measurement_source SET lease=NULL WHERE id=OLD.source AND lease IS NOT NULL;
 RETURN OLD;
END $$;
CREATE TRIGGER cancel_google_refresh AFTER DELETE ON data.google_binding
 FOR EACH ROW EXECUTE FUNCTION data.cancel_google_refresh();

-- Store the effective before/after access in the history. Order target IDs
-- canonically so reordering a set is a no-op, not an access revocation.
CREATE FUNCTION app.permission_note(p jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT concat_ws('/',p->>'role',p->>'scope',p->>'level',p->>'billing',
    (SELECT string_agg(x::uuid::text,'/' ORDER BY x::uuid) FROM jsonb_array_elements_text(p->'targets') x))
$$;
CREATE FUNCTION app.member_note(m app.membership) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT concat_ws('/',m.role,m.scope,m.level,(m.role IN ('owner','admin') OR m.billing)::text,
    (SELECT string_agg(target::text,'/' ORDER BY target) FROM app.assignment WHERE user_id=m.user_id AND organization_id=m.organization_id))
$$;
CREATE FUNCTION app.recheck_issuer(previous app.membership) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE grantor app.membership; stamp text;
BEGIN
 SELECT * INTO STRICT grantor FROM app.membership WHERE user_id=previous.user_id AND organization_id=previous.organization_id;
 stamp:=app.org_stamp(grantor);
 -- Never resurrect an older link, even when equivalent access is granted again.
 DELETE FROM app.invitation v WHERE v.issuer=previous.user_id AND v.organization_id=previous.organization_id AND
   (v.issuer_stamp IS DISTINCT FROM app.org_stamp(previous) OR app.delegable(grantor,v.permission) IS NOT TRUE);
 UPDATE app.invitation SET issuer_stamp=stamp WHERE issuer=previous.user_id AND organization_id=previous.organization_id;
 DELETE FROM data.google_binding b USING app.google_account a,data.measurement_source s
 WHERE b.account=a.id AND b.source=s.id AND a.organization_id=previous.organization_id AND a.user_id=previous.user_id
   AND NOT a.shared AND NOT EXISTS (
    SELECT FROM app.authority(a.user_id,s.workspace_id) r WHERE r.org=a.organization_id AND r.writable);
 IF FOUND THEN
   UPDATE app.workspace SET revision=revision+1 WHERE organization_id=previous.organization_id;
 END IF;
END $$;

-- Existing membership is deactivated, never deleted, so that foreign keys
-- in the historical ledger and old revoked grants remain verifiable.
CREATE FUNCTION app.assign_member(team uuid, subject_id text, permission jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE previous app.membership;
BEGIN
 SELECT * INTO previous FROM app.membership WHERE user_id=subject_id AND organization_id=team FOR UPDATE;
 IF previous.active IS NOT TRUE THEN
   DELETE FROM app.invitation WHERE issuer=subject_id AND organization_id=team;
 END IF;
 DELETE FROM app.assignment WHERE user_id=subject_id AND organization_id=team
   AND NOT EXISTS (SELECT FROM jsonb_array_elements_text(permission->'targets') x WHERE x::uuid=target);
 INSERT INTO app.membership(user_id,organization_id,role,scope,level,billing)
 VALUES(subject_id,team,permission->>'role',permission->>'scope',permission->>'level',(permission->>'billing')::boolean)
 ON CONFLICT (user_id,organization_id) DO UPDATE SET active=true,
    role=excluded.role,level=excluded.level,scope=excluded.scope,billing=excluded.billing;
 INSERT INTO app.assignment(user_id,organization_id,target)
 SELECT subject_id,team,x::uuid FROM jsonb_array_elements_text(permission->'targets') x
 ON CONFLICT DO NOTHING;
 IF previous.active THEN PERFORM app.recheck_issuer(previous); END IF;
END $$;

CREATE FUNCTION app.membership_command(team uuid, expected text, version integer, cmd jsonb, ticket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; dest app.membership; invite app.invitation;
 op text:=cmd->>'action'; who text; member_id text:=cmd->>'userId'; v jsonb:=cmd->'permission';
 addr text:=cmd->>'email'; event_target text; subject_id text; before_val text; after_val text;
 at_ms bigint; expiry bigint; admin boolean; result jsonb:=jsonb_build_object('organizationId',team);
BEGIN
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 who:=m.user_id;
 admin:=m.role IN ('owner','admin');
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF op IN ('invite','renew','revoke') THEN
   IF NOT admin AND (m.level<>'manage' OR m.scope='none') THEN RAISE insufficient_privilege; END IF;
   IF op<>'invite' THEN
     SELECT * INTO invite FROM app.invitation WHERE id=(cmd->>'invitationId')::uuid AND organization_id=team FOR UPDATE;
     IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
     IF NOT admin AND (invite.issuer<>who OR invite.issuer_stamp<>expected) THEN RAISE insufficient_privilege; END IF;
     addr:=invite.email;
     v:=invite.permission;
   END IF;
   IF op='revoke' THEN
     DELETE FROM app.invitation WHERE id=invite.id;
   ELSE
     IF app.delegable(m,v) IS NOT TRUE OR ticket IS NULL OR ticket !~ '^[0-9a-f]{64}$'
        OR addr IS NULL OR length(addr) NOT BETWEEN 3 AND 254 OR addr<>lower(addr) OR addr !~ '^[^@[:space:]]+@[^@[:space:]]+$'
     THEN RAISE insufficient_privilege; END IF;
     IF EXISTS(SELECT FROM auth."user" u JOIN app.membership b ON b.user_id=u.id AND b.active
         WHERE b.organization_id=team AND lower(u.email)=addr)
        OR (op='invite' AND EXISTS(SELECT FROM app.invitation i WHERE i.organization_id=team AND i.email=addr))
     THEN RETURN jsonb_build_object('error','conflict'); END IF;
     IF op='invite' AND (SELECT count(*) FROM app.invitation i WHERE i.organization_id=team)>=100
     THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
     expiry:=at_ms+604800000;
     IF op='renew' THEN
       UPDATE app.invitation SET token_hash=ticket,issuer=who,issuer_stamp=expected,created_at=at_ms,
         expires_at=expiry,epoch=app.config('epoch')::uuid WHERE id=invite.id;
     ELSE
       INSERT INTO app.invitation(id,organization_id,epoch,issuer,issuer_stamp,token_hash,email,permission,created_at,expires_at)
       VALUES(gen_random_uuid(),team,app.config('epoch')::uuid,who,expected,ticket,addr,v,at_ms,expiry) RETURNING id INTO invite.id;
     END IF;
     result:=result||jsonb_build_object('expiresAt',expiry);
   END IF;
   event_target:=addr; subject_id:=invite.id::text;
   IF op='revoke' THEN before_val:=app.permission_note(v);
   ELSE after_val:=app.permission_note(v); END IF;
 ELSIF op IN ('permissions','remove','leave','transferOwner') THEN
   IF op='leave' THEN member_id:=who;
   ELSIF NOT admin OR member_id IS NULL OR member_id=who THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO dest FROM app.membership WHERE organization_id=team AND user_id=member_id AND active FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
   IF dest.role='owner' THEN RAISE insufficient_privilege; END IF;
   SELECT u.email INTO event_target FROM auth."user" u WHERE u.id=member_id;
   subject_id:=member_id;
   before_val:=app.member_note(dest);
   IF op='transferOwner' THEN
     IF m.role<>'owner' OR dest.role<>'admin' OR cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE insufficient_privilege; END IF;
     UPDATE app.membership SET role='admin',level='manage',scope='all',billing=true WHERE user_id=who AND organization_id=team;
     UPDATE app.membership SET role='owner',level='manage',scope='all',billing=true WHERE user_id=member_id AND organization_id=team;
     PERFORM app.recheck_issuer(m);
     PERFORM app.recheck_issuer(dest);
     after_val:='owner/all/manage/true';
   ELSIF op='permissions' THEN
     IF app.delegable(m,v) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
     after_val:=app.permission_note(v);
     IF before_val=after_val THEN RETURN result; END IF;
     PERFORM app.assign_member(team,member_id,v);
   ELSE
     DELETE FROM app.invitation WHERE issuer=member_id AND organization_id=team;
     DELETE FROM app.assignment WHERE user_id=member_id AND organization_id=team;
     UPDATE app.membership SET active=false,billing=false WHERE user_id=member_id AND organization_id=team;
   END IF;
 ELSE RAISE insufficient_privilege; END IF;
 PERFORM app.org_event(team,op,who,subject_id,event_target,before_val,after_val);
 RETURN result;
END $$;
GRANT EXECUTE ON FUNCTION app.membership_command(uuid,text,integer,jsonb,text) TO cf_app;
