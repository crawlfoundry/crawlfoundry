ALTER TABLE billing.connect_mail_control FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_mail_control TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_mail_control FROM PUBLIC,cf_app,cf_worker,cf_auth;
REVOKE ALL ON SEQUENCE billing.connect_mail_control_id_seq FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'billing.connect_mail_control','erase',NULL,
 't.payer_id=$1 OR t.grant_id IN (SELECT id FROM billing.connect_grant WHERE organization_id=$1)',
 NULL,'{}','Connect mail decisions for this grant' FROM app.erasure_rule;

-- Append decisions, including the operator reference. Restores start closed.
CREATE FUNCTION billing.set_connect_mail(enabled_now boolean,maximum integer,by_whom text,gid uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_epoch uuid;
BEGIN
 IF session_user<>'cf_migrate' OR enabled_now IS NULL
    OR (by_whom ~ '^[A-Za-z0-9._-]{1,80}$') IS NOT TRUE
    OR (gid IS NULL)<>(maximum IS NOT NULL) OR maximum<2 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 SELECT epoch INTO current_epoch FROM app.installation WHERE service_mode IN ('cloud','connect-cloud');
 IF NOT FOUND OR (gid IS NOT NULL AND NOT EXISTS(SELECT FROM billing.connect_grant
   WHERE id=gid AND side='cloud' AND term=2 AND epoch=current_epoch AND revoked_at IS NULL))
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_mail_control(epoch,grant_id,enabled,daily,changed_at,changed_by)
 VALUES(current_epoch,gid,enabled_now,maximum,billing.now_ms(),by_whom);
END $$;

CREATE FUNCTION billing.connect_mail_setting(gid uuid) RETURNS billing.connect_mail_control
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.* FROM billing.connect_mail_control c JOIN app.installation i ON i.epoch=c.epoch
 WHERE c.payer_id IS NULL AND c.grant_id IS NOT DISTINCT FROM gid ORDER BY c.id DESC LIMIT 1
$$;
CREATE OR REPLACE FUNCTION billing.connect_mail_released() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((billing.connect_mail_setting(NULL)).enabled,false)
$$;
CREATE FUNCTION billing.payer_mail_setting(team uuid) RETURNS billing.connect_mail_control
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.* FROM billing.connect_mail_control c JOIN app.installation i ON i.epoch=c.epoch
 WHERE c.payer_id=team ORDER BY c.id DESC LIMIT 1
$$;

CREATE FUNCTION billing.resume_connect_payer(team uuid,by_whom text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.connect_mail_control;
BEGIN
 IF session_user<>'cf_migrate' OR (by_whom ~ '^[A-Za-z0-9._-]{1,80}$') IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 prior:=billing.payer_mail_setting(team);
 IF prior.enabled IS DISTINCT FROM false THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_mail_control(epoch,payer_id,enabled,changed_at,changed_by)
 VALUES(prior.epoch,team,true,billing.now_ms(),by_whom);
END $$;
REVOKE ALL ON FUNCTION billing.resume_connect_payer(uuid,text),billing.payer_mail_setting(uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.connect_mail_enabled(gid uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_released() AND coalesce((billing.connect_mail_setting(gid)).enabled,true)
   AND coalesce((billing.payer_mail_setting(g.organization_id)).enabled,true)
 FROM billing.connect_grant g WHERE g.id=gid
$$;
REVOKE ALL ON FUNCTION billing.set_connect_mail(boolean,integer,text,uuid),
 billing.connect_mail_setting(uuid),billing.connect_mail_enabled(uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
