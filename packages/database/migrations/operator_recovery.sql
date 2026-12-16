-- This optional projection carries only operational timestamps. It contains
-- neither actor identifiers nor information about individual websites.
CREATE OR REPLACE FUNCTION app.operator_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('backupAt',i.backup_at,'verifiedAt',i.verified_at,
  'worker',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='worker'),false),
  'browser',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='browser'),false),
  'diagnostics',jsonb_build_object(
   'observedAt',floor(extract(epoch FROM statement_timestamp())*1000),
   'heartbeatAt',(SELECT s.seen FROM app.service_check s WHERE s.name='worker'),
   'http',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE s.name='http'),false),
   'recoveredAt',i.recovered_at,
   'sourceBackupAt',i.source_backup_at),
  'events',coalesce((SELECT jsonb_agg(a ORDER BY a.at DESC) FROM
     (SELECT e.event,e.at FROM app.system_event e
      WHERE i.recovered_at IS NULL OR e.at>=i.recovered_at
      ORDER BY (e.event='backup_failed' AND e.at>coalesce(i.verified_at,0)
        AND e.at=(SELECT max(f.at) FROM app.system_event f WHERE f.event='backup_failed')) DESC,
        e.at DESC LIMIT 10) a),'[]'::jsonb))
 FROM app.installation i JOIN app.identity() p ON p.actor=i.operator_id AND p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready()
$$;
