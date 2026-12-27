-- Only the operator sees archive inventory. Manual backups keep their own health timestamps.
CREATE FUNCTION app.automatic_backup() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'state',CASE WHEN s IS NULL THEN 'unavailable'
     WHEN s->>'mode'='off' THEN 'off'
     WHEN (s->>'running')::boolean AND seen>=ms-120000 THEN 'running'
     WHEN (s->>'running')::boolean THEN 'overdue'
     WHEN s ? 'requested' THEN CASE WHEN (s->>'requested')::bigint>=ms-300000 THEN 'waiting' ELSE 'overdue' END
     WHEN i.backup_reason IS NOT NULL THEN 'failed'
     WHEN (s->>'next')::bigint NOT BETWEEN ms-300000 AND ms+172800000 OR seen<ms-120000
       OR (s ? 'late') THEN 'overdue'
     WHEN s->>'at' IS NULL OR s ? 'pendingSince' THEN 'waiting' ELSE 'ok' END,
   'reason',CASE WHEN s->>'mode'='on' AND NOT (s ? 'requested') AND NOT coalesce((s->>'running')::boolean,false)
     THEN coalesce(i.backup_reason,CASE WHEN s ? 'late' THEN 'overdue'
       WHEN NOT (s ? 'pendingSince') THEN s->>'warning' END) END,
   'futureFile',CASE WHEN s->>'mode'='on' AND s->>'warning'='future' THEN s->'futureFile' END,
   'backupAt',s->'at','verifiedAt',s->'verified','nextAt',CASE WHEN s->>'mode'='on'
     THEN coalesce(s->'requested',s->'next') END,
   'count',coalesce((s->>'count')::int,0),'bytes',coalesce((s->>'bytes')::bigint,0),
   'second',copy_enabled,'requested',coalesce(s ? 'requested',false),
   'copyState',CASE WHEN NOT copy_enabled THEN 'off' WHEN s ? 'copyFailed' THEN 'failed'
     WHEN s ? 'copyNext' OR NOT (s ? 'copied') THEN 'waiting' ELSE 'ok' END,
   'copyReason',CASE WHEN copy_enabled AND s ? 'copyFailed' THEN 'copy' END,
   'copiedAt',CASE WHEN copy_enabled THEN s->'copied' END,
   'copyNextAt',CASE WHEN copy_enabled THEN s->'copyNext' END)
 FROM app.installation i, LATERAL (SELECT i.backup_state AS s,
    floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS ms,
    coalesce((i.backup_state->>'second')::boolean,false) AS copy_enabled,
    coalesce((SELECT b.seen FROM app.service_check b WHERE name='backup'),(i.backup_state->>'seen')::bigint,0) AS seen) p
 WHERE app.mail_operator() IS NOT NULL
$$;

CREATE FUNCTION app.request_backup() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_change();
 UPDATE app.installation SET backup_state=CASE
    WHEN backup_state ? 'requested' OR (backup_state->>'running')::boolean THEN backup_state
    ELSE backup_state||jsonb_build_object('requested',floor(extract(epoch FROM clock_timestamp())*1000)) END
 WHERE backup_state->>'mode'='on' AND enabled AND NOT paused AND operator_id=app.mail_operator();
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.automatic_backup(),app.request_backup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.automatic_backup(),app.request_backup() TO cf_app;

-- A heartbeat must not fire the installation rules_change trigger.
CREATE FUNCTION app.backup_report(generation uuid,phase text,due bigint,started bigint,
 detail text,archives integer,total bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 s jsonb;
 retry_ms bigint;
 failure text:=detail;
BEGIN
 IF session_user<>'cf_backup' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.service_check(name,seen,ready)
 SELECT 'backup',ms,true FROM app.installation WHERE epoch=generation AND enabled AND NOT paused
   AND operator_id IS NOT NULL AND backup_state->>'mode'='on'
 ON CONFLICT(name) DO UPDATE SET seen=excluded.seen,ready=true;
 IF phase='beat' OR NOT FOUND THEN RETURN FOUND; END IF;
 SELECT backup_state INTO s FROM app.installation WHERE epoch=generation AND enabled AND NOT paused
   AND operator_id IS NOT NULL AND backup_state->>'mode'='on' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF phase='future' THEN
   IF detail IS NULL OR detail !~ '^cf[a-f0-9]{16}-auto-[0-9]{13}[.]cfb$' THEN RETURN false; END IF;
   IF (s->'futureFiles') ? detail THEN RETURN true; END IF;
   s:=s||jsonb_build_object('futureFiles',coalesce(s->'futureFiles','[]'::jsonb)||to_jsonb(detail),
                            'futureQueue',coalesce(s->'futureQueue','[]'::jsonb)||to_jsonb(detail));
 ELSIF phase='start' THEN
   IF (s->>'running')::boolean OR (NOT (s ? 'requested') AND (s->>'next')::bigint>ms
     AND (s->>'next')::bigint<=ms+172800000) THEN RETURN false; END IF;
   s:=(s-'requested')||'{"running":true}'::jsonb;
 ELSIF phase IN ('copied','copy') THEN
   IF NOT (s ? 'copyNext') OR (s->>'at')::bigint IS DISTINCT FROM started THEN RETURN false; END IF;
   IF phase='copied' THEN
     s:=(s-'copyNext'-'copyFailed'-'copyDelay')||jsonb_build_object('copied',ms);
     IF s->>'notice'='copy' THEN s:=s-'notice'; END IF;
     IF (s->'futureFiles') ? detail AND NOT (s ? 'warning') THEN
       s:=s||jsonb_build_object('warning','future','futureFile',detail);
     END IF;
   ELSE
     retry_ms:=least(21600000,coalesce((s->>'copyDelay')::bigint*2,900000));
     s:=s||jsonb_build_object('copyFailed',true,'copyNext',ms+retry_ms,'copyDelay',retry_ms);
     IF NOT (s ? 'notice') THEN s:=s||jsonb_build_object('notice','copy','failedAt',ms); END IF;
   END IF;
 ELSIF phase IN ('failed','verified') THEN
   IF NOT coalesce((s->>'running')::boolean,false) THEN RETURN false; END IF;
   s:=s||jsonb_build_object('running',false);
   IF archives>=0 AND total>=0 THEN s:=s||jsonb_build_object('count',archives,'bytes',total); END IF;
   IF phase='verified' THEN
     IF started IS NULL OR started<=0 OR started>ms OR due IS NULL OR coalesce(archives,0)<1 OR coalesce(total,0)<1
       OR (detail IS NOT NULL AND detail<>'archive' AND NOT coalesce((s->'futureFiles') ? detail,false)) THEN RETURN false; END IF;
     s:=(s-'delay'-'late'-'overdueSince'-'pendingSince'-'warning'-'futureFile'-'notice')
       ||jsonb_build_object('at',started,'verified',ms,'next',due);
     IF (s->'futureFiles') ? detail THEN
       s:=s||jsonb_build_object('warning','future','futureFile',detail);
     ELSIF failure IS NOT NULL THEN
       s:=s||jsonb_build_object('warning',failure,'notice',failure,'failedAt',ms);
     END IF;
     IF (s->>'second')::boolean THEN
       s:=(s-'copyFailed'-'copyDelay')||jsonb_build_object('copyNext',ms);
     END IF;
     UPDATE app.installation SET backup_at=started,verified_at=ms,backup_reason=NULL WHERE epoch=generation;
     INSERT INTO app.system_event(at,event) VALUES(started,'backup_created'),(ms,'backup_verified');
   ELSE
     IF failure IS NULL THEN RETURN false; END IF;
     IF failure IN ('pending','connect','connect_sent','operation') THEN
       s:=s||jsonb_build_object('pendingSince',least(ms,coalesce((s->>'pendingSince')::bigint,ms)));
       IF (s->>'pendingSince')::bigint>ms-21600000 THEN failure:=NULL; END IF;
       retry_ms:=900000;
     ELSE
       s:=s-'pendingSince';
       retry_ms:=least(21600000,coalesce((s->>'delay')::bigint*2,900000));
     END IF;
     -- Keep the previous archive warning across retries until the next verified run.
     s:=s||jsonb_build_object('delay',retry_ms,'next',ms+retry_ms);
     IF failure IS NOT NULL THEN
       s:=s||jsonb_build_object('notice',failure,'failedAt',ms);
       INSERT INTO app.system_event(at,event) VALUES(ms,'backup_failed');
     END IF;
     UPDATE app.installation SET backup_reason=failure WHERE epoch=generation;
   END IF;
 ELSE RETURN false;
 END IF;
 UPDATE app.installation SET backup_state=s WHERE epoch=generation AND enabled AND NOT paused;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.backup_report(uuid,text,bigint,bigint,text,integer,bigint) FROM PUBLIC;

-- The worker checks even when the backup process has stopped entirely.
CREATE FUNCTION app.backup_notice(warmed_up boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 s jsonb;
 recipient text;
 reason text;
 at_ms bigint;
 archive text;
 overdue boolean;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT i.backup_state,u.email,due
 INTO s,recipient,overdue FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
 CROSS JOIN LATERAL (SELECT NOT (i.backup_state ? 'late')
   AND coalesce((i.backup_state->>'verified')::bigint,(i.backup_state->>'since')::bigint,
     (i.backup_state->>'seen')::bigint)<=ms-129600000 AS due) p
 WHERE i.enabled AND NOT i.paused AND i.backup_state->>'mode'='on'
   AND (i.backup_state ? 'notice' OR i.backup_state->'futureQueue'->>0 IS NOT NULL OR due)
 FOR UPDATE OF i;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF overdue AND (NOT (s ? 'overdueSince') OR (s->>'overdueSince')::bigint>ms) THEN
   s:=s||jsonb_build_object('overdueSince',ms);
 END IF;
 IF s ? 'notice' THEN
   reason:=s->>'notice';
   at_ms:=(s->>'failedAt')::bigint;
   s:=s-'notice';
 ELSIF s->'futureQueue'->>0 IS NOT NULL THEN
   reason:='future';
   archive:=s->'futureQueue'->>0;
   at_ms:=ms;
   s:=jsonb_set(s,'{futureQueue}',(s->'futureQueue')-0);
 ELSIF overdue AND (warmed_up OR (s->>'overdueSince')::bigint<=ms-7200000) THEN
   reason:='overdue';
   at_ms:=ms;
   s:=s||'{"late":true}'::jsonb;
 END IF;
 UPDATE app.installation SET backup_state=s WHERE enabled AND NOT paused AND backup_state IS DISTINCT FROM s;
 IF reason IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('reason',reason,'operator',recipient,'file',archive,
   'day',to_char(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'));
END $$;
REVOKE ALL ON FUNCTION app.backup_notice(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.backup_notice(boolean) TO cf_worker;
