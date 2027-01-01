-- One approval per manual wake. Neither the worker nor the buyer can rewrite it.
CREATE TABLE billing.agent_sale (
 wake_id uuid PRIMARY KEY,
 terms jsonb NOT NULL,
 CONSTRAINT agent_sale_wake_id_task_wake_id_fk FOREIGN KEY(wake_id) REFERENCES jobs.task_wake(id) ON DELETE CASCADE,
 CONSTRAINT agent_sale_terms CHECK(jsonb_typeof(terms)='object' AND octet_length(terms::text)<=8192)
);
ALTER TABLE billing.agent_sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_sale FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.agent_sale TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.agent_sale FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER fixed_agent_sale BEFORE UPDATE ON billing.agent_sale
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,note)
 SELECT max(position)+1,'billing.agent_sale','keep',NULL,NULL,NULL,'accounting' FROM app.erasure_rule;

CREATE FUNCTION jobs.sale_service() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.agent_service WHERE stopped_at IS NULL AND key_ready
   AND seen_at>billing.now_ms()-90000)
$$;

CREATE FUNCTION jobs.sale_ready(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode()='cloud' AND NOT billing.test_profile() AND app.ready() AND jobs.platform_environment(team)
   AND billing.book_open(team)
   AND billing.purchase_block('cloud','openrouter','agent',billing.model_account()) IS NULL
   AND EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='openrouter' AND app.agent_provider_ready(p)
     AND (p.settings->>'eurPerUsd')::numeric>0)
   AND jobs.sale_service()
   AND EXISTS(SELECT FROM app.agent_model_catalog WHERE fetched_at>billing.now_ms()-259200000)
$$;

-- Recheck the membership incarnation and the original website, even after a transfer.
CREATE FUNCTION jobs.sale_account(team uuid,w uuid,who text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('accountId',p.grant_id,'accountVersion',p.version,'eurPerUsd',p.settings->>'eurPerUsd',
   'access',x.stamp,'markupPercent',billing.channel_markup('cloud'),'rules',app.agent_model_rules()->'revision',
   'member',m.incarnation,'epoch',app.config('epoch'),'priceVersion',l.price_version,'customer',s.customer_id)
 FROM app.workspace s JOIN app.membership m ON m.organization_id=s.organization_id AND m.user_id=who
 JOIN billing.wallet l ON l.organization_id=s.organization_id
 JOIN app.authority(who,w) x ON x.org=team AND x.site=w AND x.customer=s.customer_id AND x.writable
 JOIN app.provider_setting p ON p.kind='openrouter'
 WHERE s.id=w AND s.organization_id=team AND app.ready() AND app.service_mode()='cloud' AND NOT billing.test_profile()
   AND app.agents_enabled(team,w) AND jobs.platform_environment(team)
   AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
   AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   AND app.agent_costs(team,who)
   AND EXISTS(SELECT FROM billing.member_state(team,who,billing.now_ms()) b WHERE b.maximum>0 AND b.maximum>=b.used)
   AND billing.cloud_balance(team,app.config('epoch')::uuid,billing.now_ms()) IS NOT NULL
   AND billing.purchase_block('cloud','openrouter','agent',billing.model_account()) IS NULL
   AND p.test_outcome='ok' AND p.tested_at>=p.updated_at AND p.sealed IS NOT NULL
   AND (p.settings->>'monthlyLimitCents')::bigint>0
   AND app.provider_spent(p.kind,app.month_start(billing.now_ms()))<=(p.settings->>'monthlyLimitCents')::bigint
   AND (p.settings->>'eurPerUsd')::numeric>0
$$;

CREATE FUNCTION data.agent_sale_offer(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); available bigint;
BEGIN
 IF app.service_mode() IS DISTINCT FROM 'cloud' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.channel() IS DISTINCT FROM 'app' THEN RETURN NULL; END IF;
 PERFORM billing.lock_buyer(w);
 PERFORM app.lock_module(w,'agents');
 IF NOT app.agent_costs(team,who) THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_purchase(w);
 IF jobs.sale_ready(team) IS NOT TRUE THEN RETURN NULL; END IF;
 available:=(billing.purchase_cover(w,500)->>'coveredCents')::bigint;
 RETURN jobs.sale_account(team,w,who)||jsonb_build_object('remaining',least(500,coalesce(available,0)));
END $$;

-- Before admission the release must be on today's list. A running order keeps its signed price.
CREATE FUNCTION jobs.sale_terms(team uuid,w uuid,task uuid,who text,t jsonb,starting boolean,
 handoff boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM app.agent a JOIN data.work_package p ON p.workspace_id=w AND p.id=task
   LEFT JOIN LATERAL (SELECT version,body FROM data.work_brief WHERE workspace_id=w AND package_id=task
     ORDER BY version DESC LIMIT 1 OFFSET handoff::int) b ON true
   WHERE a.id::text=t->>'agentId' AND a.organization_id=team AND a.state='active'
     AND a.revision::text=t->>'revision' AND (a.workspace_id IS NULL OR a.workspace_id=w)
     AND p.decision IS NULL AND (handoff OR data.task_target(w,task)=a.id) AND coalesce(b.version,1)::text=t->>'brief'
     AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
     AND (t->>'maximumCents')::int BETWEEN 1 AND least(500,(b.body->>'budgetCapCents')::int,
       CASE WHEN a.role='watcher' THEN 300 ELSE 500 END)
     AND (a.model_policy<>'fixed' OR (a.fixed_provider='crawlfoundry' AND a.fixed_connection IS NULL AND a.fixed_model=t->>'model'))
     AND (b.body#>>'{assignment,chosenBy}' IS DISTINCT FROM 'user' OR b.body#>>'{assignment,agent}' IS DISTINCT FROM a.id::text
       OR (b.body#>>'{assignment,provider}'='crawlfoundry' AND b.body#>>'{assignment,connectionId}' IS NULL
           AND b.body#>>'{assignment,model}'=t->>'model'))
     AND t-ARRAY['agentId','revision','brief','price','model','maximumCents','expiresAt']=jobs.sale_account(team,w,who)
     AND t#>>'{price,price,model}'=t->>'model' AND t#>>'{price,eurPerUsd}'=t->>'eurPerUsd'
     AND t#>>'{price,hash}'~'^[0-9a-f]{64}$' AND octet_length((t->'price')::text)<=4096
     AND t#>>'{price,tariff}'=encode(sha256(convert_to(
       '["cloud","'||(t->>'eurPerUsd')||'","'||(t#>>'{price,hash}')||'"]','UTF8')),'hex')
     AND CASE WHEN starting THEN jobs.sale_ready(team) AND app.agent_model_open(team,t->>'model')
       AND app.agent_price_permitted(team,t#>'{price,price}')
       AND t#>'{price,price}'=app.agent_sale_price(t->>'model')
       AND (t->>'expiresAt')::bigint>billing.now_ms()
       ELSE app.agent_kept_price(team,t#>'{price,price}') END)
$$;

CREATE FUNCTION data.sale_agent_start(w uuid,task uuid,cap integer,idem uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); stamp bigint; offer jsonb;
 t jsonb; result jsonb; refused jsonb:='{"status":"conflict"}';
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.channel() IS DISTINCT FROM 'app' OR app.service_mode() IS DISTINCT FROM 'cloud'
   OR cap IS NULL OR cap NOT BETWEEN 1 AND 500 OR idem IS NULL OR jsonb_typeof(terms) IS DISTINCT FROM 'object'
   OR terms ? 'maximumCents' THEN RETURN refused; END IF;
 offer:=data.agent_sale_offer(w);
 IF offer IS NULL OR (offer->>'remaining')::int<cap THEN RETURN refused; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN refused; END IF;
 t:=terms||jsonb_build_object('maximumCents',cap);
 stamp:=billing.now_ms();
 IF ((terms->>'expiresAt')::bigint BETWEEN stamp+1 AND stamp+300000
   AND cap<=coalesce(jobs.schedule_allowance(team,who,stamp),500)
   AND jobs.sale_terms(team,w,task,who,t,true)) IS NOT TRUE THEN RETURN refused; END IF;
 -- A different request key cannot revive a consumed or cancelled approval.
 IF EXISTS(SELECT FROM jobs.task_wake k JOIN billing.agent_sale x ON x.wake_id=k.id
   WHERE k.organization_id=team AND k.workspace_id=w AND k.package_id=task AND k.by_actor='user:'||who
     AND k.state<>'open' AND x.terms=t) THEN RETURN refused; END IF;
 -- Never repurpose another buyer's approval, including an instruction or schedule.
 UPDATE jobs.task_wake k SET state='cancelled',finished_at=stamp
 WHERE k.organization_id=team AND k.workspace_id=w AND k.package_id=task AND k.target_agent::text=t->>'agentId'
   AND k.state='open' AND k.run_id IS NULL AND k.reason='user_start_now' AND k.by_actor='user:'||who
   AND EXISTS(SELECT FROM billing.agent_sale x WHERE x.wake_id=k.id AND NOT jobs.sale_terms(team,w,task,who,x.terms,true));
 result:=data.task_start(w,task,cap,idem);
 IF result->>'status'='requested' THEN
   IF result->>'agentId' IS DISTINCT FROM t->>'agentId' THEN RAISE insufficient_privilege; END IF;
   INSERT INTO billing.agent_sale(wake_id,terms) VALUES((result->>'wakeId')::uuid,t);
 ELSIF result->>'status'='same' THEN
   IF NOT EXISTS(SELECT FROM billing.agent_sale x JOIN jobs.task_wake k ON k.id=x.wake_id
     WHERE k.organization_id=team AND k.workspace_id=w AND k.package_id=task AND k.by_actor='user:'||who
       AND k.id=(result->>'wakeId')::uuid AND x.terms=t) THEN RETURN refused; END IF;
   result:=result||jsonb_build_object('agentId',t->'agentId');
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION jobs.agent_sale_allowed(k jobs.task_wake,model_name text,brief integer,cap integer,version integer,
 starting boolean,handoff boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.agent_sale x WHERE x.wake_id=k.id AND k.reason='user_start_now' AND k.by_actor LIKE 'user:%'
   AND k.target_agent::text=x.terms->>'agentId' AND k.maximum_cents=cap AND cap=(x.terms->>'maximumCents')::int
   AND version=(x.terms->>'priceVersion')::int AND model_name=x.terms->>'model' AND brief=(x.terms->>'brief')::int
   AND NOT EXISTS(SELECT FROM jobs.agent_order WHERE source='agent_wake' AND order_id=k.id)
   AND jobs.sale_terms(k.organization_id,k.workspace_id,k.package_id,substr(k.by_actor,6),x.terms,starting,handoff)
   AND (k.state='open' OR EXISTS(SELECT FROM jobs.agent_run_price rp WHERE rp.run_id=k.run_id AND rp.proof=x.terms->'price')))
$$;

CREATE FUNCTION jobs.live_sale(r jobs.agent_run,handoff boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.task_wake k JOIN billing.ledger_event e ON e.source_id=r.id AND e.source='agent'
    AND e.kind='reserve' AND e.organization_id=r.organization_id AND e.cents=r.maximum_cents
    AND e.price_version=r.price_version AND k.by_actor='user:'||e.beneficiary
   WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken' AND k.target_agent=r.agent_id
     AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id
     AND r.runner='platform' AND r.provider='crawlfoundry' AND r.connection_id IS NULL AND r.environment='crawlfoundry'
     AND NOT EXISTS(SELECT FROM billing.ledger_transfer t LEFT JOIN billing.funding(r.organization_id) f ON f.grant_id=t.grant_id
       WHERE t.organization_id=r.organization_id AND t.event_id=e.id AND f.eligible IS NOT TRUE)
     AND r.customer_id=(SELECT s.customer_id FROM app.workspace s WHERE s.id=r.workspace_id AND s.organization_id=r.organization_id)
     AND r.settled_at IS NULL AND r.failure IS NULL AND r.state IN ('queued','running')
     AND jobs.agent_sale_allowed(k,r.model,r.brief_version,r.maximum_cents,r.price_version,r.state='queued',handoff))
$$;

-- Resolve the payer without locking the job. The caller repeats the state and generation check.
CREATE FUNCTION billing.lock_agent_sale(ref uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; who text;
BEGIN
 SELECT x.* INTO r FROM jobs.agent_run x JOIN billing.agent_sale s ON s.wake_id=x.wake_id
   WHERE x.id=ref AND x.settled_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT substr(k.by_actor,6) INTO STRICT who FROM jobs.task_wake k
   WHERE k.id=r.wake_id AND k.run_id=r.id AND k.organization_id=r.organization_id AND k.workspace_id=r.workspace_id;
 PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=r.organization_id FOR UPDATE;
 PERFORM FROM app.organization WHERE id=r.organization_id FOR KEY SHARE;
 PERFORM FROM app.membership WHERE organization_id=r.organization_id AND user_id=who FOR SHARE;
 PERFORM FROM app.workspace WHERE id=r.workspace_id AND organization_id=r.organization_id FOR NO KEY UPDATE;
 PERFORM FROM app.agent WHERE id=r.agent_id AND organization_id=r.organization_id FOR NO KEY UPDATE;
END $$;

-- A handoff changes the target. Only its final history entry uses the previous brief.
CREATE FUNCTION jobs.sale_step_lease(run uuid,gen integer,task uuid,step_kind text) RETURNS jobs.agent_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 IF session_user<>'cf_agent' OR NOT EXISTS(SELECT FROM jobs.agent_run x JOIN billing.agent_sale s ON s.wake_id=x.wake_id
   WHERE x.id=run) THEN RETURN jobs.mutable_agent_lease(run,gen); END IF;
 PERFORM billing.lock_agent_sale(run);
 r:=jobs.agent_lease(run,gen);
 IF task IS DISTINCT FROM r.package_id THEN RAISE insufficient_privilege; END IF;
 IF step_kind IN ('handedBack','decided','waitingForUser') AND EXISTS(
   SELECT FROM data.work_brief b WHERE b.workspace_id=r.workspace_id AND b.package_id=task
     AND b.version=r.brief_version+1 AND b.actor='agent:'||r.agent_id
     AND CASE WHEN step_kind='decided' THEN b.reason IN ('assigned','replanned') ELSE b.reason='handed_back' END
 ) AND NOT EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id)
   AND NOT jobs.repository_check_required(r.wake_id) AND jobs.live_sale(r,true)
 THEN RETURN r; END IF;
 RETURN jobs.mutable_agent_lease(run,gen);
END $$;

-- A missing receipt is not a zero. The operator's independent meter rounds each call.
CREATE FUNCTION billing.agent_sale_cost(r jobs.agent_run,delivered boolean DEFAULT true,
 pending uuid DEFAULT NULL,amount numeric DEFAULT NULL) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH calls AS (
   SELECT d.*,u.kind,u.maximum_cents AS exposure,u.receipt,s.terms,100+(s.terms->>'markupPercent')::int AS factor,
     CASE WHEN d.ref=pending THEN ceil(amount*d.eur_per_usd::numeric*100) ELSE u.cost_cents END AS cost_cents,
     CASE WHEN d.ref=pending THEN amount ELSE coalesce(a.amount_usd,u.receipt->>'usd')::numeric END AS usd,
     (a.ref IS NOT NULL OR d.ref IS NOT DISTINCT FROM pending) AS reconciled
   FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
   JOIN billing.agent_sale s ON s.wake_id=r.wake_id
   LEFT JOIN billing.agent_receipt a ON a.ref=d.ref
   WHERE d.run_id=r.id
 )
 SELECT CASE WHEN count(*)<>count(cost_cents) OR count(*)<>count(*) FILTER(WHERE
     kind='openrouter' AND channel='cloud' AND generation=CASE WHEN r.failure='acceptance_unknown' THEN r.generation-1 ELSE r.generation END
     AND account_id::text=terms->>'accountId' AND model=r.model AND eur_per_usd=terms->>'eurPerUsd'
     AND prior_cents::bigint+maximum_cents<=r.maximum_cents AND cost_cents<=exposure
     AND ((cost_cents=0 AND coalesce(usd,0)=0) OR (
       (reconciled OR (receipt->>'provider'='openrouter' AND receipt->>'hash'~'^[0-9a-f]{64}$'))
       AND cost_cents=ceil(usd*eur_per_usd::numeric*100) AND ceil(usd*eur_per_usd::numeric*factor)<=maximum_cents)))
   THEN NULL
   WHEN delivered AND NOT EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id AND t.package_id=r.package_id
     AND t.kind NOT IN ('fallback','claimed','woken','removed'))
     AND NOT EXISTS(SELECT FROM data.change_proposal p WHERE p.workspace_id=r.workspace_id AND p.run_id=r.id AND p.package_id=r.package_id)
   THEN 0
   ELSE least(r.maximum_cents,ceil(coalesce(sum(usd*eur_per_usd::numeric*factor),0)))::integer END
 FROM calls
$$;

-- An unresolved send ages from the last dispatch, never from a caller's clock.
CREATE FUNCTION jobs.sale_overdue(r jobs.agent_run) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT (r.failure='acceptance_unknown' OR (r.failure IS NULL AND EXISTS(
   SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
   WHERE d.run_id=r.id AND u.cost_cents IS NULL))) AND r.settled_at IS NULL AND r.state='running'
   AND EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id)
   AND greatest(r.created_at,(SELECT max(u.created_at) FROM billing.agent_dispatch d
      JOIN app.provider_usage u ON u.id=d.ref WHERE d.run_id=r.id))<=billing.now_ms()-86400000
$$;

CREATE FUNCTION jobs.recover_sales() RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate uuid; r jobs.agent_run; cost integer; stamp bigint:=billing.now_ms(); n integer:=0; stopped boolean;
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') OR app.service_mode() IS DISTINCT FROM 'cloud' THEN RETURN 0; END IF;
 FOR candidate IN SELECT x.id FROM jobs.agent_run x JOIN billing.agent_sale s ON s.wake_id=x.wake_id
   WHERE x.runner='platform' AND x.settled_at IS NULL AND
     (jobs.sale_overdue(x) OR (x.failure IS NULL AND (session_user='cf_agent' OR NOT jobs.sale_service())
       AND ((x.state='queued' AND x.created_at<=stamp-600000)
       OR (x.state='running' AND x.lease_until<=stamp)
       OR EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=x.id AND z.deadline<=stamp))))
   ORDER BY (jobs.sale_overdue(x) IS TRUE) DESC,x.created_at,x.id LIMIT 50 LOOP
   PERFORM billing.lock_agent_sale(candidate);
   SELECT * INTO r FROM jobs.agent_run WHERE id=candidate AND runner='platform'
     AND state IN ('queued','running') AND settled_at IS NULL FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN CONTINUE; END IF;
   IF jobs.sale_overdue(r) IS NOT TRUE THEN
     CONTINUE WHEN r.failure IS NOT NULL OR (session_user='cf_worker' AND jobs.sale_service());
     stopped:=EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id AND z.deadline<=stamp);
     IF (r.state='queued' AND r.created_at>stamp-600000) OR r.lease_until>stamp OR (jobs.sale_service() AND EXISTS(
       SELECT FROM pgboss.job q WHERE q.name='agent-v1' AND q.id=r.id AND q.state IN ('created','retry','active')))
     THEN
       CONTINUE WHEN session_user='cf_worker' OR NOT stopped OR EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
         WHERE d.run_id=r.id AND (u.cost_cents IS NULL OR u.settled_at>stamp-5000));
     END IF;
     cost:=billing.agent_sale_cost(r);
     IF cost IS NULL THEN
       CONTINUE WHEN session_user<>'cf_agent';
       PERFORM jobs.hold_agent_run(r.id,r.generation);
       SELECT * INTO STRICT r FROM jobs.agent_run WHERE id=candidate;
       CONTINUE WHEN NOT jobs.sale_overdue(r);
     END IF;
   END IF;
   IF jobs.sale_overdue(r) THEN
     PERFORM jobs.finish_agent_run(r,'failed',0,NULL,NULL,'model_unavailable',stamp);
   ELSE
     PERFORM jobs.finish_agent_run(r,CASE WHEN stopped THEN 'cancelled' ELSE 'timed_out' END,cost,NULL,NULL,
       CASE WHEN stopped THEN 'stopped' ELSE 'time_limit' END,stamp);
   END IF;
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;

REVOKE ALL ON FUNCTION jobs.sale_service(),
 jobs.sale_ready(uuid),jobs.sale_account(uuid,uuid,text),
 jobs.sale_terms(uuid,uuid,uuid,text,jsonb,boolean,boolean),data.agent_sale_offer(uuid),data.sale_agent_start(uuid,uuid,integer,uuid,jsonb),
 jobs.agent_sale_allowed(jobs.task_wake,text,integer,integer,integer,boolean,boolean),jobs.live_sale(jobs.agent_run,boolean),
 jobs.sale_step_lease(uuid,integer,uuid,text),
 billing.lock_agent_sale(uuid),billing.agent_sale_cost(jobs.agent_run,boolean,uuid,numeric),jobs.sale_overdue(jobs.agent_run),
 jobs.recover_sales() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.agent_sale_offer(uuid),data.sale_agent_start(uuid,uuid,integer,uuid,jsonb) TO cf_app;

DO $changes$
DECLARE edit record; source text;
 admission text:='jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)';
 reserve_call text:='jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)';
 settle_run text:='jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint)';
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.agent_readiness(uuid)',
   $a$'kind','cloud','blockedBy',CASE WHEN EXISTS($a$,
   $b$'kind','cloud','blockedBy',CASE WHEN (app.channel()='app' AND jobs.sale_ready(team)) OR EXISTS($b$),
  ('jobs.request_wake(uuid,uuid,uuid,uuid,text,text,text,integer,bigint)',
   $a$AND app.service_mode() IN ('selfhost','connect-local') AND NOT billing.test_profile()
    AND by_ref='user:'||app.config('actor') AND app.config('actor')=jobs.agent_profile(w)->>'operator' THEN$a$,
   $b$AND by_ref='user:'||app.config('actor') AND (
      (app.service_mode() IN ('selfhost','connect-local') AND NOT billing.test_profile()
       AND app.config('actor')=jobs.agent_profile(w)->>'operator')
      OR (app.channel()='app' AND jobs.sale_ready(team))) THEN$b$),
  ('jobs.agent_expiry(jobs.task_wake)',
   $a$(SELECT expires_at FROM billing.agent_instruction WHERE wake_id=k.id),$a$,
   $b$(SELECT expires_at FROM billing.agent_instruction WHERE wake_id=k.id),
   (SELECT (terms->>'expiresAt')::bigint FROM billing.agent_sale WHERE wake_id=k.id),$b$),
  -- The regular worker can release overdue funds even when the agent service is down.
  ('jobs.expire_agent_starts()',
   $a$PERFORM jobs.resume_budget_agents();$a$,
   $b$PERFORM jobs.recover_sales();
 PERFORM jobs.resume_budget_agents();$b$),
  ('jobs.expire_agent_starts()',
   $a$ORDER BY k.requested_at,k.id LIMIT 200 FOR UPDATE SKIP LOCKED LOOP$a$,
   $b$ORDER BY k.requested_at,k.id LIMIT 200 LOOP
   IF EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=wake) THEN
     PERFORM FROM app.workspace s JOIN jobs.task_wake k ON k.workspace_id=s.id AND k.organization_id=s.organization_id
       WHERE k.id=wake FOR NO KEY UPDATE OF s SKIP LOCKED;
     CONTINUE WHEN NOT FOUND;
   END IF;
   PERFORM FROM jobs.task_wake WHERE id=wake AND state='open' FOR UPDATE SKIP LOCKED;
   CONTINUE WHEN NOT FOUND;$b$),
  ('jobs.end_agent_start(uuid,text,text,bigint)',
   $a$SELECT * INTO k FROM jobs.task_wake WHERE id=wake$a$,
   $b$IF session_user='cf_worker' AND EXISTS(SELECT FROM jobs.task_wake x JOIN billing.agent_sale b ON b.wake_id=x.id
   WHERE x.id=wake AND jobs.agent_expiry(x)>stamp) THEN RETURN; END IF;
 PERFORM FROM app.workspace s JOIN jobs.task_wake x ON x.workspace_id=s.id AND x.organization_id=s.organization_id
   JOIN billing.agent_sale b ON b.wake_id=x.id WHERE x.id=wake AND x.state='open' FOR NO KEY UPDATE OF s;
 SELECT * INTO k FROM jobs.task_wake WHERE id=wake$b$),
  -- The pause trigger locks these runs after their agent, like settlement.
  ('app.configure_agent(uuid,uuid,uuid,jsonb,integer)',
   $a$WHERE organization_id=team AND agent_id=agent_key AND settled_at IS NULL$a$,
   $b$WHERE organization_id=team AND agent_id=agent_key AND settled_at IS NULL
     AND NOT EXISTS(SELECT FROM billing.agent_sale s WHERE s.wake_id=jobs.agent_run.wake_id)$b$),
  ('jobs.open_wakes(integer)',
   $a$WHERE k.state='open' AND jobs.platform_environment(k.organization_id)$a$,
   $b$WHERE k.state='open' AND (session_user='cf_agent' OR NOT EXISTS(
       SELECT FROM billing.agent_sale s WHERE s.wake_id=k.id)) AND jobs.platform_environment(k.organization_id)$b$),
  ('jobs.open_wakes(integer)',
   $a$'briefVersion',b.version)$a$,
   $b$'briefVersion',b.version)||coalesce((SELECT jsonb_build_object('instructionVersion',i.terms->'priceVersion')
       FROM billing.agent_instruction i WHERE i.wake_id=k.id),'{}'::jsonb)$b$),
  ('jobs.open_wakes(integer)',
   $a$SELECT terms FROM billing.agent_connect WHERE wake_id=k.id$a$,
   $b$SELECT terms FROM billing.agent_sale WHERE wake_id=k.id
         UNION ALL SELECT terms FROM billing.agent_connect WHERE wake_id=k.id$b$),
  ('jobs.agent_price(uuid)',
   $a$IF app.service_mode()='cloud' THEN$a$,
   $b$IF app.service_mode()='cloud' THEN
     IF session_user='cf_agent' AND EXISTS(SELECT FROM jobs.task_wake k JOIN billing.agent_sale x ON x.wake_id=k.id
       WHERE k.workspace_id=w AND k.state IN ('open','taken')) THEN
       RETURN (SELECT jsonb_build_object('sale',true,'organizationId',s.organization_id,'customerId',s.customer_id,
         'workspaceId',w,'priceVersion',l.price_version,'balanceCents',NULL,'reservedCents',NULL,'availableCents',NULL)
         FROM app.workspace s JOIN billing.wallet l ON l.organization_id=s.organization_id
         WHERE s.id=w AND app.agents_enabled(s.organization_id,w));
     END IF;$b$),
  ('billing.agent_needs(uuid,uuid)',
   $a$NULL::text,EXISTS($a$,
   $b$CASE WHEN EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) THEN billing.model_account() END,
   NOT EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) AND EXISTS($b$),
  (admission,
   $a$OR NOT jobs.instruction_allowed(k,model_name,brief,cap,price_ver,true)$a$,
   $b$OR NOT (jobs.instruction_allowed(k,model_name,brief,cap,price_ver,true)
        OR (session_user='cf_agent' AND k.organization_id=a.organization_id
          AND jobs.agent_sale_allowed(k,model_name,brief,cap,price_ver,true)))$b$),
  (admission,
   $a$IF NOT billing.reserve_instruction(k,run,who,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;$a$,
   $b$IF EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=k.id) THEN
         PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
         IF billing.purchase_lock('cloud','openrouter','agent',billing.model_account()) IS NOT NULL
           OR NOT jobs.agent_sale_allowed(k,model_name,brief,cap,price_ver,true)
           OR coalesce(jobs.schedule_allowance(a.organization_id,who,at_ms),500)<cap THEN RAISE SQLSTATE 'CF001'; END IF;
         IF billing.purchase_reserve(a.organization_id,'agent',run,who,cap,price_ver,at_ms) IS DISTINCT FROM 'ok'
           THEN RAISE SQLSTATE 'CF002'; END IF;
       ELSIF NOT billing.reserve_instruction(k,run,who,at_ms) THEN RAISE SQLSTATE 'CF002'; END IF;$b$),
  ('jobs.keep_run_price(uuid,jsonb)',
   $a$IF NOT FOUND OR kept IS NULL$a$,
   $b$IF NOT FOUND OR (session_user<>'cf_agent' AND EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id))
   OR kept IS NULL$b$),
  ('jobs.keep_run_price(uuid,jsonb)',
   $a$SELECT i.terms->'price' INTO approved FROM billing.agent_instruction i WHERE i.wake_id=r.wake_id;$a$,
   $b$SELECT i.terms->'price' INTO approved FROM (
      SELECT terms FROM billing.agent_instruction WHERE wake_id=r.wake_id
      UNION ALL SELECT terms FROM billing.agent_sale WHERE wake_id=r.wake_id) i;$b$),
  ('jobs.agent_permitted(jobs.agent_run)',
   $a$SELECT jobs.live_connect(r) OR jobs.live_instruction(r) OR$a$,
   $b$SELECT jobs.live_sale(r) OR jobs.live_connect(r) OR jobs.live_instruction(r) OR$b$),
  ('data.run_agenda(uuid,integer)',
   $a$||coalesce((SELECT jsonb_build_object('cloud',$a$,
   $b$||coalesce((SELECT jsonb_build_object('sale',jsonb_build_object(
       'grantId',x.terms->'accountId','version',x.terms->'accountVersion','eurPerUsd',x.terms->'eurPerUsd',
       'inputUsdPer1M',x.terms#>'{price,price,inputUsdPer1M}','outputUsdPer1M',x.terms#>'{price,price,outputUsdPer1M}'))
       FROM billing.agent_sale x WHERE x.wake_id=r.wake_id),'{}'::jsonb)
     ||coalesce((SELECT jsonb_build_object('cloud',$b$),
  ('data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint)',
   $a$OR NOT jobs.live_instruction(r)$a$,
   $b$OR NOT (jobs.live_instruction(r) OR jobs.live_sale(r))$b$),
  ('data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint)',
   $a$jobs.mutable_agent_lease(run,gen)$a$,
   $b$jobs.sale_step_lease(run,gen,task,step_kind)$b$),
  ('data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint)',
   $a$SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;$a$,
   $b$IF task IS DISTINCT FROM r.package_id AND EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id)
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;$b$),
  ('jobs.mutable_agent_lease(uuid,integer)',
   $a$DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN$a$,
   $b$DECLARE r jobs.agent_run;
BEGIN
 IF session_user='cf_agent' THEN PERFORM billing.lock_agent_sale(run); END IF;
 r:=jobs.agent_lease(run,gen);$b$),
  ('data.agent_closing_step(uuid,integer,text,text,text,text,integer,bigint)',
   $a$DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); n integer;
BEGIN$a$,
   $b$DECLARE r jobs.agent_run; n integer;
BEGIN
 IF session_user='cf_agent' THEN PERFORM billing.lock_agent_sale(run); END IF;
 r:=jobs.agent_lease(run,gen);$b$),
  ('jobs.mutable_agent_lease(uuid,integer)',
   $a$IF jobs.repository_check_required(r.wake_id) OR EXISTS($a$,
   $b$IF (EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) AND jobs.live_agent(r) IS NOT TRUE)
   OR jobs.repository_check_required(r.wake_id) OR EXISTS($b$),
  -- Serialize the final meter write with recovery, even before a crashed call is marked held.
  ('app.settle_provider_usage(uuid,integer)',
   $a$UPDATE app.provider_usage u SET cost_cents=cost$a$,
   $b$IF session_user='cf_agent' THEN
   PERFORM FROM billing.agent_dispatch d JOIN jobs.agent_run r ON r.id=d.run_id
     JOIN billing.agent_sale s ON s.wake_id=r.wake_id WHERE d.ref=$1 FOR UPDATE OF r;
   IF FOUND AND EXISTS(SELECT FROM billing.agent_dispatch d JOIN jobs.agent_run r ON r.id=d.run_id
     WHERE d.ref=$1 AND (r.settled_at IS NOT NULL OR r.failure IS NOT NULL OR jobs.sale_overdue(r)))
   THEN RETURN false; END IF;
 END IF;
 UPDATE app.provider_usage u SET cost_cents=cost$b$),
  ('billing.protect_agent_usage()',
   $a$WHERE d.ref=OLD.id AND r.failure='acceptance_unknown'$a$,
   $b$WHERE d.ref=OLD.id AND (r.failure='acceptance_unknown' OR
     (r.settled_at IS NOT NULL AND EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id)))$b$),
  ('billing.protect_instruction_usage()',
   $a$JOIN billing.agent_instruction i ON i.wake_id=r.wake_id$a$,
   $b$JOIN (SELECT wake_id FROM billing.agent_instruction UNION ALL SELECT wake_id FROM billing.agent_sale) i
     ON i.wake_id=r.wake_id$b$),
  ('jobs.claim_agent_run(uuid,bigint)',
   $a$SELECT * INTO r FROM jobs.agent_run WHERE id=run AND runner='platform' AND state='queued' FOR UPDATE;$a$,
   $b$PERFORM billing.lock_agent_sale(run);
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND runner='platform' AND state='queued' FOR UPDATE;$b$),
  (reserve_call,
   $a$DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); result text; account uuid;
BEGIN$a$,
   $b$DECLARE r jobs.agent_run; result text; account uuid; sale jsonb;
BEGIN
 IF session_user='cf_agent' THEN PERFORM billing.lock_agent_sale(run); END IF;
 r:=jobs.agent_lease(run,gen);
 SELECT terms INTO sale FROM billing.agent_sale WHERE wake_id=r.wake_id;$b$),
  (reserve_call,
   $a$IF n IS DISTINCT FROM 1 OR route IS DISTINCT FROM 'cloud'$a$,
   $b$IF sale IS NOT NULL THEN
      IF billing.purchase_lock('cloud','openrouter','agent',billing.model_account()) IS NOT NULL
        OR NOT jobs.sale_service() THEN RETURN 'stopped'; END IF;
      IF (n BETWEEN 1 AND 30 AND route='cloud' AND model_name=r.model AND fx=sale->>'eurPerUsd'
         AND exposure BETWEEN 1 AND cap AND cap<=ceil(exposure::bigint*(100+(sale->>'markupPercent')::int)/100.0)
         AND cap::bigint+prior<=r.maximum_cents AND prior=billing.agent_sale_cost(r,false))
         IS NOT TRUE THEN RETURN 'conflict'; END IF;
    ELSIF n IS DISTINCT FROM 1 OR route IS DISTINCT FROM 'cloud'$b$),
  (reserve_call,
   $a$result:=app.reserve_provider_usage('openrouter',reference_id,exposure);$a$,
   $b$BEGIN
     result:=app.reserve_provider_usage('openrouter',reference_id,exposure);
     IF result='ok' AND sale IS NOT NULL AND billing.reserve_trial_ai(r.organization_id,reference_id,exposure,billing.now_ms()) IS NOT TRUE
       THEN RAISE SQLSTATE 'CF001'; END IF;
   EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   END;$b$),
  ('jobs.renew_agent_run(uuid,integer,bigint)',
   $a$DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);$a$,
   $b$DECLARE r jobs.agent_run;$b$),
  ('jobs.renew_agent_run(uuid,integer,bigint)',
   $a$BEGIN$a$,
   $b$BEGIN
 IF session_user='cf_agent' THEN PERFORM billing.lock_agent_sale(run); END IF;
 r:=jobs.agent_lease(run,gen);
 IF EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) THEN
   PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
   IF billing.purchase_lock('cloud','openrouter','agent',billing.model_account()) IS NOT NULL
     OR NOT jobs.sale_service() THEN RETURN false; END IF;
 END IF;$b$),
  (settle_run,
   $a$SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;$a$,
   $b$PERFORM billing.lock_agent_sale(run);
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;$b$),
  (settle_run,
   $a$IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents THEN RETURN 'invalid'; END IF;$a$,
   $b$IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents THEN RETURN 'invalid'; END IF;
 IF EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) THEN
   IF r.failure IS NOT NULL THEN RETURN 'conflict'; END IF;
   charged:=billing.agent_sale_cost(r);
   IF charged IS NULL THEN RETURN 'conflict'; END IF;
   IF charged=0 THEN
     IF EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id AND deadline IS NOT NULL) THEN
       PERFORM jobs.finish_agent_run(r,'cancelled',0,tokens_in,tokens_out,'stopped',at_ms);
       RETURN 'cancelled_free';
     END IF;
     PERFORM jobs.finish_agent_run(r,final,0,tokens_in,tokens_out,left(failure_code,80),at_ms);
     RETURN 'waived';
   END IF;
 END IF;$b$),
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)',
   $a$ELSIF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$a$,
   $b$ELSIF EXISTS(SELECT FROM billing.agent_sale WHERE wake_id=r.wake_id) THEN
     IF r.settled_at IS NOT NULL OR charged IS DISTINCT FROM
        (CASE WHEN jobs.sale_overdue(r) THEN 0 ELSE billing.agent_sale_cost(r) END)
        OR NOT EXISTS(SELECT FROM billing.ledger_event e JOIN jobs.task_wake k ON k.id=r.wake_id AND k.run_id=r.id
          WHERE e.source='agent' AND e.source_id=r.id AND e.organization_id=r.organization_id AND e.kind='reserve'
          AND k.by_actor='user:'||e.beneficiary AND e.cents=r.maximum_cents AND e.price_version=r.price_version)
       THEN RAISE check_violation; END IF;
     IF NOT billing.purchase_settle(r.organization_id,'agent',r.id,charged,at_ms) THEN RAISE check_violation; END IF;
   ELSIF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$b$),
  ('jobs.guard_held_run()',
   $a$IF NEW.state='failed' AND NEW.failure='connect_recovered' AND NEW.settled_at IS NOT NULL
   AND NEW.charged_cents=(SELECT x.charged FROM billing.agent_connect_run x
     WHERE x.run_id=OLD.id AND x.receipt IS NOT NULL)$a$,
   $b$IF NEW.state='failed' AND NEW.settled_at IS NOT NULL AND (
     (session_user IN ('cf_agent','cf_worker') AND NEW.failure='model_unavailable' AND NEW.charged_cents=0 AND jobs.sale_overdue(OLD))
     OR (NEW.failure='connect_recovered' AND NEW.charged_cents=(SELECT x.charged FROM billing.agent_connect_run x
       WHERE x.run_id=OLD.id AND x.receipt IS NOT NULL)))$b$),
  ('jobs.recover_agent_runs(bigint)',
   $a$FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.failure IS DISTINCT FROM 'acceptance_unknown'$a$,
   $b$n:=n+jobs.recover_sales();
 FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.failure IS DISTINCT FROM 'acceptance_unknown'
   AND NOT EXISTS(SELECT FROM billing.agent_sale s WHERE s.wake_id=x.wake_id)$b$)
 ) changes(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $changes$;

