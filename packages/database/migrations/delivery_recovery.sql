-- A stopped, expired or missing delivery must not hold an admitted operation forever.
-- Claim still serializes with live and late deliveries under the operation lock.
CREATE OR REPLACE FUNCTION jobs.due(at_ms bigint,skipped jsonb) RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.id FROM jobs.operation j LEFT JOIN jobs.intent t ON t.operation_id=j.id
 WHERE app.ready() AND NOT (skipped ? j.id::text)
   AND (
     (j.status IN ('running','acceptance_unknown')
       AND coalesce(j.lease_until,0)<=extract(epoch FROM statement_timestamp())*1000
       AND (t.operation_id IS NULL OR t.next_check_at<=at_ms OR t.created_at+86400000<=at_ms))
     OR (j.status='queued' AND NOT EXISTS (
       SELECT FROM pgboss.job d WHERE d.id=j.id AND d.name='audit-v1' AND d.state IN ('created','retry','active')
     ))
   )
 ORDER BY t.next_check_at NULLS LAST,j.created_at,j.id LIMIT 50
$$;
