-- Run as cluster administrator after migration. Keep the login disabled until password setup.
BEGIN;
CREATE ROLE cf_agent NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
DO $$ BEGIN
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO cf_agent',current_database());
END $$;
GRANT USAGE ON SCHEMA app,jobs,data,cf_schema,pgboss TO cf_agent;
GRANT SELECT ON cf_schema.change,pgboss.version,pgboss.queue TO cf_agent;
GRANT SELECT,INSERT,UPDATE,DELETE ON pgboss.job_common TO cf_agent;
GRANT EXECUTE ON FUNCTION pgboss.job_now(),app.ready(),app.service_mode(),app.provider_runtime(),
 app.settle_provider_usage(uuid,integer) TO cf_agent;
GRANT EXECUTE ON FUNCTION jobs.agent_schedule(),jobs.open_wakes(integer),
 jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint),
 jobs.claim_agent_run(uuid,bigint),jobs.renew_agent_run(uuid,integer,bigint),jobs.agent_event(uuid,integer,text,jsonb,bigint),
 data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint),
 data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint),
 jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint),data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint),
 jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint),data.run_agenda(uuid,integer),
 data.restore_deferred(bigint),data.measure_due(bigint,integer),data.complete_measurement(uuid,uuid,text,jsonb,jsonb,bigint),
 data.agent_maintain(bigint),
 jobs.agent_price(uuid),data.agent_evidence(uuid,integer,text,text,text,integer),
 data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint),data.measure_search(uuid,text[],bigint,bigint),
 jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer),
 jobs.record_agent_receipt(uuid,integer,uuid,jsonb),
 jobs.authorize_agent_sandbox(uuid,integer),
 jobs.authorize_repository_read(uuid,integer),
 jobs.record_repository_check(jsonb,text),jobs.settle_repository_check(uuid,integer,integer,integer,integer,text,bigint),
 jobs.hold_agent_run(uuid,integer),jobs.recover_agent_runs(bigint) TO cf_agent;
COMMIT;
