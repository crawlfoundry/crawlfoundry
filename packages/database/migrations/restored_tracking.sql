-- A restored embedded counter keeps its identity. An external account, a
-- different workspace or a Connect counter must go through its own setup.
CREATE FUNCTION data.restore_tracking(w uuid,sid uuid,host text,expected text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; stamp text;
BEGIN
 PERFORM data.lock_source(w,'monitoring');
 IF app.channel() IS DISTINCT FROM 'app' OR
    app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR
    NOT EXISTS(SELECT FROM app.sites(w) a WHERE a.site=w AND a.writable) OR
    app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' OR
    app.closure_state(w) IS NOT NULL OR app.transfer_pending(w) IS NOT FALSE
 THEN RAISE insufficient_privilege; END IF;
 SELECT m.* INTO s FROM data.measurement_source m
   JOIN app.workspace a ON a.id=m.workspace_id AND a.customer_id=m.customer_id AND a.organization_id=m.organization_id
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND a.domain=host AND m.label=host
     AND m.id=sid AND m.feature='monitoring' AND m.provider='tracking' AND m.target=m.id::text AND m.sealed IS NULL
     AND NOT EXISTS(SELECT FROM data.connected_tracking b WHERE b.source=m.id)
     AND NOT EXISTS(SELECT FROM app.erasure e WHERE e.digest=m.fingerprint)
   FOR UPDATE OF m;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF s.epoch=app.config('epoch')::uuid THEN RETURN 'active'; END IF;
 -- A checked response belongs only to the same archived source, session,
 -- membership, customer and module state. Do not retain the old daily job.
 stamp:=encode(sha256(convert_to(jsonb_build_array(data.period_authority(s),s.id,s.epoch,s.label,s.fingerprint)::text,'UTF8')),'hex');
 IF expected IS NULL THEN RETURN stamp; END IF;
 IF stamp IS DISTINCT FROM expected THEN RETURN NULL; END IF;
 DELETE FROM data.vital_page WHERE source=s.id AND lease IS NOT NULL;
 UPDATE data.measurement_source SET epoch=app.config('epoch')::uuid,
   lease=NULL,attempted_at=NULL,received_at=NULL,failure=NULL WHERE id=s.id;
 PERFORM app.changed(w);
 RETURN 'active';
END $$;
REVOKE ALL ON FUNCTION data.restore_tracking(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.restore_tracking(uuid,uuid,text,text) TO cf_app;

-- Keep only reports that were already valid for the very same local counter.
-- A period may also own a saved goal history. Never delete that row on renewal.
CREATE OR REPLACE FUNCTION data.clear_periods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rebound boolean:=data.period_binding(OLD) IS DISTINCT FROM data.period_binding(NEW);
 same boolean:=(OLD.workspace_id,OLD.customer_id,OLD.epoch,OLD.id,OLD.provider,OLD.fingerprint)
   IS NOT DISTINCT FROM (NEW.workspace_id,NEW.customer_id,NEW.epoch,NEW.id,NEW.provider,NEW.fingerprint);
BEGIN
 IF OLD.epoch<>NEW.epoch AND OLD.feature='monitoring' AND OLD.provider='tracking'
    AND OLD.target=OLD.id::text AND OLD.sealed IS NULL AND NEW.sealed IS NULL
    AND NEW.epoch=app.config('epoch')::uuid AND app.channel()='app'
    AND app.config('credential')::jsonb->>'kind'='session'
    AND (OLD.id,OLD.workspace_id,OLD.customer_id,OLD.organization_id,OLD.feature,OLD.provider,
         OLD.target,OLD.label,OLD.fingerprint,OLD.snapshot,OLD.fetched_at)
      IS NOT DISTINCT FROM
        (NEW.id,NEW.workspace_id,NEW.customer_id,NEW.organization_id,NEW.feature,NEW.provider,
         NEW.target,NEW.label,NEW.fingerprint,NEW.snapshot,NEW.fetched_at)
 THEN
   DELETE FROM data.dashboard_period WHERE source=OLD.id AND binding IS DISTINCT FROM data.period_binding(OLD);
   UPDATE data.dashboard_period SET binding=data.period_binding(NEW),lease=NULL WHERE source=OLD.id;
 ELSIF rebound OR NEW.fetched_at IS DISTINCT FROM OLD.fetched_at OR
     (NEW.provider='gsc' AND NEW.snapshot IS DISTINCT FROM OLD.snapshot) THEN
   DELETE FROM data.dashboard_period WHERE source=OLD.id AND (rebound OR selection<>'{}'::jsonb)
     AND NOT (same AND selection='{"group":"local"}'::jsonb);
 END IF;
 RETURN NEW;
END $$;
