-- One product only. The bank approval, written seller authorization and the
-- user's individual instruction order are separate, mandatory records.
CREATE TABLE billing.agent_seller (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspace(id),
 approval_id uuid NOT NULL REFERENCES billing.cloud_approval(id),
 terms jsonb NOT NULL CHECK(octet_length(terms::text)<=4096),
 actor text NOT NULL, issued_at bigint NOT NULL, expires_at bigint NOT NULL, revoked_at bigint
);
CREATE TABLE billing.agent_instruction (
 wake_id uuid PRIMARY KEY REFERENCES jobs.task_wake(id) ON DELETE CASCADE,
 seller_id uuid NOT NULL REFERENCES billing.agent_seller(id),
 request_id uuid NOT NULL,
 terms jsonb NOT NULL CHECK(octet_length(terms::text)<=8192),
 expires_at bigint NOT NULL
);
CREATE INDEX agent_seller_live ON billing.agent_seller(workspace_id,expires_at) WHERE revoked_at IS NULL;
CREATE INDEX agent_instruction_replay ON billing.agent_instruction(seller_id,expires_at);
ALTER TABLE billing.agent_seller ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_seller FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_instruction ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_instruction FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.agent_seller TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.agent_instruction TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.agent_seller,billing.agent_instruction FROM PUBLIC,cf_worker,cf_app;
CREATE TRIGGER fixed_instruction BEFORE UPDATE ON billing.agent_instruction FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER fixed_seller BEFORE UPDATE OR DELETE ON billing.agent_seller FOR EACH ROW EXECUTE FUNCTION billing.protect_cloud_approval();

-- Protect the generic usage procedures as well. A shared login cannot supply
-- an original receipt or close the isolated agent's provider reservation.
CREATE FUNCTION billing.protect_instruction_usage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM billing.agent_dispatch d JOIN jobs.agent_run r ON r.id=d.run_id
   JOIN billing.agent_instruction i ON i.wake_id=r.wake_id WHERE d.ref=OLD.id AND d.channel='cloud')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.protect_instruction_usage() FROM PUBLIC,cf_worker,cf_app;
CREATE TRIGGER isolated_instruction BEFORE UPDATE OF cost_cents,receipt ON app.provider_usage
 FOR EACH ROW WHEN (OLD.kind='openrouter' AND session_user NOT IN ('cf_agent','cf_migrate'))
 EXECUTE FUNCTION billing.protect_instruction_usage();

CREATE FUNCTION billing.approve_agent_seller(terms jsonb,actor text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.agent_seller; a billing.cloud_approval; stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 t jsonb:=terms; site uuid:=(t->>'workspace')::uuid; expiry bigint:=(t->>'expiresAt')::bigint;
BEGIN
 IF session_user<>'cf_migrate' OR (jsonb_typeof(t)='object' AND (SELECT count(*) FROM jsonb_object_keys(t))=15
  AND t->>'channel'='cloud' AND t->>'product'='maker_instruction'
  AND (t->>'maximumCents')::integer BETWEEN 1 AND 1000000
  AND (t->>'accountVersion')::integer>0 AND expiry BETWEEN stamp+1 AND stamp+86400000
  AND (SELECT count(DISTINCT h) FROM unnest(ARRAY[t->>'sellerHash',t->>'modelHash',t->>'disclosureHash']) h
      WHERE h~'^[0-9a-f]{64}$')=3) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM billing.cloud_approval WHERE id=(t->>'approvalId')::uuid
   AND organization_id=(t->>'organization')::uuid AND epoch=(t->>'epoch')::uuid
   AND approver=approve_agent_seller.actor AND expires_at>=expiry FOR SHARE;
 IF NOT FOUND OR NOT billing.cloud_active(a,stamp) OR NOT EXISTS(
   SELECT FROM app.workspace WHERE id=site AND organization_id=a.organization_id)
   OR NOT EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='openrouter' AND p.grant_id=(t->>'accountId')::uuid
    AND p.version=(t->>'accountVersion')::int AND p.settings->'models' ? (t->>'model') AND app.agent_provider_ready(p))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-seller:'||site,0));
 SELECT * INTO prior FROM billing.agent_seller WHERE id=(t->>'id')::uuid;
 IF FOUND THEN
   IF prior.terms IS DISTINCT FROM t OR prior.revoked_at IS NOT NULL THEN RAISE unique_violation; END IF;
   RETURN 'same';
 END IF;
 IF EXISTS(SELECT FROM billing.agent_seller WHERE workspace_id=site AND revoked_at IS NULL AND expires_at>stamp)
 THEN RAISE unique_violation; END IF;
 INSERT INTO billing.agent_seller VALUES((t->>'id')::uuid,site,a.id,t,actor,stamp,expiry,NULL);
 RETURN 'approved';
END $$;
CREATE FUNCTION billing.revoke_agent_seller(id uuid,team uuid,site uuid,installation uuid,actor text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_migrate' THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.agent_seller c SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE c.id=$1 AND c.workspace_id=$3 AND c.terms->>'organization'=$2::text AND c.terms->>'epoch'=$4::text
   AND c.revoked_at IS NULL AND EXISTS(SELECT FROM app.installation i WHERE i.epoch=$4 AND i.operator_id=$5 AND i.service_mode='cloud');
 RETURN FOUND;
END $$;

-- Only the task's current fixed maker may turn the approved goal and acceptance
-- criteria into a single instruction. No key, prompt, endpoint or tool comes from the caller.
CREATE FUNCTION jobs.instruction_scope(w uuid,task uuid,who text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organization',s.organization_id,'workspace',s.id,'customer',s.customer_id,
   'epoch',f.epoch,'sellerId',c.id,'accountId',p.grant_id,'accountVersion',p.version,
   'model',a.fixed_model,'priceVersion',f.price_version,'eurPerUsd',p.settings->>'eurPerUsd',
   'modelHash',c.terms->>'modelHash','disclosureHash',c.terms->>'disclosureHash','validUntil',c.expires_at,
   'agentId',a.id,'revision',a.revision,'brief',b.version,'task',task,'member',m.incarnation,
   'maximumCents',least((c.terms->>'maximumCents')::int,(b.body->>'budgetCapCents')::int,500))
 FROM app.workspace s JOIN app.membership m ON m.organization_id=s.organization_id AND m.user_id=who
 JOIN billing.agent_seller c ON c.workspace_id=s.id
 JOIN billing.cloud_approval f ON f.id=c.approval_id AND f.organization_id=s.organization_id
 JOIN app.provider_setting p ON p.kind='openrouter' AND p.grant_id=(c.terms->>'accountId')::uuid
 JOIN data.work_package k ON k.workspace_id=s.id AND k.id=task
 JOIN LATERAL (SELECT * FROM data.work_brief WHERE workspace_id=w AND package_id=task ORDER BY version DESC LIMIT 1) b ON true
 JOIN app.agent a ON a.id=b.agent_id AND a.organization_id=s.organization_id
 CROSS JOIN LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) n
 WHERE s.id=w AND app.ready() AND app.service_mode()='cloud' AND f.epoch::text=app.config('epoch')
   AND m.active AND m.role='owner' AND m.scope='all' AND app.agents_enabled(s.organization_id)
   AND jobs.platform_environment(s.organization_id) AND k.decision IS NULL
   AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=k.fingerprint AND revoked_at IS NULL)
   AND a.role='maker' AND a.type='content_maker' AND a.state='active' AND (a.workspace_id IS NULL OR a.workspace_id=w)
   AND a.model_policy='fixed' AND a.fixed_provider='crawlfoundry' AND a.fixed_model=c.terms->>'model'
   AND nullif(btrim(b.body->>'goal'),'') IS NOT NULL AND (b.body->>'assignment' IS NULL OR
     (b.body#>>'{assignment,agent}'=a.id::text AND b.body#>>'{assignment,provider}'='crawlfoundry'
      AND b.body#>>'{assignment,model}'=a.fixed_model AND b.body#>>'{assignment,connectionId}' IS NULL))
   AND c.revoked_at IS NULL AND stamp>=c.issued_at AND stamp<c.expires_at
   AND billing.cloud_active(f,stamp) AND billing.cloud_funds(f,stamp) IS NOT NULL
   AND p.test_outcome='ok' AND p.tested_at>=p.updated_at AND p.sealed IS NOT NULL
   AND p.version=(c.terms->>'accountVersion')::int AND p.settings->'models' ? a.fixed_model
$$;

CREATE FUNCTION data.instruction_offer(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE offer jsonb; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); available bigint;
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR w IS DISTINCT FROM app.module_site('agents',true) THEN RAISE insufficient_privilege; END IF;
 offer:=jobs.instruction_scope(w,task,app.config('actor'));
 IF offer IS NULL OR (offer->>'maximumCents')::int<1
  OR EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND state IN ('ready','approved'))
  OR EXISTS(SELECT FROM jobs.agent_run WHERE workspace_id=w AND package_id=task AND settled_at IS NULL)
 THEN RETURN NULL; END IF;
 SELECT least(coalesce(billing.cloud_funds(f,stamp),0),a.budget_cents-jobs.agent_used(a.id,stamp),
    (SELECT monthly_cents-jobs.site_used(w,stamp) FROM app.agent_site_cap WHERE workspace_id=w))
   INTO available FROM billing.agent_seller c JOIN billing.cloud_approval f ON f.id=c.approval_id
    JOIN app.agent a ON a.id=(offer->>'agentId')::uuid JOIN app.provider_setting p ON p.kind='openrouter'
    WHERE c.id=(offer->>'sellerId')::uuid AND app.agent_provider_ready(p);
 IF available IS NULL OR available<(offer->>'maximumCents')::int THEN RETURN NULL; END IF;
 RETURN offer||jsonb_build_object('availableCents',available);
END $$;

CREATE FUNCTION data.order_instruction(w uuid,task uuid,idem uuid,approved jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; current_terms jsonb; deadline bigint:=(approved->>'expiresAt')::bigint;
 stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000); refused jsonb:='{"status":"conflict"}';
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 PERFORM FROM billing.agent_seller WHERE id=(approved->>'sellerId')::uuid FOR SHARE;
 current_terms:=data.instruction_offer(w,task)-'availableCents';
 IF (current_terms IS NOT NULL AND current_terms=approved-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M']
    AND deadline BETWEEN stamp+1 AND least(stamp+300000,(current_terms->>'validUntil')::bigint)
    AND (approved->>'inputUsdPer1M')::numeric>0
    AND (approved->>'outputUsdPer1M')::numeric>0) IS NOT TRUE THEN RETURN refused; END IF;
 IF EXISTS(SELECT FROM billing.agent_instruction i WHERE i.seller_id=(approved->>'sellerId')::uuid
    AND i.expires_at=deadline AND i.terms=approved AND i.request_id IS DISTINCT FROM idem)
 THEN RETURN refused; END IF;
 UPDATE jobs.task_wake k SET state='cancelled',finished_at=stamp WHERE k.workspace_id=w AND k.package_id=task
    AND k.state='open' AND EXISTS (SELECT FROM billing.agent_instruction i WHERE i.wake_id=k.id
      AND (i.expires_at<=stamp OR (i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M'])<>current_terms));
 result:=data.task_start(w,task,(approved->>'maximumCents')::int,idem);
 IF result->>'status'='requested' THEN
   IF (result->>'agentId')::uuid IS DISTINCT FROM (approved->>'agentId')::uuid THEN RAISE insufficient_privilege; END IF;
   INSERT INTO billing.agent_instruction VALUES((result->>'wakeId')::uuid,(approved->>'sellerId')::uuid,idem,approved,deadline);
 ELSIF result->>'status'='same' THEN
   IF NOT EXISTS(SELECT FROM billing.agent_instruction i WHERE i.wake_id=(result->>'wakeId')::uuid AND i.terms=approved AND i.request_id=idem)
     THEN RETURN refused; END IF;
   result:=result||jsonb_build_object('agentId',approved->'agentId');
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION jobs.instruction_allowed(k jobs.task_wake,model_name text,brief int,cap int,version int,starting boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_agent' AND EXISTS(SELECT FROM billing.agent_instruction i
  WHERE i.wake_id=k.id AND k.reason='user_start_now' AND k.by_actor LIKE 'user:%' AND k.maximum_cents=cap
    AND (NOT starting OR i.expires_at>extract(epoch FROM statement_timestamp())*1000)
    AND (i.terms->>'maximumCents')::int=cap AND (i.terms->>'agentId')::uuid=k.target_agent
    AND i.terms->>'model'=model_name AND (i.terms->>'brief')::int=brief AND (i.terms->>'priceVersion')::int=version
    AND i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M']=jobs.instruction_scope(k.workspace_id,k.package_id,substr(k.by_actor,6)))
$$;

CREATE FUNCTION billing.reserve_instruction(k jobs.task_wake,rid uuid,who text,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a billing.cloud_approval; r jobs.agent_run; op uuid:=gen_random_uuid(); lot record; used integer; remaining integer;
BEGIN
 SELECT * INTO STRICT r FROM jobs.agent_run WHERE id=rid AND wake_id=k.id AND state='queued' AND runner='platform';
 SELECT f.* INTO a FROM billing.agent_instruction i JOIN billing.agent_seller c ON c.id=i.seller_id
   JOIN billing.cloud_approval f ON f.id=c.approval_id WHERE i.wake_id=k.id AND f.organization_id=r.organization_id
   FOR SHARE OF c,f;
 IF NOT FOUND OR k.by_actor IS DISTINCT FROM 'user:'||who OR r.maximum_cents<1 THEN RETURN false; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=r.organization_id FOR UPDATE;
 IF NOT FOUND OR NOT jobs.instruction_allowed(k,r.model,r.brief_version,r.maximum_cents,r.price_version,true) OR
   coalesce(billing.cloud_funds(a,floor(extract(epoch FROM clock_timestamp())*1000)::bigint),0)<r.maximum_cents THEN RETURN false; END IF;
 remaining:=r.maximum_cents;
 PERFORM billing.record_event(r.organization_id,op,'reserve',NULL,remaining,at_ms,
    person=>who,version=>r.price_version,origin=>'agent',ref=>rid);
 FOR lot IN SELECT * FROM billing.funding(r.organization_id) f WHERE f.available>0 AND f.kind='paid'
   ORDER BY f.granted_at,f.grant_id LOOP
   used:=least(lot.available,remaining);
   PERFORM billing.post(r.organization_id,op,lot.grant_id,'available','reserved',used);
   remaining:=remaining-used;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(r.organization_id,0,r.maximum_cents);
 RETURN true;
END $$;

CREATE FUNCTION jobs.live_instruction(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.task_wake k JOIN billing.ledger_event e ON e.source_id=r.id AND e.source='agent'
  AND e.kind='reserve' AND e.organization_id=r.organization_id AND e.cents=r.maximum_cents
  AND e.price_version=r.price_version AND k.by_actor='user:'||e.beneficiary
  WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken' AND k.target_agent=r.agent_id
    AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id
    AND r.provider='crawlfoundry' AND r.connection_id IS NULL AND r.environment='crawlfoundry'
    AND jobs.instruction_allowed(k,r.model,r.brief_version,r.maximum_cents,r.price_version,true))
$$;

-- An unknown supplier charge never establishes a delivered instruction. A
-- successful charge requires an original USD receipt and one saved proposal.
CREATE FUNCTION billing.instruction_cost(r jobs.agent_run) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT FROM data.change_proposal p WHERE p.run_id=r.id AND p.workspace_id=r.workspace_id
      AND p.package_id=r.package_id AND p.source='instruction' AND p.brief_version=r.brief_version) THEN 0
 ELSE (SELECT ceil((u.receipt->>'usd')::numeric*d.eur_per_usd::numeric*150)::integer
    FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref JOIN billing.agent_instruction i ON i.wake_id=r.wake_id
    WHERE d.run_id=r.id AND d.round=1 AND d.channel='cloud' AND d.model=r.model AND d.account_id=(i.terms->>'accountId')::uuid
      AND d.eur_per_usd=i.terms->>'eurPerUsd' AND u.receipt->>'provider'='openrouter' AND u.receipt->>'hash'~'^[0-9a-f]{64}$'
      AND u.cost_cents=ceil((u.receipt->>'usd')::numeric*d.eur_per_usd::numeric*100)
      AND u.cost_cents<=u.maximum_cents AND d.maximum_cents<=r.maximum_cents
      AND ceil((u.receipt->>'usd')::numeric*d.eur_per_usd::numeric*150)<=d.maximum_cents) END
$$;

CREATE FUNCTION billing.settle_instruction(r jobs.agent_run,charged int,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.wallet WHERE organization_id=r.organization_id FOR UPDATE;
 IF NOT FOUND OR r.settled_at IS NOT NULL OR charged IS DISTINCT FROM billing.instruction_cost(r)
   OR EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id AND u.cost_cents IS NULL)
   OR NOT EXISTS(SELECT FROM billing.ledger_event e JOIN jobs.task_wake k ON k.id=r.wake_id AND k.run_id=r.id
     WHERE e.source='agent' AND e.source_id=r.id AND e.organization_id=r.organization_id AND e.kind='reserve'
      AND k.by_actor='user:'||e.beneficiary AND e.cents=r.maximum_cents AND e.price_version=r.price_version)
 THEN RETURN false; END IF;
 RETURN billing.post_settlement(r.organization_id,'agent',r.id,charged,at_ms);
END $$;

REVOKE ALL ON FUNCTION billing.approve_agent_seller(jsonb,text),billing.revoke_agent_seller(uuid,uuid,uuid,uuid,text),
 jobs.instruction_scope(uuid,uuid,text),data.instruction_offer(uuid,uuid),data.order_instruction(uuid,uuid,uuid,jsonb),
 jobs.instruction_allowed(jobs.task_wake,text,int,int,int,boolean),billing.reserve_instruction(jobs.task_wake,uuid,text,bigint),
 jobs.live_instruction(jobs.agent_run),billing.instruction_cost(jobs.agent_run),billing.settle_instruction(jobs.agent_run,int,bigint)
 FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION data.instruction_offer(uuid,uuid),data.order_instruction(uuid,uuid,uuid,jsonb) TO cf_app;

-- Extend the guarded run lifecycle only. No changes to the wallet privileges,
-- Connect, the personal key path or the grants of either worker login.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 admission regprocedure:='jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)';
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.agent_price(uuid)'::regprocedure,'PERFORM data.worker_only();',
  $b$PERFORM data.worker_only();
   IF app.service_mode()='cloud' THEN
     RETURN (SELECT jsonb_build_object('cloud',true,'organizationId',s.organization_id,'customerId',s.customer_id,
       'workspaceId',w,'priceVersion',f.price_version,'balanceCents',NULL,'reservedCents',NULL,'availableCents',NULL)
      FROM app.workspace s JOIN billing.agent_seller c ON c.workspace_id=s.id
       JOIN billing.cloud_approval f ON f.id=c.approval_id
      WHERE session_user='cf_agent' AND s.id=w AND c.revoked_at IS NULL AND c.expires_at>extract(epoch FROM statement_timestamp())*1000
        AND EXISTS(SELECT FROM jobs.task_wake k JOIN billing.agent_instruction i ON i.wake_id=k.id
          WHERE k.workspace_id=w AND i.seller_id=c.id AND k.state IN ('open','taken')
            AND jobs.instruction_allowed(k,i.terms->>'model',(i.terms->>'brief')::int,k.maximum_cents,f.price_version,true)));
   END IF;$b$),
 (admission,
  $a$IF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled'; END IF;
   IF NOT billing.test_profile() THEN$a$,
  $b$IF app.service_mode()='cloud' THEN
     IF provider_name IS DISTINCT FROM 'crawlfoundry' OR connection IS NOT NULL OR k.id IS NULL
      OR NOT jobs.instruction_allowed(k,model_name,brief,cap,price_ver,true) THEN RETURN 'disabled'; END IF;
     at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
     PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
   ELSIF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled';
   ELSIF NOT billing.test_profile() THEN$b$),
 (admission,
  $a$IF billing.test_profile() THEN
       PERFORM FROM billing.wallet$a$,
  $b$IF app.service_mode()='cloud' THEN
       IF NOT billing.reserve_instruction(k,run,who,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;
     ELSIF billing.test_profile() THEN
       PERFORM FROM billing.wallet$b$),
 ('jobs.live_agent(jobs.agent_run)'::regprocedure,
  $a$SELECT coalesce(app.service_mode()='selfhost'$a$,
  $b$SELECT jobs.live_instruction(r) OR coalesce(app.service_mode()='selfhost'$b$),
 ('jobs.claim_agent_run(uuid,bigint)'::regprocedure,'PERFORM data.worker_only();',
  $b$PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RETURN NULL; END IF;$b$),
 ('jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint)'::regprocedure,'PERFORM data.worker_only();',
  $b$PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;$b$),
 ('jobs.recover_agent_runs(bigint)'::regprocedure,'PERFORM data.worker_only();',
  $b$PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RETURN 0; END IF;$b$),
 ('jobs.agent_lease(uuid,integer)'::regprocedure,'PERFORM data.worker_only();',
  $b$PERFORM data.worker_only();
     IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;$b$),
 ('jobs.sandbox_allowed(jobs.agent_run)'::regprocedure,$a$IF r.runner<>'platform'$a$,
  $b$IF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) OR r.runner<>'platform'$b$),
 ('data.run_agenda(uuid,integer)'::regprocedure,
  $a$'createdAt',r.created_at)||coalesce$a$,
  $b$'createdAt',r.created_at)||coalesce((SELECT jsonb_build_object('cloud',jsonb_build_object(
   'grantId',i.terms->'accountId','version',i.terms->'accountVersion','eurPerUsd',i.terms->'eurPerUsd',
   'inputUsdPer1M',i.terms->'inputUsdPer1M','outputUsdPer1M',i.terms->'outputUsdPer1M'))
   FROM billing.agent_instruction i WHERE i.wake_id=r.wake_id),'{}'::jsonb)||coalesce$b$),
 ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)'::regprocedure,
  'IF NOT billing.test_profile() THEN',
  $b$IF app.service_mode()='cloud' THEN
    PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
    IF n IS DISTINCT FROM 1 OR route IS DISTINCT FROM 'cloud' OR model_name IS DISTINCT FROM r.model
      OR prior IS DISTINCT FROM 0 OR exposure>cap OR cap>r.maximum_cents
      OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_instruction WHERE wake_id=r.wake_id)
    THEN RETURN 'conflict'; END IF;
   ELSIF NOT billing.test_profile() THEN$b$),
 ('data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint)'::regprocedure,
  $a$IF EXISTS(SELECT FROM data.change_proposal WHERE id=proposal)$a$,
  $b$IF app.service_mode()='cloud' AND (task IS DISTINCT FROM r.package_id OR NOT jobs.live_instruction(r)
    OR EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state IN ('ready','approved'))
    OR NOT EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON d.ref=u.id
       WHERE d.run_id=r.id AND u.cost_cents IS NOT NULL AND u.receipt->>'hash' IS NOT NULL AND u.receipt->>'usd' IS NOT NULL))
    THEN RETURN 'conflict'; END IF;
   IF EXISTS(SELECT FROM data.change_proposal WHERE id=proposal)$b$),
 ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
  'IF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN',
  'IF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN
     IF NOT billing.settle_instruction(r,charged,at_ms) THEN RAISE check_violation; END IF;
   ELSIF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN'),
 ('jobs.recover_agent_runs(bigint)'::regprocedure,
  'IF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN',
  'IF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN
       charged:=billing.instruction_cost(r);
     ELSIF EXISTS(SELECT FROM billing.agent_direct WHERE wake_id=r.wake_id) THEN')
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected instruction guard in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
