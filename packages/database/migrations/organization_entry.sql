-- Leaving one's last organization does not suspend a confirmed local account.
-- A paused installation has no identity, and a quarantined password is NULL.
CREATE FUNCTION app.has_login(who text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM auth.account a WHERE a."userId"=who AND a."providerId"='credential'
   AND a."accountId"=who AND a.password IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION app.has_login(text) FROM PUBLIC;

-- Reuse the resolved session and membership in the directory instead of
-- authenticating separately for each organization on every live revision.
CREATE FUNCTION app.org_card(m app.membership,o app.organization) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',o.id,'name',o.name,'accessRevision',app.org_stamp(m),'revision',o.revision,
   'role',m.role,'scope',m.scope,'level',m.level,'billing',m.role IN ('owner','admin') OR m.billing,
   'solo',NOT EXISTS(SELECT FROM app.membership other WHERE other.organization_id=o.id AND other.user_id<>m.user_id AND other.active))
$$;
REVOKE ALL ON FUNCTION app.org_card(app.membership,app.organization) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.org_info(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.org_card(m,o)
 FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active
 JOIN app.organization o ON o.id=m.organization_id
 WHERE p.granted_site IS NULL AND o.id=team AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;

CREATE OR REPLACE FUNCTION app.directory() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizations',coalesce(d.items,'[]'::jsonb),
   'operator',coalesce(i.operator_id=p.actor,false),
   'canCreate',i.enabled AND i.allow_organizations AND app.has_login(p.actor),
   'moduleStamp',encode(sha256(convert_to(jsonb_build_array(i.modules_version,d.versions)::text,'UTF8')),'hex'),
   'tools',ARRAY(SELECT feature FROM unnest(app.features()) feature
     WHERE feature IN ('visibility','backlinks') AND NOT feature=ANY(i.disabled_modules)
       AND i.enabled AND i.allow_organizations AND app.has_login(p.actor)
       AND NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=p.actor AND m.active)))
 FROM app.identity() p CROSS JOIN app.installation i
 CROSS JOIN LATERAL (
   SELECT jsonb_agg(app.org_card(m,o) ORDER BY o.id) AS items,
     jsonb_agg(o.modules_version ORDER BY o.id) AS versions
   FROM app.membership m JOIN app.organization o ON o.id=m.organization_id
   WHERE m.user_id=p.actor AND m.active AND i.enabled AND (m.scope<>'none' OR m.billing OR m.role<>'member')
 ) d WHERE p.granted_site IS NULL
$$;

CREATE OR REPLACE FUNCTION app.create_org(label text,host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=(SELECT actor FROM app.identity() WHERE granted_site IS NULL); team uuid:=gen_random_uuid(); w uuid;
BEGIN
 IF who IS NULL OR label IS NULL OR length(label) NOT BETWEEN 1 AND 120 OR label~'[[:cntrl:]]'
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation WHERE enabled AND allow_organizations FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth."user" WHERE id=who FOR NO KEY UPDATE;
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF app.has_login(who) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM app.membership WHERE user_id=who AND role='owner' AND active)>=100
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.organization(id,name) VALUES(team,label);
 INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES(who,team,'owner','all','manage');
 INSERT INTO billing.wallet(organization_id) VALUES(team);
 w:=app.make_org_site(team,host);
 PERFORM app.org_event(team,'created',who,team::text,label,NULL,NULL);
 PERFORM app.org_event(team,'addSite',who,w::text,host,NULL,NULL);
 RETURN jsonb_build_object('organizationId',team,'workspaceId',w);
END $$;

CREATE OR REPLACE FUNCTION app.organization_creation(allowed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=(SELECT actor FROM app.identity() WHERE granted_site IS NULL);
BEGIN
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET allow_organizations=allowed WHERE enabled AND operator_id=who;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN allowed;
END $$;
