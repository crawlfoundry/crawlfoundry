-- Archive pauses invitations. Recheck after the organization lock, including code signups.
CREATE FUNCTION app.invitation_open(v app.invitation) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.organization_closure(v.organization_id) IS NULL AND app.person_closure(v.issuer) IS NULL
   AND NOT EXISTS(
     SELECT FROM jsonb_array_elements_text(v.permission->'targets') t(id)
     WHERE CASE v.permission->>'scope'
       WHEN 'customer' THEN EXISTS(SELECT FROM app.closure c WHERE c.organization_id=v.organization_id
         AND c.kind='customer' AND c.target=t.id::uuid::text)
       WHEN 'site' THEN app.closure_state(t.id::uuid) IS NOT NULL
       ELSE false END)
$$;
REVOKE ALL ON FUNCTION app.invitation_open(app.invitation) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Both callers hold the organization lock. Leave the token and its code requirement untouched.
CREATE FUNCTION app.remove_invitation_target(team uuid,kind text,goal uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH affected AS (
   SELECT v.id,jsonb_agg(t.id ORDER BY t.pos) FILTER (WHERE t.id::uuid<>goal) AS remaining
   FROM app.invitation v
   CROSS JOIN LATERAL jsonb_array_elements_text(v.permission->'targets') WITH ORDINALITY t(id,pos)
   WHERE v.organization_id=team AND v.permission->>'scope'=kind
   GROUP BY v.id HAVING bool_or(t.id::uuid=goal)
 ), narrowed AS (
   UPDATE app.invitation v SET permission=jsonb_set(v.permission,'{targets}',a.remaining)
   FROM affected a WHERE v.organization_id=team AND v.id=a.id AND a.remaining IS NOT NULL
 )
 DELETE FROM app.invitation v USING affected a
 WHERE v.organization_id=team AND v.id=a.id AND a.remaining IS NULL
$$;
REVOKE ALL ON FUNCTION app.remove_invitation_target(uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- This private field belongs to the SQL-only export store. Older team files have no proof of scope.
ALTER TABLE app.export_file ADD COLUMN team_access jsonb;
CREATE FUNCTION app.team_export_access(team uuid,area text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('member',app.org_stamp(m),'sites',
   ARRAY(SELECT s.site FROM app.sites(NULL) s WHERE s.org=team ORDER BY s.site))
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor AND m.organization_id=team
 WHERE m.active AND m.level<>'customer' AND (m.role IN ('owner','admin') OR ($2='team.spending' AND m.billing))
   AND coalesce(app.organization_closure(team),'archived')='archived'
$$;
REVOKE ALL ON FUNCTION app.team_export_access(uuid,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('app.protect_invitation()',
     $a$NEW.requires_code:=app.link_copy();$a$,
     $b$IF app.invitation_open(NEW::app.invitation) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 NEW.requires_code:=app.link_copy();$b$),
   ('app.invitation_info(text)',
     $a$v.token_hash=ticket$a$,
     $b$v.token_hash=ticket AND app.invitation_open(v)$b$),
   ('app.join_proven(text,text,text)',
     $a$SELECT * INTO grantor FROM app.membership$a$,
     $b$IF app.invitation_open(v) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT * INTO grantor FROM app.membership$b$),
   ('app.closure_stop(uuid,text,boolean,bigint)',
     $a$DELETE FROM app.invitation v WHERE v.permission->>'scope'='site' AND v.permission->'targets'=jsonb_build_array(w::text);$a$,
     $b$PERFORM app.remove_invitation_target(x.organization_id,'site',w) FROM app.workspace x WHERE x.id=w;$b$),
   ('app.closure_change(uuid,text,integer,jsonb,text)',
     $a$FOREACH w IN ARRAY sites LOOP
     part:=app.closure_stop$a$,
     $b$IF op='delete' AND what='customer' THEN
     PERFORM app.remove_invitation_target(team,'customer',goal);
   END IF;
   FOREACH w IN ARRAY sites LOOP
     part:=app.closure_stop$b$),
   ('app.export_open(uuid,uuid,text,text,text)',
     $a$actor,binding,at,expires_at)$a$,
     $b$actor,binding,at,expires_at,team_access)$b$),
   ('app.export_open(uuid,uuid,text,text,text)',
     $a$at_ms+86400000) RETURNING id INTO made;$a$,
     $b$at_ms+86400000,
     CASE WHEN kind_name IN ('team.spending','team.activity') THEN app.team_export_access(team,kind_name) END)
   RETURNING id INTO made;$b$),
   ('app.export_close(uuid,integer)',
     $a$x.rows IS NULL RETURNING x.* INTO f$a$,
     $b$x.rows IS NULL AND (x.kind NOT IN ('team.spending','team.activity')
     OR x.team_access=app.team_export_access(x.organization_id,x.kind)) RETURNING x.* INTO f$b$),
   -- export_content calls export_find for every part. A person's session may cover more sites.
   ('app.export_find(uuid,uuid,uuid)',
     $a$f.id=file AND f.rows IS NOT NULL$a$,
     $b$f.id=file AND f.rows IS NOT NULL AND (f.kind NOT IN ('team.spending','team.activity')
     OR app.team_export_access(team,f.kind) @> f.team_access)$b$)
 ) edits(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(change.fn::regprocedure),E'\r\n',E'\n');
   change.marker:=replace(change.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,change.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.fn;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;
