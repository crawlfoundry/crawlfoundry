-- Older planners could leave an automatic request that a self-host installation
-- cannot fund. Only a new, confirmed manual start may supersede it. The caller
-- has checked the actor, profile, task, revision, cap and idempotency key.
CREATE OR REPLACE FUNCTION jobs.request_wake(team uuid,w uuid,task uuid,target uuid,by_ref text,why text,note_text text,cap integer,at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE found_id uuid; made uuid:=gen_random_uuid();
BEGIN
 IF why='user_start_now' AND cap>0 AND session_user='cf_app'
    AND app.service_mode()='selfhost' AND NOT billing.test_profile()
    AND by_ref='user:'||app.config('actor') AND app.config('actor')=jobs.agent_profile(w)->>'operator' THEN
   UPDATE jobs.task_wake k SET state='cancelled',finished_at=at_ms
   WHERE k.organization_id=team AND k.workspace_id=w AND k.package_id=task AND k.target_agent=target
     AND k.state='open' AND k.run_id IS NULL AND k.maximum_cents IS NULL
     AND k.reason IN ('agent','handback') AND k.by_actor LIKE 'agent:%';
 END IF;
 FOR i IN 1..2 LOOP
   SELECT id INTO found_id FROM jobs.task_wake WHERE workspace_id=w AND target_agent=target AND state='open'
     AND package_id IS NOT DISTINCT FROM task FOR UPDATE;
   IF FOUND THEN RETURN jsonb_build_object('wakeId',found_id,'created',false); END IF;
   INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,by_actor,reason,note,maximum_cents,requested_at,state)
   VALUES(made,team,w,task,target,by_ref,why,left(note_text,200),cap,at_ms,'open') ON CONFLICT DO NOTHING;
   IF FOUND THEN RETURN jsonb_build_object('wakeId',made,'created',true); END IF;
 END LOOP;
 RAISE serialization_failure;
END $$;

-- Both the isolated agent and the file broker call this private predicate after
-- checking the lease generation. Reuse the live model approval on self-hosts.
-- Only the disposable test profile has a wallet reservation for an agent run.
CREATE OR REPLACE FUNCTION jobs.sandbox_allowed(r jobs.agent_run) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.service_mode() IS DISTINCT FROM 'selfhost' OR r.runner<>'platform' OR r.state<>'running'
    OR r.failure IS NOT NULL OR r.maximum_cents<=0 OR r.charged_cents IS NOT NULL
    OR EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id)
    OR NOT jobs.lock_platform(r.organization_id,r.environment)
    OR NOT app.agents_enabled(r.organization_id) OR NOT jobs.live_agent(r) THEN RETURN false; END IF;
 RETURN EXISTS (
   SELECT FROM jobs.task_wake k
   JOIN app.agent a ON a.id=k.target_agent AND a.organization_id=k.organization_id
   JOIN data.work_package p ON p.workspace_id=k.workspace_id AND p.id=k.package_id
   JOIN LATERAL app.authority(substr(k.by_actor,6),k.workspace_id) s ON s.site=k.workspace_id AND s.writable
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
     AND CASE WHEN billing.test_profile() THEN EXISTS (
       SELECT FROM billing.ledger_event e WHERE e.organization_id=s.org AND e.kind='reserve'
         AND e.source='agent' AND e.source_id=r.id AND e.cents=r.maximum_cents AND e.price_version=r.price_version
         AND e.beneficiary=substr(k.by_actor,6)
     ) ELSE k.by_actor='user:'||(jobs.agent_profile(s.site)->>'operator') END
 );
END $$;
