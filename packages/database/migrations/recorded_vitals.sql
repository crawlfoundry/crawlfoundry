-- A report reader can inspect completed URL measurements for this exact
-- monitoring snapshot. Never claim a lease, expose diagnostics or fetch data.
CREATE FUNCTION data.recorded_vitals(w uuid, source_id uuid, stamp bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((
   SELECT jsonb_agg(jsonb_build_object('path',p.path,'readings',(
     SELECT jsonb_object_agg(metric,jsonb_build_object(
       'count',v->'details'->metric->'count',
       -- A legacy sample count is not a per-metric count.
       'p75',CASE WHEN v ? 'details' THEN
                CASE WHEN v->'details'->metric->>'count' IS DISTINCT FROM '0' THEN v->metric END
              WHEN (v->>'count')::bigint>0 THEN v->metric END
     )) FROM unnest(ARRAY['lcp','inp','cls','fcp','ttfb']) AS metrics(metric)
   )) ORDER BY p.path)
   FROM data.vital_page p
   CROSS JOIN LATERAL (SELECT p.result->'vitals' AS v) AS observed
   WHERE p.source=s.id AND p.fetched_at=s.fetched_at AND p.lease IS NULL AND p.result->>'ok'='true'
     AND EXISTS (SELECT FROM jsonb_array_elements(s.snapshot#>'{groups,page}') WITH ORDINALITY r(item,n)
                 WHERE n<=100 AND item->>'name'=p.path AND (item->>'value')::bigint>0)
 ),'[]'::jsonb)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE w=app.module_site('monitoring',false) AND s.workspace_id=w AND s.feature='monitoring'
   AND s.id=source_id AND s.fetched_at=stamp AND s.created_at<=stamp
   AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
   AND s.provider IN ('tracking','umami') AND s.epoch=app.config('epoch')::uuid
   AND s.snapshot->>'kind'='traffic' AND s.snapshot->>'measuredThrough' IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.recorded_vitals(uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.recorded_vitals(uuid,uuid,bigint) TO cf_app;
