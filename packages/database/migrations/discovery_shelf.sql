-- A research run can carry a name and be pinned. A website keeps the newest
-- 100 runs. A new one ends those beyond that, except pinned runs and, until their work is
-- done, runs that are still open (runLimits in the contracts).
-- Runs in the trash (keyword_trash.sql) do not count.
ALTER TABLE data.discovery_run
 ADD COLUMN name text CHECK (name IS NULL OR (length(name) BETWEEN 1 AND 80 AND name=btrim(name) AND name !~ '[[:cntrl:]]')),
 ADD COLUMN pinned boolean NOT NULL DEFAULT false,
 ADD COLUMN removed boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION data.trim_discovery_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.discovery_run r WHERE r.workspace_id=NEW.workspace_id AND r.id IN (
   SELECT o.id FROM (SELECT x.id,x.pinned,row_number() OVER (ORDER BY x.pinned DESC,x.number DESC) AS position
     FROM data.discovery_run x WHERE x.workspace_id=NEW.workspace_id AND NOT x.removed) o
   WHERE o.position>100 AND NOT o.pinned AND NOT data.discovery_run_open(NEW.workspace_id,o.id));
 RETURN NULL;
END $$;
