-- No VM charge or credential is issued here. Only the isolated worker may run
-- an offline check for the current maker on a manually started, funded task.
-- Private. Both workers and the local file broker must first lock the live
-- run and verify its lease generation with their own role-specific guard.
CREATE FUNCTION jobs.sandbox_allowed(r jobs.agent_run) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF r.runner<>'platform' OR r.failure IS NOT NULL OR r.maximum_cents<=0
    OR NOT jobs.lock_platform(r.organization_id,r.environment)
    OR NOT app.agents_enabled(r.organization_id) THEN RETURN false; END IF;
 RETURN EXISTS (
   SELECT FROM jobs.task_wake k
   JOIN app.agent a ON a.id=k.target_agent AND a.organization_id=k.organization_id
   JOIN data.work_package p ON p.workspace_id=k.workspace_id AND p.id=k.package_id
   JOIN LATERAL app.authority(substr(k.by_actor,6),k.workspace_id) s ON s.site=k.workspace_id AND s.writable
   JOIN billing.ledger_event e ON e.organization_id=s.org AND e.kind='reserve'
     AND e.source='agent' AND e.source_id=r.id AND e.cents=r.maximum_cents AND e.price_version=r.price_version
     AND e.beneficiary=substr(k.by_actor,6)
   JOIN LATERAL (SELECT b.version,b.agent_id FROM data.work_brief b
      WHERE b.workspace_id=p.workspace_id AND b.package_id=p.id ORDER BY b.version DESC LIMIT 1) brief
     ON brief.version=r.brief_version AND brief.agent_id=a.id
   WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken' AND k.reason='user_start_now'
     AND k.by_actor LIKE 'user:%' AND k.maximum_cents>=r.maximum_cents
     AND k.organization_id=r.organization_id AND k.workspace_id=r.workspace_id AND k.package_id=r.package_id
     AND s.org=r.organization_id AND s.customer=r.customer_id AND a.id=r.agent_id
     AND a.role='maker' AND a.state='active' AND (a.workspace_id IS NULL OR a.workspace_id=s.site)
     AND p.decision IS NULL AND r.lease_until>extract(epoch FROM clock_timestamp())*1000
     AND NOT EXISTS (SELECT FROM data.work_dismissal d WHERE d.workspace_id=s.site
       AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 );
END $$;
REVOKE ALL ON FUNCTION jobs.sandbox_allowed(jobs.agent_run) FROM PUBLIC,cf_worker,cf_app;

CREATE FUNCTION jobs.authorize_agent_sandbox(run uuid,gen integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 RETURN jobs.sandbox_allowed(jobs.agent_lease(run,gen));
END $$;
REVOKE ALL ON FUNCTION jobs.authorize_agent_sandbox(uuid,integer) FROM PUBLIC,cf_worker,cf_app;
