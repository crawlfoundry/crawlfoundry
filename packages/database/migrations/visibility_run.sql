-- One AI run with every question that has no answer. The overview names those of the newest run only.
CREATE FUNCTION jobs.visibility_run(w uuid,run uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE costs boolean;
BEGIN
 IF session_user<>'cf_app' OR w IS DISTINCT FROM app.module_site('visibility',false) THEN RAISE insufficient_privilege; END IF;
 costs:=billing.wallet_summary(app.config('org')::uuid) IS NOT NULL;
 RETURN (SELECT jsonb_build_object(
   'run',jsonb_build_object('id',b.id,'source',b.source,'status',jobs.visibility_batch_status(b.id),
     'measuredAt',b.measured_at,'finishedAt',b.finished_at,'maximumCents',CASE WHEN costs THEN b.maximum_cents END,
     'costCents',CASE WHEN costs THEN b.cost_cents END,'restCents',CASE WHEN costs THEN b.rest_cents END,
     'lines',jobs.visibility_batch_lines(b.id,costs)),
   'missing',coalesce((SELECT jsonb_agg(jsonb_build_object('provider',a.provider,'prompt',d.id,'version',d.version,
       'text',d.body->>'text','reason',a.reason) ORDER BY a.provider,d.created_at,d.id)
     FROM jobs.visibility_ask a JOIN data.document d ON d.workspace_id=w AND d.id=a.prompt AND d.kind='prompt'
     WHERE a.run_id=b.id AND a.state IN ('failed','not_asked')),'[]'))
   FROM jobs.visibility_batch b WHERE b.workspace_id=w AND b.id=run);
END $$;
REVOKE ALL ON FUNCTION jobs.visibility_run(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.visibility_run(uuid,uuid) TO cf_app;
