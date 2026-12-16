ALTER TABLE app.invitation FORCE ROW LEVEL SECURITY;
ALTER TABLE app.organization_event FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.invitation TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON app.organization_event TO cf_migrate USING (true) WITH CHECK(true);

-- Membership is independent of access to an SEO workspace. A billing-only
-- user can navigate their own organization without ever binding a website.
CREATE FUNCTION app.org_stamp(m app.membership) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(i.epoch,i.policy,m.organization_id,m.user_id,m.incarnation,
    m.revision,m.role,m.level,m.scope,m.billing)::text,'UTF8')),'hex') FROM app.installation i WHERE i.enabled AND m.active
$$;
CREATE FUNCTION app.org_info(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',o.id,'name',o.name,'accessRevision',app.org_stamp(m),'revision',o.revision,
   'role',m.role,'scope',m.scope,'level',m.level,'billing',m.role IN ('owner','admin') OR m.billing,
   'solo',NOT EXISTS(SELECT FROM app.membership other WHERE other.organization_id=team AND other.user_id<>m.user_id AND other.active))
 FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active
 JOIN app.organization o ON o.id=m.organization_id
 WHERE p.granted_site IS NULL AND o.id=team AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;
CREATE FUNCTION app.directory() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizations',
   coalesce((SELECT jsonb_agg(app.org_info(m.organization_id) ORDER BY m.organization_id)
     FROM app.membership m WHERE m.user_id=p.actor AND m.active AND i.enabled),'[]'::jsonb),
   'operator',coalesce(i.operator_id=p.actor,false),
   'canCreate',i.enabled AND i.allow_organizations AND (i.operator_id IS NOT DISTINCT FROM p.actor OR
     EXISTS(SELECT FROM app.membership m WHERE m.user_id=p.actor AND m.active)))
 FROM app.identity() p CROSS JOIN app.installation i WHERE p.granted_site IS NULL
$$;
CREATE FUNCTION app.org_view(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH mine AS (SELECT m.* FROM app.membership m JOIN app.identity() p ON m.user_id=p.actor
     WHERE p.granted_site IS NULL AND m.organization_id=team AND m.active),
 visible AS (SELECT s.site,s.domain,c.id AS client FROM app.sites(NULL) s
   LEFT JOIN app.customer c ON c.organization_id=s.org AND c.id=s.customer AND c.name IS NOT NULL WHERE s.org=team)
 SELECT jsonb_build_object('organization',app.org_info(team),
  'customers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) ORDER BY c.name,c.id)
    FROM app.customer c WHERE c.organization_id=team AND c.name IS NOT NULL
    AND (m.role IN ('owner','admin') OR (m.level<>'customer' AND (m.scope='all' OR
       (m.scope='customer' AND EXISTS(SELECT FROM app.assignment a WHERE a.organization_id=team AND a.user_id=m.user_id AND a.target=c.id))
       OR EXISTS(SELECT FROM visible s WHERE s.client=c.id))))),'[]'::jsonb),
  'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',s.site,'domain',s.domain,'customerId',s.client)
     ORDER BY s.domain,s.site) FROM visible s),'[]'::jsonb))
 FROM mine m WHERE app.org_info(team) IS NOT NULL
$$;
CREATE FUNCTION app.org_team(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH mine AS (SELECT p.actor,m.role IN ('owner','admin') AS admin,m.level='manage' AND m.scope<>'none' AS manager
 FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active
 WHERE p.granted_site IS NULL AND m.organization_id=team AND (m.role<>'member' OR m.level<>'customer'))
 SELECT app.org_view(team)||jsonb_build_object(
   'members',(SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'email',u.email,'role',m.role,
    'scope',m.scope,'level',m.level,'billing',m.role<>'member' OR m.billing,
    'targets',coalesce((SELECT jsonb_agg(a.target ORDER BY a.target) FROM app.assignment a
      WHERE a.user_id=m.user_id AND a.organization_id=team),'[]'::jsonb),
    'lastActiveAt',greatest((SELECT max(e.at) FROM app.organization_event e WHERE e.actor=m.user_id AND e.organization_id=team),
      (SELECT max(j.created_at) FROM jobs.operation j WHERE j.actor=m.user_id AND j.organization_id=team)))
    ORDER BY m.role='owner' DESC,u.name,u.id) FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
    WHERE m.organization_id=team AND m.active AND (p.admin OR p.actor=m.user_id)),
   'invitations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'email',v.email,'permission',v.permission,
       'createdAt',v.created_at,'expiresAt',v.expires_at) ORDER BY v.created_at DESC,v.id)
      FROM app.invitation v WHERE v.organization_id=team AND v.epoch=app.config('epoch')::uuid
       AND (p.admin OR (p.manager AND v.issuer=p.actor AND v.issuer_stamp=app.org_info(team)->>'accessRevision'))),'[]'::jsonb))
 FROM mine p
$$;
CREATE FUNCTION app.org_history(team uuid,page integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH items AS (
   SELECT e.*,u.name FROM app.organization_event e JOIN auth."user" u ON e.actor=u.id
   WHERE e.organization_id=team AND page BETWEEN 1 AND 10000
   AND app.org_info(team)->>'role' IN ('owner','admin')
   ORDER BY e.at DESC,e.id OFFSET ((page-1)*100) LIMIT 101
 )
 SELECT jsonb_build_object('events',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'action',e.action,
   'actor',e.name,'target',e.target,'at',e.at,'before',e.before,'after',e.after) ORDER BY e.at DESC,e.id)
   FROM (SELECT * FROM items ORDER BY at DESC,id LIMIT 100) e),'[]'::jsonb),'more',(SELECT count(*)>100 FROM items))
 WHERE app.org_info(team)->>'role' IN ('owner','admin')
$$;
GRANT EXECUTE ON FUNCTION app.directory(),app.org_info(uuid),app.org_view(uuid),app.org_team(uuid),app.org_history(uuid,integer) TO cf_app;

-- An organization's revision orders changes to its directory. Access stamps
-- change independently so saving a customer's name does not discard drafts.
CREATE FUNCTION app.org_event(team uuid, op text, who text, entity text, label text, old_value text, new_value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,before,after)
 VALUES(team,floor(extract(epoch FROM clock_timestamp())*1000),op,who,entity,left(label,254),left(old_value,8192),left(new_value,8192));
 UPDATE app.organization SET revision=revision+1 WHERE id=team;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE FUNCTION app.lock_org(team uuid,expected text,version integer) RETURNS app.membership
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; current_version integer; who text;
BEGIN
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM app.membership WHERE user_id=who AND organization_id=team AND active)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT revision INTO current_version FROM app.organization WHERE id=team FOR UPDATE;
 SELECT * INTO m FROM app.membership WHERE user_id=who AND organization_id=team AND active FOR UPDATE;
 IF NOT FOUND OR expected IS NULL OR app.org_stamp(m) IS DISTINCT FROM expected OR NOT EXISTS(
   SELECT FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp()
 ) THEN RAISE insufficient_privilege; END IF;
 IF current_version IS DISTINCT FROM version THEN RETURN NULL; END IF;
 RETURN m;
END $$;
