-- Whether agents can work right now. Two separate questions: where the
-- inference comes from and where the agent runs. Facts only, no names of
-- machines, amounts or key hints.
CREATE TABLE app.agent_service (
 instance uuid PRIMARY KEY,
 slots integer NOT NULL CHECK (slots BETWEEN 1 AND 32),
 busy integer NOT NULL CHECK (busy BETWEEN 0 AND slots),
 key_ready boolean NOT NULL,
 started_at bigint NOT NULL CHECK (started_at>0),
 seen_at bigint NOT NULL CHECK (seen_at>=started_at),
 stopped_at bigint CHECK (stopped_at>=started_at)
);
ALTER TABLE app.agent_service ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_service FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.agent_service TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.agent_service FROM PUBLIC,cf_app,cf_worker;

-- The database clock decides. A worker with a wrong clock cannot look alive.
CREATE FUNCTION jobs.agent_beat(id uuid,slot_count integer,running integer,opened boolean,stopping boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.worker_only();
 IF app.service_mode()='cloud' AND session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.agent_service AS s(instance,slots,busy,key_ready,started_at,seen_at,stopped_at)
 VALUES(id,slot_count,running,opened,at_ms,at_ms,CASE WHEN stopping THEN at_ms END)
 ON CONFLICT(instance) DO UPDATE SET slots=excluded.slots,busy=excluded.busy,key_ready=excluded.key_ready,
   seen_at=greatest(s.seen_at,excluded.seen_at),stopped_at=excluded.stopped_at;
 DELETE FROM app.agent_service WHERE seen_at<at_ms-604800000 AND instance<>id;
END $$;

-- The installation's service mode decides until an operator chooses.
CREATE FUNCTION app.agent_source() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.service_mode() WHEN 'cloud' THEN 'cloud' WHEN 'connect-local' THEN 'connect' WHEN 'selfhost' THEN 'own_key' END
$$;

-- Live agent runs through Connect need a written agreement with the model
-- supplier. Only a later migration may widen this, never a setting.
CREATE FUNCTION billing.connect_agents_released() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT billing.test_profile() $$;

-- Last sign of life of a computer managed by the customer.
CREATE FUNCTION app.agent_device_seen(team uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT max(started_at) FROM jobs.agent_run WHERE organization_id=team AND runner='external_mcp'
$$;

CREATE FUNCTION app.agent_readiness(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); source text:=app.agent_source();
 hosted boolean:=coalesce(app.service_mode() NOT IN ('selfhost','connect-local'),true);
 operator boolean:=app.mail_operator() IS NOT NULL; env jsonb; choices jsonb; p app.provider_setting; seen bigint;
 alive boolean:=false; opened boolean:=true; key_blocks text[]; connect_blocks text[];
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team) IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 env:=app.environment_card(team);
 IF hosted THEN
   choices:=jsonb_build_array(jsonb_build_object('kind','cloud','blockedBy',CASE WHEN EXISTS(
     SELECT FROM billing.agent_seller c JOIN app.workspace s ON s.id=c.workspace_id
     WHERE s.organization_id=team AND c.revoked_at IS NULL AND c.expires_at>at_ms)
     THEN '[]'::jsonb ELSE '["not_released"]'::jsonb END));
 ELSE
   SELECT * INTO p FROM app.provider_setting WHERE kind='openrouter';
   key_blocks:=array_remove(ARRAY[
     CASE WHEN p.sealed IS NULL THEN 'key_missing'
       WHEN p.test_outcome IS DISTINCT FROM 'ok' OR p.tested_at<p.updated_at THEN 'key_untested'
       WHEN NOT app.agent_provider_ready(p) THEN 'key_limit' END,
     CASE WHEN NOT operator THEN 'operator_only' END],NULL);
   connect_blocks:=array_remove(ARRAY[
     CASE WHEN NOT billing.connect_agents_released() THEN 'not_released' END,
     CASE WHEN app.service_mode()='selfhost' AND NOT billing.test_profile() THEN 'not_bound'
       WHEN EXISTS(SELECT FROM billing.connect_grant g WHERE billing.connect_ceiling(g,team) IS NOT NULL) THEN NULL
       WHEN EXISTS(SELECT FROM billing.connect_grant g LEFT JOIN billing.connect_allocation a
         ON a.grant_id=g.id AND a.organization_id=team WHERE g.side='local' AND g.redeemed_at IS NOT NULL
         AND (g.organization_id=team OR a.grant_id IS NOT NULL)) THEN 'pairing_expired'
       ELSE 'not_paired' END],NULL);
   choices:=jsonb_build_array(jsonb_build_object('kind','connect','blockedBy',to_jsonb(connect_blocks)),
     jsonb_build_object('kind','own_key','blockedBy',to_jsonb(key_blocks)));
 END IF;
 IF env->>'kind'='crawlfoundry' THEN
   SELECT max(seen_at),coalesce(bool_or(stopped_at IS NULL AND seen_at>at_ms-90000),false),
     coalesce(bool_or(key_ready) FILTER(WHERE stopped_at IS NULL AND seen_at>at_ms-90000),false)
   INTO seen,alive,opened FROM app.agent_service;
 ELSE
   seen:=app.agent_device_seen(team);
   alive:=coalesce(seen>at_ms-180000,false);
 END IF;
 RETURN jsonb_build_object('organizationId',team,'checkedAt',at_ms,
   'source',jsonb_build_object('kind',CASE WHEN hosted THEN 'cloud' ELSE source END,
     'recommended',CASE WHEN hosted THEN 'cloud' ELSE 'connect' END,'revision',0,'canChange',false,'options',choices),
   'place',jsonb_build_object('kind',env->'kind','revision',env->'revision','lastSeenAt',seen,'keyReady',opened,
     'state',CASE WHEN alive THEN 'running' WHEN seen IS NULL THEN 'never' ELSE 'silent' END));
END $$;

REVOKE ALL ON FUNCTION jobs.agent_beat(uuid,integer,integer,boolean,boolean),app.agent_source(),
 billing.connect_agents_released(),app.agent_device_seen(uuid),app.agent_readiness(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.agent_readiness(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.agent_beat(uuid,integer,integer,boolean,boolean) TO cf_worker;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.agent_beat(uuid,integer,integer,boolean,boolean) TO cf_agent;
 END IF;
END $$;
