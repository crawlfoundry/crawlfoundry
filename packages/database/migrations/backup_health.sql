-- Earlier releases reused the source archive timestamp as backup health.
-- Only move an exact recovery approval pair from the current epoch.
UPDATE app.installation i SET recovered_at=i.verified_at,source_backup_at=i.backup_at,
  backup_at=NULL,verified_at=NULL
 WHERE i.backup_at IS NOT NULL AND EXISTS (
   SELECT FROM app.system_event e JOIN app.system_event p ON p.event='restore_paused' AND p.target=i.epoch
   WHERE e.event='restore_approved' AND e.at=i.verified_at AND e.actor=i.operator_id AND e.at>=p.at
     AND NOT EXISTS (SELECT FROM app.system_event b WHERE b.event='backup_created' AND b.at>=e.at)
 );

-- Preserve the operator response shape. Reserve one of the ten slots for a
-- still outstanding failure, even after many unrelated actions.
CREATE OR REPLACE FUNCTION app.operator_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('backupAt',i.backup_at,'verifiedAt',i.verified_at,
  'worker',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='worker'),false),
  'browser',coalesce((SELECT s.ready AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000 FROM app.service_check s WHERE name='browser'),false),
  'events',coalesce((SELECT jsonb_agg(a ORDER BY a.at DESC) FROM
     (SELECT e.event,e.at FROM app.system_event e
      WHERE i.recovered_at IS NULL OR e.at>=i.recovered_at
      ORDER BY (e.event='backup_failed' AND e.at>coalesce(i.verified_at,0)
        AND e.at=(SELECT max(f.at) FROM app.system_event f WHERE f.event='backup_failed')) DESC,
        e.at DESC LIMIT 10) a),'[]'::jsonb))
 FROM app.installation i JOIN app.identity() p ON p.actor=i.operator_id AND p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready()
$$;
