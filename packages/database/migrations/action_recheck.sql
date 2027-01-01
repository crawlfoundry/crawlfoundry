-- The normal cleanup worker owns this transaction. A rollback leaves the site pending.
CREATE FUNCTION jobs.review_existing_actions() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.workspace; run uuid; source data.measurement_source;
BEGIN
 PERFORM data.worker_only();
 FOR s IN SELECT * FROM app.workspace WHERE NOT actions_reviewed
   ORDER BY id LIMIT 5 FOR NO KEY UPDATE SKIP LOCKED
 LOOP
   IF EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=s.id AND p.decision IS NULL) THEN
     SELECT a.id INTO run FROM data.audit a JOIN jobs.operation j ON j.workspace_id=s.id AND j.id=a.operation_id
       AND j.organization_id=s.organization_id AND j.customer_id IS NOT DISTINCT FROM s.customer_id
       AND j.status='completed'
     WHERE a.workspace_id=s.id AND a.source IN ('http','rendered') AND data.action_complete(a,j.input,billing.now_ms())
     ORDER BY a.checked_at DESC,a.revision DESC LIMIT 1;
     FOR source IN SELECT m.* FROM data.measurement_source m WHERE m.workspace_id=s.id
       AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id AND m.feature='googleSearch'
     LOOP PERFORM data.review_search(source,true); END LOOP;
     PERFORM data.review_actions(s.id,run,true);
   END IF;
   UPDATE app.workspace SET actions_reviewed=true WHERE id=s.id AND organization_id=s.organization_id
     AND customer_id IS NOT DISTINCT FROM s.customer_id AND NOT actions_reviewed;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION jobs.review_existing_actions() FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.review_existing_actions() TO cf_worker;
