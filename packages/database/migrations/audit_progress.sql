-- A confirmed free public HTML audit keeps at most one verified checkpoint.
-- Only its bound worker writes it. After a lost process, a later generation
-- may publish exactly that checkpoint as a partial report. After its own
-- shutdown or time limit, the bound writer may publish its confirmed copy if
-- it still equals the checkpoint. Every final state
-- removes it. No application, reader or worker role can select the table.
GRANT SELECT (interrupted) ON data.audit TO cf_app;
ALTER TABLE jobs.audit_progress FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.audit_progress TO cf_migrate USING (true) WITH CHECK (true);

-- Single runs and authorized series qualify. Lab grants, rendering, rechecks
-- and paid work never do.
CREATE FUNCTION jobs.progress_eligible(j jobs.operation) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.input->>'mode'='http' AND j.price=0 AND j.public_https_approval_id IS NOT NULL
   AND j.owner_verified_at IS NOT NULL AND j.https_approval_id IS NULL
   AND NOT j.input ?| ARRAY['render','packageId'],false)
$$;

-- The already derived report only. No raw markup, signals or other fields.
CREATE FUNCTION jobs.progress_valid(j jobs.operation,doc jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>4194304
    OR doc-ARRAY['ruleVersion','normalization','pages','links']<>'{}'::jsonb
    OR jsonb_typeof(doc->'ruleVersion') IS DISTINCT FROM 'number'
    OR jsonb_typeof(doc->'normalization') IS DISTINCT FROM 'number'
    OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array'
    OR jsonb_typeof(doc->'links') IS DISTINCT FROM 'array'
 THEN RETURN false; END IF;
 RETURN coalesce(jsonb_array_length(doc->'pages') BETWEEN 1 AND (j.input->>'pageLimit')::integer
   AND jsonb_array_length(doc->'links')<=10000,false);
END $$;
REVOKE ALL ON FUNCTION jobs.progress_eligible(jobs.operation),jobs.progress_valid(jobs.operation,jsonb) FROM PUBLIC;

-- jobs.bind checks fence, lease, authority, cancellation, approval and the
-- 180 second owner window. Any denial keeps nothing and lets the run stop.
CREATE FUNCTION jobs.save_progress(op uuid,fence integer,effect uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 BEGIN
   IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 EXCEPTION WHEN insufficient_privilege THEN RETURN false;
 END;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF j.status<>'running' OR NOT jobs.progress_eligible(j) OR NOT jobs.progress_valid(j,doc)
    OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op AND t.workspace_id=j.workspace_id
      AND t.effect_id=effect AND t.resolved_at IS NULL)
 THEN RETURN false; END IF;
 INSERT INTO jobs.audit_progress AS p(operation_id,workspace_id,effect_id,generation,saved_at,details)
 VALUES(op,j.workspace_id,effect,fence,floor(extract(epoch FROM clock_timestamp())*1000),doc)
 ON CONFLICT(operation_id) DO UPDATE SET generation=excluded.generation,saved_at=excluded.saved_at,details=excluded.details
 WHERE p.workspace_id=excluded.workspace_id AND p.effect_id=excluded.effect_id AND p.generation<=excluded.generation;
 RETURN FOUND;
END $$;

-- Only a later generation of the same operation, workspace and active effect
-- reads a checkpoint. A superseded fence raises in jobs.bind.
CREATE FUNCTION jobs.read_progress(op uuid,fence integer,effect uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF NOT jobs.progress_eligible(j) THEN RETURN NULL; END IF;
 RETURN (SELECT p.details FROM jobs.audit_progress p
   JOIN jobs.intent t ON t.operation_id=p.operation_id AND t.workspace_id=p.workspace_id AND t.effect_id=p.effect_id
   WHERE p.operation_id=op AND p.workspace_id=j.workspace_id AND p.effect_id=effect
     AND p.generation<fence AND t.resolved_at IS NULL AND jobs.progress_valid(j,p.details));
END $$;
REVOKE ALL ON FUNCTION jobs.save_progress(uuid,integer,uuid,jsonb),jobs.read_progress(uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.save_progress(uuid,integer,uuid,jsonb),jobs.read_progress(uuid,integer,uuid) TO cf_worker;

-- An interrupted report needs the bound current generation of the job. That is
-- either the successor of the generation that stored the checkpoint, or the
-- same generation after its own shutdown or time limit. That generation never
-- reads the checkpoint. It passes its own confirmed copy, which store_pages
-- compares exactly. A superseded generation fails jobs.bind and the
-- app.config fence. The existing write policy still checks authorization.
CREATE FUNCTION data.check_interrupted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.coverage<>'partial' OR NEW.source<>'http' OR NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.audit_progress p ON p.operation_id=j.id AND p.workspace_id=j.workspace_id
   JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=p.effect_id AND t.resolved_at IS NULL
   WHERE j.id=NEW.operation_id AND j.workspace_id=NEW.workspace_id AND j.result_id=NEW.id
     AND j.id::text=app.config('job') AND j.generation::text=app.config('generation')
     AND p.generation<=j.generation AND jobs.progress_eligible(j))
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER interrupted_progress BEFORE INSERT ON data.audit FOR EACH ROW
 WHEN (NEW.interrupted) EXECUTE FUNCTION data.check_interrupted();

-- The pages of an interrupted report are exactly the stored checkpoint of the
-- active effect, saved by the current or an earlier generation.
ALTER FUNCTION data.store_pages(uuid,jsonb) RENAME TO store_checked_pages;
REVOKE EXECUTE ON FUNCTION data.store_checked_pages(uuid,jsonb) FROM cf_worker;
CREATE FUNCTION data.store_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM jobs.operation j JOIN data.audit a ON a.id=j.result_id AND a.operation_id=j.id
     AND a.workspace_id=j.workspace_id WHERE j.id=op AND a.interrupted)
   AND NOT EXISTS(SELECT FROM jobs.operation j JOIN jobs.audit_progress p
     ON p.operation_id=j.id AND p.workspace_id=j.workspace_id
     JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=p.effect_id AND t.resolved_at IS NULL
     WHERE j.id=op AND j.generation::text=app.config('generation')
       AND p.generation<=j.generation AND p.details=doc)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM data.store_checked_pages(op,doc);
END $$;
REVOKE ALL ON FUNCTION data.store_pages(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_pages(uuid,jsonb) TO cf_worker;

-- Completion, failure, cancellation, settlement and recovery all end here.
CREATE FUNCTION jobs.drop_progress() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.status='completed' AND EXISTS(SELECT FROM data.audit a WHERE a.id=NEW.result_id
     AND a.operation_id=NEW.id AND a.workspace_id=NEW.workspace_id AND a.interrupted)
   AND NOT EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=NEW.workspace_id AND p.audit_id=NEW.result_id)
 THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.audit_progress WHERE operation_id=NEW.id;
 RETURN NULL;
END $$;
CREATE TRIGGER drop_progress AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.status IN ('completed','blocked','failed','unresolved','cancelled'))
 EXECUTE FUNCTION jobs.drop_progress();

-- A checkpoint past the owner window can never be published. Remove it, and
-- any orphan, even while the worker is away.
ALTER FUNCTION data.sweep() RENAME TO sweep_retention;
REVOKE EXECUTE ON FUNCTION data.sweep_retention() FROM cf_worker;
CREATE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.sweep_retention();
 DELETE FROM jobs.audit_progress p WHERE NOT EXISTS(
   SELECT FROM jobs.operation j JOIN jobs.intent t ON t.operation_id=j.id AND t.effect_id=p.effect_id
   WHERE j.id=p.operation_id AND j.workspace_id=p.workspace_id AND t.resolved_at IS NULL
     AND j.status IN ('running','acceptance_unknown') AND jobs.progress_eligible(j)
     AND j.owner_verified_at>floor(extract(epoch FROM statement_timestamp())*1000)-180000);
END $$;
REVOKE ALL ON FUNCTION data.sweep() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.sweep() TO cf_worker;
