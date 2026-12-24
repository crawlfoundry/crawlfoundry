-- One agent run is one Connect sale. The relay reserves its maximum once and
-- captures the proven model cost once. The self-host posts no balance of its
-- own, it only holds the limits that already apply to every agent run.
-- Prompts are never stored. A model reply is kept until the next round.
CREATE TABLE billing.connect_agent (
 sale_id uuid PRIMARY KEY REFERENCES billing.connect_sale(id) ON DELETE CASCADE,
 profile text NOT NULL CHECK (profile ~ '^[0-9a-f]{64}$'),
 model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
 eur_per_usd text NOT NULL CHECK (eur_per_usd ~ '^(0|[1-9][0-9]{0,3})([.][0-9]{1,18})?$' AND eur_per_usd ~ '[1-9]'),
 closes_at bigint NOT NULL CHECK (closes_at>0)
);
CREATE TABLE billing.connect_agent_call (
 sale_id uuid NOT NULL REFERENCES billing.connect_agent(sale_id) ON DELETE CASCADE,
 round integer NOT NULL CHECK (round BETWEEN 1 AND 30),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
 maximum_usd numeric NOT NULL CHECK (maximum_usd>0),
 state text NOT NULL CHECK (state IN ('sent','ready','failed','lost')),
 usd numeric CHECK (usd BETWEEN 0 AND maximum_usd),
 tokens_in integer CHECK (tokens_in>=0),
 tokens_out integer CHECK (tokens_out>=0),
 reply jsonb CHECK (octet_length(reply::text)<=1048576),
 sent_at bigint NOT NULL,
 finished_at bigint,
 PRIMARY KEY (sale_id,round),
 CHECK ((state='sent')=(finished_at IS NULL) AND (state='ready')=(usd IS NOT NULL) AND (state='ready' OR reply IS NULL))
);
-- The self-host side: the approval of one start and the durable intent of a run.
CREATE TABLE billing.agent_connect (
 wake_id uuid PRIMARY KEY REFERENCES jobs.task_wake(id) ON DELETE CASCADE,
 terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object' AND octet_length(terms::text)<=4096)
);
CREATE TABLE billing.agent_connect_run (
 run_id uuid PRIMARY KEY REFERENCES jobs.agent_run(id) ON DELETE CASCADE,
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 opened_at bigint NOT NULL,
 charged integer CHECK (charged>=0),
 receipt jsonb CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=4096),
 settled_at bigint,
 CHECK (num_nonnulls(charged,receipt,settled_at) IN (0,3))
);
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['connect_agent','connect_agent_call','agent_connect','agent_connect_run'] LOOP
   EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY',name);
   EXECUTE format('ALTER TABLE billing.%I FORCE ROW LEVEL SECURITY',name);
   EXECUTE format('CREATE POLICY maintenance ON billing.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
   EXECUTE format('REVOKE ALL ON billing.%I FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
CREATE TRIGGER fixed_connect_agent BEFORE UPDATE ON billing.connect_agent
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER fixed_agent_connect BEFORE UPDATE ON billing.agent_connect
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER fixed_agent_receipt BEFORE UPDATE ON billing.agent_connect_run
 FOR EACH ROW WHEN (OLD.receipt IS NOT NULL) EXECUTE FUNCTION billing.immutable_posting();

-- Relay ----------------------------------------------------------------------

-- One rounding over the exact sum. 140 is the full purchase with 40 percent.
CREATE FUNCTION billing.connect_agent_cents(sale uuid,extra numeric,percent integer DEFAULT 140) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ceil((extra+coalesce((SELECT sum(c.usd) FROM billing.connect_agent_call c WHERE c.sale_id=a.sale_id),0))
   *a.eur_per_usd::numeric*percent)::bigint FROM billing.connect_agent a WHERE a.sale_id=sale
$$;

CREATE FUNCTION billing.connect_agent_view(sale uuid,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN s.state<>'sent' THEN jsonb_build_object('kind','agent-closed','receipt',s.receipt||t.totals)
   ELSE jsonb_build_object('kind','agent-open','operation',s.operation_id,'maximumCents',s.maximum,
     'spentCents',billing.connect_agent_cents(s.id,0),'spentUsd',t.usd,'closesAt',a.closes_at,'rounds',t.totals->'rounds','turn',
     (SELECT jsonb_build_object('round',c.round,'state',c.state,'reply',c.reply) FROM billing.connect_agent_call c
       WHERE c.sale_id=s.id AND c.round=n)) END
   FROM billing.connect_sale s JOIN billing.connect_agent a ON a.sale_id=s.id CROSS JOIN LATERAL (
     SELECT trim_scale(coalesce(sum(c.usd),0))::text AS usd,jsonb_build_object('rounds',count(*) FILTER(WHERE c.state='ready'),
       'inputTokens',coalesce(sum(c.tokens_in),0),'outputTokens',coalesce(sum(c.tokens_out),0)) AS totals
     FROM billing.connect_agent_call c WHERE c.sale_id=s.id) t
   WHERE s.id=sale),'{"kind":"agent-unknown"}'::jsonb)
$$;

CREATE FUNCTION billing.connect_agent_open(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,profile_hash text,model_name text,fx text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; at_ms bigint; bucket text; used bigint;
 cap billing.budget; allowed boolean; share integer:=ceil(price/1.4)::integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.connect.simulated'));
 g:=billing.connect_key(gid,installation_id,key_hash);
 IF NOT billing.connect_agents_released() OR g.redeemed_at IS NULL OR (price BETWEEN 1 AND 500) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op;
 IF FOUND THEN
   IF s.fingerprint<>body_hash THEN RAISE insufficient_privilege; END IF;
   RETURN billing.connect_agent_view(s.id,NULL);
 END IF;
 PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 PERFORM FROM app.membership WHERE organization_id=g.organization_id AND user_id=g.approver FOR SHARE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 bucket:=(at_ms/86400000)::text;
 -- Market data and agents share the daily limit and the risk limit.
 SELECT coalesce(sum(coalesce(charged,maximum)),0) INTO used FROM billing.connect_sale
   WHERE grant_id=gid AND sent_at/86400000=at_ms/86400000;
 allowed:=billing.connect_valid(g) AND used+price<=g.daily_limit AND (SELECT coalesce(sum(exposure),0)
   FROM billing.connect_sale WHERE state<>'denied' AND (state IN ('sent','unresolved') OR sent_at>=at_ms-86400000))
   +share<=500;
 SELECT * INTO cap FROM billing.budget WHERE kind='organization' AND subject=g.organization_id::text
   AND unit='cents' AND period='daily' FOR UPDATE;
 IF cap.id IS NOT NULL AND allowed THEN
   INSERT INTO billing.counter(budget,"window") VALUES(cap.id,bucket) ON CONFLICT DO NOTHING;
   PERFORM FROM billing.counter WHERE budget=cap.id AND "window"=bucket AND cap.maximum-reserved-consumed>=price FOR UPDATE;
   allowed:=FOUND;
 END IF;
 INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)
   VALUES(gen_random_uuid(),gid,op,body_hash,price,share,at_ms,'sent') RETURNING * INTO s;
 INSERT INTO billing.connect_agent VALUES(s.id,profile_hash,model_name,fx,at_ms+900000);
 IF allowed IS TRUE THEN
   allowed:=billing.wallet_reserve(g.organization_id,'connect',s.id,g.approver,price,price,g.price_version,at_ms);
 END IF;
 IF allowed IS TRUE THEN
   UPDATE billing.counter SET reserved=reserved+price WHERE budget=cap.id AND "window"=bucket;
 ELSE
   PERFORM billing.connect_close(s,'denied',at_ms,NULL);
 END IF;
 RETURN billing.connect_agent_view(s.id,NULL);
END $$;

-- True exactly once per round. Only that caller may reach the model.
CREATE FUNCTION billing.connect_agent_begin(gid uuid,installation_id uuid,key_hash text,op uuid,n integer,body_hash text,
 profile_hash text,ceiling_usd numeric) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; s billing.connect_sale; a billing.connect_agent; c billing.connect_agent_call;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 g:=billing.connect_key(gid,installation_id,key_hash);
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op FOR UPDATE;
 SELECT * INTO a FROM billing.connect_agent WHERE sale_id=s.id;
 IF a.sale_id IS NULL OR a.profile IS DISTINCT FROM profile_hash THEN RAISE insufficient_privilege; END IF;
 IF s.state<>'sent' THEN RETURN false; END IF;
 SELECT * INTO c FROM billing.connect_agent_call WHERE sale_id=s.id AND round=n;
 IF FOUND THEN
   IF c.fingerprint<>body_hash THEN RAISE insufficient_privilege; END IF;
   RETURN false;
 END IF;
 IF NOT billing.connect_agents_released() OR NOT billing.connect_valid(g) OR at_ms>=a.closes_at
   OR n<>(SELECT count(*)+1 FROM billing.connect_agent_call WHERE sale_id=s.id)
   OR EXISTS(SELECT FROM billing.connect_agent_call WHERE sale_id=s.id AND state IN ('sent','lost'))
   OR (billing.connect_agent_cents(s.id,ceiling_usd)<=s.maximum) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_agent_call SET reply=NULL WHERE sale_id=s.id AND reply IS NOT NULL;
 INSERT INTO billing.connect_agent_call(sale_id,round,fingerprint,maximum_usd,state,sent_at)
   VALUES(s.id,n,body_hash,ceiling_usd,'sent',at_ms);
 RETURN true;
END $$;

-- A reply without a proven cost, or one above its ceiling, is the operator's
-- loss. It never becomes an apparently exact charge.
CREATE FUNCTION billing.connect_agent_end(gid uuid,op uuid,n integer,result jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; c billing.connect_agent_call; cost numeric:=(result->>'usd')::numeric;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT billing.connect_agents_released() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM billing.connect_sale WHERE grant_id=gid AND operation_id=op FOR UPDATE;
 SELECT * INTO c FROM billing.connect_agent_call WHERE sale_id=s.id AND round=n FOR UPDATE;
 IF s.state IS DISTINCT FROM 'sent' OR c.state IS DISTINCT FROM 'sent' THEN RETURN; END IF;
 IF result->>'state'='ready' AND cost BETWEEN 0 AND c.maximum_usd THEN
   UPDATE billing.connect_agent_call SET state='ready',usd=cost,tokens_in=(result->>'inputTokens')::integer,
     tokens_out=(result->>'outputTokens')::integer,reply=result->'reply',finished_at=at_ms WHERE sale_id=s.id AND round=n;
 ELSE
   UPDATE billing.connect_agent_call SET state=CASE WHEN result->>'state'='failed' THEN 'failed' ELSE 'lost' END,
     finished_at=at_ms WHERE sale_id=s.id AND round=n;
 END IF;
END $$;

-- Closing never waits longer than one model call. Proven rounds are charged,
-- an unanswered one is not. Repeating the command returns the same receipt.
CREATE FUNCTION billing.connect_agent_settle(sale uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO STRICT s FROM billing.connect_sale WHERE id=sale FOR UPDATE;
 IF s.state<>'sent' THEN RETURN true; END IF;
 IF EXISTS(SELECT FROM billing.connect_agent_call WHERE sale_id=sale AND state='sent' AND sent_at>at_ms-200000)
 THEN RETURN false; END IF;
 UPDATE billing.connect_agent_call SET state='lost',finished_at=at_ms WHERE sale_id=sale AND state='sent';
 UPDATE billing.connect_agent_call SET reply=NULL WHERE sale_id=sale AND reply IS NOT NULL;
 PERFORM billing.connect_close(s,CASE WHEN billing.connect_agent_cents(sale,0)>0 THEN 'completed' ELSE 'failed' END,at_ms,NULL);
 UPDATE billing.connect_sale SET exposure=greatest(1,billing.connect_agent_cents(sale,0,100)) WHERE id=sale;
 RETURN true;
END $$;
CREATE FUNCTION billing.connect_agent_control(gid uuid,installation_id uuid,key_hash text,op uuid,n integer,closing boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; sale uuid;
BEGIN
 -- The key check alone admits an ended pairing. Its receipt stays readable.
 g:=billing.connect_key(gid,installation_id,key_hash);
 IF NOT billing.connect_agents_released() OR g.redeemed_at IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT s.id INTO sale FROM billing.connect_sale s JOIN billing.connect_agent a ON a.sale_id=s.id
   WHERE s.grant_id=gid AND s.operation_id=op;
 IF closing AND sale IS NOT NULL AND NOT billing.connect_agent_settle(sale) THEN RETURN '{"kind":"pending"}'::jsonb; END IF;
 IF NOT billing.connect_valid(g) THEN n:=NULL; END IF;
 RETURN billing.connect_agent_view(sale,n);
END $$;

-- Self-host ------------------------------------------------------------------

CREATE FUNCTION jobs.agent_connect_grant(w uuid) RETURNS billing.connect_grant
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.* FROM app.workspace s JOIN billing.connect_grant g ON billing.connect_ceiling(g,s.organization_id) IS NOT NULL
 WHERE s.id=w AND billing.connect_agents_released() AND app.ready() AND app.agents_enabled(s.organization_id)
   AND jobs.platform_environment(s.organization_id)
 ORDER BY g.redeemed_at DESC,g.id LIMIT 1
$$;
CREATE FUNCTION jobs.agent_connect_terms(w uuid,task uuid,terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.agent a JOIN data.work_package p ON p.workspace_id=w AND p.id=task
    JOIN app.workspace s ON s.id=w AND s.organization_id=a.organization_id
    CROSS JOIN LATERAL jobs.agent_connect_grant(w) g
   WHERE a.id=(terms->>'agentId')::uuid AND a.revision=(terms->>'revision')::int AND a.state='active'
     AND (a.workspace_id IS NULL OR a.workspace_id=w) AND data.task_target(w,task)=a.id AND p.decision IS NULL
     AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
     AND (terms->>'brief')::int=coalesce((SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task),1)
     AND g.id=(terms->>'grantId')::uuid AND g.price_version=(terms->>'priceVersion')::int)
$$;
CREATE FUNCTION jobs.agent_connect_allowed(k jobs.task_wake,model_name text,brief integer,cap integer,version integer,starting boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.agent_connect c WHERE c.wake_id=k.id AND k.reason='user_start_now' AND k.by_actor LIKE 'user:%'
   AND k.target_agent=(c.terms->>'agentId')::uuid AND k.maximum_cents=cap AND cap=(c.terms->>'cap')::int
   AND version=(c.terms->>'priceVersion')::int AND model_name=c.terms->>'model' AND brief=(c.terms->>'brief')::int
   AND (NOT starting OR (app.agent_source()='connect'
     AND (c.terms->>'expiresAt')::bigint>extract(epoch FROM statement_timestamp())*1000))
   AND jobs.agent_connect_terms(k.workspace_id,k.package_id,c.terms))
$$;

-- Runs through this pairing today, plus any that is not settled yet.
CREATE FUNCTION billing.connect_agent_used(g billing.connect_grant,team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(r.charged_cents,r.maximum_cents)),0) FROM billing.agent_connect c
 JOIN jobs.agent_run r ON r.wake_id=c.wake_id
 WHERE (c.terms->>'grantId')::uuid=g.id AND r.organization_id=team
   AND (r.settled_at IS NULL OR r.created_at>=at_ms/86400000*86400000)
$$;
CREATE FUNCTION data.agent_connect_offer(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); left_cents bigint;
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.agent_source() IS DISTINCT FROM 'connect'
 THEN RETURN NULL; END IF;
 g:=jobs.agent_connect_grant(w);
 IF g.id IS NULL THEN RETURN '{"kind":"none"}'::jsonb; END IF;
 left_cents:=billing.connect_remaining(g,app.config('org')::uuid,at_ms);
 SELECT least(left_cents,(SELECT monthly_cents FROM app.agent_site_cap WHERE workspace_id=w)-jobs.site_used(w,at_ms)) INTO left_cents;
 RETURN jsonb_build_object('kind','connect','grantId',g.id,'priceVersion',g.price_version,
   'remaining',least(500,greatest(0,left_cents)));
END $$;
CREATE FUNCTION data.connect_agent_start(w uuid,task uuid,cap integer,idem uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); refused jsonb:='{"status":"conflict"}';
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.agent_source() IS DISTINCT FROM 'connect'
   OR NOT app.agent_costs(app.config('org')::uuid,app.config('actor')) OR jsonb_typeof(terms) IS DISTINCT FROM 'object'
   OR NOT (terms ?& ARRAY['expiresAt','agentId','revision','brief','model','grantId','priceVersion']) THEN RETURN refused; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF (cap BETWEEN 1 AND 500 AND (terms->>'expiresAt')::bigint BETWEEN at_ms+1 AND at_ms+300000
   AND jobs.agent_connect_terms(w,task,terms)) IS NOT TRUE THEN RETURN refused; END IF;
 -- Also replaces an open hint from another agent, which never had an approval.
 UPDATE jobs.task_wake k SET state='cancelled',finished_at=at_ms WHERE k.workspace_id=w AND k.package_id=task
   AND k.target_agent=(terms->>'agentId')::uuid AND k.reason IN ('user_start_now','agent','handback') AND k.state='open' AND k.run_id IS NULL
   AND NOT EXISTS(SELECT FROM billing.agent_connect x WHERE x.wake_id=k.id
     AND (x.terms->>'expiresAt')::bigint>at_ms AND jobs.agent_connect_terms(w,task,x.terms));
 result:=data.task_start(w,task,cap,idem);
 IF result->>'status'='requested' THEN
   IF (result->>'agentId')::uuid IS DISTINCT FROM (terms->>'agentId')::uuid THEN RAISE insufficient_privilege; END IF;
   INSERT INTO billing.agent_connect VALUES((result->>'wakeId')::uuid,terms||jsonb_build_object('cap',cap));
 ELSIF result->>'status'='same' THEN
   IF NOT EXISTS(SELECT FROM billing.agent_connect x WHERE x.wake_id=(result->>'wakeId')::uuid
      AND x.terms @> connect_agent_start.terms AND (x.terms->>'cap')::int=cap) THEN RETURN refused; END IF;
   result:=result||jsonb_build_object('agentId',terms->'agentId');
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION jobs.live_connect(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.task_wake k WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken'
    AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id
    AND r.provider='crawlfoundry' AND r.connection_id IS NULL AND r.agent_id=k.target_agent
    AND jobs.agent_connect_allowed(k,r.model,r.brief_version,r.maximum_cents,r.price_version,r.state='queued'))
$$;
CREATE FUNCTION jobs.connect_run(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.agent_connect WHERE wake_id=r.wake_id)
$$;

-- Written before the first request leaves. Without it a run costs nothing.
CREATE FUNCTION jobs.open_connect_run(run uuid,gen integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF NOT jobs.connect_run(r) OR r.failure IS NOT NULL OR NOT jobs.live_connect(r) THEN RETURN false; END IF;
 INSERT INTO billing.agent_connect_run(run_id,grant_id,opened_at)
   SELECT r.id,(terms->>'grantId')::uuid,floor(extract(epoch FROM clock_timestamp())*1000) FROM billing.agent_connect WHERE wake_id=r.wake_id;
 RETURN true;
END $$;
CREATE FUNCTION jobs.keep_connect_receipt(r jobs.agent_run,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x billing.agent_connect_run; amount integer:=(proof->>'chargedCents')::integer;
BEGIN
 SELECT * INTO x FROM billing.agent_connect_run WHERE run_id=r.id FOR UPDATE;
 IF x.receipt IS NOT NULL THEN RETURN x.charged=amount; END IF;
 IF (x.run_id IS NOT NULL AND amount BETWEEN 0 AND r.maximum_cents AND (proof->>'operation')::uuid=r.id
   AND (proof->>'grantId')::uuid=x.grant_id AND (amount=0 OR proof->>'state'='completed')) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE billing.agent_connect_run SET charged=amount,receipt=proof,settled_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE run_id=r.id;
 RETURN true;
END $$;
CREATE FUNCTION jobs.record_connect_receipt(run uuid,gen integer,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RETURN jobs.keep_connect_receipt(jobs.agent_lease(run,gen),proof); END $$;

-- A crash or a lost connection leaves a held run. The relay's receipt settles
-- it later. Neither side repeats a model call for it.
CREATE FUNCTION jobs.held_connect_runs(lim integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('runId',h.run_id,'grantId',h.grant_id)) FROM (
   SELECT x.* FROM billing.agent_connect_run x JOIN jobs.agent_run r ON r.id=x.run_id
   WHERE x.receipt IS NULL AND r.settled_at IS NULL AND r.failure='acceptance_unknown'
   ORDER BY x.opened_at,x.run_id LIMIT least(greatest(coalesce(lim,20),1),50)) h),'[]'::jsonb);
END $$;
CREATE FUNCTION jobs.recover_connect_run(run uuid,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run FOR UPDATE;
 IF r.id IS NULL OR r.settled_at IS NOT NULL OR r.failure IS DISTINCT FROM 'acceptance_unknown'
   OR NOT jobs.keep_connect_receipt(r,proof) THEN RETURN false; END IF;
 PERFORM jobs.finish_agent_run(r,'failed',(proof->>'chargedCents')::integer,(proof->>'inputTokens')::integer,
   (proof->>'outputTokens')::integer,'connect_recovered',floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 RETURN true;
END $$;

-- A held run stays frozen. The only new way out is the stored receipt of its
-- own Connect order, with exactly the charged amount. Every other held run
-- still needs the maintenance role.
CREATE FUNCTION jobs.guard_held_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.state='failed' AND NEW.failure='connect_recovered' AND NEW.settled_at IS NOT NULL
   AND NEW.charged_cents=(SELECT x.charged FROM billing.agent_connect_run x
     WHERE x.run_id=OLD.id AND x.receipt IS NOT NULL)
   AND to_jsonb(NEW)-ARRAY['state','failure','charged_cents','tokens_in','tokens_out','finished_at','settled_at','lease_until']
     =to_jsonb(OLD)-ARRAY['state','failure','charged_cents','tokens_in','tokens_out','finished_at','settled_at','lease_until']
 THEN RETURN NEW; END IF;
 RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Held agent run';
END $$;
REVOKE ALL ON FUNCTION jobs.guard_held_run() FROM PUBLIC,cf_app,cf_worker;
DROP TRIGGER held_agent_run ON jobs.agent_run;
CREATE TRIGGER held_agent_run BEFORE UPDATE ON jobs.agent_run FOR EACH ROW
 WHEN (OLD.failure='acceptance_unknown' AND session_user<>'cf_migrate') EXECUTE FUNCTION jobs.guard_held_run();

-- The same admission, holds, lease, stop switch and recovery as every run.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 admission regprocedure:='jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)';
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('billing.connect_close(billing.connect_sale,text,bigint,jsonb)'::regprocedure,
  $a$IF simulated THEN
   IF final_state='completed' THEN amount:=s.maximum; END IF;$a$,
  $b$IF EXISTS(SELECT FROM billing.connect_agent WHERE sale_id=s.id) THEN
   IF final_state='completed' THEN
     amount:=billing.connect_agent_cents(s.id,0);
     IF (amount BETWEEN 1 AND s.maximum) IS NOT TRUE THEN RAISE check_violation; END IF;
   END IF;
   SELECT trim_scale(coalesce(sum(c.usd),0))::text INTO invoice FROM billing.connect_agent_call c WHERE c.sale_id=s.id;
 ELSIF simulated THEN
   IF final_state='completed' THEN amount:=s.maximum; END IF;$b$),
 ('billing.connect_cleanup()'::regprocedure,
  'FOR s IN SELECT x.* FROM billing.connect_sale x JOIN billing.connect_grant g',
  $b$FOR s IN SELECT x.* FROM billing.connect_sale x JOIN billing.connect_agent a ON a.sale_id=x.id
     JOIN billing.connect_grant g ON g.id=x.grant_id
     WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.state='sent' AND a.closes_at<=at_ms
     ORDER BY a.closes_at,x.id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP
   PERFORM billing.connect_agent_settle(s.id);
 END LOOP;
 FOR s IN SELECT x.* FROM billing.connect_sale x JOIN billing.connect_grant g$b$),
 ('billing.connect_remaining(billing.connect_grant,uuid,bigint)'::regprocedure,
  'SELECT billing.connect_ceiling(g,team)-','SELECT billing.connect_ceiling(g,team)-billing.connect_agent_used(g,team,at_ms)-'),
 ('jobs.agent_price(uuid)'::regprocedure,
  $a$RETURN (SELECT jsonb_build_object('workspaceId',s.id$a$,
  $b$IF app.agent_source()='connect' THEN
   RETURN (SELECT jsonb_build_object('connect',true,'organizationId',s.organization_id,'customerId',s.customer_id,
     'workspaceId',w,'priceVersion',g.price_version,'balanceCents',NULL,'reservedCents',NULL,'availableCents',NULL)
    FROM app.workspace s CROSS JOIN LATERAL jobs.agent_connect_grant(w) g WHERE s.id=w AND g.id IS NOT NULL);
 END IF;
 RETURN (SELECT jsonb_build_object('workspaceId',s.id$b$),
 (admission,$a$ELSIF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled';$a$,
  $b$ELSIF app.agent_source()='connect' OR EXISTS(SELECT FROM billing.agent_connect WHERE wake_id=k.id) THEN
     PERFORM FROM billing.connect_grant WHERE id=(jobs.agent_connect_grant(w)).id FOR UPDATE;
     IF provider_name IS DISTINCT FROM 'crawlfoundry' OR connection IS NOT NULL OR k.id IS NULL
       OR NOT jobs.agent_connect_allowed(k,model_name,brief,cap,price_ver,true) THEN RETURN 'disabled'; END IF;
     at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
     IF (billing.connect_remaining(jobs.agent_connect_grant(w),a.organization_id,at_ms)>=cap) IS NOT TRUE THEN RETURN 'limit'; END IF;
     PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
   ELSIF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled';$b$),
 (admission,$a$ELSIF billing.test_profile() THEN
       PERFORM FROM billing.wallet$a$,
  $b$ELSIF EXISTS(SELECT FROM billing.agent_connect WHERE wake_id=k.id) THEN
       NULL; -- The relay reserves the maximum. A second local posting would double it.
     ELSIF billing.test_profile() THEN
       PERFORM FROM billing.wallet$b$),
 ('jobs.live_agent(jobs.agent_run)'::regprocedure,
  'SELECT jobs.live_instruction(r) OR','SELECT jobs.live_connect(r) OR jobs.live_instruction(r) OR'),
 ('jobs.live_agent(jobs.agent_run)'::regprocedure,'(billing.test_profile() OR EXISTS(',
  '((billing.test_profile() AND NOT jobs.connect_run(r)) OR EXISTS('),
 ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)'::regprocedure,
  $a$IF NOT jobs.lock_platform(r.organization_id,r.environment) THEN$a$,
  $b$IF jobs.connect_run(r) THEN RETURN 'conflict'; END IF;
 IF NOT jobs.lock_platform(r.organization_id,r.environment) THEN$b$),
 ('data.run_agenda(uuid,integer)'::regprocedure,
  $a$||coalesce((SELECT jsonb_build_object('cloud',$a$,
  $b$||coalesce((SELECT jsonb_build_object('connect',jsonb_build_object('grantId',c.terms->'grantId'))
       FROM billing.agent_connect c WHERE c.wake_id=r.wake_id),'{}'::jsonb)
     ||coalesce((SELECT jsonb_build_object('cloud',$b$),
 ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
  $a$IF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$a$,
  $b$IF jobs.connect_run(r) THEN
     -- Only the relay's receipt may settle a run whose request could have left.
     IF charged IS DISTINCT FROM (SELECT CASE WHEN count(*)=0 THEN 0 ELSE max(x.charged) END
       FROM billing.agent_connect_run x WHERE x.run_id=r.id) THEN RAISE check_violation; END IF;
   ELSIF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$b$),
 ('jobs.recover_agent_runs(bigint)'::regprocedure,
  $a$IF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$a$,
  $b$IF jobs.connect_run(r) THEN
       SELECT CASE WHEN count(*)=0 THEN 0 ELSE max(x.charged) END INTO charged FROM billing.agent_connect_run x WHERE x.run_id=r.id;
     ELSIF EXISTS(SELECT FROM billing.agent_instruction WHERE wake_id=r.wake_id) THEN$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent funding in %: %',fn,marker; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;

DO $$
DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE (n.nspname='billing' AND p.proname LIKE 'connect\_agent\_%') OR (n.nspname='data' AND p.proname IN ('agent_connect_offer','connect_agent_start'))
     OR (n.nspname='jobs' AND p.proname IN ('agent_connect_grant','agent_connect_terms','agent_connect_allowed','live_connect','connect_run',
       'open_connect_run','keep_connect_receipt','record_connect_receipt','held_connect_runs','recover_connect_run'))
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',fn); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.agent_connect_offer(uuid),data.connect_agent_start(uuid,uuid,integer,uuid,jsonb),
 billing.connect_agent_open(uuid,uuid,text,uuid,text,integer,text,text,text),
 billing.connect_agent_begin(uuid,uuid,text,uuid,integer,text,text,numeric),billing.connect_agent_end(uuid,uuid,integer,jsonb),
 billing.connect_agent_control(uuid,uuid,text,uuid,integer,boolean) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.open_connect_run(uuid,integer),jobs.record_connect_receipt(uuid,integer,jsonb),
 jobs.held_connect_runs(integer),jobs.recover_connect_run(uuid,jsonb) TO cf_worker;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.open_connect_run(uuid,integer),jobs.record_connect_receipt(uuid,integer,jsonb),
    jobs.held_connect_runs(integer),jobs.recover_connect_run(uuid,jsonb) TO cf_agent;
 END IF;
END $$;
