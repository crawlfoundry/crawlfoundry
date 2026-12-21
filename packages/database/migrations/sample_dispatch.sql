-- A free sample has no crawl heartbeat. Keep its generation through the
-- five-second source deadline and a delayed first publication lock. The
-- longer publication hold still lives only in the result transaction.
CREATE OR REPLACE FUNCTION jobs.dispatch(op uuid,fence integer,at_ms bigint,effect uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.bind(op,fence) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jobs.operation WHERE id=op AND price=0 AND input->>'mode'='sample') THEN
   UPDATE jobs.operation SET lease_until=floor(extract(epoch FROM clock_timestamp())*1000)+30000
   WHERE id=op AND generation=fence AND status='running'
     AND lease_until>extract(epoch FROM clock_timestamp())*1000;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 INSERT INTO jobs.intent(workspace_id,operation_id,effect_id,created_at,next_check_at)
   VALUES(app.config('site')::uuid,op,effect,at_ms,at_ms+60000);
END $$;
