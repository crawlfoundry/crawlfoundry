CREATE FUNCTION data.explorer_status(w uuid, page_no integer, term text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS MATERIALIZED (
   SELECT extract(epoch FROM statement_timestamp())::bigint*1000 AS at_ms,
     app.preferences(w)->>'canManage'='true' AS can_manage
 ), winfo AS (
   SELECT billing.visibility_wallet_info(w,app.config('actor'),c.at_ms) AS info FROM ctx c
 ), tcount AS (
   SELECT count(*)::integer AS n FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true'
 ), matching AS NOT MATERIALIZED (
   SELECT * FROM data.visibility_exploration WHERE workspace_id=w
     AND (term='' OR strpos(lower(prompt_text),lower(term))>0
       OR strpos(lower(brand),lower(term))>0 OR strpos(lower(market),lower(term))>0)
 )
 SELECT jsonb_build_object(
   'workspaceId',w,
   'prompt',NULL,
   'version',0,
   'canManage',c.can_manage,
   'wallet',wi.info,
   'quotas',jsonb_build_object(
     'trackedPromptsUsed',tc.n,
     'trackedPromptsLimit',200,
     'answersPerRunLimit',3000
   ),
   'plan',NULL,
   'plans','[]'::jsonb,
   'runs','[]'::jsonb,
   'explorationTotal',(SELECT count(*) FROM matching),
   'explorations',coalesce((
     SELECT jsonb_agg(data.explorer_row(e) ORDER BY e.created_at DESC,e.id DESC) FROM (
       SELECT * FROM matching
       ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET (page_no-1)*20
     ) e
   ),'[]'::jsonb)
 )
 FROM ctx c, winfo wi, tcount tc
 WHERE w=app.module_site('visibility',false) AND page_no BETWEEN 1 AND 5000 AND length(term)<=200
$$;

REVOKE ALL ON FUNCTION data.explorer_status(uuid,integer,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.explorer_status(uuid,integer,text) TO cf_app;

-- Preserve the original wire shape for quotes, saves and older callers.
CREATE OR REPLACE FUNCTION data.explorer_status(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.explorer_status(w,1,'') - 'explorationTotal'
$$;
