-- A gap task writes to the Action Center as well as reading keyword data.
DO $$
DECLARE
 source text:=pg_get_functiondef('data.keyword_gap_tasks(uuid,text,text[],text[])'::regprocedure);
 marker text:=$old$PERFORM app.lock_module(w,'keywords');$old$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected keyword_gap_tasks definition';
 END IF;
 EXECUTE replace(source,marker,marker||$new$
 -- The keyword lock already holds the module, site, member and grant locks.
 -- A competitor call does not open the entire Action Center.
 IF app.channel()='app' THEN
   PERFORM app.lock_module(w,'agents');
 ELSIF (app.channel() IN ('api','mcp')
   AND app.config('credential')::jsonb->>'area'='competitors'
   AND app.config('credential')::jsonb->>'right'='write'
   AND app.grant_allows(w,'actions','write')
   AND app.agents_enabled(app.config('org')::uuid,w)) IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;$new$);
END $$;
