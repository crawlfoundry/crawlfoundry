-- A preview never reserves funds. Only the exact preview can authorize a real schedule.
CREATE TABLE jobs.area_offer (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 actor text NOT NULL,
 stamp bytea NOT NULL,
 expires_at bigint NOT NULL
);
CREATE INDEX area_offer_expiry ON jobs.area_offer(workspace_id,expires_at);
ALTER TABLE jobs.area_offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_offer FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.area_offer TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.area_offer FROM PUBLIC,cf_app,cf_worker;

-- Only an opaque fingerprint is retained, including the session, access and provider generation.
CREATE FUNCTION jobs.area_offer_stamp(terms text) RETURNS bytea
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to(jsonb_build_array(terms,app.config('credential')::jsonb,
   app.config('epoch'),app.config('stamp'),app.module_stamp(app.config('org')::uuid),
   (SELECT grant_id FROM app.provider_setting WHERE kind='dataforseo'))::text,'UTF8'))
$$;
REVOKE ALL ON FUNCTION jobs.area_offer_stamp(text) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.quote_area_schedule(w uuid,terms text,expires bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; offer uuid; who text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF expires<=at_ms OR expires IS NULL THEN RETURN NULL; END IF;
 DELETE FROM jobs.area_offer WHERE workspace_id=w AND expires_at<=at_ms;
 IF (SELECT count(*) FROM jobs.area_offer WHERE workspace_id=w AND actor=who)>=30 THEN
   RAISE EXCEPTION 'Area preview limit' USING ERRCODE='CF409';
 END IF;
 INSERT INTO jobs.area_offer(workspace_id,actor,stamp,expires_at)
 VALUES(w,who,jobs.area_offer_stamp(terms),least(expires,at_ms+300000)) RETURNING id INTO offer;
 RETURN offer;
END $$;
REVOKE ALL ON FUNCTION jobs.quote_area_schedule(uuid,text,bigint) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.quote_area_schedule(uuid,text,bigint) TO cf_app;

ALTER FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) RENAME TO apply_area_schedule;
REVOKE ALL ON FUNCTION jobs.apply_area_schedule(uuid,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION jobs.change_area_schedule(w uuid,cmd jsonb,pricing jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF cmd->>'action' IN ('activate','resume') AND
    (cmd ? 'offerId' OR pricing->'simulated' IS DISTINCT FROM 'true'::jsonb) THEN
   PERFORM app.lock_module(w,'keywords');
   PERFORM app.lock_management(w,false);
   DELETE FROM jobs.area_offer
   WHERE id=(cmd->>'offerId')::uuid AND workspace_id=w AND actor=app.config('actor')
     AND stamp=jobs.area_offer_stamp(pricing->>'offerStamp')
     AND expires_at>floor(extract(epoch FROM clock_timestamp())*1000);
   IF NOT FOUND THEN RETURN '"conflict"'::jsonb; END IF;
 END IF;
 RETURN jobs.apply_area_schedule(w,cmd,pricing);
END $$;
REVOKE ALL ON FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) TO cf_app;
