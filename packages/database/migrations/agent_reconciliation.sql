-- Keep the provider reservation and its original tariff together. Diagnostic
-- events expire and must never establish the payer or the price of a receipt.
CREATE TABLE billing.agent_dispatch (
 ref uuid PRIMARY KEY REFERENCES app.provider_usage(id),
 run_id uuid NOT NULL REFERENCES jobs.agent_run(id),
 generation integer NOT NULL CHECK (generation>0),
 round integer NOT NULL CHECK (round>0),
 model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
 account_id uuid NOT NULL,
 channel text NOT NULL CHECK (channel IN ('selfhost','connect','cloud')),
 eur_per_usd text NOT NULL CHECK (eur_per_usd~'^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$' AND eur_per_usd::numeric>0),
 prior_cents integer NOT NULL CHECK (prior_cents>=0),
 maximum_cents integer NOT NULL CHECK (maximum_cents>0),
 UNIQUE(run_id,round)
);
CREATE TABLE billing.agent_receipt (
 ref uuid PRIMARY KEY REFERENCES billing.agent_dispatch(ref),
 external_id text NOT NULL UNIQUE CHECK (length(external_id) BETWEEN 6 AND 160),
 evidence text NOT NULL UNIQUE CHECK (evidence~'^[a-f0-9]{64}$'),
 amount_usd text NOT NULL,
 outcome text NOT NULL CHECK ((outcome='not_charged' AND amount_usd='0') OR (outcome='charged' AND amount_usd::numeric>0)),
 operator_cents integer NOT NULL CHECK (operator_cents>=0),
 charged_cents integer NOT NULL CHECK (charged_cents>=0),
 actor text NOT NULL,
 at_ms bigint NOT NULL
);
ALTER TABLE billing.agent_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_dispatch FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.agent_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.agent_dispatch TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.agent_receipt TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.agent_dispatch,billing.agent_receipt FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_dispatch BEFORE UPDATE OR DELETE ON billing.agent_dispatch
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER immutable_receipt BEFORE UPDATE OR DELETE ON billing.agent_receipt
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

CREATE FUNCTION jobs.reserve_agent_call(run uuid,gen integer,reference_id uuid,n integer,model_name text,
  route text,fx text,prior integer,cap integer,exposure integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); result text; account uuid;
BEGIN
 IF r.runner<>'platform' OR r.failure IS NOT NULL OR exposure<=0 OR (n=1 AND prior<>0)
    OR (r.maximum_cents>0 AND prior::bigint+cap>r.maximum_cents)
    OR (r.maximum_cents=0 AND (route<>'selfhost' OR prior<>0))
    OR EXISTS (SELECT FROM app.provider_usage WHERE id=reference_id)
    OR (SELECT count(*) FROM billing.agent_dispatch WHERE run_id=run)<>n-1
    OR EXISTS (SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
      WHERE d.run_id=run AND u.cost_cents IS NULL)
 THEN RETURN 'conflict'; END IF;
 result:=app.reserve_provider_usage('openrouter',reference_id,exposure);
 IF result='ok' THEN
   SELECT grant_id INTO STRICT account FROM app.provider_setting WHERE kind='openrouter';
   INSERT INTO billing.agent_dispatch VALUES(reference_id,run,gen,n,model_name,account,route,fx,prior,cap);
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer) TO cf_worker;

-- A worker cannot settle a held run even if it supplies the new generation.
CREATE TRIGGER held_agent_run BEFORE UPDATE ON jobs.agent_run
 FOR EACH ROW WHEN (OLD.failure='acceptance_unknown' AND session_user<>'cf_migrate')
 EXECUTE FUNCTION billing.immutable_posting();

CREATE FUNCTION billing.protect_agent_usage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS (SELECT FROM billing.agent_dispatch d JOIN jobs.agent_run r ON r.id=d.run_id
   WHERE d.ref=OLD.id AND r.failure='acceptance_unknown') THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.protect_agent_usage() FROM PUBLIC;
CREATE TRIGGER held_agent_usage BEFORE UPDATE OF cost_cents ON app.provider_usage
 FOR EACH ROW WHEN (OLD.kind='openrouter' AND session_user<>'cf_migrate')
 EXECUTE FUNCTION billing.protect_agent_usage();

-- An operator-paid call can be in flight even when the wallet cap is zero.
CREATE OR REPLACE FUNCTION jobs.recover_agent_runs(at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; charged integer; n integer:=0;
BEGIN
 PERFORM data.worker_only();
 FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.runner='platform' AND x.failure IS DISTINCT FROM 'acceptance_unknown'
   AND ((x.state='running' AND x.lease_until<=at_ms) OR (x.state='queued' AND x.created_at<=at_ms-600000))
   AND NOT EXISTS (SELECT FROM pgboss.job q WHERE q.name='agent-v1' AND q.id=x.id AND q.state IN ('created','retry','active'))
   ORDER BY x.created_at,x.id LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
   charged:=0;
   IF r.state='running' THEN
     IF r.maximum_cents>0 THEN
       SELECT max(t.cost_cents) INTO charged FROM data.task_step t
         WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id;
     END IF;
     IF charged IS NULL OR charged NOT BETWEEN 0 AND r.maximum_cents OR EXISTS (
       SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
       WHERE d.run_id=r.id AND u.cost_cents IS NULL
     ) THEN
       PERFORM jobs.hold_agent_run(r.id,r.generation);
       CONTINUE;
     END IF;
   END IF;
   PERFORM jobs.finish_agent_run(r,'timed_out',charged,NULL,NULL,'time_limit',at_ms);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
