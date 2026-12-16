-- A verified search page may contain fewer organic listings than requested.
-- Publish the observed depth as a partial reading. It never satisfies a full
-- depth cache request or a full-depth negative observation.
CREATE OR REPLACE FUNCTION jobs.publish_keywords(j jobs.keyword_order,rows_json jsonb,at_ms bigint)
RETURNS TABLE(delivered int,units int,reduced boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE metric text:=CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END;
 profile_key text:=jobs.keyword_profile(j);
BEGIN
 IF jsonb_typeof(rows_json) IS DISTINCT FROM 'array' OR jsonb_array_length(rows_json)>100
    OR jsonb_array_length(rows_json)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(rows_json))
    THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH proposed AS MATERIALIZED (
   SELECT (k->>'id')::uuid AS id,(k->>'unit')::uuid AS unit,x,(x->>'observedAt')::bigint AS at_time
   FROM jsonb_array_elements(j.plan#>'{quote,items}') k JOIN jsonb_array_elements(rows_json) x ON k->>'id'=x->>'id'
   WHERE k->>'unit' IS NOT NULL AND x->>'kind'=metric AND (x->>'observedAt')::bigint BETWEEN 946684800000 AND at_ms
     AND (metric='metrics' OR x#>>'{value,depth}'=j.plan#>>'{quote,depth}'
       OR (j.plan#>'{rates,direct}' IS NOT NULL AND x->'complete'='false'::jsonb
         AND (x#>>'{value,depth}')::int BETWEEN 1 AND (j.plan#>>'{quote,depth}')::int-1
         AND (x#>>'{value,depth}')::int=jsonb_array_length(x#>'{value,results}')))
     AND (j.plan#>>'{quote,kind}'<>'tracking' OR (x->>'observedAt')::bigint>=j.sent_at-60000)
 ), repaired AS (
   UPDATE data.keyword_reading r SET order_id=j.id,value=p.x->'value'
   FROM proposed p,jobs.keyword_order prior
   WHERE metric='metrics' AND p.x->>'complete'='true' AND r.workspace_id=j.workspace_id AND r.keyword_id=p.id
     AND r.kind=metric AND r.observed_at=p.at_time AND r.order_id=prior.id AND r.profile=profile_key
     AND prior.workspace_id=j.workspace_id AND prior.organization_id=j.organization_id AND prior.customer_id=j.customer_id
     AND prior.epoch=j.epoch AND prior.scope_key=j.scope_key AND prior.plan#>>'{quote,channel}'=j.plan#>>'{quote,channel}'
     AND prior.state='partial' AND jobs.keyword_unit_state(prior.plan,prior.receipt,p.id)='partial'
     AND NOT EXISTS(SELECT FROM data.keyword_reading newer WHERE newer.workspace_id=r.workspace_id
       AND newer.keyword_id=p.id AND newer.kind=metric AND newer.profile=profile_key AND newer.observed_at>p.at_time)
   RETURNING r.keyword_id
 ), inserted AS (
   INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
   SELECT j.workspace_id,p.id,metric,p.at_time,'provider',j.id,p.x->'value',(p.x#>>'{value,depth}')::int,
      (p.x->>'position')::int,(p.x->>'absolute')::int,p.x->>'landing'
   FROM proposed p WHERE NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
      AND r.keyword_id=p.id AND r.kind=metric AND r.profile=profile_key AND r.observed_at>=p.at_time)
   RETURNING keyword_id
 ), saved AS (
   SELECT keyword_id FROM inserted UNION ALL SELECT keyword_id FROM repaired
 ), advanced AS (
   UPDATE data.keyword k SET updated_at=greatest(at_ms,k.updated_at),version=version+1 FROM saved
    WHERE k.workspace_id=j.workspace_id AND k.id=saved.keyword_id RETURNING k.id
 )
 SELECT count(*)::int,(count(DISTINCT p.unit) FILTER (WHERE p.x->>'complete'='true'))::int,
   coalesce(bool_or((p.x->>'reduced')::boolean),false)
 FROM proposed p JOIN advanced a ON a.id=p.id;
END $$;
