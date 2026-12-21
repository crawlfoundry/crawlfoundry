-- persist_pages suppresses nested loops for large link graphs. Retention
-- needs indexed lookups from the few runs that still have pages, even
-- when the workspace has years of summaries. run_stats_base keeps its
-- own link graph setting.
ALTER FUNCTION data.compact(uuid) SET enable_nestloop=on;
