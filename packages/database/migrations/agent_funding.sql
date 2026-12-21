-- Only a manually approved own-account run can spend on a self-host.
-- Hosted wallet funding is separately authorized per product. The simulated
-- ledger remains confined to the existing disposable PostgreSQL profile.
CREATE TABLE billing.agent_direct (
 wake_id uuid PRIMARY KEY REFERENCES jobs.task_wake(id) ON DELETE CASCADE,
 terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object' AND octet_length(terms::text)<=4096)
);
ALTER TABLE billing.agent_direct ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_direct FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.agent_direct TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.agent_direct FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER fixed_direct BEFORE UPDATE ON billing.agent_direct FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- The default empty wallet created at setup is not a mandate to spend funds.
-- Never substitute an operator account for a missing wallet or funded payer.
CREATE FUNCTION jobs.agent_profile(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('grantId',p.grant_id,'version',p.version,'eurPerUsd',p.settings->>'eurPerUsd',
   'models',p.settings->'models','limit',p.settings->'monthlyLimitCents','operator',i.operator_id,
   'epoch',i.epoch,'incarnation',m.incarnation,'site',s.id,'org',s.organization_id,'customer',s.customer_id)
 FROM app.workspace s JOIN app.membership m ON m.organization_id=s.organization_id
 JOIN app.installation i ON i.operator_id=m.user_id AND i.epoch=app.config('epoch')::uuid
 JOIN billing.wallet l ON l.organization_id=s.organization_id CROSS JOIN app.provider_setting p
 WHERE s.id=w AND app.service_mode()='selfhost' AND NOT billing.test_profile() AND app.ready()
   AND i.enabled AND NOT i.paused AND m.active AND m.role='owner' AND m.scope='all'
   AND app.agents_enabled(s.organization_id) AND jobs.platform_environment(s.organization_id)
   AND l.price_version=1 AND l.price=0 AND l.balance=0 AND l.reserved=0
   AND NOT EXISTS(SELECT FROM billing.ledger_event WHERE organization_id=s.organization_id)
   AND p.kind='openrouter' AND p.sealed IS NOT NULL AND p.test_outcome='ok' AND p.tested_at>=p.updated_at
   AND jsonb_typeof(p.settings->'models')='array' AND p.settings->'models'<>'[]'::jsonb
   AND (p.settings->>'eurPerUsd')::numeric>0 AND (p.settings->>'monthlyLimitCents')::integer>0
$$;
CREATE FUNCTION jobs.agent_price_ready(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='selfhost' AND
  (CASE WHEN billing.test_profile() THEN EXISTS(SELECT FROM app.workspace s
     JOIN billing.wallet l ON l.organization_id=s.organization_id WHERE s.id=w AND l.price_version>0)
   ELSE jobs.agent_profile(w) IS NOT NULL END),false)
$$;

CREATE FUNCTION data.agent_funding(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE profile jsonb; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); left_cents bigint;
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR NOT jobs.agent_price_ready(w) THEN RETURN NULL; END IF;
 IF billing.test_profile() THEN RETURN '{"kind":"wallet"}'::jsonb; END IF;
 profile:=jobs.agent_profile(w);
 IF profile->>'operator' IS DISTINCT FROM app.config('actor') THEN RETURN NULL; END IF;
 left_cents:=(profile->>'limit')::bigint-app.provider_spent('openrouter',app.month_start(stamp));
 SELECT least(left_cents,monthly_cents-jobs.site_used(w,stamp)) INTO left_cents FROM
   (SELECT (SELECT monthly_cents FROM app.agent_site_cap WHERE workspace_id=w) AS monthly_cents) x;
 RETURN jsonb_build_object('kind','direct','profile',encode(sha256(convert_to(profile::text,'UTF8')),'hex'),
   'eurPerUsd',profile->>'eurPerUsd','models',profile->'models','remaining',greatest(0,left_cents));
END $$;

-- Recheck the exact terms at confirmation, admission, claim, reservation and
-- dispatch. The approval expires for new starts. A started run keeps its cap.
CREATE FUNCTION jobs.agent_terms(w uuid,task uuid,terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.agent a JOIN data.work_package p ON p.workspace_id=w AND p.id=task
    CROSS JOIN LATERAL (SELECT jobs.agent_profile(w) AS profile) x
   WHERE a.id=(terms->>'agentId')::uuid AND a.revision=(terms->>'revision')::int AND a.state='active'
     AND a.organization_id=(profile->>'org')::uuid AND (a.workspace_id IS NULL OR a.workspace_id=w)
     AND data.task_target(w,task)=a.id AND p.decision IS NULL
     AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
     AND (terms->>'brief')::int=coalesce((SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task),1)
     AND profile->'models' ? (terms->>'model')
     AND terms->>'profile'=encode(sha256(convert_to(profile::text,'UTF8')),'hex'))
$$;

CREATE FUNCTION data.direct_agent_start(w uuid,task uuid,cap integer,idem uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; profile jsonb; stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 refused jsonb:='{"status":"conflict"}';
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF billing.test_profile() AND app.service_mode()='selfhost' AND terms IS NULL THEN
   RETURN data.task_start(w,task,cap,idem);
 END IF;
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR billing.test_profile()
   OR jsonb_typeof(terms) IS DISTINCT FROM 'object' OR NOT (terms ?& ARRAY['expiresAt','agentId','revision','brief',
     'model','inputUsdPer1M','outputUsdPer1M','profile']) THEN RETURN refused; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
 profile:=jobs.agent_profile(w);
 IF (profile->>'operator'=app.config('actor') AND profile->>'org'=app.config('org')
   AND cap BETWEEN 1 AND 1000000 AND cap<=(profile->>'limit')::int
   AND (terms->>'expiresAt')::bigint BETWEEN stamp+1 AND stamp+300000
   AND (terms->>'inputUsdPer1M')::numeric>0 AND (terms->>'outputUsdPer1M')::numeric>0
   AND jobs.agent_terms(w,task,terms)) IS NOT TRUE THEN RETURN refused; END IF;
 -- Replace an expired or stale manual request, never authorize a scheduled wake.
 UPDATE jobs.task_wake k SET state='cancelled',finished_at=stamp WHERE k.workspace_id=w AND k.package_id=task
   AND k.target_agent=(terms->>'agentId')::uuid AND k.reason='user_start_now' AND k.state='open'
   AND NOT EXISTS(SELECT FROM billing.agent_direct x WHERE x.wake_id=k.id
     AND (x.terms->>'expiresAt')::bigint>stamp AND jobs.agent_terms(w,task,x.terms));
 result:=data.task_start(w,task,cap,idem);
 IF result->>'status'='requested' THEN
   IF (result->>'agentId')::uuid IS DISTINCT FROM (terms->>'agentId')::uuid THEN RAISE insufficient_privilege; END IF;
   INSERT INTO billing.agent_direct VALUES((result->>'wakeId')::uuid,terms||jsonb_build_object(
     'grantId',profile->'grantId','eurPerUsd',profile->'eurPerUsd','version',profile->'version','cap',cap));
 ELSIF result->>'status'='same' THEN
   IF NOT EXISTS(SELECT FROM billing.agent_direct x WHERE x.wake_id=(result->>'wakeId')::uuid
      AND x.terms @> direct_agent_start.terms AND (x.terms->>'cap')::int=cap) THEN RETURN refused; END IF;
   result:=result||jsonb_build_object('agentId',terms->'agentId');
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION jobs.agent_direct_allowed(k jobs.task_wake,who text,model_name text,brief integer,cap integer,
 version integer,starting boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM billing.agent_direct d WHERE d.wake_id=k.id AND k.reason='user_start_now'
   AND k.by_actor='user:'||who AND k.target_agent=(d.terms->>'agentId')::uuid
   AND k.maximum_cents=cap AND cap=(d.terms->>'cap')::int AND version=(d.terms->>'version')::int
   AND model_name=d.terms->>'model' AND brief=(d.terms->>'brief')::int
   AND (NOT starting OR (d.terms->>'expiresAt')::bigint>extract(epoch FROM statement_timestamp())*1000)
   AND jobs.agent_terms(k.workspace_id,k.package_id,d.terms))
$$;
CREATE FUNCTION jobs.live_agent(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='selfhost' AND (billing.test_profile() OR EXISTS(
   SELECT FROM jobs.task_wake k WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken'
    AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id
    AND r.provider='crawlfoundry' AND r.connection_id IS NULL AND r.agent_id=k.target_agent
    AND jobs.agent_direct_allowed(k,substr(k.by_actor,6),r.model,r.brief_version,r.maximum_cents,r.price_version,r.state='queued')
 )),false)
$$;
REVOKE ALL ON FUNCTION jobs.agent_profile(uuid),jobs.agent_price_ready(uuid),data.agent_funding(uuid),
 jobs.agent_terms(uuid,uuid,jsonb),data.direct_agent_start(uuid,uuid,integer,uuid,jsonb),
 jobs.agent_direct_allowed(jobs.task_wake,text,text,integer,integer,integer,boolean),jobs.live_agent(jobs.agent_run)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.agent_funding(uuid),data.direct_agent_start(uuid,uuid,integer,uuid,jsonb) TO cf_app;
REVOKE ALL ON FUNCTION data.task_start(uuid,uuid,integer,uuid) FROM PUBLIC,cf_app,cf_worker;

-- Keep the existing admission, budget holds, agent-only login grants, queue,
-- and recovery. No general wallet operation gains a new caller or exception.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 admission regprocedure:='jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)';
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.agent_price(uuid)'::regprocedure,'WHERE s.id=w AND','WHERE s.id=w AND jobs.agent_price_ready(w) AND'),
 ('jobs.agent_price(uuid)'::regprocedure,
  $a$'priceVersion',l.price_version,$a$,
  $b$'priceVersion',CASE WHEN billing.test_profile() THEN l.price_version ELSE (jobs.agent_profile(w)->>'version')::int END,$b$),
 ('jobs.agent_price(uuid)'::regprocedure,
  'FROM app.workspace s LEFT JOIN billing.wallet',
  $b$||CASE WHEN billing.test_profile() THEN '{}'::jsonb ELSE '{"direct":true}'::jsonb END
   FROM app.workspace s LEFT JOIN billing.wallet$b$),
 (admission,'used:=jobs.agent_used(agent_key,at_ms);',
  $b$IF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled'; END IF;
   IF NOT billing.test_profile() THEN
     IF provider_name IS DISTINCT FROM 'crawlfoundry' OR connection IS NOT NULL OR cap<=0 OR k.id IS NULL
       OR NOT jobs.agent_direct_allowed(k,substr(k.by_actor,6),model_name,brief,cap,price_ver,true)
     THEN RETURN 'disabled'; END IF;
     at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
     PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
   END IF;
   used:=jobs.agent_used(agent_key,at_ms);$b$),
 (admission,
  $a$PERFORM FROM billing.wallet WHERE organization_id=a.organization_id AND price_version=price_ver FOR UPDATE;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF003'; END IF;
     IF NOT billing.wallet_reserve(a.organization_id,'agent',run,who,cap,cap,price_ver,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;$a$,
  $b$IF billing.test_profile() THEN
       PERFORM FROM billing.wallet WHERE organization_id=a.organization_id AND price_version=price_ver FOR UPDATE;
       IF NOT FOUND THEN RAISE SQLSTATE 'CF003'; END IF;
       IF NOT billing.wallet_reserve(a.organization_id,'agent',run,who,cap,cap,price_ver,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;
     ELSE
       PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
       IF NOT jobs.agent_direct_allowed(k,who,model_name,brief,cap,price_ver,true) THEN RAISE SQLSTATE 'CF003'; END IF;
     END IF;$b$),
 ('jobs.claim_agent_run(uuid,bigint)'::regprocedure,
  'OR NOT jobs.lock_platform(r.organization_id,r.environment) THEN',
  'OR NOT jobs.lock_platform(r.organization_id,r.environment) OR NOT jobs.live_agent(r) THEN'),
 ('data.run_agenda(uuid,integer)'::regprocedure,
  $a$'createdAt',r.created_at),$a$,
  $b$'createdAt',r.created_at)||coalesce((SELECT jsonb_build_object('direct',jsonb_build_object(
     'grantId',d.terms->'grantId','eurPerUsd',d.terms->'eurPerUsd','inputUsdPer1M',d.terms->'inputUsdPer1M',
     'outputUsdPer1M',d.terms->'outputUsdPer1M')) FROM billing.agent_direct d WHERE d.wake_id=r.wake_id),'{}'::jsonb),$b$),
 ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)'::regprocedure,
  'result:=app.reserve_provider_usage',
  $b$IF NOT billing.test_profile() THEN
     PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
     IF route IS DISTINCT FROM 'selfhost' OR model_name IS DISTINCT FROM r.model OR cap IS DISTINCT FROM exposure
       OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_direct WHERE wake_id=r.wake_id)
       OR prior IS DISTINCT FROM (SELECT coalesce(sum(u.cost_cents),0) FROM billing.agent_dispatch d
         JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id) THEN RETURN 'conflict'; END IF;
   END IF;
   IF NOT jobs.live_agent(r) THEN RETURN 'stopped'; END IF;
   result:=app.reserve_provider_usage$b$),
 ('jobs.renew_agent_run(uuid,integer,bigint)'::regprocedure,
  'UPDATE jobs.agent_run SET lease_until',
  'IF NOT jobs.live_agent(r) THEN RETURN false; END IF;
   UPDATE jobs.agent_run SET lease_until'),
 ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
  $a$PERFORM billing.lock_book(r.organization_id);
   IF NOT billing.wallet_settle(r.organization_id,'agent',r.id,charged,at_ms) THEN RAISE check_violation; END IF;$a$,
  $b$IF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN
      IF EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
        WHERE d.run_id=r.id HAVING count(*)<>count(u.cost_cents) OR coalesce(sum(u.cost_cents),0)<>charged)
      THEN RAISE check_violation; END IF;
   ELSE
     PERFORM billing.lock_book(r.organization_id);
     IF NOT billing.wallet_settle(r.organization_id,'agent',r.id,charged,at_ms) THEN RAISE check_violation; END IF;
   END IF;$b$),
 ('jobs.recover_agent_runs(bigint)'::regprocedure,
  'IF r.maximum_cents>0 THEN',
  $b$IF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN
       SELECT coalesce(sum(u.cost_cents),0) INTO charged FROM billing.agent_dispatch d
         JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id;
     ELSIF r.maximum_cents>0 THEN$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected funding guard in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
