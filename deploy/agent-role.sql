-- Run as cluster administrator after migration. Keep the login disabled until password setup.
BEGIN;
CREATE ROLE cf_agent NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
DO $$ BEGIN
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO cf_agent',current_database());
END $$;
GRANT USAGE ON SCHEMA app,jobs,data,cf_schema,pgboss TO cf_agent;
GRANT SELECT ON cf_schema.change,pgboss.version,pgboss.queue TO cf_agent;
GRANT SELECT,INSERT,UPDATE,DELETE ON pgboss.job_common TO cf_agent;
GRANT INSERT ON pgboss.job TO cf_agent;
GRANT EXECUTE ON FUNCTION pgboss.job_now(),app.ready(),app.service_mode(),app.provider_runtime(),
 app.settle_provider_usage(uuid,integer) TO cf_agent;
GRANT EXECUTE ON FUNCTION jobs.agent_schedule(),jobs.open_wakes(integer),jobs.next_agent_job(integer),
 jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint),
 jobs.bind_agent_proof(uuid,integer,text),
 app.gemini_access(uuid,jsonb,text),app.chatgpt_access(text,jsonb,jsonb),jobs.chat_check(jsonb,boolean),jobs.chat_reserve(jsonb,uuid,integer,integer,text),
 jobs.chat_account(jsonb,uuid,jsonb,integer),
 jobs.claim_chat(uuid,uuid,uuid,integer,text),jobs.interrupt_chats(),
 jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb),
 jobs.claim_agent_run(uuid,bigint),jobs.renew_agent_run(uuid,integer,bigint),jobs.agent_event(uuid,integer,text,jsonb,bigint),
 data.agent_brief(uuid,integer,uuid,text,jsonb,integer,bigint),
 data.agent_step(uuid,integer,uuid,text,text,text,text,integer,bigint),
 data.agent_closing_step(uuid,integer,text,text,text,text,integer,bigint),
 jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint),data.agent_propose(uuid,integer,uuid,uuid,text,jsonb,bigint),
 jobs.settle_agent_run(uuid,integer,text,integer,integer,integer,text,bigint),data.run_agenda(uuid,integer),
 data.restore_deferred(bigint),
 data.agent_maintain(bigint),
 jobs.agent_price(uuid),data.agent_evidence(uuid,integer,text,text,text,integer),
 data.run_company_notes(uuid,integer,text,integer),
 data.run_company(uuid,integer),data.run_company_note(uuid,integer,uuid,integer),
 data.run_site_pages(uuid,integer,text,integer),data.propose_company(uuid,integer,uuid,jsonb,bigint),
 data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint),
 jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer),
 jobs.agent_pause_deadline(uuid,integer),jobs.authorize_agent_close(uuid,integer,uuid),
 jobs.reserve_agent_close(uuid,integer,uuid,integer,text,text,text,integer,integer,integer),
 jobs.record_agent_receipt(uuid,integer,uuid,jsonb),
 jobs.authorize_agent_sandbox(uuid,integer),
 jobs.authorize_repository_read(uuid,integer),
 jobs.record_repository_check(jsonb,text),jobs.settle_repository_check(uuid,integer,integer,integer,integer,text,bigint),
 jobs.agent_model_price_check(),jobs.agent_model_state(),jobs.save_agent_models(jsonb,bigint),jobs.agent_models(uuid,uuid),jobs.keep_run_price(uuid,jsonb),
 jobs.hold_agent_run(uuid,integer),jobs.recover_agent_runs(bigint),jobs.recover_agent_pauses(),
 jobs.agent_beat(uuid,integer,integer,boolean,boolean),
 jobs.agent_link_beat(uuid,integer,integer,boolean,boolean,uuid),
 jobs.open_connect_run(uuid,integer),jobs.record_connect_receipt(uuid,integer,jsonb),
 jobs.held_connect_runs(integer),jobs.recover_connect_run(uuid,jsonb),
 jobs.agent_starts(boolean),jobs.next_start(uuid,uuid,bigint),jobs.note_start(uuid,uuid,bigint,text,uuid,bigint),
 jobs.end_agent_start(uuid,text,text,bigint),jobs.note_agent_reason(uuid,uuid,bigint,text,bigint,text),
 jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint),jobs.refuse_start(uuid,text,bigint),
 jobs.computer_sweep(bigint),jobs.computer_admit(boolean,text,text,bigint),jobs.computer_offer(uuid,integer,jsonb),
 jobs.starter_exchange(jsonb,text,jsonb),
 jobs.computer_poll(uuid,integer,bigint),jobs.computer_answer(uuid,integer,uuid,jsonb) TO cf_agent;
COMMIT;
