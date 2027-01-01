-- Keep the owner's full log. Programs see only calls in their current scope.
CREATE OR REPLACE FUNCTION app.connection_activity(team uuid,key_id uuid,since bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_self(team,key_id,false);
BEGIN
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL)
 THEN RETURN NULL; END IF;
 RETURN (WITH visible AS MATERIALIZED (
   SELECT t.grant_id,t.workspace_id FROM app.connection_scope(key_id) t
   CROSS JOIN LATERAL app.authority(who,t.workspace_id) a
   WHERE a.org=team AND a.customer=t.customer_id
 ), calls AS (
   SELECT x.* FROM app.grant_call x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.at>=since
     AND (app.channel()='app' OR (x.workspace_id IS NULL AND x.grant_id=key_id)
       OR (x.grant_id,x.workspace_id) IN (SELECT grant_id,workspace_id FROM visible))
 )
 SELECT jsonb_build_object('id',key_id,
   'events',coalesce((SELECT jsonb_agg(jsonb_build_object('at',e.at,'event',e.event) ORDER BY e.at DESC,e.id)
     FROM (SELECT x.at,x.id,x.event FROM app.system_event x WHERE x.target=key_id AND x.at>=since
       AND x.event IN ('grant_created','grant_changed','grant_revoked') ORDER BY x.at DESC,x.id LIMIT 200) e),'[]'),
   'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('at',c.at,'siteId',c.workspace_id,'area',c.area,'right',c.need,
       'capability',c.capability,'outcome',c.outcome,'milliseconds',c.milliseconds,'requestId',c.request_id) ORDER BY c.at DESC,c.id)
     FROM (SELECT * FROM calls WHERE need<>'read' ORDER BY at DESC,id LIMIT 200) c),'[]'),
   'reads',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'count',d.n) ORDER BY d.day DESC)
     FROM (SELECT to_char(to_timestamp(at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*) AS n
       FROM calls WHERE need='read' GROUP BY 1) d),'[]')));
END $$;

DO $patch$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.program_team(uuid,text)',
    $a$'name',u.name,'maximumCents'$a$,
    $b$'name',CASE WHEN strpos(u.name,'@')=0 THEN u.name END,'maximumCents'$b$),
   ('app.program_team(uuid,text)',
    $a$ORDER BY u.name,m.incarnation$a$,
    $b$ORDER BY CASE WHEN strpos(u.name,'@')=0 THEN u.name END,m.incarnation$b$),

   -- Recheck after waiting for the website and the grant.
   ('app.connection_change_site(uuid,jsonb)',
    $a$SELECT * INTO site FROM app.workspace WHERE id=w FOR UPDATE;$a$,
    $b$SELECT * INTO site FROM app.workspace WHERE id=w AND organization_id=g.organization_id
   AND customer_id=g.customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.access_grant x WHERE x.id=g.id AND x.organization_id=g.organization_id FOR SHARE;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE OR app.grant_allows(w,'sites','write') IS NOT TRUE
    OR (app.config('credential')::jsonb @> '{"area":"sites","right":"write"}') IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;$b$),
   ('app.set_data_source(uuid,text,text)',
    $a$IF w IS NULL THEN who:=app.operator_actor();$a$,
    $b$IF w IS NOT NULL AND app.channel() IN ('api','mcp') THEN PERFORM app.lock_defaults(w); END IF;
 IF w IS NULL THEN who:=app.operator_actor();$b$),
   ('app.end_connection(uuid,uuid)',
    $a$UPDATE app.access_grant SET revoked=true$a$,
    $b$IF app.channel() IN ('api','mcp') THEN
   PERFORM FROM app.access_grant WHERE id=key_id AND organization_id=team FOR UPDATE;
   PERFORM app.connection_self(team,key_id,true);
 END IF;
 UPDATE app.access_grant SET revoked=true$b$),

   -- A pause needs the same live module and owner after any wait.
   ('app.set_agent_schedule(uuid,boolean,integer,text)',
    $a$PERFORM FROM app.organization WHERE id=team FOR UPDATE;$a$,
    $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
   PERFORM FROM app.organization WHERE id=team FOR UPDATE;
   PERFORM FROM app.membership m JOIN app.identity() i ON i.actor=m.user_id
     WHERE m.organization_id=team AND m.active AND m.role='owner' FOR SHARE OF m;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.access_grant g JOIN app.identity() i ON g.id=app.bound_grant(i.binding)
     WHERE g.organization_id=team FOR SHARE OF g;$b$),
   ('app.set_agent_schedule(uuid,boolean,integer,text)',
    $a$IF coalesce(s.revision,0) IS DISTINCT FROM expected$a$,
    $b$IF app.channel()<>'app' AND (app.agents_enabled(team) AND app.whole_connection(team,'actions','run')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF coalesce(s.revision,0) IS DISTINCT FROM expected$b$)
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $patch$;
