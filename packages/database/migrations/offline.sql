-- Keep only sanitized observations while a local audit is queued. A
-- disposable parser has already discarded every byte of raw HTML.
ALTER TABLE data.local_import FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.local_import TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION data.stage_export(w uuid,op uuid,doc jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR doc IS NULL OR octet_length(doc::text)>4194304
    OR (doc - 'details' - 'coverage')<>'{}'::jsonb OR doc->>'coverage' NOT IN ('complete','partial')
    OR NOT EXISTS(SELECT FROM jobs.operation j JOIN jobs.request r ON r.operation_id=j.id
       WHERE j.id=op AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid
         AND j.actor=app.config('actor') AND j.status='queued' AND j.generation=0 AND j.price=0
         AND j.input->>'mode'='export' AND r.key=app.config('request')::uuid AND r.command='audit.start'
         AND j.access_revision=app.config('stamp')
         AND jsonb_array_length(doc#>'{details,pages}') BETWEEN 1 AND (j.input->>'pageLimit')::integer)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.local_import(workspace_id,operation_id,result,expires_at) VALUES(w,op,doc,now_ms+3600000);
END $$;
GRANT EXECUTE ON FUNCTION data.stage_export(uuid,uuid,jsonb) TO cf_app;

CREATE FUNCTION data.require_export() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM data.local_import WHERE operation_id=NEW.id AND workspace_id=NEW.workspace_id)
 THEN RAISE EXCEPTION 'Missing local analysis' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER require_export AFTER INSERT ON jobs.operation DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (NEW.input->>'mode'='export') EXECUTE FUNCTION data.require_export();

CREATE FUNCTION data.read_export(op uuid,fence integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR jobs.bind(op,fence) IS NOT TRUE OR jobs.publishable(op) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT result FROM data.local_import WHERE operation_id=op AND workspace_id=app.config('site')::uuid
          AND expires_at>extract(epoch FROM clock_timestamp())*1000);
END $$;
GRANT EXECUTE ON FUNCTION data.read_export(uuid,integer) TO cf_worker;

ALTER FUNCTION data.store_pages(uuid,jsonb) RENAME TO persist_pages;
REVOKE EXECUTE ON FUNCTION data.persist_pages(uuid,jsonb) FROM cf_worker;
CREATE FUNCTION data.store_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jobs.operation WHERE id=op AND input->>'mode'='export') AND NOT EXISTS(
   SELECT FROM data.local_import i JOIN data.audit a ON a.operation_id=i.operation_id AND a.workspace_id=i.workspace_id
   WHERE i.operation_id=op AND i.result->'details'=doc AND i.result->>'coverage'=a.coverage
     AND i.expires_at>extract(epoch FROM statement_timestamp())*1000
 ) THEN RAISE insufficient_privilege; END IF;
 PERFORM data.persist_pages(op,doc);
END $$;
GRANT EXECUTE ON FUNCTION data.store_pages(uuid,jsonb) TO cf_worker;

CREATE FUNCTION data.drop_export() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.local_import WHERE operation_id=NEW.id AND workspace_id=NEW.workspace_id;
 RETURN NULL;
END $$;
CREATE TRIGGER release_export AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.input->>'mode'='export' AND NEW.status IN ('completed','blocked','failed','unresolved'))
 EXECUTE FUNCTION data.drop_export();

CREATE OR REPLACE FUNCTION data.guard_target() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id
    AND (NOT w.offline OR NEW.price=0) AND (w.origin IS NULL OR app.http_ready(w.id))
    AND NEW.input->>'mode'=CASE WHEN w.offline AND NEW.price=0 THEN 'export' WHEN w.origin IS NULL AND NOT w.offline THEN 'sample' ELSE 'http' END
    AND (NEW.input->>'pageLimit')::integer BETWEEN 1 AND CASE WHEN w.origin IS NULL AND NOT w.offline THEN 100 ELSE 25 END)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND data.check_recheck(NEW.workspace_id,(NEW.input->>'packageId')::uuid)
    IS DISTINCT FROM NEW.input->>'packageId' THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION data.sample_edit(w uuid,field text,val text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 IF field NOT IN ('title','description') OR val IS NULL OR length(btrim(val)) NOT BETWEEN 1 AND 150 OR val ~ '[<>[:cntrl:]]'
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET sample_title=CASE WHEN field='title' THEN val ELSE sample_title END,
   sample_description=CASE WHEN field='description' THEN val ELSE sample_description END
 WHERE id=w AND origin IS NULL AND NOT offline AND (CASE WHEN field='title' THEN sample_title ELSE sample_description END) IS DISTINCT FROM val;
 IF FOUND THEN RETURN app.changed(w); END IF;
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND origin IS NULL AND NOT offline) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT revision FROM app.workspace WHERE id=w);
END $$;

CREATE OR REPLACE FUNCTION jobs.local_deadline() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.workspace_id=NEW.workspace_id
   AND j.price=0 AND j.input->>'mode' IN ('sample','http','export')) THEN NEW.next_check_at:=NEW.created_at; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION jobs.interrupt_local(op uuid,fence integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM jobs.bind(op,fence);
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=op AND j.price=0 AND j.input->>'mode' IN ('sample','http','export')
     AND j.generation=fence AND j.status IN ('running','acceptance_unknown'))
   THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.intent SET resolved_at=at_ms WHERE operation_id=op AND resolved_at IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.finish(op,fence,'failed','interrupted',at_ms,NULL,0);
END $$;

CREATE OR REPLACE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid; now_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.local_import WHERE expires_at<=now_ms;
 FOR site IN SELECT w.id FROM app.workspace w WHERE
   EXISTS (SELECT FROM data.evidence e WHERE e.workspace_id=w.id AND e.audit_id IS NOT NULL AND e.expires_at<=now_ms)
   OR EXISTS (SELECT FROM data.audit_page p JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
      WHERE p.workspace_id=w.id AND data.expiry(r.checked_at)<=now_ms)
   ORDER BY w.id LIMIT 5 FOR UPDATE SKIP LOCKED LOOP
   PERFORM data.compact(site);
   UPDATE app.workspace SET revision=revision+1 WHERE id=site;
   PERFORM pg_notify('cf_changes','');
 END LOOP;
END $$;
