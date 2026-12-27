-- These two legacy tables are owned by provider_settings.sql and mail_outbox.sql.
ALTER TABLE app.provider_setting ADD COLUMN setup_result text
 CHECK (setup_result IN ('funded','invalid_key','balance','key_limit','blocked','unavailable','wrong_organization'));
ALTER TABLE app.mail_setting ADD COLUMN checked_at bigint;

-- A setting that was removed and added again starts at version 1. Only its own grant names it.
CREATE FUNCTION app.record_provider_check(k text,access_id uuid,expected int,outcome text,detail text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.provider_setting WHERE kind=k AND version=expected
   AND (access_id IS NULL OR grant_id=access_id) FOR UPDATE;
 IF NOT FOUND OR NOT app.record_provider_test(k,expected,outcome) THEN RETURN false; END IF;
 UPDATE app.provider_setting SET setup_result=detail WHERE kind=k AND version=expected;
 RETURN FOUND;
END $$;

CREATE FUNCTION app.provider_checks() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_object_agg(p.kind,jsonb_build_object(
   'result',CASE WHEN p.tested_at IS NOT NULL THEN p.setup_result END,
   'list',CASE WHEN l.kind IS NOT NULL THEN jsonb_build_object('models',l.models,
     'fetchedAt',l.fetched_at,'nextAt',l.next_at,'problem',l.problem) END))
   FROM app.provider_setting p LEFT JOIN app.provider_model_list l USING(kind,grant_id,version)),'{}');
END $$;

-- Accounts from before the browser setup are connected without a date.
CREATE FUNCTION app.github_setup() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('at',max(connected_at)) FROM app.repository_installation
   WHERE state IN ('ready','all') HAVING count(*)>0);
END $$;

-- Only reuse a password at the exact same endpoint and for the same login.
CREATE FUNCTION app.mail_candidate(expected int,host_name text,port_no int,mode text,user_name text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT sealed FROM app.mail_setting WHERE version=expected AND host=host_name
   AND port=port_no AND security=mode AND username=user_name);
END $$;

CREATE FUNCTION app.mail_checked() RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT checked_at FROM app.mail_setting);
END $$;

REVOKE ALL ON FUNCTION app.record_provider_check(text,uuid,int,text,text),app.provider_checks(),
 app.github_setup(),app.mail_candidate(int,text,int,text,text),app.mail_checked() FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.record_provider_check(text,uuid,int,text,text),app.provider_checks(),
 app.github_setup(),app.mail_candidate(int,text,int,text,text),app.mail_checked() TO cf_app;

CREATE OR REPLACE FUNCTION app.queue_mail_test(subject_line text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.mail_operator(); address text; waiting uuid; prefix text;
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR who IS NULL
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 SELECT 'operator-test:'||version||':'||coalesce(checked_at,updated_at)||':' INTO prefix FROM app.mail_setting;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT email INTO STRICT address FROM auth."user" WHERE id=who;
 SELECT id INTO waiting FROM app.mail_outbox WHERE purpose='test' AND state='pending'
   AND recipient=address AND idempotency LIKE prefix||'%' LIMIT 1;
 IF waiting IS NOT NULL THEN RETURN jsonb_build_object('id',waiting,'created',false); END IF;
 IF (SELECT count(*) FROM app.mail_outbox WHERE purpose='test'
   AND created_at>floor(extract(epoch FROM clock_timestamp())*1000)-60000)>=3
 THEN RETURN jsonb_build_object('issue','limit_reached'); END IF;
 RETURN app.put_mail('test',prefix||gen_random_uuid(),address,subject_line,body,NULL);
END $$;

-- A successful submission belongs to one configuration only. A key check belongs to its key, so
-- agents no longer ask whether it is newer than the last change of a limit.
DO $$
DECLARE source text; change text[];
BEGIN
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   ['app.store_provider_setting(text,int,jsonb,text,text)', 'tested_at=NULL,test_outcome=NULL',
    'tested_at=CASE WHEN p.sealed=excluded.sealed THEN p.tested_at END,
    test_outcome=CASE WHEN p.sealed=excluded.sealed THEN p.test_outcome END,
    setup_result=CASE WHEN p.sealed=excluded.sealed THEN p.setup_result END'],
   ['app.provider_view_all()', $a$'testOutcome',p.test_outcome,$a$,
    $b$'testOutcome',p.test_outcome,'testReason',nullif(p.setup_result,'funded'),$b$],
   ['app.record_provider_test(text,int,text)', 'test_outcome=outcome', 'test_outcome=outcome,setup_result=NULL'],
   ['app.mail_settings()', $a$WHERE m.purpose='test'$a$,
    $b$WHERE m.purpose='test' AND m.created_at>=s.updated_at AND
      (s.checked_at IS NULL OR m.idempotency LIKE 'operator-test:'||s.version||':'||s.checked_at||':%')$b$],
   ['app.agent_provider_ready(app.provider_setting)', ' AND p.tested_at>=p.updated_at', ''],
   ['app.agent_readiness(uuid)', ' OR p.tested_at<p.updated_at', ''],
   ['jobs.agent_profile(uuid)', ' AND p.tested_at>=p.updated_at', ''],
   ['jobs.instruction_scope(uuid,uuid,text)', ' AND p.tested_at>=p.updated_at', ''],
   ['app.save_mail_settings(integer,text,integer,text,text,text,text)', 's.host IS DISTINCT FROM host_name',
    's.host IS DISTINCT FROM host_name OR s.port IS DISTINCT FROM port_no OR s.security IS DISTINCT FROM mode'],
   ['app.save_mail_settings(integer,text,integer,text,text,text,text)', 'updated_at=excluded.updated_at;',
    'updated_at=excluded.updated_at;
 UPDATE app.mail_setting SET checked_at=at_ms WHERE singleton AND version=expected+1;
 UPDATE app.mail_outbox SET state=''failed'',failure=''setup'',finished_at=at_ms,text_body='''',html_body=NULL
 WHERE purpose=''test'' AND state=''pending'';']
 ] LOOP
   source:=pg_get_functiondef(change[1]::regprocedure);
   IF cardinality(string_to_array(source,change[2]))<>2 THEN RAISE EXCEPTION 'Unexpected %',change[1]; END IF;
   EXECUTE replace(source,change[2],change[3]);
 END LOOP;
END $$;
