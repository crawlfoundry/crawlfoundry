-- Exceptions of the Site Audit: a rule the team accepts for one page, one folder or the
-- whole website, with a reason, an author and an optional end. Findings and the score
-- keep counting them, readers report them separately.
CREATE TABLE data.audit_exception(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 rule text NOT NULL CHECK (rule ~ '^[a-z][a-z0-9_]{0,39}$'),
 scope text NOT NULL CHECK (scope IN ('site','folder','page')),
 path text CHECK (path ~ '^/' AND length(path)<=600),
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
 expires_at bigint CHECK (expires_at>0),
 created_by text NOT NULL,
 created_at bigint NOT NULL CHECK (created_at>0),
 updated_at bigint NOT NULL CHECK (updated_at>=created_at),
 CONSTRAINT audit_exception_place CHECK ((scope='site')=(path IS NULL) AND (scope<>'folder' OR right(path,1)='/')),
 CONSTRAINT audit_exception_once UNIQUE NULLS NOT DISTINCT (workspace_id,rule,scope,path)
);
ALTER TABLE data.audit_exception ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.audit_exception FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.audit_exception TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY visible ON data.audit_exception FOR SELECT TO cf_app USING (app.permits(workspace_id,false));
GRANT SELECT ON data.audit_exception TO cf_app;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.audit_exception','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- A new customer never reads the reasons of the previous one, as with audit_preferences.
CREATE FUNCTION data.clear_audit_exceptions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.audit_exception WHERE workspace_id=OLD.id;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.clear_audit_exceptions() FROM PUBLIC;
CREATE TRIGGER clear_audit_exceptions AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_audit_exceptions();

-- Adds one exception or updates the reason and end of the one for the same place.
CREATE FUNCTION data.save_audit_exception(w uuid,doc jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE saved uuid; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
 INSERT INTO data.audit_exception AS x(workspace_id,rule,scope,path,reason,expires_at,created_by,created_at,updated_at)
 VALUES(w,doc->>'rule',doc->>'scope',doc->>'path',btrim(doc->>'reason'),(doc->>'expiresAt')::bigint,app.config('actor'),now_ms,now_ms)
 ON CONFLICT ON CONSTRAINT audit_exception_once DO UPDATE
   SET reason=excluded.reason,expires_at=excluded.expires_at,updated_at=greatest(x.created_at,excluded.updated_at)
 RETURNING id INTO saved;
 IF (SELECT count(*) FROM data.audit_exception e WHERE e.workspace_id=w)>500 THEN
   DELETE FROM data.audit_exception e WHERE e.id=saved AND e.created_at=now_ms;
   IF FOUND THEN RETURN 'limit_reached'; END IF;
 END IF;
 PERFORM app.changed(w);
 RETURN saved::text;
END $$;
CREATE FUNCTION data.change_audit_exception(w uuid,entry uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 UPDATE data.audit_exception e SET
   reason=CASE WHEN doc ? 'reason' THEN btrim(doc->>'reason') ELSE e.reason END,
   expires_at=CASE WHEN doc ? 'expiresAt' THEN (doc->>'expiresAt')::bigint ELSE e.expires_at END,
   updated_at=greatest(e.created_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
 WHERE e.workspace_id=w AND e.id=entry;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;
CREATE FUNCTION data.remove_audit_exception(w uuid,entry uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 DELETE FROM data.audit_exception e WHERE e.workspace_id=w AND e.id=entry;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- With the name of the author, newest first.
CREATE FUNCTION data.audit_exceptions(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user='cf_app' AND app.permits(w,false) THEN coalesce((
   SELECT jsonb_agg(jsonb_build_object('exceptionId',e.id,'rule',e.rule,'scope',e.scope,'path',e.path,'reason',e.reason,
     'expiresAt',e.expires_at,'createdBy',u.name,'createdAt',e.created_at,'updatedAt',e.updated_at)
     ORDER BY e.created_at DESC,e.id)
   FROM data.audit_exception e LEFT JOIN auth."user" u ON u.id=e.created_by WHERE e.workspace_id=w),'[]'::jsonb) END
$$;

-- Pages with a finding an active exception covers, per rule of one run.
CREATE FUNCTION data.excepted_findings(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH active AS MATERIALIZED (
   SELECT e.rule,bool_or(e.scope='site') AS everywhere,
     array_agg(e.path) FILTER(WHERE e.scope='page') AS places,array_agg(e.path) FILTER(WHERE e.scope='folder') AS folders
   FROM data.audit_exception e WHERE e.workspace_id=w AND (e.expires_at IS NULL OR e.expires_at>now_ms) GROUP BY e.rule
 ), covered AS (
   SELECT x.rule,count(*) AS pages FROM active x
   JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.issues @> ARRAY[x.rule]
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE x.everywhere OR u.path=ANY(x.places) OR EXISTS(SELECT FROM unnest(x.folders) f WHERE starts_with(u.path,f))
   GROUP BY x.rule
 ) SELECT coalesce(jsonb_object_agg(c.rule,c.pages),'{}'::jsonb) FROM covered c);
END $$;

REVOKE ALL ON FUNCTION data.save_audit_exception(uuid,jsonb),data.change_audit_exception(uuid,uuid,jsonb),
 data.remove_audit_exception(uuid,uuid),data.audit_exceptions(uuid),data.excepted_findings(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.save_audit_exception(uuid,jsonb),data.change_audit_exception(uuid,uuid,jsonb),
 data.remove_audit_exception(uuid,uuid),data.audit_exceptions(uuid),data.excepted_findings(uuid,uuid) TO cf_app;
