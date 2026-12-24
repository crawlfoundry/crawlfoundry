-- The operator starts the short test that every new model passes before agents
-- may use it. One confirmed order names the models and the binding maximum. It
-- runs at most once: a lost process closes it at its maximum and never repeats it.
CREATE TABLE app.agent_model_test (
 id uuid PRIMARY KEY,
 requested_by text NOT NULL,
 requested_at bigint NOT NULL,
 maximum_cents integer NOT NULL,
 -- [{"release":"maker/model","name":"Model","cents":3}, ...]
 models jsonb NOT NULL,
 state text NOT NULL DEFAULT 'requested',
 started_at bigint,
 finished_at bigint,
 -- What was spent, with the full maximum of every request without a clear receipt.
 charged_cents integer,
 -- [{"name":"Model","result":"passed"}, ...]
 outcomes jsonb NOT NULL DEFAULT '[]'::jsonb,
 CONSTRAINT agent_model_test_bound CHECK (length(requested_by) BETWEEN 1 AND 200 AND requested_at>0
   AND maximum_cents BETWEEN 1 AND 100 AND charged_cents BETWEEN 0 AND 100
   AND jsonb_typeof(models)='array' AND jsonb_array_length(models) BETWEEN 1 AND 100 AND octet_length(models::text)<=50000
   AND jsonb_typeof(outcomes)='array' AND octet_length(outcomes::text)<=50000
   AND state IN ('requested','running','done','interrupted')
   AND (started_at IS NULL)=(state='requested')
   AND (finished_at IS NULL)=(state IN ('requested','running'))
   AND (charged_cents IS NULL)=(finished_at IS NULL))
);
CREATE UNIQUE INDEX agent_model_test_open ON app.agent_model_test((true)) WHERE state IN ('requested','running');
CREATE INDEX agent_model_test_recent ON app.agent_model_test(requested_at DESC);
ALTER TABLE app.agent_model_test ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_model_test FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.agent_model_test TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.agent_model_test FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION app.agent_model_test_month(at_ms bigint) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(charged_cents,maximum_cents)),0)::integer FROM app.agent_model_test
 WHERE requested_at>=app.utc_month_start(at_ms)
$$;
CREATE FUNCTION app.agent_model_tests() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.agent_model_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object(
   'monthUsedCents',app.agent_model_test_month(floor(extract(epoch FROM clock_timestamp())*1000)::bigint),
   'last',(SELECT jsonb_build_object('id',id,'state',state,'requestedAt',requested_at,'finishedAt',finished_at,
       'maximumCents',maximum_cents,'chargedCents',charged_cents,'outcomes',outcomes)
     FROM app.agent_model_test ORDER BY requested_at DESC,id LIMIT 1));
END $$;
CREATE FUNCTION app.request_agent_model_test(test uuid,maximum integer,wanted jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.agent_model_operator(); held app.agent_model_test;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 IF test IS NULL OR maximum IS NULL OR maximum NOT BETWEEN 1 AND 100 OR jsonb_typeof(wanted) IS DISTINCT FROM 'array'
    OR maximum IS DISTINCT FROM (SELECT sum((m->>'cents')::integer) FROM jsonb_array_elements(wanted) m)
 THEN RETURN '{"status":"invalid"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('app.agent_model_test',0));
 SELECT * INTO held FROM app.agent_model_test WHERE id=test;
 IF FOUND THEN
   RETURN jsonb_build_object('status',CASE WHEN held.requested_by='user:'||who AND held.maximum_cents=maximum
     AND held.models=wanted THEN 'same' ELSE 'conflict' END);
 END IF;
 IF EXISTS(SELECT FROM app.agent_model_test WHERE state IN ('requested','running'))
    OR app.agent_model_test_month(at_ms)+maximum>100 THEN RETURN '{"status":"conflict"}'; END IF;
 INSERT INTO app.agent_model_test(id,requested_by,requested_at,maximum_cents,models)
 VALUES(test,'user:'||who,at_ms,maximum,wanted);
 RETURN '{"status":"changed"}';
END $$;

-- Service calls of the process that holds the provider key. No user, no result
-- that belongs to an organization.
CREATE FUNCTION app.model_service() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker','cf_agent') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;
CREATE FUNCTION jobs.take_agent_model_test() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t app.agent_model_test; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Longer than all requests of one order can take. Nobody knows what was billed.
 UPDATE app.agent_model_test SET state='interrupted',finished_at=at_ms,charged_cents=maximum_cents
 WHERE state='running' AND started_at<at_ms-7200000;
 UPDATE app.agent_model_test SET state='running',started_at=at_ms
 WHERE id=(SELECT id FROM app.agent_model_test WHERE state='requested' FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING * INTO t;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',t.id,'maximumCents',t.maximum_cents,'models',t.models);
END $$;
CREATE FUNCTION jobs.finish_agent_model_test(test uuid,final text,charged integer,results jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.agent_model_test SET state=final,charged_cents=least(charged,maximum_cents),outcomes=results,
   finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE id=test AND state='running' AND final IN ('done','interrupted');
 RETURN FOUND;
END $$;

-- The tests run beside the provider settings, so the same process stores their
-- results and refreshes the list. Bodies and rules of the functions stay.
DO $$
DECLARE fn regprocedure; source text; marker text:='PERFORM data.worker_only();';
BEGIN
 FOREACH fn IN ARRAY ARRAY['jobs.agent_model_state()','jobs.save_agent_models(jsonb,bigint)',
   'jobs.save_agent_model_probe(jsonb)']::regprocedure[] LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected model guard in %',fn; END IF;
   EXECUTE replace(source,marker,'PERFORM app.model_service();');
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_app',fn);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION app.agent_model_test_month(bigint),app.model_service() FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION app.agent_model_tests(),app.request_agent_model_test(uuid,integer,jsonb),
 jobs.take_agent_model_test(),jobs.finish_agent_model_test(uuid,text,integer,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.agent_model_tests(),app.request_agent_model_test(uuid,integer,jsonb),
 jobs.take_agent_model_test(),jobs.finish_agent_model_test(uuid,text,integer,jsonb) TO cf_app;
