-- Project metadata only. File contents still require a held task.
DO $hint$
DECLARE source text:=pg_get_functiondef('data.site_project(uuid)'::regprocedure);
 marker text:=$a$'access',b->'access'$a$;
BEGIN
 IF cardinality(string_to_array(source,marker)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected definition of data.site_project';
 END IF;
 EXECUTE replace(source,marker,marker||$b$,'projectHint',(
   SELECT jsonb_build_object('kind',r.project_hint->'kind','file',r.project_hint->'file')
   FROM app.repository_connection r WHERE r.workspace_id=w AND r.organization_id=app.config('org')::uuid
     AND r.enabled AND r.revision=(b->>'revision')::integer AND r.project_hint IS NOT NULL)$b$);
END $hint$;
