-- pg-boss 12.42, schema 49. One non-partitioned queue. No schedules or auto-reindexing.
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss TO cf_app, cf_worker;
GRANT SELECT ON pgboss.version, pgboss.queue TO cf_app, cf_worker;
GRANT EXECUTE ON FUNCTION pgboss.job_now() TO cf_app, cf_worker;
GRANT INSERT, SELECT(id) ON pgboss.job_common TO cf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON pgboss.job_common TO cf_worker;
GRANT INSERT, SELECT(name,id,blocked,pending_dependencies,start_after),
      UPDATE(blocked,pending_dependencies,start_after) ON pgboss.job TO cf_worker;
GRANT SELECT, DELETE ON pgboss.job_dependency TO cf_worker;
GRANT SELECT, DELETE, UPDATE(stopped_on) ON pgboss.instance TO cf_worker;
GRANT UPDATE(flow_on) ON pgboss.version TO cf_worker;
GRANT UPDATE(monitor_claim_on,maintain_on,deferred_count,blocked_count,queued_count,ready_count,
  active_count,failed_count,retained_count,retained_on,total_count,singletons_active,monitor_on,
  ready_history) ON pgboss.queue TO cf_worker;
