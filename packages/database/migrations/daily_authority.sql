-- A standing authorization belongs to a particular membership and provider
-- binding. No session or reusable provider secret is stored on the schedule.
ALTER TABLE data.daily_report FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.daily_report TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION data.daily_authority(subject text,s data.measurement_source,consent uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(consent,m.incarnation,w.access_revision,a.domain,a.site,a.org,a.customer,
  s.id,s.provider,s.fingerprint,i.epoch,i.policy,g.id,g.incarnation,g.shared)::text,'UTF8')),'hex')
 FROM app.authority(subject,s.workspace_id) a
 JOIN app.membership m ON m.organization_id=a.org AND m.user_id=subject AND m.active
 JOIN app.workspace w ON w.id=a.site
 JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
 LEFT JOIN data.google_binding b ON b.source=s.id
 LEFT JOIN app.google_account g ON g.id=b.account AND g.organization_id=s.organization_id
   AND g.provider=s.provider AND g.epoch=s.epoch AND (g.user_id=subject OR g.shared)
 LEFT JOIN app.membership owner ON owner.organization_id=g.organization_id AND owner.user_id=g.user_id
   AND owner.active AND owner.incarnation=g.incarnation AND (owner.role IN ('owner','admin') OR owner.level='manage')
 WHERE a.org=s.organization_id AND a.customer=s.customer_id AND a.site=s.workspace_id AND a.writable
   AND s.epoch=i.epoch AND i.epoch=app.config('epoch')::uuid
   AND (m.role IN ('owner','admin') OR m.level='manage')
   AND s.feature=ANY(app.features()) AND NOT s.feature=ANY(i.disabled_modules||o.disabled_modules)
   AND (s.provider NOT IN ('gsc','ga4') OR owner.user_id IS NOT NULL)
$$;

-- These are fixed UTC schedules. Missing days collapse into the latest due slot.
CREATE FUNCTION data.daily_slot(f text,at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ((at_ms-offset_ms)/86400000)*86400000+offset_ms
 FROM (SELECT CASE WHEN f='googleSearch' THEN 33600000 ELSE 1800000 END AS offset_ms) h
$$;

CREATE FUNCTION data.reset_daily() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (OLD.id,OLD.epoch,OLD.workspace_id,OLD.organization_id,OLD.customer_id,OLD.provider,OLD.fingerprint)
    IS DISTINCT FROM (NEW.id,NEW.epoch,NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.provider,NEW.fingerprint)
 THEN DELETE FROM data.daily_report WHERE source=OLD.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reset_daily BEFORE UPDATE OF id,epoch,workspace_id,organization_id,customer_id,provider,fingerprint ON data.measurement_source
 FOR EACH ROW EXECUTE FUNCTION data.reset_daily();

CREATE FUNCTION data.daily_status(w uuid,f text,source_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'feature',f,'id',source_id,'version',d.version,'utcMinute',(data.daily_slot(f,86400000)%86400000)/60000,
  'mode',CASE WHEN d.actor IS NULL THEN 'off' WHEN d.authority=data.daily_authority(d.actor,s,d.version) THEN 'on' ELSE 'blocked' END,
  'nextAt',CASE WHEN d.authority=data.daily_authority(d.actor,s,d.version) THEN d.next_at END,
  'startedAt',d.started_at,'scheduledAt',d.scheduled_at,'finishedAt',d.finished_at,'failure',d.failure,
  'interrupted',d.started_at IS NOT NULL AND d.finished_at IS NULL AND (s.lease IS DISTINCT FROM d.lease OR
    d.started_at<=extract(epoch FROM statement_timestamp())*1000-90000))
 FROM data.measurement_source s LEFT JOIN data.daily_report d ON d.source=s.id
 JOIN app.workspace a ON s.workspace_id=a.id AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
 WHERE s.workspace_id=w AND w=app.module_site(f,false) AND s.feature=f AND s.organization_id=app.config('org')::uuid
   AND s.id=source_id AND s.epoch=app.config('epoch')::uuid AND app.preferences(w)->>'canManage'='true'
$$;

CREATE FUNCTION data.set_daily(w uuid,f text,source_id uuid,expected uuid,enable boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; d data.daily_report; auth_hash text; consent uuid:=gen_random_uuid();
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_source(w,f);
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id AND m.organization_id=a.organization_id
 WHERE m.workspace_id=w AND m.feature=f AND m.epoch=app.config('epoch')::uuid AND m.id=source_id
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id FOR UPDATE OF m;
 IF NOT FOUND OR enable IS NULL THEN RETURN false; END IF;
 SELECT * INTO d FROM data.daily_report WHERE source=s.id FOR UPDATE;
 IF d.version IS DISTINCT FROM expected THEN RETURN false; END IF;
 IF enable THEN
   auth_hash:=data.daily_authority(app.config('actor'),s,consent);
   IF auth_hash IS NULL OR NOT data.period_management(s) THEN RAISE insufficient_privilege; END IF;
   IF s.fetched_at IS NULL OR s.created_at>s.fetched_at THEN RETURN false; END IF;
 ELSIF d.actor IS NULL THEN RETURN false;
 END IF;
 IF d.lease IS NOT NULL THEN
   UPDATE data.measurement_source SET lease=NULL WHERE id=s.id AND lease=d.lease;
 END IF;
 INSERT INTO data.daily_report(source,version,actor,authority,next_at)
 VALUES(s.id,consent,CASE WHEN enable THEN app.config('actor') END,auth_hash,CASE WHEN enable THEN data.daily_slot(f,at_ms)+86400000 END)
 ON CONFLICT(source) DO UPDATE SET version=excluded.version,actor=excluded.actor,authority=excluded.authority,
   next_at=excluded.next_at,delivery=NULL,queued_at=NULL,ready=false,lease=NULL,started_at=NULL,scheduled_at=NULL,finished_at=NULL,failure=NULL;
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.daily_status(uuid,text,uuid),data.set_daily(uuid,text,uuid,uuid,boolean) TO cf_app;

-- Only a loss of authority invalidates consent. Changing a different module or
-- assigning another customer must not stop unaffected reports. Rotating the
-- nonce without issuing a new authorization prevents automatic reactivation.
CREATE FUNCTION data.revoke_daily() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; member_id text;
BEGIN
 IF TG_TABLE_NAME='organization' THEN team:=OLD.id;
 ELSIF TG_TABLE_NAME IN ('membership','assignment') THEN
   team:=OLD.organization_id; member_id:=OLD.user_id;
 END IF;
 UPDATE data.daily_report d SET version=gen_random_uuid(),ready=false,delivery=NULL,queued_at=NULL
 FROM data.measurement_source s
 WHERE s.id=d.source AND d.actor IS NOT NULL AND (team IS NULL OR team=s.organization_id)
   AND (member_id IS NULL OR d.actor=member_id OR EXISTS(
     SELECT FROM data.google_binding b JOIN app.google_account g ON g.id=b.account WHERE b.source=s.id AND g.user_id=member_id))
   AND data.daily_authority(d.actor,s,d.version) IS NULL;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER revoke_daily AFTER UPDATE OF disabled_modules ON app.organization
 FOR EACH ROW EXECUTE FUNCTION data.revoke_daily();
CREATE TRIGGER revoke_daily AFTER UPDATE OF disabled_modules ON app.installation
 FOR EACH ROW EXECUTE FUNCTION data.revoke_daily();
-- Scope edits replace assignments within a transaction. Check the final
-- assignment set so uninterrupted access does not require fresh consent.
CREATE CONSTRAINT TRIGGER revoke_daily AFTER DELETE OR UPDATE OF active,role,level,scope ON app.membership DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION data.revoke_daily();
CREATE CONSTRAINT TRIGGER revoke_daily AFTER DELETE ON app.assignment DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION data.revoke_daily();
