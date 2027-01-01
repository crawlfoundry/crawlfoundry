ALTER TABLE data.domain_visit FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.domain_visit TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY personal_visits ON data.domain_visit FOR SELECT TO cf_app USING (
  workspace_id=(SELECT app.module_site('keywords',false))
  AND organization_id=app.config('org')::uuid AND user_id=app.config('actor')
  AND (app.channel()='app' OR (app.channel() IN ('api','mcp') AND app.config('credential')::jsonb->>'area'='domains'))
);
REVOKE ALL ON data.domain_visit FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT SELECT(workspace_id,organization_id,user_id,domain,last_at) ON data.domain_visit TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.domain_visit','erase','workspace_id=$1','organization_id=$1','user_id=$1','{}',''
 FROM app.erasure_rule;

-- Customer-wide opens have no person to backfill. Keep recording them as before.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.domain_open(uuid,text,text)', $a$ RETURN true;$a$, $b$
 IF place='domainOverview' AND app.channel()='app' THEN
   INSERT INTO data.domain_visit AS d(workspace_id,organization_id,user_id,domain,last_at)
   VALUES(w,v.organization_id,app.config('actor'),lower(target),at_ms)
   ON CONFLICT (workspace_id,organization_id,user_id,domain)
   DO UPDATE SET last_at=greatest(d.last_at,excluded.last_at);
 END IF;
 RETURN true;$b$),
   ('app.choose_appearance(text,text,uuid)', $a$scheme NOT IN ('dark','light')$a$,
     $b$scheme NOT IN ('dark','light','system')$b$),
   ('app.claim_installation(text,text,text,text,text,text,text,text)', $a$look NOT IN ('light','dark')$a$,
     $b$look NOT IN ('light','dark','system')$b$),
   ('app.claim_installation(text,text,text,text,text,text,text,text)', $a$look text DEFAULT 'light'$a$,
     $b$look text DEFAULT 'system'$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
