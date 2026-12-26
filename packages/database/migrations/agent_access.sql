-- Access for programs (ADR 0020). A connection belongs to one person and one
-- customer, names some of that customer's websites and holds rights per area.
-- Keys without a customer stay what they are: one website, reading the audit.
ALTER TABLE app.access_grant ALTER COLUMN workspace_id DROP NOT NULL,
 ADD COLUMN customer_id uuid,ADD COLUMN preset text,ADD COLUMN label text,ADD COLUMN created_at bigint;
ALTER TABLE app.access_grant DROP CONSTRAINT read_only;
ALTER TABLE app.access_grant
 ADD CONSTRAINT access_grant_organization_id_customer_id_customer_organization_id_id_fk
   FOREIGN KEY(organization_id,customer_id) REFERENCES app.customer(organization_id,id),
 ADD CONSTRAINT read_only CHECK (maximum_cents=0 AND scope=CASE WHEN customer_id IS NULL THEN 'audit:read' ELSE kind END),
 ADD CONSTRAINT connection_kind CHECK (CASE WHEN customer_id IS NULL
   THEN workspace_id IS NOT NULL AND num_nonnulls(preset,label,created_at)=0
   ELSE workspace_id IS NULL AND num_nulls(preset,label,created_at)=0
     AND preset IN ('view','work','buy','custom') AND length(label) BETWEEN 1 AND 80 END);
ALTER TABLE app.access_grant ADD CONSTRAINT access_grant_customer UNIQUE(id,organization_id,customer_id);
CREATE UNIQUE INDEX access_grant_connection_request ON app.access_grant(user_id,request_id) WHERE customer_id IS NOT NULL;
CREATE INDEX access_grant_connections ON app.access_grant(organization_id,customer_id) WHERE customer_id IS NOT NULL AND NOT revoked;

-- The keys keep organization and customer of website and connection equal. They
-- wait for the end of the transaction, so a website that changes its customer
-- first leaves the connection through app.invalidate_grants.
ALTER TABLE app.workspace ADD CONSTRAINT workspace_customer UNIQUE(id,organization_id,customer_id);
CREATE TABLE app.grant_site(
 grant_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 PRIMARY KEY(grant_id,workspace_id),
 FOREIGN KEY(grant_id,organization_id,customer_id) REFERENCES app.access_grant(id,organization_id,customer_id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,organization_id,customer_id) REFERENCES app.workspace(id,organization_id,customer_id)
   DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX grant_site_workspace ON app.grant_site(workspace_id);
CREATE FUNCTION app.grant_areas() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['sites','keywords','research','domains','competitors','backlinks','rankings','local','ai_visibility','audit',
   'search_console','visitors','content','actions','reports','knowledge','team','automation'] $$;
CREATE TABLE app.grant_right(
 grant_id uuid NOT NULL REFERENCES app.access_grant(id) ON DELETE CASCADE,
 area text NOT NULL CHECK (area=ANY(app.grant_areas())),
 need text NOT NULL CHECK (need IN ('read','write','delete','run','buy')),
 PRIMARY KEY(grant_id,area,need),
 -- Members and their rights stay with people.
 CHECK (area<>'team' OR need='read'));

-- What a connection can reach at all. Without a row here, a right that somebody
-- granted has no effect. feature is the module of the services behind it, or
-- empty for services without one. A package adds rows once it has shown that
-- none of these services hands out bought data beside its channel.
CREATE TABLE app.grant_opening(
 area text NOT NULL CHECK (area=ANY(app.grant_areas())),
 need text NOT NULL CHECK (need IN ('read','write','delete','run','buy')),
 feature text NOT NULL CHECK (feature='' OR feature=ANY(app.features())),
 PRIMARY KEY(area,need,feature));
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('sites','read',''),
 ('keywords','read','keywords'),('keywords','read','competition'),('keywords','write','keywords'),
 ('knowledge','read','knowledge'),('knowledge','write','knowledge');

-- Every call of a connection. Never an input, a search term or an answer.
CREATE TABLE app.grant_call(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 grant_id uuid NOT NULL REFERENCES app.access_grant(id) ON DELETE CASCADE,
 workspace_id uuid REFERENCES app.workspace(id),
 at bigint NOT NULL CHECK (at>0),
 area text NOT NULL CHECK (area=ANY(app.grant_areas())),
 need text NOT NULL CHECK (need IN ('read','write','delete','run','buy')),
 capability text NOT NULL CHECK (capability ~ '^[a-z_]+(\.[a-z_]+)+$' AND length(capability)<=80),
 outcome text NOT NULL CHECK (outcome ~ '^[a-z_]{2,40}$'),
 milliseconds integer NOT NULL CHECK (milliseconds>=0),
 request_id uuid NOT NULL);
CREATE INDEX grant_call_recent ON app.grant_call(grant_id,at DESC);
CREATE INDEX grant_call_at ON app.grant_call(at);
CREATE INDEX grant_call_workspace ON app.grant_call(workspace_id) WHERE workspace_id IS NOT NULL;

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['grant_site','grant_right','grant_opening','grant_call'] LOOP
   EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',name);
   EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',name);
   EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
   EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,v.organization,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'app.grant_call','erase','workspace_id=$1',NULL,'otherwise with app.access_grant, at the latest after 90 days'),
 (2,'app.grant_right','cascade',NULL,NULL,'with app.access_grant'),
 (3,'app.grant_site','erase','workspace_id=$1','organization_id=$1','otherwise with app.access_grant'),
 (4,'app.grant_opening','shared',NULL,NULL,'the same list on every installation')) v(n,relation,mode,site,organization,note);

-- The way out of the system follows from the way of signing in, never from an
-- input. The worker answers nobody. It works on what the app stores and shows.
-- Never NULL: "not allowed" must stay an answer when nobody is signed in.
CREATE FUNCTION app.channel() RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user<>'cf_app' THEN 'app' ELSE
   CASE app.config('credential')::jsonb->>'kind' WHEN 'session' THEN 'app' WHEN 'api' THEN 'api' WHEN 'mcp' THEN 'mcp' ELSE 'none' END END $$;
-- app.identity names this website for a connection. No website has it, so a check
-- made for a person in the browser or for a key of one website refuses.
CREATE FUNCTION app.grant_marker() RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT '00000000-0000-0000-0000-000000000000'::uuid $$;

-- A connection never has more than its person, and only owners open one.
CREATE FUNCTION app.grant_owner(g app.access_grant) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.membership m WHERE m.user_id=g.user_id AND m.organization_id=g.organization_id
   AND m.active AND m.role='owner') $$;

CREATE OR REPLACE FUNCTION app.identity() RETURNS TABLE(actor text,granted_site uuid,granted_org uuid,binding text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH c AS (SELECT app.config('credential')::jsonb AS value)
 SELECT s."userId", NULL::uuid, NULL::uuid, 'user:'||s."userId"
 FROM auth.session s,c WHERE session_user='cf_app' AND app.ready() AND c.value->>'kind'='session'
   AND c.value->>'sessionId'=s.id AND c.value->>'subject'=s."userId" AND app.account_open(s."userId") AND app.person_closure(s."userId") IS NULL AND s."expiresAt">statement_timestamp()
 UNION ALL
 SELECT g.user_id,coalesce(g.workspace_id,app.grant_marker()),g.organization_id,'grant:'||g.id::text
 FROM app.access_grant g,c WHERE session_user='cf_app' AND app.ready()
   AND (c.value->>'digest') ~ '^[a-f0-9]{64}$'
   AND g.kind=c.value->>'kind' AND g.token_hash=c.value->>'digest'
   AND g.resource=c.value->>'resource' AND NOT g.revoked
   AND CASE WHEN g.customer_id IS NULL THEN g.client=c.value->>'client' AND g.scope='audit:read' ELSE app.grant_owner(g) END
   AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp() AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
 UNION ALL
 SELECT g.user_id,coalesce(g.workspace_id,app.grant_marker()),g.organization_id,'grant:'||g.id::text
 FROM app.oauth_access_token t
 JOIN app.oauth_connection oc ON oc.grant_id=t.grant_id
 JOIN app.access_grant g ON g.id=t.grant_id
 CROSS JOIN c
 WHERE session_user='cf_app' AND app.ready()
   AND c.value->>'kind'='mcp'
   AND c.value->>'digest' ~ '^oauth:[0-9a-f-]{36}:[a-f0-9]{64}$'
   AND t.grant_id::text=split_part(c.value->>'digest',':',2)
   AND t.token_hash=split_part(c.value->>'digest',':',3)
   AND g.kind='mcp' AND g.client=c.value->>'client'
   AND t.resource=c.value->>'resource' AND g.resource=c.value->>'resource'
   AND g.scope IN ('audit:read','mcp')
   AND NOT t.revoked AND NOT oc.revoked AND NOT g.revoked
   AND t.epoch::text=app.config('epoch') AND oc.epoch::text=app.config('epoch') AND g.epoch::text=app.config('epoch')
   AND t.expires_at>statement_timestamp() AND g.expires_at>statement_timestamp()
   AND app.grant_owner(g) AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
$$;

-- Whether the connection of this transaction holds a right on a website now:
-- not ended, website and customer unchanged, right granted, person still allowed.
CREATE FUNCTION app.grant_allows(w uuid,field text,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text AND i.granted_site=app.grant_marker()
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=w
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area=field AND r.need=wanted
   CROSS JOIN LATERAL app.authority(g.user_id,w) a
   WHERE a.org=g.organization_id AND a.customer=g.customer_id AND (wanted='read' OR a.writable)) $$;
-- The same for the area and right that the server declared for this call, and
-- only where app.grant_opening opens the module. NULL asks for any module.
CREATE FUNCTION app.grant_opens(w uuid,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM (SELECT app.config('credential')::jsonb AS v) c
   WHERE c.v->>'kind' IN ('api','mcp') AND EXISTS(SELECT FROM app.grant_opening o
     WHERE o.area=c.v->>'area' AND o.need=c.v->>'right' AND (module IS NULL OR o.feature=module))
   AND app.grant_allows(w,c.v->>'area',c.v->>'right')) $$;
-- For functions that used to ask for a session in the browser.
CREATE FUNCTION app.person_or_grant(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR app.grant_opens(w,NULL) $$;

CREATE OR REPLACE FUNCTION app.sites(requested uuid DEFAULT NULL)
RETURNS TABLE(actor text,binding text,site uuid,org uuid,customer uuid,domain text,organization text,stamp text,writable boolean,revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT id.actor,id.binding,a.site,a.org,a.customer,a.domain,a.organization,a.stamp,
   a.writable AND CASE WHEN id.granted_site IS NULL THEN true
     WHEN id.granted_site=app.grant_marker() THEN app.config('credential')::jsonb->>'right'<>'read' AND app.grant_opens(a.site,NULL)
     ELSE false END,w.revision
 FROM app.identity() id CROSS JOIN LATERAL app.authority(id.actor,requested) a
 JOIN app.workspace w ON w.id=a.site
 WHERE id.granted_site IS NULL OR (id.granted_site=a.site AND id.granted_org=a.org)
   OR (id.granted_site=app.grant_marker() AND id.granted_org=a.org AND EXISTS(SELECT FROM app.grant_site t
     WHERE 'grant:'||t.grant_id::text=id.binding AND t.workspace_id=a.site AND t.customer_id=a.customer))
 ORDER BY a.organization,a.domain,a.site
$$;
-- The website of this transaction, whatever the caller may do there.
CREATE FUNCTION app.site_open(target uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(target::text=app.config('site') AND session_user='cf_app' AND app.config('action') IN ('read','start')
   AND EXISTS(SELECT FROM app.sites(target) s WHERE s.org::text=app.config('org') AND s.actor=app.config('actor')
     AND s.stamp=app.config('stamp') AND (NOT writing OR (s.writable AND app.config('action')='start'))),false) $$;
CREATE OR REPLACE FUNCTION app.permits(target uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT target::text=app.config('site') AND CASE
 WHEN session_user='cf_app' THEN app.site_open(target,writing) AND (app.channel()='app' OR app.grant_opens(target,'')
   OR EXISTS(SELECT FROM app.identity() i WHERE i.granted_site=target))
 WHEN session_user='cf_worker' THEN app.ready() AND EXISTS(
   SELECT FROM jobs.operation j JOIN app.workspace w ON w.id=j.workspace_id AND w.organization_id=j.organization_id
   WHERE j.id::text=app.config('job') AND j.actor=app.config('actor') AND j.workspace_id=target
   AND j.organization_id::text=app.config('org') AND app.config('action')='process'
   AND j.generation::text=app.config('generation') AND j.lease_until>extract(epoch FROM statement_timestamp())*1000
   AND j.status IN ('running','acceptance_unknown'))
 ELSE false END $$;
CREATE OR REPLACE FUNCTION app.module_site(feature text,writing boolean) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.config('site')::uuid FROM app.organization o CROSS JOIN app.installation i
 WHERE session_user='cf_app' AND (app.channel()='app' OR app.grant_opens(app.config('site')::uuid,feature))
   AND o.id=app.config('org')::uuid AND feature=ANY(app.features()) AND NOT feature=ANY(i.disabled_modules||o.disabled_modules)
   AND app.site_open(app.config('site')::uuid,writing) $$;

-- Person, website and connection stay as they are until the change is stored.
CREATE OR REPLACE FUNCTION app.lock_module(w uuid,feature text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); person boolean:=app.channel()='app'; held boolean;
BEGIN
 IF app.module_site(feature,true) IS DISTINCT FROM w OR w IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(app.config('org')));
 IF person THEN
   PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject FOR SHARE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 PERFORM FROM app.membership m WHERE m.user_id=subject AND m.organization_id=app.config('org')::uuid AND m.active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF NOT person THEN
   PERFORM FROM app.access_grant g JOIN app.identity() i ON i.binding='grant:'||g.id::text FOR SHARE OF g;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 held:=CASE WHEN person THEN EXISTS(SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'
     AND s."expiresAt">clock_timestamp())
   ELSE EXISTS(SELECT FROM app.access_grant g JOIN app.identity() i ON i.binding='grant:'||g.id::text
     WHERE NOT g.revoked AND g.expires_at>clock_timestamp()) END;
 IF NOT held OR app.module_site(feature,true) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
END $$;

-- Counting a change is part of every service, with or without a module.
DO $$
DECLARE source text; mark text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('app.changed(uuid)','IF app.permits(w,true) IS NOT TRUE THEN',
   'IF (app.permits(w,true) OR app.site_open(w,true)) IS NOT TRUE THEN'),
  ('app.closure_stop(uuid,text,boolean,bigint)','GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object(''keys'',n);',
   'GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object(''keys'',n);
   DELETE FROM app.grant_site WHERE workspace_id=w;'),
  -- The table now has a column of the same name as this input.
  ('app.issue_reader(text,uuid,text,text,text,text,uuid)','g.client=label','g.client=issue_reader.label')) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure); mark:=r.old_text;
   IF cardinality(string_to_array(source,mark))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,mark,r.new_text);
 END LOOP;
END $$;
DROP POLICY workspace_read ON app.workspace;
CREATE POLICY workspace_read ON app.workspace FOR SELECT TO cf_app,cf_worker
 USING (app.permits(id,false) OR app.site_open(id,false));

-- Name and choice of a connection may change, everything that binds it may not.
CREATE OR REPLACE FUNCTION app.lock_grant() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE free text[]:=ARRAY['revoked','expires_at']||CASE WHEN OLD.customer_id IS NULL THEN '{}'::text[] ELSE ARRAY['label','preset'] END;
BEGIN
 IF (to_jsonb(OLD)-free)<>(to_jsonb(NEW)-free) OR (OLD.revoked AND NOT NEW.revoked) OR NEW.expires_at>OLD.expires_at
 THEN RAISE EXCEPTION 'A new grant is required' USING ERRCODE='CF403'; END IF;
 RETURN NEW;
END $$;
-- A website that changes its customer or domain leaves its connections. They keep the others.
CREATE OR REPLACE FUNCTION app.invalidate_grants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='installation' THEN
   IF NEW.policy IS DISTINCT FROM OLD.policy OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
     UPDATE app.access_grant SET revoked=true WHERE NOT revoked;
   END IF;
 ELSIF TG_TABLE_NAME='workspace' THEN
   UPDATE app.access_grant SET revoked=true WHERE workspace_id=OLD.id AND NOT revoked;
   IF (OLD.domain,OLD.customer_id,OLD.organization_id) IS DISTINCT FROM (NEW.domain,NEW.customer_id,NEW.organization_id) THEN
     DELETE FROM app.grant_site WHERE workspace_id=OLD.id;
   END IF;
 ELSE
   UPDATE app.access_grant SET revoked=true WHERE user_id=coalesce(NEW.user_id,OLD.user_id)
     AND organization_id=coalesce(NEW.organization_id,OLD.organization_id) AND NOT revoked;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION app.end_empty_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.access_grant g SET revoked=true WHERE g.id=OLD.grant_id AND NOT g.revoked
   AND NOT EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id=g.id);
 RETURN NULL;
END $$;
CREATE TRIGGER end_empty_grant AFTER DELETE ON app.grant_site FOR EACH ROW EXECUTE FUNCTION app.end_empty_grant();

REVOKE ALL ON FUNCTION app.grant_areas(),app.channel(),app.grant_marker(),app.grant_owner(app.access_grant),app.grant_allows(uuid,text,text),
 app.grant_opens(uuid,text),app.person_or_grant(uuid),app.site_open(uuid,boolean),app.end_empty_grant() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.channel(),app.grant_allows(uuid,text,text),app.site_open(uuid,boolean) TO cf_app;
-- The policy on app.workspace also covers the worker.
GRANT EXECUTE ON FUNCTION app.site_open(uuid,boolean) TO cf_worker;
