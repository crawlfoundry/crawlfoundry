-- A stopped rankings run offers the keywords it did not measure again
-- (paid_cancel.sql). data.rank_order_missing is the rankings_model.sql text
-- with the state cancelled added. Grants are kept by CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION data.rank_order_missing(w uuid,o uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('depth',(j.plan#>>'{quote,depth}')::integer,'ids',coalesce((
   SELECT jsonb_agg(DISTINCT i->>'id') FROM jsonb_array_elements(j.plan#>'{quote,items}') i
   WHERE jsonb_typeof(i->'unit')='string'
     AND EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=(i->>'id')::uuid)
     AND NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w AND r.kind='serp'
       AND r.keyword_id=(i->>'id')::uuid AND (r.order_id=o OR r.observed_at>=coalesce(j.sent_at,j.accepted_at)))
 ),'[]'))
 FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id
 WHERE j.id=o AND j.workspace_id=w AND w=app.module_site('keywords',true)
   AND j.organization_id=app.config('org')::uuid AND j.customer_id=a.customer_id
   AND j.epoch=app.config('epoch')::uuid AND j.accepted_at IS NOT NULL
   AND app.preferences(w)->>'canManage'='true'
   AND j.state IN ('completed','partial','failed','blocked','unresolved','cancelled')
   AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
$$;
