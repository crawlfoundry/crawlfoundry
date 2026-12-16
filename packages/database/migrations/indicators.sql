-- Only the two time series are needed on the cross-site dashboard.
-- Never send dimensions, properties, account labels or credential data.
CREATE FUNCTION data.site_indicators(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_object_agg(CASE WHEN s.feature='monitoring' THEN 'traffic' ELSE 'search' END,
   jsonb_build_object('current',s.snapshot->'current','previous',s.snapshot->'previous',
     'fetchedAt',s.fetched_at,'stale',s.failure IS NOT NULL OR s.epoch<>app.config('epoch')::uuid)
   || CASE WHEN s.feature='googleSearch' AND s.snapshot ? 'partial' THEN jsonb_build_object('partial',s.snapshot->'partial')
       ELSE '{}'::jsonb END)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE s.workspace_id=w AND w=app.module_site(s.feature,false) AND s.feature IN ('monitoring','googleSearch')
  AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
$$;
GRANT EXECUTE ON FUNCTION data.site_indicators(uuid) TO cf_app;
