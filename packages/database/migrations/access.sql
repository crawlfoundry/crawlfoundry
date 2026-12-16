-- The migration role owns the protected functions. A runtime login never inherits it.
GRANT USAGE ON SCHEMA auth TO cf_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth."user", auth.session, auth.account, auth.verification TO cf_auth;
GRANT USAGE ON SCHEMA app, jobs, data, billing TO cf_app, cf_worker;

DO $$
DECLARE relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'app.workspace','jobs.request','jobs.operation','jobs.intent','data.audit',
    'billing.wallet','billing.hold','billing.counter','billing.journal'
  ]::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
  END LOOP;
END $$;

CREATE FUNCTION app.config(key text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('cf.' || key, true), '')
$$;
CREATE FUNCTION app.ready() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(bool_or(NOT paused AND epoch::text=app.config('epoch')
    AND policy=app.config('policy')),false) FROM app.installation
$$;

-- An actor may have several sites, but a grant can resolve to exactly one.
CREATE FUNCTION app.identity()
RETURNS TABLE(actor text, granted_site uuid, granted_org uuid, binding text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH c AS (SELECT app.config('credential')::jsonb AS value)
 SELECT s."userId", NULL::uuid, NULL::uuid, 'user:'||s."userId"
 FROM auth.session s,c WHERE session_user='cf_app' AND app.ready() AND c.value->>'kind'='session'
   AND c.value->>'sessionId'=s.id AND c.value->>'subject'=s."userId" AND s."expiresAt">statement_timestamp()
 UNION ALL
 SELECT g.user_id,g.workspace_id,g.organization_id,'grant:'||g.id::text
 FROM app.access_grant g,c WHERE session_user='cf_app' AND app.ready()
   AND g.kind=c.value->>'kind' AND g.token_hash=c.value->>'digest' AND g.client=c.value->>'client'
   AND g.resource=c.value->>'resource' AND g.scope='audit:read' AND NOT g.revoked
   AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp()
$$;

CREATE FUNCTION app.authority(subject text, requested uuid DEFAULT NULL)
RETURNS TABLE(site uuid, org uuid, customer uuid, domain text, organization text, stamp text, writable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id,w.organization_id,w.customer_id,w.domain,o.name,
   encode(sha256(convert_to(jsonb_build_array(i.epoch,i.policy,m.revision,m.role,m.level,m.scope,
   w.organization_id,w.customer_id,w.access_revision,subject)::text,'UTF8')),'hex'),
   i.policy::jsonb->'start' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
 FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id
 JOIN app.membership m ON m.organization_id=w.organization_id AND m.user_id=subject
 CROSS JOIN app.installation i
 WHERE i.enabled AND app.ready() AND m.active AND (requested IS NULL OR w.id=requested)
   AND i.policy::jsonb->'read' ? (CASE WHEN m.role='member' THEN m.level ELSE m.role END)
   AND (m.role IN ('owner','admin') OR m.scope='all' OR EXISTS (
      SELECT FROM app.assignment a WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id
      AND ((m.scope='site' AND a.target=w.id) OR (m.scope='customer' AND a.target=w.customer_id))))
$$;

CREATE FUNCTION app.sites(requested uuid DEFAULT NULL)
RETURNS TABLE(actor text,binding text,site uuid,org uuid,customer uuid,domain text,organization text,
              stamp text,writable boolean,revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT id.actor,id.binding,a.site,a.org,a.customer,a.domain,a.organization,a.stamp,
   a.writable AND id.granted_site IS NULL,w.revision
 FROM app.identity() id CROSS JOIN LATERAL app.authority(id.actor,requested) a
 JOIN app.workspace w ON w.id=a.site
 WHERE id.granted_site IS NULL OR (id.granted_site=a.site AND id.granted_org=a.org)
 ORDER BY a.organization,a.domain,a.site
$$;

-- Bind only a server-resolved target. Check again in both USING and WITH CHECK.
CREATE FUNCTION app.permits(target uuid, writing boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT target::text=app.config('site') AND CASE
 WHEN session_user='cf_app' THEN EXISTS(
   SELECT FROM app.sites(target) s WHERE s.org::text=app.config('org') AND s.actor=app.config('actor')
   AND s.stamp=app.config('stamp') AND app.config('action') IN ('read','start')
   AND (NOT writing OR (s.writable AND app.config('action')='start')))
 WHEN session_user='cf_worker' THEN app.ready() AND EXISTS(
   SELECT FROM jobs.operation j JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id
   WHERE j.id::text=app.config('job') AND j.actor=app.config('actor') AND j.workspace_id=target
   AND j.organization_id::text=app.config('org') AND app.config('action')='process'
   AND j.generation::text=app.config('generation') AND j.lease_until>extract(epoch FROM statement_timestamp())*1000
   AND j.status IN ('running','acceptance_unknown'))
 ELSE false END
$$;

GRANT EXECUTE ON FUNCTION app.config(text),app.ready(),app.permits(uuid,boolean) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.identity(),app.sites(uuid) TO cf_app;
GRANT SELECT ON app.workspace, jobs.operation, data.audit TO cf_app;
GRANT INSERT ON jobs.operation TO cf_app;
GRANT SELECT ON app.workspace, jobs.operation, jobs.intent TO cf_worker;
GRANT INSERT ON data.audit TO cf_worker;

CREATE POLICY workspace_read ON app.workspace FOR SELECT TO cf_app,cf_worker
  USING (app.permits(id,false));
CREATE FUNCTION jobs.publishable(op uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.operation j CROSS JOIN LATERAL app.authority(j.actor,j.workspace_id) a
   WHERE j.id=op AND j.access_revision=a.stamp AND a.org=j.organization_id AND a.writable
     AND j.id::text=app.config('job') AND app.permits(j.workspace_id,true))
$$;
GRANT EXECUTE ON FUNCTION jobs.publishable(uuid) TO cf_worker;
CREATE POLICY result_read ON data.audit FOR SELECT TO cf_app
  USING (app.permits(workspace_id,false) AND EXISTS(
    SELECT FROM jobs.operation j WHERE j.id=audit.operation_id AND j.result_id=audit.id AND j.status='completed'));
CREATE POLICY result_write ON data.audit FOR INSERT TO cf_worker
  WITH CHECK (app.permits(workspace_id,true) AND jobs.publishable(operation_id));
CREATE FUNCTION data.check_published() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.result_id=NEW.id
   AND j.workspace_id=NEW.workspace_id AND j.status='completed')
 THEN RAISE EXCEPTION 'Unpublished audit' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_version AFTER INSERT ON data.audit DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION data.check_published();
CREATE POLICY operation_read ON jobs.operation FOR SELECT TO cf_app
  USING (app.permits(workspace_id,false));
CREATE POLICY operation_worker ON jobs.operation FOR SELECT TO cf_worker
  USING (app.permits(workspace_id,false) AND id::text=app.config('job'));
CREATE POLICY intent_worker ON jobs.intent FOR SELECT TO cf_worker
  USING (app.permits(workspace_id,false) AND operation_id::text=app.config('job'));
CREATE POLICY operation_write ON jobs.operation FOR INSERT TO cf_app
  WITH CHECK (app.permits(workspace_id,true) AND organization_id::text=app.config('org')
    AND actor=app.config('actor') AND status='queued' AND generation=0
    AND access_revision=app.config('stamp') AND EXISTS(
      SELECT FROM app.workspace w WHERE w.id=workspace_id AND w.customer_id=operation.customer_id));
-- A caller can replay one specific key, never enumerate another site's request rows.
CREATE FUNCTION jobs.lock_request(w uuid,idem uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.request; payer uuid:=app.config('org')::uuid; who text:='user:'||app.config('actor');
BEGIN
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO jobs.request(organization_id,actor,command,key,hash) VALUES(payer,who,'audit.start',idem,fingerprint)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT r FROM jobs.request WHERE organization_id=payer AND actor=who AND command='audit.start' AND key=idem FOR UPDATE;
 IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF r.hash IS DISTINCT FROM fingerprint OR (r.operation_id IS NOT NULL AND NOT EXISTS (
   SELECT FROM jobs.operation j WHERE j.id=r.operation_id AND j.workspace_id=w))
 THEN RETURN jsonb_build_object('conflict',true,'operationId',NULL,'rejected',false); END IF;
 PERFORM set_config('cf.request',idem::text,true);
 RETURN jsonb_build_object('conflict',false,'operationId',r.operation_id,'rejected',r.rejected);
END $$;

CREATE FUNCTION jobs.decide(w uuid,idem uuid,op uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.permits(w,true) IS NOT TRUE OR idem::text IS DISTINCT FROM app.config('request')
    OR (op IS NOT NULL AND NOT EXISTS (SELECT FROM jobs.operation j WHERE j.workspace_id=w
      AND j.actor=app.config('actor') AND j.id=op)) THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.request SET operation_id=op,rejected=(op IS NULL) WHERE organization_id=app.config('org')::uuid
   AND actor='user:'||app.config('actor') AND command='audit.start' AND key=idem AND operation_id IS NULL AND NOT rejected;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END $$;
GRANT EXECUTE ON FUNCTION jobs.lock_request(uuid,uuid,text),jobs.decide(uuid,uuid,uuid) TO cf_app;

CREATE FUNCTION jobs.check_admission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.request r JOIN billing.journal b ON b.operation_id=r.operation_id
   WHERE r.operation_id=NEW.id AND r.actor='user:'||NEW.actor AND r.organization_id=NEW.organization_id
   AND r.command='audit.start' AND NOT r.rejected AND b.entry='reserve' AND b.amount=NEW.price AND b.workspace_id=NEW.workspace_id)
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='audit-v1' AND q.id=NEW.id AND q.data->>'operationId'=NEW.id::text)
 THEN RAISE EXCEPTION 'Unreserved operation' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER admission AFTER INSERT ON jobs.operation DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION jobs.check_admission();
CREATE INDEX request_operation ON jobs.request(operation_id) WHERE operation_id IS NOT NULL;

CREATE FUNCTION app.changed(w uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE rev integer;
BEGIN
  IF app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  UPDATE app.workspace SET revision=revision+1 WHERE id=w RETURNING revision INTO rev;
  PERFORM pg_notify('cf_changes','');
  RETURN rev;
END $$;
GRANT EXECUTE ON FUNCTION app.changed(uuid) TO cf_app,cf_worker;

CREATE FUNCTION app.revise_membership() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='assignment' THEN
   IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Replace assignments explicitly'; END IF;
   UPDATE app.membership SET revision=revision+1
     WHERE user_id=coalesce(NEW.user_id,OLD.user_id) AND organization_id=coalesce(NEW.organization_id,OLD.organization_id);
 ELSIF TG_TABLE_NAME='membership' THEN
   NEW.revision=OLD.revision+1;
 ELSIF TG_TABLE_NAME='workspace' THEN
   IF OLD.organization_id<>NEW.organization_id AND EXISTS(
     SELECT FROM jobs.operation j WHERE j.workspace_id=OLD.id AND j.status IN ('queued','running','acceptance_unknown'))
   THEN RAISE EXCEPTION 'Pending operation' USING ERRCODE='23514'; END IF;
   NEW.access_revision=OLD.access_revision+1;
 END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER membership_change BEFORE UPDATE ON app.membership FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER assignment_change AFTER INSERT OR UPDATE OR DELETE ON app.assignment FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER workspace_change BEFORE UPDATE OF organization_id,customer_id,domain ON app.workspace FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE FUNCTION app.lock_grant() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (to_jsonb(OLD)-'revoked')<>(to_jsonb(NEW)-'revoked') OR (OLD.revoked AND NOT NEW.revoked)
 THEN RAISE EXCEPTION 'A new grant is required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER grant_binding BEFORE UPDATE ON app.access_grant FOR EACH ROW EXECUTE FUNCTION app.lock_grant();
CREATE TRIGGER grant_change AFTER UPDATE OR DELETE ON app.access_grant FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER rules_change AFTER UPDATE ON app.installation FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER session_change AFTER DELETE ON auth.session FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
