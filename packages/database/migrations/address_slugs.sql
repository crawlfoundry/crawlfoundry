-- Readable addresses (ADR 0010). Slugs and numbers only select an object that the
-- existing helpers authorize again. Nothing here grants access.

ALTER TABLE app.organization ADD COLUMN slug text;
ALTER TABLE app.workspace ADD COLUMN slug text;

-- contracts/src/slugs.ts keeps the same list. tests/fast/addresses.test.ts compares both.
CREATE FUNCTION app.reserved_slug(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT value = ANY(ARRAY['o','w','r','api','assets','mcp','oauth','well-known','health','jobs','new',
   'account','operator','invite','login','logout','signup','share','admin','settings','help','docs',
   'status','static','app','www','mail','support','billing','pricing','security','legal','null',
   'undefined','crawlfoundry','contextter'])
$$;

CREATE FUNCTION app.organization_slug_base(label text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s text := lower(coalesce(label,''));
BEGIN
 -- lower() leaves non-ASCII letters alone under the C collation, so both cases are listed.
 s := replace(replace(replace(replace(replace(replace(replace(s,'ä','ae'),'ö','oe'),'ü','ue'),'ß','ss'),
   'Ä','ae'),'Ö','oe'),'Ü','ue');
 s := translate(s,'àáâãåāăąçćčďèéêëēėęěğìíîïīįıľłñńňòóôõøōőŕřśšşťùúûůūűųýÿźżžÀÁÂÃÅĀĂĄÇĆČĎÈÉÊËĒĖĘĚĞÌÍÎÏĪĮİĽŁÑŃŇÒÓÔÕØŌŐŔŘŚŠŞŤÙÚÛŮŪŰŲÝŸŹŻŽ',
                  'aaaaaaaacccdeeeeeeeegiiiiiiillnnnooooooorrssstuuuuuuuyyzzzaaaaaaaacccdeeeeeeeegiiiiiiillnnnooooooorrssstuuuuuuuyyzzz');
 s := btrim(regexp_replace(s,'[^a-z0-9]+','-','g'),'-');
 IF s !~ '^[a-z]' THEN s := btrim('org-'||s,'-'); END IF;
 s := btrim(left(s,40),'-');
 IF length(s)<3 OR app.reserved_slug(s) THEN s := btrim(left(s,36),'-')||'-org'; END IF;
 RETURN s;
END $$;

CREATE FUNCTION app.workspace_slug_base(host text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(nullif(btrim(left(btrim(regexp_replace(regexp_replace(lower(coalesce(host,'')),
   '^www\.',''),'[^a-z0-9-]+','-','g'),'-'),100),'-'),''),'site')
$$;

-- An old organization slug stays reserved forever. An old workspace slug stays
-- reserved in its organization, also after the workspace moved to another one.
CREATE TABLE app.slug_history (
  kind text NOT NULL CHECK (kind IN ('organization','workspace')),
  organization_id uuid NOT NULL,
  workspace_id uuid,
  slug text NOT NULL CHECK (length(slug) BETWEEN 1 AND 100),
  retired_at bigint NOT NULL,
  CHECK ((kind='workspace')=(workspace_id IS NOT NULL))
);
CREATE UNIQUE INDEX slug_history_organization ON app.slug_history(slug) WHERE kind='organization';
CREATE UNIQUE INDEX slug_history_workspace ON app.slug_history(organization_id,slug) WHERE kind='workspace';
CREATE INDEX slug_history_target ON app.slug_history(workspace_id) WHERE kind='workspace';
ALTER TABLE app.slug_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.slug_history FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.slug_history TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.slug_now() RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint
$$;

CREATE FUNCTION app.organization_slug_free(candidate text, self uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT app.reserved_slug(candidate)
   AND NOT EXISTS(SELECT FROM app.organization o WHERE o.slug=candidate AND o.id IS DISTINCT FROM self)
   AND NOT EXISTS(SELECT FROM app.slug_history h WHERE h.kind='organization' AND h.slug=candidate
     AND h.organization_id IS DISTINCT FROM self)
$$;
CREATE FUNCTION app.workspace_slug_free(team uuid, candidate text, self uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.workspace w WHERE w.organization_id=team AND w.slug=candidate
     AND w.id IS DISTINCT FROM self)
   AND NOT EXISTS(SELECT FROM app.slug_history h WHERE h.kind='workspace' AND h.organization_id=team
     AND h.slug=candidate AND h.workspace_id IS DISTINCT FROM self)
$$;

-- Collisions receive -2, -3 and so on. The advisory lock orders concurrent creations.
CREATE FUNCTION app.pick_organization_slug(base text, self uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate text := base; n int := 1;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.organization'));
 WHILE NOT app.organization_slug_free(candidate,self) LOOP
   n := n+1;
   candidate := btrim(left(base,39-length(n::text)),'-')||'-'||n;
 END LOOP;
 RETURN candidate;
END $$;
CREATE FUNCTION app.pick_workspace_slug(team uuid, base text, self uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate text := base; n int := 1;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.workspace'),hashtext(team::text));
 WHILE NOT app.workspace_slug_free(team,candidate,self) LOOP
   n := n+1;
   candidate := btrim(left(base,99-length(n::text)),'-')||'-'||n;
 END LOOP;
 RETURN candidate;
END $$;

CREATE FUNCTION app.organization_slug_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.slug IS NULL THEN
     NEW.slug := app.pick_organization_slug(app.organization_slug_base(NEW.name),NEW.id);
   ELSIF NOT app.organization_slug_free(NEW.slug,NEW.id) THEN RAISE unique_violation;
   END IF;
 ELSIF NEW.slug IS DISTINCT FROM OLD.slug THEN
   IF NEW.slug IS NULL OR NOT app.organization_slug_free(NEW.slug,NEW.id) THEN RAISE unique_violation; END IF;
   DELETE FROM app.slug_history WHERE kind='organization' AND organization_id=NEW.id AND slug=NEW.slug;
   IF OLD.slug IS NOT NULL THEN
     INSERT INTO app.slug_history(kind,organization_id,slug,retired_at)
       VALUES('organization',OLD.id,OLD.slug,app.slug_now()) ON CONFLICT DO NOTHING;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER organization_slug BEFORE INSERT OR UPDATE OF slug ON app.organization
 FOR EACH ROW EXECUTE FUNCTION app.organization_slug_change();

-- A deleted organization keeps its slug reserved, so nobody takes over its links.
CREATE FUNCTION app.organization_slug_retire() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.slug IS NOT NULL THEN
   INSERT INTO app.slug_history(kind,organization_id,slug,retired_at)
     VALUES('organization',OLD.id,OLD.slug,app.slug_now()) ON CONFLICT DO NOTHING;
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER organization_slug_retire BEFORE DELETE ON app.organization
 FOR EACH ROW EXECUTE FUNCTION app.organization_slug_retire();

CREATE FUNCTION app.workspace_slug_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.slug IS NULL THEN
     NEW.slug := app.pick_workspace_slug(NEW.organization_id,app.workspace_slug_base(NEW.domain),NEW.id);
   ELSIF NOT app.workspace_slug_free(NEW.organization_id,NEW.slug,NEW.id) THEN RAISE unique_violation;
   END IF;
   RETURN NEW;
 END IF;
 IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
   -- A transfer keeps the old address in the source organization. It redirects only
   -- callers who may see the workspace in its new organization.
   IF OLD.slug IS NOT NULL THEN
     INSERT INTO app.slug_history(kind,organization_id,workspace_id,slug,retired_at)
       VALUES('workspace',OLD.organization_id,OLD.id,OLD.slug,app.slug_now()) ON CONFLICT DO NOTHING;
   END IF;
   NEW.slug := app.pick_workspace_slug(NEW.organization_id,coalesce(NEW.slug,app.workspace_slug_base(NEW.domain)),NEW.id);
 ELSIF NEW.slug IS DISTINCT FROM OLD.slug THEN
   IF NEW.slug IS NULL OR NOT app.workspace_slug_free(NEW.organization_id,NEW.slug,NEW.id) THEN
     RAISE unique_violation;
   END IF;
   DELETE FROM app.slug_history WHERE kind='workspace' AND organization_id=NEW.organization_id
     AND workspace_id=NEW.id AND slug=NEW.slug;
   IF OLD.slug IS NOT NULL THEN
     INSERT INTO app.slug_history(kind,organization_id,workspace_id,slug,retired_at)
       VALUES('workspace',OLD.organization_id,OLD.id,OLD.slug,app.slug_now()) ON CONFLICT DO NOTHING;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workspace_slug BEFORE INSERT OR UPDATE OF slug,organization_id ON app.workspace
 FOR EACH ROW EXECUTE FUNCTION app.workspace_slug_change();

-- Idempotent backfill in a stable order, then the constraints.
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT id,name FROM app.organization WHERE slug IS NULL ORDER BY name,id LOOP
   UPDATE app.organization SET slug=app.pick_organization_slug(app.organization_slug_base(r.name),r.id)
     WHERE id=r.id;
 END LOOP;
 FOR r IN SELECT id,organization_id,domain FROM app.workspace WHERE slug IS NULL
   ORDER BY organization_id,domain,id LOOP
   UPDATE app.workspace SET slug=app.pick_workspace_slug(r.organization_id,app.workspace_slug_base(r.domain),r.id)
     WHERE id=r.id;
 END LOOP;
END $$;
ALTER TABLE app.organization ALTER COLUMN slug SET NOT NULL,
 ADD CONSTRAINT organization_slug_format CHECK (length(slug) BETWEEN 3 AND 40
   AND slug ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
 ADD CONSTRAINT organization_slug_unique UNIQUE (slug);
ALTER TABLE app.workspace ALTER COLUMN slug SET NOT NULL,
 ADD CONSTRAINT workspace_slug_format CHECK (length(slug) BETWEEN 1 AND 100
   AND slug ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$'),
 ADD CONSTRAINT workspace_slug_unique UNIQUE (organization_id,slug);

-- Sequence numbers per owning scope. Assigned with the row, in its transaction.
-- Numbers may have gaps when an insert is rolled back or turns into an update.
CREATE TABLE app.address_counter (
  owner uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('run','job','schedule','package','document')),
  last integer NOT NULL CHECK (last>0),
  PRIMARY KEY (owner,kind)
);
ALTER TABLE app.address_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.address_counter FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.address_counter TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.next_number(scope uuid, label text) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.address_counter AS c(owner,kind,last) VALUES(scope,label,1)
 ON CONFLICT(owner,kind) DO UPDATE SET last=c.last+1 RETURNING last
$$;
-- Number for a direct insert by cf_app or cf_worker. BEFORE triggers run ahead of the
-- RLS check, so the counter is only touched when the session may write the owning
-- scope (the same session checks the insert policies use). Otherwise the row keeps a
-- NULL number and RLS rejects it with insufficient_privilege, which PostgreSQL checks
-- before NOT NULL. A later failure rolls the increment back with the statement.
CREATE FUNCTION app.claim_number(scope uuid, label text, site uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.next_number(scope,label) WHERE scope IS NOT NULL AND CASE label
   WHEN 'job' THEN session_user='cf_app' AND scope::text=app.config('org') AND app.permits(site,true)
   WHEN 'run' THEN session_user='cf_worker' AND app.permits(scope,true)
   ELSE false END
$$;
-- TG_ARGV: kind, owner column and an optional key column. An upsert of an existing
-- row keeps its number. Runs with the inserting role: SECURITY DEFINER functions owned
-- by cf_migrate are trusted, direct inserts by other roles go through claim_number and
-- cannot choose their own number.
CREATE FUNCTION app.assign_number() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE value jsonb := to_jsonb(NEW); existing integer;
BEGIN
 IF NOT pg_has_role('cf_migrate','MEMBER') THEN
   NEW.number := app.claim_number((value->>TG_ARGV[1])::uuid,TG_ARGV[0],(value->>'workspace_id')::uuid);
   RETURN NEW;
 END IF;
 IF NEW.number IS NOT NULL THEN RETURN NEW; END IF;
 IF TG_NARGS>2 THEN
   EXECUTE format('SELECT number FROM %I.%I WHERE %I=$1 AND %I=$2',TG_TABLE_SCHEMA,TG_TABLE_NAME,TG_ARGV[1],TG_ARGV[2])
     INTO existing USING (value->>TG_ARGV[1])::uuid,(value->>TG_ARGV[2])::uuid;
 END IF;
 NEW.number := coalesce(existing,app.next_number((value->>TG_ARGV[1])::uuid,TG_ARGV[0]));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.claim_number(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_number(uuid,text,uuid) TO cf_app,cf_worker;
REVOKE ALL ON FUNCTION app.next_number(uuid,text),app.assign_number(),app.pick_organization_slug(text,uuid),
 app.pick_workspace_slug(uuid,text,uuid),app.organization_slug_free(text,uuid),
 app.workspace_slug_free(uuid,text,uuid) FROM PUBLIC;

ALTER TABLE data.audit ADD COLUMN number integer;
ALTER TABLE jobs.operation ADD COLUMN number integer;
ALTER TABLE jobs.automation_schedule ADD COLUMN number integer;
ALTER TABLE data.work_package ADD COLUMN number integer;
ALTER TABLE data.document ADD COLUMN number integer;

-- The backfill only writes the new number column, yet guards on these tables fire on any
-- UPDATE: jobs.check_https_completion (deferred constraint triggers current_https_approval
-- and current_public_https_approval) rejects every completed operation whose HTTPS
-- approval is no longer current, and the schedule and document guards recheck limits.
-- They protect live changes, not this one-time numbering of existing rows, so they are
-- switched off for the backfill only, inside the paused upgrade transaction, and switched
-- on again below. Without that, the deferred events would also block the ALTER TABLE.
DO $$
BEGIN
 IF EXISTS(SELECT FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'O' AND tgrelid = ANY(ARRAY[
   'data.audit','jobs.operation','jobs.automation_schedule','data.work_package','data.document']::regclass[])) THEN
   RAISE EXCEPTION 'Unexpected trigger state on a numbered table';
 END IF;
END $$;
ALTER TABLE data.audit DISABLE TRIGGER USER;
ALTER TABLE jobs.operation DISABLE TRIGGER USER;
ALTER TABLE jobs.automation_schedule DISABLE TRIGGER USER;
ALTER TABLE data.work_package DISABLE TRIGGER USER;
ALTER TABLE data.document DISABLE TRIGGER USER;
WITH n AS (SELECT id,row_number() OVER (PARTITION BY workspace_id ORDER BY checked_at,revision,id) AS v
  FROM data.audit WHERE number IS NULL)
UPDATE data.audit a SET number=n.v FROM n WHERE a.id=n.id;
WITH n AS (SELECT id,row_number() OVER (PARTITION BY organization_id ORDER BY created_at,id) AS v
  FROM jobs.operation WHERE number IS NULL)
UPDATE jobs.operation o SET number=n.v FROM n WHERE o.id=n.id;
WITH n AS (SELECT id,row_number() OVER (PARTITION BY organization_id ORDER BY created_at,id) AS v
  FROM jobs.automation_schedule WHERE number IS NULL)
UPDATE jobs.automation_schedule s SET number=n.v FROM n WHERE s.id=n.id;
WITH n AS (SELECT workspace_id,id,row_number() OVER (PARTITION BY workspace_id ORDER BY created_at,id) AS v
  FROM data.work_package WHERE number IS NULL)
UPDATE data.work_package p SET number=n.v FROM n WHERE p.workspace_id=n.workspace_id AND p.id=n.id;
WITH n AS (SELECT workspace_id,id,row_number() OVER (PARTITION BY workspace_id ORDER BY created_at,id) AS v
  FROM data.document WHERE number IS NULL)
UPDATE data.document d SET number=n.v FROM n WHERE d.workspace_id=n.workspace_id AND d.id=n.id;

INSERT INTO app.address_counter(owner,kind,last)
 SELECT workspace_id,'run',max(number) FROM data.audit GROUP BY workspace_id
 UNION ALL SELECT organization_id,'job',max(number) FROM jobs.operation GROUP BY organization_id
 UNION ALL SELECT organization_id,'schedule',max(number) FROM jobs.automation_schedule GROUP BY organization_id
 UNION ALL SELECT workspace_id,'package',max(number) FROM data.work_package GROUP BY workspace_id
 UNION ALL SELECT workspace_id,'document',max(number) FROM data.document GROUP BY workspace_id
ON CONFLICT(owner,kind) DO UPDATE SET last=greatest(app.address_counter.last,excluded.last);

ALTER TABLE data.audit ENABLE TRIGGER USER;
ALTER TABLE jobs.operation ENABLE TRIGGER USER;
ALTER TABLE jobs.automation_schedule ENABLE TRIGGER USER;
ALTER TABLE data.work_package ENABLE TRIGGER USER;
ALTER TABLE data.document ENABLE TRIGGER USER;
ALTER TABLE data.audit ALTER COLUMN number SET NOT NULL,
 ADD CONSTRAINT audit_number UNIQUE (workspace_id,number);
ALTER TABLE jobs.operation ALTER COLUMN number SET NOT NULL,
 ADD CONSTRAINT operation_number UNIQUE (organization_id,number);
ALTER TABLE jobs.automation_schedule ALTER COLUMN number SET NOT NULL,
 ADD CONSTRAINT automation_schedule_number UNIQUE (organization_id,number);
ALTER TABLE data.work_package ALTER COLUMN number SET NOT NULL,
 ADD CONSTRAINT work_package_number UNIQUE (workspace_id,number);
ALTER TABLE data.document ALTER COLUMN number SET NOT NULL,
 ADD CONSTRAINT document_number UNIQUE (workspace_id,number);

CREATE TRIGGER audit_number BEFORE INSERT ON data.audit
 FOR EACH ROW EXECUTE FUNCTION app.assign_number('run','workspace_id');
CREATE TRIGGER operation_number BEFORE INSERT ON jobs.operation
 FOR EACH ROW EXECUTE FUNCTION app.assign_number('job','organization_id');
CREATE TRIGGER automation_schedule_number BEFORE INSERT ON jobs.automation_schedule
 FOR EACH ROW EXECUTE FUNCTION app.assign_number('schedule','organization_id');
CREATE TRIGGER work_package_number BEFORE INSERT ON data.work_package
 FOR EACH ROW EXECUTE FUNCTION app.assign_number('package','workspace_id','id');
CREATE TRIGGER document_number BEFORE INSERT ON data.document
 FOR EACH ROW EXECUTE FUNCTION app.assign_number('document','workspace_id','id');

-- Slugs of the caller's organizations and authorized workspaces for the session payload.
CREATE FUNCTION app.address_slugs() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'organizations',coalesce((SELECT jsonb_object_agg(o.id,o.slug) FROM app.identity() id
     JOIN app.membership m ON m.user_id=id.actor AND m.active
       AND (id.granted_site IS NULL OR m.organization_id=id.granted_org)
     JOIN app.organization o ON o.id=m.organization_id),'{}'::jsonb),
   'sites',coalesce((SELECT jsonb_object_agg(s.site,w.slug) FROM app.sites(NULL) s
     JOIN app.workspace w ON w.id=s.site),'{}'::jsonb))
$$;

-- Number tables of one bound workspace. They hold identifiers only, no content.
CREATE FUNCTION app.workspace_numbers(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR NOT app.permits(w,false) THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object(
   'runs',coalesce((SELECT jsonb_agg(jsonb_build_array(x.id,x.number) ORDER BY x.number DESC)
     FROM (SELECT id,number FROM data.audit WHERE workspace_id=w ORDER BY number DESC LIMIT 5000) x),'[]'::jsonb),
   'packages',coalesce((SELECT jsonb_agg(jsonb_build_array(x.id,x.number) ORDER BY x.number DESC)
     FROM (SELECT id,number FROM data.work_package WHERE workspace_id=w ORDER BY number DESC LIMIT 5000) x),'[]'::jsonb),
   'documents',coalesce((SELECT jsonb_agg(jsonb_build_array(x.id,x.number) ORDER BY x.number DESC)
     FROM (SELECT id,number FROM data.document WHERE workspace_id=w ORDER BY number DESC LIMIT 5000) x),'[]'::jsonb));
END $$;

-- Translates a readable address of a session user into identifiers. Unknown, foreign,
-- deleted and old addresses of a workspace the caller cannot see all return NULL.
-- An old slug resolves only to a target the caller may open, with its current slugs.
CREATE FUNCTION app.resolve_address(org_slug text,ws_slug text,job_no integer,job_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; team uuid; target uuid; op jobs.operation;
BEGIN
 SELECT id.actor INTO who FROM app.identity() id WHERE id.granted_site IS NULL;
 IF who IS NULL THEN RETURN NULL; END IF;
 IF job_id IS NOT NULL THEN
   SELECT * INTO op FROM jobs.operation WHERE id=job_id;
   IF op.id IS NULL OR NOT EXISTS(SELECT FROM app.sites(op.workspace_id) s WHERE s.org=op.organization_id)
   THEN RETURN NULL; END IF;
   RETURN (SELECT jsonb_build_object('organizationId',o.id,'org',o.slug,'workspaceId',op.workspace_id,
     'operationId',op.id,'job',op.number) FROM app.organization o WHERE o.id=op.organization_id);
 END IF;
 IF org_slug IS NULL OR length(org_slug)>40 THEN RETURN NULL; END IF;
 SELECT id INTO team FROM app.organization WHERE slug=org_slug;
 IF team IS NULL THEN
   SELECT organization_id INTO team FROM app.slug_history WHERE kind='organization' AND slug=org_slug;
 END IF;
 IF team IS NULL THEN RETURN NULL; END IF;
 IF ws_slug IS NOT NULL THEN
   IF length(ws_slug)>100 THEN RETURN NULL; END IF;
   SELECT id INTO target FROM app.workspace WHERE organization_id=team AND slug=ws_slug;
   IF target IS NULL THEN
     SELECT workspace_id INTO target FROM app.slug_history
       WHERE kind='workspace' AND organization_id=team AND slug=ws_slug;
   END IF;
   IF target IS NULL THEN RETURN NULL; END IF;
   RETURN (SELECT jsonb_build_object('organizationId',s.org,'org',o.slug,'workspaceId',s.site,'ws',w.slug)
     FROM app.sites(target) s JOIN app.workspace w ON w.id=s.site JOIN app.organization o ON o.id=s.org);
 END IF;
 IF NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team AND m.user_id=who AND m.active) THEN
   RETURN NULL;
 END IF;
 IF job_no IS NULL THEN
   RETURN (SELECT jsonb_build_object('organizationId',o.id,'org',o.slug) FROM app.organization o WHERE o.id=team);
 END IF;
 SELECT * INTO op FROM jobs.operation WHERE organization_id=team AND number=job_no;
 IF op.id IS NULL OR NOT EXISTS(SELECT FROM app.sites(op.workspace_id) s WHERE s.org=op.organization_id)
 THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('organizationId',o.id,'org',o.slug,'workspaceId',op.workspace_id,
   'operationId',op.id,'job',op.number) FROM app.organization o WHERE o.id=team);
END $$;

-- Only owners and administrators rename. The format and reservation checks repeat the
-- contract so that no other caller can store an invalid address.
CREATE FUNCTION app.rename_organization_slug(team uuid,value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; current_slug text;
BEGIN
 SELECT id.actor INTO who FROM app.identity() id WHERE id.granted_site IS NULL;
 IF who IS NULL OR team IS NULL OR NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team
     AND m.user_id=who AND m.active AND m.role IN ('owner','admin')) THEN
   RAISE insufficient_privilege;
 END IF;
 IF value IS NULL OR length(value) NOT BETWEEN 3 AND 40 OR value !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
   OR app.reserved_slug(value) THEN RETURN 'invalid_request'; END IF;
 SELECT slug INTO current_slug FROM app.organization WHERE id=team FOR UPDATE;
 IF current_slug=value THEN RETURN 'ok'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.organization'));
 IF NOT app.organization_slug_free(value,team) THEN RETURN 'conflict'; END IF;
 UPDATE app.organization SET slug=value,revision=revision+1 WHERE id=team;
 RETURN 'ok';
END $$;

CREATE FUNCTION app.rename_workspace_slug(w uuid,value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; current_slug text;
BEGIN
 IF w IS NULL OR NOT app.permits(w,true)
   OR NOT EXISTS(SELECT FROM app.membership m JOIN app.workspace s ON s.organization_id=m.organization_id
     WHERE s.id=w AND m.user_id=app.config('actor') AND m.active AND m.role IN ('owner','admin')) THEN
   RAISE insufficient_privilege;
 END IF;
 IF value IS NULL OR length(value) NOT BETWEEN 1 AND 100 OR value !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' THEN
   RETURN 'invalid_request';
 END IF;
 SELECT organization_id,slug INTO team,current_slug FROM app.workspace WHERE id=w FOR UPDATE;
 IF current_slug=value THEN RETURN 'ok'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.workspace'),hashtext(team::text));
 IF NOT app.workspace_slug_free(team,value,w) THEN RETURN 'conflict'; END IF;
 UPDATE app.workspace SET slug=value WHERE id=w;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

REVOKE ALL ON FUNCTION app.address_slugs(),app.workspace_numbers(uuid),
 app.resolve_address(text,text,integer,uuid),app.rename_organization_slug(uuid,text),
 app.rename_workspace_slug(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.address_slugs(),app.workspace_numbers(uuid),
 app.resolve_address(text,text,integer,uuid),app.rename_organization_slug(uuid,text),
 app.rename_workspace_slug(uuid,text) TO cf_app;
