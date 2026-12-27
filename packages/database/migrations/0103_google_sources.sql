ALTER TABLE app.google_account ADD COLUMN pair_id uuid, ADD COLUMN grant_hash text;
ALTER TABLE app.google_request ADD COLUMN paired boolean NOT NULL DEFAULT false,
 ADD COLUMN peer uuid CONSTRAINT google_request_peer_google_account_id_fk REFERENCES app.google_account(id) ON DELETE CASCADE;

-- No foreign keys to erasing users or organizations. Keep only the seal and its opening context.
CREATE TABLE app.google_release(
 fingerprint text PRIMARY KEY,epoch uuid NOT NULL,sealed text NOT NULL,context jsonb NOT NULL,
 due bigint NOT NULL,expires_at bigint NOT NULL
);
ALTER TABLE app.google_release ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.google_release FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.google_release FROM PUBLIC,cf_app,cf_worker;
CREATE POLICY maintenance ON app.google_release TO cf_migrate USING (true) WITH CHECK(true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.google_release','shared',NULL,NULL,NULL,'{}'::jsonb,'installation' FROM app.erasure_rule;

-- A new sign-in for either service supersedes a pending joint sign-in.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.begin_google(uuid,text,text,text,boolean)', 'AND provider=kind);',
    $a$AND (provider=kind OR (paired AND kind IN ('gsc','ga4'))));$a$),
   ('app.register_google(uuid,text,uuid,text,text)', 'AND r.provider=kind AND r.organization_id=team',
    'AND r.provider=kind AND NOT r.paired AND r.renews IS NULL AND r.organization_id=team'),
   ('app.renew_google(uuid,text,uuid,text,text)', 'AND r.provider=kind AND r.organization_id=team',
    'AND r.provider=kind AND NOT r.paired AND r.organization_id=team'),
   ('app.finish_google(text)', 'pending.access_stamp)',
    $a$pending.access_stamp) || CASE WHEN pending.paired THEN
      jsonb_strip_nulls(jsonb_build_object('paired',true,'peer',pending.peer)) ELSE '{}'::jsonb END$a$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE FUNCTION app.start_google_sources(w uuid,kind text,request_hash text,description text,share boolean,
 account_id uuid,both_sources boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE other_kind text:=CASE kind WHEN 'gsc' THEN 'ga4' ELSE 'gsc' END; sibling uuid;
BEGIN
 IF kind IS NULL OR kind NOT IN ('gsc','ga4') OR app.session_digest() IS NULL THEN RAISE insufficient_privilege; END IF;
 -- A revocation claimed less than 15 seconds ago may still reach Google and would end the new grant.
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.google.release'));
 IF EXISTS(SELECT FROM app.google_release WHERE due>extract(epoch FROM clock_timestamp())*1000+45000) THEN RETURN NULL; END IF;
 IF account_id IS NULL THEN
   PERFORM app.begin_google(w,kind,request_hash,description,share);
 ELSE
   PERFORM app.begin_google_renewal(w,kind,request_hash,account_id);
   SELECT b.id INTO sibling FROM app.google_account a JOIN app.google_account b
     ON b.pair_id=a.pair_id AND b.organization_id=a.organization_id AND b.epoch=a.epoch
       AND b.user_id=a.user_id AND b.incarnation=a.incarnation AND b.provider=other_kind
   WHERE a.id=account_id AND a.provider=kind AND a.organization_id=app.config('org')::uuid
     AND a.user_id=app.config('actor') AND a.epoch=app.config('epoch')::uuid;
   both_sources:=sibling IS NOT NULL AND app.module_site(app.google_module(other_kind),true)=w;
 END IF;
 IF both_sources THEN
   PERFORM data.lock_source(w,app.google_module(other_kind));
   DELETE FROM app.google_request WHERE workspace_id=w AND session_hash=app.session_digest()
     AND provider=other_kind AND digest<>request_hash;
   UPDATE app.google_request SET paired=true,peer=sibling WHERE digest=request_hash AND workspace_id=w
     AND session_hash=app.session_digest() AND provider=kind AND NOT claimed;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   RETURN jsonb_build_array(kind,other_kind);
 END IF;
 RETURN jsonb_build_array(kind);
END $$;

-- What the renewed accounts read last. Google names no person without a further permission, so
-- another Google account shows only by not seeing this property.
CREATE FUNCTION app.google_proof(w uuid,request_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(p.value),'[]'::jsonb) FROM (
  SELECT DISTINCT ON (a.id) jsonb_build_object('provider',a.provider,'target',s.target,'domain',site.domain) AS value
  FROM app.google_request r JOIN app.google_account a ON a.id IN (r.renews,r.peer)
  JOIN data.google_binding b ON b.account=a.id
  JOIN data.measurement_source s ON s.id=b.source AND s.provider=a.provider AND s.epoch=a.epoch
  JOIN app.workspace site ON site.id=s.workspace_id AND site.organization_id=a.organization_id
  WHERE session_user='cf_app' AND r.digest=request_hash AND r.claimed AND r.workspace_id=w
   AND r.organization_id=app.config('org')::uuid AND r.user_id=app.config('actor')
   AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND a.organization_id=r.organization_id AND a.user_id=r.user_id AND a.epoch=r.epoch
  ORDER BY a.id,s.fetched_at DESC NULLS LAST,s.id
 ) p
$$;

-- Consume one claim for the whole subset. Each account keeps its own seal and permissions.
CREATE FUNCTION app.save_google_sources(w uuid,request_hash text,client text,fingerprint text,accounts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pending app.google_request; team uuid:=app.config('org')::uuid; item record;
 paired_id uuid; existing uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF coalesce(CASE WHEN jsonb_typeof(accounts)='array' THEN jsonb_array_length(accounts) END,0) NOT BETWEEN 1 AND 2 OR
    fingerprint IS NULL OR fingerprint!~'^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.google_request r WHERE r.digest=request_hash AND r.claimed AND session_user='cf_app'
   AND r.workspace_id=w AND r.provider IN ('gsc','ga4') AND r.organization_id=team AND r.modules_stamp=app.module_stamp(team)
   AND r.user_id=app.config('actor') AND r.epoch=app.config('epoch')::uuid AND r.session_hash=app.session_digest()
   AND r.access_stamp=app.config('stamp') AND r.expires_at>at_ms RETURNING * INTO pending;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM data.lock_source(w,app.google_module(pending.provider));
 IF pending.peer IS NOT NULL AND NOT EXISTS(
   SELECT FROM app.google_account a JOIN app.google_account b ON b.pair_id=a.pair_id AND b.grant_hash=a.grant_hash
   WHERE a.id=pending.renews AND b.id=pending.peer AND a.organization_id=team AND b.organization_id=team
     AND a.user_id=pending.user_id AND b.user_id=pending.user_id AND a.epoch=pending.epoch AND b.epoch=pending.epoch
 ) THEN RAISE insufficient_privilege; END IF;
 IF pending.paired THEN
   PERFORM data.lock_source(w,app.google_module(CASE pending.provider WHEN 'gsc' THEN 'ga4' ELSE 'gsc' END));
 END IF;
 IF jsonb_array_length(accounts)=2 THEN
   IF NOT pending.paired OR accounts->0->>'provider'=accounts->1->>'provider' THEN RAISE insufficient_privilege; END IF;
   paired_id:=gen_random_uuid();
 END IF;
 FOR item IN SELECT * FROM jsonb_to_recordset(accounts) AS x(provider text,id uuid,sealed text) ORDER BY provider LOOP
   IF item.provider IS NULL OR item.provider NOT IN ('gsc','ga4') OR
     (item.provider<>pending.provider AND NOT pending.paired) THEN RAISE insufficient_privilege; END IF;
   PERFORM pg_advisory_xact_lock(hashtext('cf.google.'||item.provider),hashtext(team::text));
   IF pending.renews IS NULL THEN
     IF (SELECT count(*) FROM app.google_account WHERE organization_id=team AND epoch=pending.epoch AND provider=item.provider)>=100
       THEN RAISE insufficient_privilege; END IF;
     INSERT INTO app.google_account(id,organization_id,epoch,user_id,incarnation,provider,label,shared,sealed,created_at,pair_id,grant_hash)
     SELECT item.id,team,pending.epoch,m.user_id,m.incarnation,item.provider,pending.label,pending.shared,item.sealed,at_ms,paired_id,fingerprint
     FROM app.membership m WHERE m.user_id=pending.user_id AND m.organization_id=team AND m.active;
   ELSE
     existing:=CASE WHEN item.provider=pending.provider THEN pending.renews ELSE pending.peer END;
     UPDATE app.google_account a SET sealed=item.sealed,pair_id=paired_id,grant_hash=fingerprint
     FROM app.membership m WHERE a.id=existing AND a.id=item.id AND a.provider=item.provider AND a.organization_id=team
       AND a.epoch=pending.epoch AND a.user_id=pending.user_id AND m.organization_id=team AND m.user_id=a.user_id
       AND m.active AND m.incarnation=a.incarnation;
   END IF;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM app.oauth_account(item.id,item.provider,item.sealed,client);
 END LOOP;
 PERFORM app.changed(w);
END $$;

CREATE FUNCTION app.queue_google_release() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF OLD.epoch IS DISTINCT FROM (SELECT epoch FROM app.installation) THEN RETURN OLD; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.google.release'));
 INSERT INTO app.google_release VALUES(coalesce(OLD.grant_hash,OLD.id::text),OLD.epoch,OLD.sealed,
    jsonb_build_array(OLD.organization_id,OLD.id,OLD.provider,OLD.client_id),at_ms,at_ms+86400000)
 ON CONFLICT DO NOTHING;
 RETURN OLD;
END $$;
CREATE TRIGGER google_release AFTER DELETE ON app.google_account
 FOR EACH ROW WHEN (OLD.provider IN ('gsc','ga4')) EXECUTE FUNCTION app.queue_google_release();

-- Google ends every access of a person to this app at once, and nothing stored tells two people apart.
-- A revocation therefore goes out only while no Google account and no open sign-in is left here.
-- A restored installation never sends an old one, and without outside connections none is claimed.
CREATE FUNCTION app.google_release_next(deliver boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); candidate app.google_release;
 used boolean; opened boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 -- A deletion or a starting sign-in holds the shared lock. The next pass asks again.
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.google.release')) THEN RETURN NULL; END IF;
 -- One statement sees a sign-in either as its request or as its account. The minute covers a save at the last moment.
 SELECT EXISTS(SELECT FROM app.google_account a WHERE a.provider IN ('gsc','ga4') AND a.epoch=app.config('epoch')::uuid),
   EXISTS(SELECT FROM app.google_request r WHERE r.provider IN ('gsc','ga4') AND r.expires_at>at_ms-60000)
 INTO used,opened;
 DELETE FROM app.google_release r WHERE used OR r.expires_at<=at_ms OR r.epoch<>app.config('epoch')::uuid;
 IF opened OR deliver IS NOT TRUE THEN RETURN NULL; END IF;
 UPDATE app.google_release r SET due=at_ms+60000 WHERE r.fingerprint=(
   SELECT x.fingerprint FROM app.google_release x WHERE x.due<=at_ms ORDER BY x.due LIMIT 1) RETURNING r.* INTO candidate;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('fingerprint',candidate.fingerprint,'sealed',candidate.sealed,'context',candidate.context);
END $$;
CREATE FUNCTION app.google_released(key_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.google_release WHERE fingerprint=key_hash AND epoch=app.config('epoch')::uuid;
END $$;
REVOKE ALL ON FUNCTION app.start_google_sources(uuid,text,text,text,boolean,uuid,boolean),app.google_proof(uuid,text),
 app.save_google_sources(uuid,text,text,text,jsonb),app.queue_google_release(),
 app.google_release_next(boolean),app.google_released(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_google_sources(uuid,text,text,text,boolean,uuid,boolean),app.google_proof(uuid,text),
 app.save_google_sources(uuid,text,text,text,jsonb),app.google_release_next(boolean),app.google_released(text) TO cf_app;
