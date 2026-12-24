-- A renewed sign-in repairs the stored account in place. Every website bound to
-- it keeps its connection, daily plan and account ID. The request column is set
-- by the numbered schema migration before this file.
CREATE FUNCTION app.begin_google_renewal(w uuid,kind text,request_hash text,account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE known app.google_account;
BEGIN
 -- A shared account belongs to the person who signed in. Nobody else renews it.
 SELECT a.* INTO known FROM app.google_account a WHERE a.id=account_id AND a.provider=kind
   AND a.organization_id=app.config('org')::uuid AND a.epoch=app.config('epoch')::uuid AND a.user_id=app.config('actor');
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM app.begin_google(w,kind,request_hash,known.label,known.shared);
 UPDATE app.google_request SET renews=account_id WHERE digest=request_hash;
END $$;

-- Unchanged from google_access.sql except for the renewed account. Only a renewal
-- names it, so an earlier release still reads the answer of a plain sign-in.
CREATE OR REPLACE FUNCTION app.finish_google(request_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pending app.google_request;
BEGIN
 UPDATE app.google_request r SET claimed=true WHERE r.digest=request_hash AND NOT r.claimed
   AND r.modules_stamp=app.module_stamp(r.organization_id) AND session_user='cf_app'
   AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND r.expires_at>extract(epoch FROM clock_timestamp())*1000 AND EXISTS(
    SELECT FROM app.sites(r.workspace_id) p WHERE p.org=r.organization_id AND p.actor=r.user_id AND p.stamp=r.access_stamp AND p.writable
   ) RETURNING * INTO pending;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('site',pending.workspace_id,'org',pending.organization_id,'provider',pending.provider,
   'label',pending.label,'shared',pending.shared,'stamp',pending.access_stamp)
  || CASE WHEN pending.renews IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('renews',pending.renews) END;
END $$;

-- The same single-use request as app.register_google, bound to one own account.
CREATE FUNCTION app.renew_google(w uuid,kind text,account_id uuid,request_hash text,login text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM data.lock_source(w,app.google_module(kind));
 DELETE FROM app.google_request r WHERE r.digest=request_hash AND r.claimed AND r.renews=account_id
   AND r.workspace_id=w AND r.provider=kind AND r.organization_id=team AND r.modules_stamp=app.module_stamp(team)
   AND r.user_id=app.config('actor') AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND r.access_stamp=app.config('stamp') AND r.expires_at>extract(epoch FROM clock_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 UPDATE app.google_account a SET sealed=login FROM app.membership m
 WHERE a.id=account_id AND a.provider=kind AND a.organization_id=team AND a.epoch=app.config('epoch')::uuid
   AND a.user_id=app.config('actor') AND m.organization_id=team AND m.user_id=a.user_id AND m.active AND m.incarnation=a.incarnation;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM app.changed(w);
END $$;

-- Name and sharing of an own account. A daily plan stays on where its person may
-- still use the account. Plans of other people end when it becomes private again.
CREATE FUNCTION app.change_google(w uuid,kind text,account_id uuid,description text,share boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE granted uuid[];
BEGIN
 PERFORM app.lock_management(w,false);
 PERFORM FROM app.google_account a WHERE a.id=account_id AND a.provider=kind AND a.organization_id=app.config('org')::uuid
   AND a.epoch=app.config('epoch')::uuid AND a.user_id=app.config('actor') FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT array_agg(d.source) INTO granted FROM data.google_binding b JOIN data.measurement_source s ON s.id=b.source
   JOIN data.daily_report d ON d.source=s.id
 WHERE b.account=account_id AND d.actor IS NOT NULL AND d.authority=data.daily_authority(d.actor,s,d.version);
 UPDATE app.google_account SET label=description,shared=share WHERE id=account_id;
 UPDATE data.daily_report d SET authority=data.daily_authority(d.actor,s,d.version) FROM data.measurement_source s
 WHERE s.id=d.source AND d.source=ANY(granted) AND data.daily_authority(d.actor,s,d.version) IS NOT NULL;
 PERFORM app.changed(w);
END $$;
REVOKE ALL ON FUNCTION app.begin_google_renewal(uuid,text,text,uuid),app.renew_google(uuid,text,uuid,text,text),
 app.change_google(uuid,text,uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_google_renewal(uuid,text,text,uuid),app.renew_google(uuid,text,uuid,text,text),
 app.change_google(uuid,text,uuid,text,boolean) TO cf_app;
