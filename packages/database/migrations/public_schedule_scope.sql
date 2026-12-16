-- A series stores its own path selection and optional sitemap discovery once,
-- at the owner's confirmation. Every slot repeats exactly that stored input.
-- No profile, single run or later request can add, widen or render a slot.
CREATE FUNCTION jobs.valid_scope(selection jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE paths jsonb;
BEGIN
 IF jsonb_typeof(selection) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 IF selection='{}'::jsonb OR selection-ARRAY['include','exclude','maxDepth']<>'{}'::jsonb THEN RETURN false; END IF;
 IF selection ? 'maxDepth' THEN
   IF jsonb_typeof(selection->'maxDepth')<>'number' THEN RETURN false; END IF;
   IF selection->>'maxDepth' !~ '^([1-9]|1[0-9]|2[0-4])$' THEN RETURN false; END IF;
 END IF;
 FOREACH paths IN ARRAY ARRAY[selection->'include',selection->'exclude'] LOOP
   CONTINUE WHEN paths IS NULL;
   IF jsonb_typeof(paths)<>'array' THEN RETURN false; END IF;
   IF jsonb_array_length(paths) NOT BETWEEN 1 AND 4 THEN RETURN false; END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(paths) AS p(path) WHERE jsonb_typeof(path)<>'string') THEN
     RETURN false;
   END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements_text(paths) AS p(path)
     WHERE octet_length(path) NOT BETWEEN 2 AND 128 OR left(path,1)<>'/') THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;

-- The single-audit trigger runs as cf_app. It needs this pure input check
-- even when the request enables rendering without sending a scope.
REVOKE ALL ON FUNCTION jobs.valid_scope(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.valid_scope(jsonb) TO cf_app;

-- The only input a slot may admit. Older series yield the original shape.
CREATE FUNCTION jobs.slot_input(p app.public_https_schedule) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('mode','http','pageLimit',p.page_limit)
   || CASE WHEN p.sitemap THEN '{"sitemap":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN p.scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('scope',p.scope) END
$$;
REVOKE ALL ON FUNCTION jobs.slot_input(app.public_https_schedule) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.schedule_public_https(w uuid,plan jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.public_https_approval; at_ms bigint; step_ms bigint;
 first_ms bigint:=(plan->>'firstAt')::bigint; total int:=(plan->>'runs')::int;
 pages int:=(plan->>'pageLimit')::int; idem uuid:=(plan->>'requestId')::uuid;
 selection jsonb:=plan->'scope'; discover boolean:=coalesce(plan->'sitemap'='true'::jsonb,false);
BEGIN
 PERFORM app.lock_management(w,true);
 SELECT * INTO g FROM app.public_https_approval
 WHERE id=(plan->>'approvalId')::uuid AND workspace_id=w AND organization_id=app.config('org')::uuid
   AND actor=app.config('actor') AND version=(plan->>'version')::int AND origin=plan->>'origin'
   AND cadence=plan->>'cadence' AND app.preferences(w) @> '{"owner":true,"operator":true}'
 FOR UPDATE;
 IF NOT FOUND OR app.public_https_ready(g) IS NOT TRUE OR plan->'confirmed' IS DISTINCT FROM 'true'::jsonb
    OR plan->>'zone' IS DISTINCT FROM 'UTC' OR idem IS NULL OR first_ms IS NULL OR first_ms%60000<>0
    OR (total BETWEEN 2 AND 7 AND pages BETWEEN 1 AND 25) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM billing.wallet WHERE organization_id=g.organization_id AND price=0 AND price_version=1)
 THEN RETURN false; END IF;
 -- Series never render or recheck. A selection needs room beyond the homepage.
 IF plan ?| ARRAY['render','packageId'] OR (plan ? 'sitemap' AND NOT discover)
    OR (plan ? 'scope' AND jobs.valid_scope(selection) IS NOT TRUE)
    OR ((plan ? 'scope' OR discover) AND pages<2)
 THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM app.public_https_schedule WHERE approval_id=g.id) THEN
   RETURN EXISTS(SELECT FROM app.public_https_schedule WHERE approval_id=g.id AND request_id=idem
     AND first_at=first_ms AND runs=total AND page_limit=pages
     AND scope IS NOT DISTINCT FROM selection AND sitemap=discover);
 END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 step_ms:=CASE g.cadence WHEN 'hourly' THEN 3600000 WHEN 'daily' THEN 86400000 WHEN 'weekly' THEN 604800000 END;
 IF step_ms IS NULL OR first_ms<=at_ms OR first_ms>g.expires_at-300000-(total-1)*step_ms THEN RETURN false; END IF;
 INSERT INTO app.public_https_schedule(approval_id,request_id,created_at,first_at,page_limit,runs,zone,scope,sitemap)
 VALUES(g.id,idem,at_ms,first_ms,pages,total,'UTC',selection,discover) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO jobs.public_https_slot(approval_id,planned_at,state)
 SELECT g.id,first_ms+n*step_ms,'scheduled' FROM generate_series(0,total-1) n;
 PERFORM app.changed(w);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION jobs.public_schedule_status(approval uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('firstAt',p.first_at,'runs',p.runs,'zone',p.zone,'pageLimit',p.page_limit,
    'slots',jsonb_agg(jsonb_build_object('plannedAt',s.planned_at,'reason',s.reason,
      'state',CASE WHEN s.state IN ('verifying','verified') THEN 'checking'
        WHEN j.status='acceptance_unknown' THEN 'running' WHEN j.status='unresolved' THEN 'failed'
        ELSE coalesce(j.status,s.state) END) ORDER BY s.planned_at))
   || jsonb_strip_nulls(jsonb_build_object('scope',p.scope,'sitemap',CASE WHEN p.sitemap THEN true END))
 FROM app.public_https_schedule p JOIN jobs.public_https_slot s ON s.approval_id=p.approval_id
 LEFT JOIN jobs.operation j ON j.id=s.operation_id AND j.public_https_approval_id=p.approval_id
 WHERE p.approval_id=approval GROUP BY p.approval_id
$$;

CREATE OR REPLACE FUNCTION jobs.pin_scheduled_https() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid:=app.config('scheduled_lease')::uuid;
BEGIN
 IF token IS NULL THEN RETURN NEW; END IF;
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NEW.price<>0 OR NEW.price_version<>1
   OR NEW.status<>'queued' OR NEW.public_https_approval_id IS NOT NULL OR NEW.https_approval_id IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 SELECT g.id,s.started_at INTO NEW.public_https_approval_id,NEW.owner_verified_at
 FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
 JOIN app.public_https_approval g ON g.id=p.approval_id
 JOIN LATERAL app.authority(g.actor,g.workspace_id) a ON a.stamp=NEW.access_revision AND a.writable
 WHERE s.id=NEW.id AND s.lease=token AND s.state='verified' AND jobs.slot_valid(g,s)
   AND NEW.workspace_id=g.workspace_id AND NEW.organization_id=g.organization_id AND NEW.actor=g.actor
   AND NEW.customer_id=g.customer_id AND NEW.input=jobs.slot_input(p);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION jobs.record_public_slot(g app.public_https_approval,s jobs.public_https_slot,pages int,at_ms bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; p app.public_https_schedule;
BEGIN
 SELECT * INTO STRICT p FROM app.public_https_schedule WHERE approval_id=g.id AND page_limit=pages;
 PERFORM set_config('cf.scheduled_lease',s.lease::text,true);
 INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
   result_id,price,price_version,access_revision)
 SELECT s.id,g.organization_id,g.workspace_id,g.customer_id,g.actor,jobs.slot_input(p),
   at_ms,'queued',gen_random_uuid(),0,1,a.stamp FROM app.authority(g.actor,g.workspace_id) a WHERE a.writable
 RETURNING * INTO STRICT j;
 PERFORM set_config('cf.scheduled_lease','',true);
 INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
 VALUES(g.organization_id,'user:'||g.actor,'audit.start',s.id,
   encode(sha256(convert_to(jsonb_build_array(g.id,s.id,s.planned_at,j.input)::text,'UTF8')),'hex'),j.id);
 PERFORM billing.reserve_audit_units(j);
 RETURN j.id;
END $$;

-- Single runs keep their interactive lease. A slot may carry only the stored
-- selection of its own series, never rendering or a recheck package.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope']='{}'::jsonb
   AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
   AND NEW.input->>'pageLimit' ~ '^([1-9]|1[0-9]|2[0-5])$'
   AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
        AND NEW.input->'pageLimit' IN ('1'::jsonb,'2'::jsonb,'3'::jsonb)))
   AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
   AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
        (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb));
 IF app.config('scheduled_lease') IS NOT NULL THEN
   IF NEW.input ?| ARRAY['render','packageId'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
