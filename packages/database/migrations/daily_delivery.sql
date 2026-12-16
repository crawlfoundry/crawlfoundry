-- Workers dispatch only opaque identifiers. The server already holding the
-- connection keys claims each due authorization under a short transaction.
CREATE FUNCTION data.due_reports() RETURNS TABLE(delivery_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH due AS (
  SELECT d.source FROM data.daily_report d JOIN data.measurement_source s ON s.id=d.source
  WHERE d.next_at<=at_ms AND NOT d.ready AND (d.queued_at IS NULL OR d.queued_at<at_ms-600000)
    AND d.authority=data.daily_authority(d.actor,s,d.version)
  ORDER BY d.next_at,d.source LIMIT 20 FOR UPDATE OF d SKIP LOCKED
 )
 UPDATE data.daily_report d SET delivery=gen_random_uuid(),queued_at=at_ms FROM due
 WHERE d.source=due.source RETURNING d.delivery;
END $$;
CREATE FUNCTION data.deliver_report(message uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE data.daily_report d SET ready=true
 WHERE d.delivery=message AND NOT d.ready AND d.next_at<=extract(epoch FROM statement_timestamp())*1000
   AND EXISTS(SELECT FROM data.measurement_source s WHERE s.id=d.source AND d.authority=data.daily_authority(d.actor,s,d.version));
END $$;
GRANT EXECUTE ON FUNCTION data.due_reports(),data.deliver_report(uuid) TO cf_worker;
