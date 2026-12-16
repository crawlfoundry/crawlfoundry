-- Provider credentials stay in the application process. A worker can neither
-- obtain a login nor choose a website, target, currency or authority.
CREATE FUNCTION data.lock_daily(source_id uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid; team uuid; subject text; account_user text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready()
  THEN RAISE insufficient_privilege; END IF;
 SELECT s.workspace_id,s.organization_id,d.actor,g.user_id INTO w,team,subject,account_user
 FROM data.daily_report d JOIN data.measurement_source s ON s.id=d.source
 LEFT JOIN data.google_binding b ON b.source=s.id LEFT JOIN app.google_account g ON g.id=b.account
 WHERE d.source=source_id AND s.epoch=app.config('epoch')::uuid;
 IF NOT FOUND OR subject IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM FROM app.membership m WHERE m.organization_id=team AND m.user_id IN (subject,account_user) ORDER BY m.user_id FOR SHARE;
 PERFORM FROM app.workspace a WHERE a.id=w AND a.organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM FROM data.measurement_source s WHERE s.id=source_id AND s.workspace_id=w AND s.organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM FROM data.daily_report d WHERE d.source=source_id AND d.actor=subject FOR UPDATE;
 RETURN FOUND;
END $$;

CREATE FUNCTION data.take_daily(available jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 source_id uuid; s data.measurement_source; d data.daily_report; token uuid:=gen_random_uuid(); slot bigint;
 google_login jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready() OR jsonb_typeof(available)<>'array'
   THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.daily')) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT FROM data.daily_report r WHERE r.started_at>at_ms-5000 OR (r.lease IS NOT NULL AND r.started_at>at_ms-90000))
   THEN RETURN NULL; END IF;
 SELECT r.source INTO source_id FROM data.daily_report r JOIN data.measurement_source m ON m.id=r.source
 WHERE r.ready AND r.next_at<=at_ms AND available ? m.provider
   AND (m.attempted_at IS NULL OR m.attempted_at<=at_ms-CASE WHEN m.lease IS NULL THEN 30000 ELSE 90000 END)
   AND NOT EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=m.id AND p.lease IS NOT NULL AND p.attempted_at>at_ms-90000)
   AND (m.feature<>'googleSearch' OR NOT EXISTS(SELECT FROM data.daily_report recent JOIN data.measurement_source peer ON peer.id=recent.source
     WHERE peer.feature='googleSearch' AND recent.started_at>at_ms-30000))
   AND r.authority=data.daily_authority(r.actor,m,r.version)
 ORDER BY r.next_at,r.source LIMIT 1;
 IF NOT FOUND OR NOT data.lock_daily(source_id) THEN RETURN NULL; END IF;
 SELECT * INTO s FROM data.measurement_source WHERE id=source_id;
 SELECT * INTO d FROM data.daily_report WHERE source=source_id;
 IF NOT d.ready OR d.next_at IS NULL OR d.next_at>at_ms OR NOT (available ? s.provider)
   OR d.authority IS DISTINCT FROM data.daily_authority(d.actor,s,d.version) OR d.authority IS NULL
   OR s.attempted_at>at_ms-(CASE WHEN s.lease IS NULL THEN 30000 ELSE 90000 END)
   OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND p.lease IS NOT NULL AND p.attempted_at>at_ms-90000)
   THEN RETURN NULL; END IF;
 slot:=data.daily_slot(s.feature,at_ms);
 IF d.scheduled_at>=slot THEN RETURN NULL; END IF;
 IF s.provider IN ('ga4','gsc') THEN
   SELECT jsonb_build_object('id',g.id,'sealed',g.sealed) INTO google_login
   FROM data.google_binding b JOIN app.google_account g ON g.id=b.account
   WHERE b.source=s.id AND g.provider=s.provider AND g.organization_id=s.organization_id AND g.epoch=s.epoch;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 UPDATE data.measurement_source SET lease=token,attempted_at=at_ms WHERE id=s.id;
 UPDATE data.daily_report SET delivery=NULL,queued_at=NULL,ready=false,lease=token,scheduled_at=slot,
   started_at=at_ms,next_at=slot+86400000,finished_at=NULL,failure=NULL WHERE source=s.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id AND organization_id=s.organization_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('identity',jsonb_build_object('actor',d.actor,'site',s.workspace_id,'org',s.organization_id,
   'customer',s.customer_id,'domain',(SELECT domain FROM app.workspace WHERE id=s.workspace_id)),
   'id',s.id,'feature',s.feature,'provider',s.provider,'target',s.target,'sealed',s.sealed,
   'google',google_login,'lease',token,'version',d.version);
END $$;

CREATE FUNCTION data.continue_daily(source_id uuid,revision uuid,token uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential') IS NULL AND app.ready() AND EXISTS(
  SELECT FROM data.daily_report d JOIN data.measurement_source s ON s.id=d.source
  WHERE d.source=source_id AND d.version=revision AND d.lease=token AND s.lease=token
    AND d.started_at>extract(epoch FROM statement_timestamp())*1000-90000 AND s.attempted_at=d.started_at
    AND d.authority=data.daily_authority(d.actor,s,d.version)
 )
$$;

CREATE FUNCTION data.finish_daily(source_id uuid,revision_id uuid,token uuid,value jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; w uuid;
BEGIN
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
  THEN RAISE insufficient_privilege; END IF;
 IF NOT data.lock_daily(source_id) THEN RETURN false; END IF;
 IF NOT data.continue_daily(source_id,revision_id,token) THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.measurement_source SET lease=NULL,failure=issue,
   snapshot=coalesce(value,snapshot),fetched_at=CASE WHEN issue IS NULL THEN at_ms ELSE fetched_at END
 WHERE id=source_id AND lease=token AND attempted_at>at_ms-90000 RETURNING workspace_id INTO w;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE data.daily_report SET lease=NULL,finished_at=at_ms,failure=issue WHERE source=source_id AND lease=token;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.take_daily(jsonb),data.continue_daily(uuid,uuid,uuid),data.finish_daily(uuid,uuid,uuid,jsonb,text) TO cf_app;
