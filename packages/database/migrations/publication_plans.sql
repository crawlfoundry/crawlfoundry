-- Publication of large runs (16 Dec 2026). A new run is not yet in the planner
-- statistics, so its pages and links are estimated at a few rows. The template
-- branch of data.graph was then planned as a nested loop that read every link of
-- the run once per link template. 500 pages of a real site took over 20 seconds,
-- hit the statement timeout and every retry crawled the site again. Hash and merge
-- joins keep the link counts and run statistics linear in the size of the run.
-- Lateral probes in data.store_links stay nested loops, the only plan they allow.
ALTER FUNCTION data.persist_pages(uuid,jsonb) SET enable_nestloop=off;
ALTER FUNCTION data.run_stats(uuid,uuid) SET enable_nestloop=off;
