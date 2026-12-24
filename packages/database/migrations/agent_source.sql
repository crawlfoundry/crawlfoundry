-- Where agents buy their inference. One explicit choice of the operator for
-- the whole installation. An outage or an empty balance never changes it.
CREATE TABLE app.agent_source_setting (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 kind text NOT NULL CHECK (kind IN ('connect','own_key')),
 revision integer NOT NULL CHECK (revision>0),
 changed_by text NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 210),
 changed_at bigint NOT NULL CHECK (changed_at>0)
);
ALTER TABLE app.agent_source_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_source_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.agent_source_setting TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.agent_source_setting FROM PUBLIC,cf_app,cf_worker;

-- Without a choice an installation bound to Connect uses Connect, any other
-- self-host its own key. An existing installation keeps its working setup.
CREATE OR REPLACE FUNCTION app.agent_source() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN mode='cloud' THEN 'cloud' WHEN mode IN ('selfhost','connect-local') THEN
   coalesce((SELECT kind FROM app.agent_source_setting),CASE mode WHEN 'selfhost' THEN 'own_key' ELSE 'connect' END) END
 FROM (SELECT app.service_mode() AS mode) m
$$;
CREATE FUNCTION app.connect_selectable() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='connect-local' OR (app.service_mode()='selfhost' AND billing.test_profile()),false)
$$;

CREATE FUNCTION app.set_agent_source(choice text,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.mail_operator(); old app.agent_source_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF who IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RAISE insufficient_privilege; END IF;
 IF choice IS NULL OR choice NOT IN ('connect','own_key') THEN RETURN 'invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.agent_source'));
 SELECT * INTO old FROM app.agent_source_setting FOR UPDATE;
 IF coalesce(old.revision,0) IS DISTINCT FROM expected OR app.agent_source() IS NULL OR app.agent_source()='cloud'
   OR (choice='connect' AND NOT app.connect_selectable()) THEN RETURN 'conflict'; END IF;
 IF old.kind=choice THEN RETURN 'same'; END IF;
 INSERT INTO app.agent_source_setting AS s(kind,revision,changed_by,changed_at) VALUES(choice,1,'user:'||who,at_ms)
 ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,revision=s.revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at;
 -- An approval names its payer. A start that nobody picked up yet expires.
 UPDATE jobs.task_wake k SET state='cancelled',finished_at=at_ms WHERE k.state='open' AND k.reason='user_start_now' AND
   CASE choice WHEN 'connect' THEN EXISTS(SELECT FROM billing.agent_direct d WHERE d.wake_id=k.id)
     ELSE EXISTS(SELECT FROM billing.agent_connect c WHERE c.wake_id=k.id) END;
 RETURN 'changed';
END $$;

-- New starts follow the choice. A run that already started keeps its source.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.agent_price_ready(uuid)'::regprocedure,$a$app.service_mode()='selfhost'$a$,$b$app.agent_source()='own_key'$b$),
 ('jobs.agent_profile(uuid)'::regprocedure,$a$app.service_mode()='selfhost'$a$,$b$app.service_mode() IN ('selfhost','connect-local')$b$),
 ('jobs.live_agent(jobs.agent_run)'::regprocedure,$a$app.service_mode()='selfhost'$a$,$b$app.service_mode() IN ('selfhost','connect-local')$b$),
 -- Tells the agent service in which mode this price holds. It must be its own.
 ('jobs.agent_price(uuid)'::regprocedure,$a$ELSE '{"direct":true}'::jsonb END$a$,
  $b$ELSE '{"direct":true}'::jsonb END||CASE WHEN app.service_mode()='connect-local' THEN '{"connectMode":true}'::jsonb ELSE '{}'::jsonb END$b$),
 ('jobs.agent_direct_allowed(jobs.task_wake,text,text,integer,integer,integer,boolean)'::regprocedure,
  '(NOT starting OR ',$b$(NOT starting OR app.agent_source()='own_key') AND (NOT starting OR $b$),
 ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)'::regprocedure,
  $a$ELSIF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN 'disabled';$a$,
  $b$ELSIF app.agent_source() IS DISTINCT FROM 'own_key' THEN RETURN 'disabled';$b$),
 ('data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)'::regprocedure,$a$PERFORM app.lock_module(w,'agents');$a$,
  $b$PERFORM app.lock_module(w,'agents');
 IF app.agent_source() IS DISTINCT FROM 'own_key' THEN RETURN refused; END IF;$b$),
 ('data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)'::regprocedure,$a$app.service_mode()='selfhost' AND terms IS NULL$a$,
  'terms IS NULL'),
 ('jobs.request_wake(uuid,uuid,uuid,uuid,text,text,text,integer,bigint)'::regprocedure,$a$app.service_mode()='selfhost'$a$,
  $b$app.service_mode() IN ('selfhost','connect-local')$b$),
 ('app.agent_overview(uuid)'::regprocedure,$a$'automaticStarts',app.service_mode()='selfhost'$a$,
  $b$'automaticStarts',coalesce(app.agent_source()='own_key',false)$b$),
 ('app.agent_readiness(uuid)'::regprocedure,$a$'revision',0,'canChange',false,$a$,
  $b$'revision',coalesce((SELECT revision FROM app.agent_source_setting),0),'canChange',operator AND NOT hosted,$b$),
 ('app.agent_readiness(uuid)'::regprocedure,$a$CASE WHEN app.service_mode()='selfhost' AND NOT billing.test_profile() THEN 'not_bound'$a$,
  $b$CASE WHEN NOT app.connect_selectable() THEN 'not_bound'$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent source in %: %',fn,marker; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION app.connect_selectable(),app.set_agent_source(text,integer) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.set_agent_source(text,integer) TO cf_app;
