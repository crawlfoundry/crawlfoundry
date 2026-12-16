-- Path and depth restrictions can narrow a new manual public audit only.
-- No stored selector may enable another source, lift a limit or change a schedule.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 selection jsonb:=NEW.input->'scope';
 paths jsonb;
BEGIN
 IF NEW.input ?| ARRAY['render','sitemap','scope'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL AND app.config('scheduled_lease') IS NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0
     AND NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope']='{}'::jsonb
     AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
     AND NEW.input->>'pageLimit' ~ '^([1-9]|1[0-9]|2[0-5])$'
     AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
          AND NEW.input->'pageLimit' IN ('1'::jsonb,'2'::jsonb,'3'::jsonb)))
     AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
     AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
          (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF selection IS NOT NULL THEN
   IF jsonb_typeof(selection)<>'object' OR selection='{}'::jsonb
       OR selection-ARRAY['include','exclude','maxDepth']<>'{}'::jsonb
       OR (selection ? 'maxDepth' AND (jsonb_typeof(selection->'maxDepth')<>'number'
           OR selection->>'maxDepth' !~ '^([1-9]|1[0-9]|2[0-4])$'))
   THEN RAISE insufficient_privilege; END IF;
   FOREACH paths IN ARRAY ARRAY[selection->'include',selection->'exclude'] LOOP
     IF paths IS NULL THEN CONTINUE; END IF;
     IF jsonb_typeof(paths)<>'array' OR jsonb_array_length(paths) NOT BETWEEN 1 AND 4
       OR EXISTS(SELECT FROM jsonb_array_elements(paths) AS p(path)
          WHERE jsonb_typeof(path)<>'string' OR octet_length(path#>>'{}') NOT BETWEEN 2 AND 128
             OR left(path#>>'{}',1)<>'/')
     THEN RAISE insufficient_privilege; END IF;
   END LOOP;
 END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ?| ARRAY['render','sitemap','scope'] OR
   (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();
