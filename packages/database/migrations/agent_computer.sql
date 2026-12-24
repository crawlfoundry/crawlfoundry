-- The own computer of an organization (docs/external-agent.md). The official
-- program of a provider runs there and uses the person's own sign-in. Crawl
-- Foundry never receives that sign-in: no column, no call and no log takes it.
--
-- Two sides meet in a mailbox. The web role stores what the device says and
-- reads answers. Only the agent service admits runs, reads tasks and executes
-- tools. So a device key grants no function of an agent.
--
-- Nothing existing is replaced. A run is an ordinary jobs.agent_run of the
-- platform with environment own_computer, a maximum of 0 cents and no queue
-- entry. jobs.recover_agent_runs closes it when the service stops.

CREATE TABLE app.agent_computer (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL UNIQUE REFERENCES app.organization(id) ON DELETE CASCADE,
 owner_id text NOT NULL,
 -- A restored installation has a new epoch, so every key of a backup is void.
 epoch text NOT NULL,
 platform text NOT NULL,
 program text NOT NULL,
 language text NOT NULL,
 release text NOT NULL,
 -- SHA-256 of the device key. The next key counts once the device uses it.
 key_hash text NOT NULL UNIQUE,
 key_until bigint NOT NULL,
 next_hash text UNIQUE,
 next_until bigint,
 version text,
 sign_in text NOT NULL DEFAULT 'unknown',
 method text,
 models jsonb NOT NULL DEFAULT '[]',
 problem text,
 problem_until bigint,
 paired_at bigint NOT NULL,
 seen_at bigint NOT NULL,
 CONSTRAINT agent_computer_bound CHECK (platform IN ('windows','macos','linux') AND program IN ('claude','codex','gemini')
  AND language IN ('de','en') AND length(release)<=40 AND length(version)<=40 AND sign_in IN ('in','out','unknown')
  AND method IN ('subscription','key','other') AND jsonb_typeof(models)='array' AND octet_length(models::text)<=16384
  AND problem IN ('signed_out','limit','outdated','blocked','preview','error')
  AND key_hash ~ '^[0-9a-f]{64}$' AND next_hash ~ '^[0-9a-f]{64}$' AND (next_hash IS NULL)=(next_until IS NULL))
);
CREATE TABLE app.agent_computer_code (
 code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 issued_by text NOT NULL,
 program text NOT NULL CHECK (program IN ('claude','codex','gemini')),
 language text NOT NULL CHECK (language IN ('de','en')),
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL
);
CREATE INDEX agent_computer_code_team ON app.agent_computer_code(organization_id,created_at);
-- The order of one run. Its body and its calls go when the run ends, the
-- empty row one day later, so a repeated end still gets its answer.
CREATE TABLE jobs.computer_order (
 run_id uuid PRIMARY KEY REFERENCES jobs.agent_run(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 computer_id uuid NOT NULL,
 generation integer NOT NULL,
 body jsonb CHECK (octet_length(body::text)<=1048576),
 taken boolean NOT NULL DEFAULT false,
 ended jsonb,
 created_at bigint NOT NULL,
 closed_at bigint
);
CREATE UNIQUE INDEX computer_order_open ON jobs.computer_order(computer_id) WHERE closed_at IS NULL;
CREATE INDEX computer_order_team ON jobs.computer_order(organization_id);
CREATE TABLE jobs.computer_call (
 run_id uuid NOT NULL REFERENCES jobs.computer_order(run_id) ON DELETE CASCADE,
 call_id uuid NOT NULL,
 seq bigint GENERATED ALWAYS AS IDENTITY,
 name text NOT NULL CHECK (length(name)<=80),
 arguments text NOT NULL CHECK (octet_length(arguments)<=131072),
 reply jsonb,
 PRIMARY KEY(run_id,call_id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['app.agent_computer','app.agent_computer_code','jobs.computer_order','jobs.computer_call'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;

-- A fixed model runs only where the connected program offers it. It is never
-- replaced silently, the app names the agents that wait for another choice.
CREATE FUNCTION app.computer_fits(c app.agent_computer,a app.agent) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.model_policy<>'fixed' OR (a.fixed_provider=CASE c.program WHEN 'claude' THEN 'anthropic' WHEN 'codex' THEN 'openai' ELSE 'google' END
  AND c.models @> jsonb_build_array(jsonb_build_object('id',a.fixed_model)))
$$;

-- Browser ----------------------------------------------------------------------

CREATE FUNCTION app.computer_view(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('organizationId',team,
  -- The same rule as app.agent_manager for an agent of all websites.
  'canManage',card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND card->>'scope'='all'),
  'computer',(SELECT jsonb_build_object('computerId',c.id,'platform',c.platform,'program',c.program,'version',c.version,
     'owner',(SELECT jsonb_build_object('name',left(u.name,200),'me',u.id=who) FROM auth."user" u
        JOIN app.membership m ON m.user_id=u.id AND m.organization_id=team AND m.active WHERE u.id=c.owner_id),
     'signIn',jsonb_build_object('state',c.sign_in,'method',c.method),'models',c.models,'problem',c.problem,
     'until',c.problem_until,'lastSeenAt',c.seen_at,
     'unsuited',(SELECT count(*) FROM app.agent a WHERE a.organization_id=team AND a.state='active' AND NOT app.computer_fits(c,a)),
     'working',EXISTS(SELECT FROM jobs.computer_order o WHERE o.computer_id=c.id AND o.closed_at IS NULL))
   FROM app.agent_computer c WHERE c.organization_id=team AND c.epoch=app.config('epoch')));
END $$;

-- The window asks for a new code each time it opens, so three stay valid.
CREATE FUNCTION app.computer_code(team uuid,hash text,chosen text,lang text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.agent_manager(team,NULL);
BEGIN
 DELETE FROM app.agent_computer_code WHERE expires_at<=at_ms;
 DELETE FROM app.agent_computer_code WHERE code_hash IN (SELECT k.code_hash FROM app.agent_computer_code k
  WHERE k.organization_id=team ORDER BY k.created_at DESC,k.code_hash OFFSET 2);
 INSERT INTO app.agent_computer_code VALUES(hash,team,who,chosen,lang,at_ms,at_ms+900000);
 RETURN to_jsonb(at_ms+900000);
END $$;

-- The poll of an open run notices the missing computer and closes the run.
CREATE FUNCTION app.drop_computer(team uuid,computer uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.agent_computer WHERE organization_id=team AND (computer IS NULL OR id=computer);
 RETURN FOUND;
END $$;
CREATE FUNCTION app.computer_remove(team uuid,computer uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.agent_manager(team,NULL);
 DELETE FROM app.agent_computer_code WHERE organization_id=team;
 RETURN computer IS NOT NULL AND app.drop_computer(team,computer);
END $$;

-- Device -------------------------------------------------------------------------

-- The code is the only credential here and works once. The person who made it
-- must still be allowed to manage agents.
CREATE FUNCTION app.computer_pair(hash text,device_key text,system_name text,package text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k app.agent_computer_code; c app.agent_computer;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.agent_computer_code WHERE code_hash=hash RETURNING * INTO k;
 IF NOT FOUND OR k.expires_at<=at_ms OR NOT app.agents_enabled(k.organization_id) THEN RETURN NULL; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=k.issued_by AND m.organization_id=k.organization_id AND m.active
  AND (m.role IN ('owner','admin') OR (m.level='manage' AND m.scope='all')) AND app.account_open(m.user_id) FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM FROM app.organization WHERE id=k.organization_id FOR UPDATE;
 DELETE FROM app.agent_computer_code WHERE organization_id=k.organization_id;
 PERFORM app.drop_computer(k.organization_id,NULL);
 INSERT INTO app.agent_computer(organization_id,owner_id,epoch,platform,program,language,release,key_hash,key_until,paired_at,seen_at)
 VALUES(k.organization_id,k.issued_by,app.config('epoch'),system_name,k.program,k.language,package,device_key,
  at_ms+90::bigint*86400000,at_ms,at_ms) RETURNING * INTO c;
 RETURN jsonb_build_object('computerId',c.id,'expiresAt',c.key_until,'program',c.program,'language',c.language,
  'team',(SELECT left(o.name,200) FROM app.organization o WHERE o.id=c.organization_id));
END $$;

CREATE FUNCTION app.computer_auth(device_key text,at_ms bigint) RETURNS app.agent_computer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM app.agent_computer x WHERE x.key_hash=device_key OR x.next_hash=device_key FOR UPDATE;
 -- A blocked or deleted account loses its computer like every other access.
 IF NOT FOUND OR c.epoch IS DISTINCT FROM app.config('epoch') OR NOT app.agents_enabled(c.organization_id)
    OR NOT app.account_open(c.owner_id)
    OR (CASE WHEN c.key_hash=device_key THEN c.key_until ELSE c.next_until END)<=at_ms THEN RETURN NULL; END IF;
 -- The device proved that it has the new key. The old one ends now.
 IF c.next_hash=device_key THEN
  UPDATE app.agent_computer SET key_hash=next_hash,key_until=next_until,next_hash=NULL,next_until=NULL
  WHERE id=c.id RETURNING * INTO c;
 END IF;
 RETURN c;
END $$;

CREATE FUNCTION app.computer_beat(device_key text,fresh_key text,beat jsonb,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer:=app.computer_auth(device_key,at_ms); o jobs.computer_order; mine uuid; renewed boolean;
BEGIN
 IF c.id IS NULL THEN RETURN NULL; END IF;
 renewed:=c.key_until<at_ms+30::bigint*86400000;
 UPDATE app.agent_computer SET release=beat->>'release',version=beat->>'version',sign_in=beat->'signIn'->>'state',
  method=beat->'signIn'->>'method',models=beat->'models',problem=beat->'problem'->>'code',
  problem_until=(beat->'problem'->>'until')::bigint,seen_at=greatest(seen_at,at_ms),
  next_hash=CASE WHEN renewed THEN fresh_key ELSE next_hash END,
  next_until=CASE WHEN renewed THEN at_ms+90::bigint*86400000 ELSE next_until END WHERE id=c.id;
 mine:=(beat->'run'->>'runId')::uuid;
 SELECT * INTO o FROM jobs.computer_order x WHERE x.computer_id=c.id AND x.closed_at IS NULL FOR UPDATE;
 IF o.run_id=mine THEN UPDATE jobs.computer_order SET taken=true WHERE run_id=mine;
 ELSIF mine IS NULL AND o.taken AND o.ended IS NULL THEN
  -- The computer had this run and no longer knows it. Never hand it out twice.
  UPDATE jobs.computer_order SET ended=jsonb_build_object('outcome','failed','failure','device_lost') WHERE run_id=o.run_id;
 END IF;
 RETURN jsonb_build_object('renewed',renewed,'stop',mine IS NOT NULL AND o.run_id IS DISTINCT FROM mine,
  'run',CASE WHEN mine IS NULL AND NOT o.taken AND o.ended IS NULL AND o.body IS NOT NULL THEN o.body
    ||jsonb_build_object('runId',o.run_id,'generation',o.generation,
      'leaseUntil',(SELECT r.lease_until FROM jobs.agent_run r WHERE r.id=o.run_id)) END);
END $$;

-- Stores a tool call once per id and returns its answer as soon as there is
-- one. The same id with other content is refused.
CREATE FUNCTION app.computer_call(device_key text,run uuid,gen integer,call uuid,tool text,input text,at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer:=app.computer_auth(device_key,at_ms); o jobs.computer_order; k jobs.computer_call;
BEGIN
 IF c.id IS NULL THEN RETURN jsonb_build_object('status','denied'); END IF;
 SELECT * INTO o FROM jobs.computer_order x WHERE x.run_id=run AND x.computer_id=c.id AND x.generation=gen FOR UPDATE;
 IF NOT FOUND OR o.closed_at IS NOT NULL OR o.ended IS NOT NULL OR o.body IS NULL THEN RETURN jsonb_build_object('status','gone'); END IF;
 SELECT * INTO k FROM jobs.computer_call x WHERE x.run_id=run AND x.call_id=call;
 IF NOT FOUND THEN
  IF (SELECT count(*) FROM jobs.computer_call x WHERE x.run_id=run)>=300 THEN RETURN jsonb_build_object('status','gone'); END IF;
  INSERT INTO jobs.computer_call(run_id,call_id,name,arguments) VALUES(run,call,tool,input) RETURNING * INTO k;
  UPDATE jobs.computer_order SET taken=true WHERE run_id=run;
 ELSIF k.name<>tool OR k.arguments<>input THEN RETURN jsonb_build_object('status','gone');
 END IF;
 RETURN CASE WHEN k.reply IS NULL THEN jsonb_build_object('status','waiting')
  ELSE jsonb_build_object('status','answered','reply',k.reply) END;
END $$;

CREATE FUNCTION app.computer_end(device_key text,run uuid,gen integer,result jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer:=app.computer_auth(device_key,at_ms);
BEGIN
 IF c.id IS NULL THEN RETURN 'denied'; END IF;
 -- The first end counts. A repeated one gets the same answer.
 UPDATE jobs.computer_order SET ended=coalesce(ended,result),taken=true
 WHERE run_id=run AND computer_id=c.id AND generation=gen AND closed_at IS NULL;
 IF FOUND OR EXISTS(SELECT FROM jobs.computer_order o WHERE o.run_id=run AND o.computer_id=c.id AND o.generation=gen)
 THEN RETURN 'ok'; END IF;
 RETURN 'gone';
END $$;

-- Agent service ------------------------------------------------------------------

-- Forgets the content of finished runs, also of runs that recovery closed.
CREATE FUNCTION jobs.computer_sweep(at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 WITH done AS (UPDATE jobs.computer_order o SET body=NULL,closed_at=at_ms
  WHERE o.closed_at IS NULL AND NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.id=o.run_id AND r.state='running'
    AND r.generation=o.generation) RETURNING o.run_id)
 DELETE FROM jobs.computer_call k USING done WHERE k.run_id=done.run_id;
 DELETE FROM jobs.computer_order WHERE closed_at<at_ms-86400000;
END $$;

-- One run per ready computer and pass. The task choice follows
-- data.proposer_pull: a brief or an instruction of a person, no open proposal,
-- no other run. A finished brief is not repeated, a failed one at most twice
-- and after ten minutes.
-- The person who connected the computer must be able to work on the website.
-- With anything but an API key only tasks of that very person run: the last
-- instruction is theirs or, without one, the task itself. The installation must
-- also have switched the preview on.
-- With a confirmed schedule only a due or started task runs, as with the
-- external client. A subscription (who is set) serves only a start of its own
-- person. The schedule brings its own tables, so its absence is fine.
CREATE FUNCTION jobs.computer_due(team uuid,w uuid,task uuid,target uuid,who text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF to_regclass('app.agent_schedule') IS NULL THEN RETURN true; END IF;
 RETURN NOT EXISTS(SELECT FROM app.agent_schedule WHERE organization_id=team AND active) OR EXISTS(
  SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=task AND k.target_agent=target AND k.state='open'
   AND k.reason IN ('schedule','user_start_now') AND (who IS NULL OR k.by_actor='user:'||who));
END $$;
CREATE FUNCTION jobs.computer_admit(preview boolean,playbook text,knowledge text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.agent_computer; t record; made jsonb:='[]'; run uuid; wanted text; how text; chosen text;
BEGIN
 PERFORM data.worker_only();
 PERFORM jobs.computer_sweep(at_ms);
 FOR c IN SELECT x.* FROM app.agent_computer x
   JOIN app.agent_environment e ON e.organization_id=x.organization_id AND e.workspace_id IS NULL AND e.kind='own_computer'
  WHERE x.epoch=app.config('epoch') AND x.seen_at>at_ms-60000 AND x.sign_in='in' AND x.problem IS NULL AND x.version IS NOT NULL
   AND (x.method='key' OR preview IS TRUE) AND app.agents_enabled(x.organization_id)
   AND NOT EXISTS(SELECT FROM jobs.computer_order o WHERE o.computer_id=x.id AND o.closed_at IS NULL)
  ORDER BY x.organization_id LIMIT 50 FOR UPDATE OF x SKIP LOCKED LOOP
  SELECT p.id AS task,s.id AS site,s.customer_id,latest.version,latest.body,a.* INTO t
  FROM app.authority(c.owner_id) allowed JOIN app.workspace s ON s.id=allowed.site AND allowed.writable
  JOIN data.work_package p ON p.workspace_id=s.id
  JOIN LATERAL (SELECT b.version,b.body,b.requester FROM data.work_brief b WHERE b.workspace_id=s.id AND b.package_id=p.id
    ORDER BY b.version DESC LIMIT 1) latest ON true
  JOIN app.agent a ON a.id=data.task_target(s.id,p.id) AND a.state='active' AND a.organization_id=c.organization_id
    AND (a.workspace_id IS NULL OR a.workspace_id=s.id)
  WHERE s.organization_id=c.organization_id AND p.decision IS NULL
   AND (c.method='key' OR coalesce(latest.body->'userInstructions'->-1->>'by',latest.requester)='user:'||c.owner_id)
   AND (latest.body->>'goal' IS NOT NULL OR jsonb_array_length(latest.body->'userInstructions')>0)
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=s.id AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
   AND NOT EXISTS(SELECT FROM data.change_proposal x WHERE x.workspace_id=s.id AND x.package_id=p.id AND x.state IN ('ready','approved'))
   AND NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=s.id AND r.package_id=p.id AND (r.state IN ('queued','running')
     OR (r.state='claimed' AND r.lease_until>at_ms)
     OR (r.environment='own_computer' AND r.brief_version=latest.version
       AND (r.state='completed' OR r.finished_at>at_ms-600000))))
   AND (SELECT count(*) FROM jobs.agent_run r WHERE r.workspace_id=s.id AND r.package_id=p.id AND r.environment='own_computer'
     AND r.brief_version=latest.version)<3
   AND app.computer_fits(c,a) AND jobs.computer_due(c.organization_id,s.id,p.id,a.id,CASE WHEN c.method<>'key' THEN c.owner_id END)
  ORDER BY p.created_at,p.id LIMIT 1 FOR UPDATE OF p SKIP LOCKED;
  CONTINUE WHEN NOT FOUND;
  -- Automatic takes the model of the assignment when this program offers it,
  -- otherwise the default of the program.
  wanted:=CASE WHEN t.model_policy='fixed' THEN t.fixed_model WHEN t.body->'assignment'->>'agent'=t.id::text
    THEN t.body->'assignment'->>'model' END;
  SELECT m->>'id' INTO chosen FROM jsonb_array_elements(c.models) m WHERE m->>'id'=wanted LIMIT 1;
  how:=CASE WHEN chosen IS NULL THEN 'fallback' WHEN t.model_policy='fixed' THEN 'fixed' ELSE 'strategist' END;
  run:=gen_random_uuid();
  INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,package_id,environment,runner,provider,model,
    chosen_by,state,actor,request,generation,lease_until,playbook_version,knowledge_version,brief_version,input_digest,
    maximum_cents,created_at,started_at)
  VALUES(run,c.organization_id,t.site,t.customer_id,t.id,t.task,'own_computer','platform',
    CASE c.program WHEN 'claude' THEN 'anthropic' WHEN 'codex' THEN 'openai' ELSE 'google' END,coalesce(chosen,'default'),
    how,'running','agent:'||t.id,gen_random_uuid(),1,at_ms+600000,playbook,knowledge,t.version,
    encode(sha256(convert_to(jsonb_build_array(t.site,t.task,t.version,t.id,t.revision,c.id,c.program,c.version)::text,'UTF8')),'hex'),
    0,at_ms,at_ms);
  INSERT INTO jobs.computer_order(run_id,organization_id,computer_id,generation,created_at) VALUES(run,c.organization_id,c.id,1,at_ms);
  UPDATE jobs.task_wake SET state='done',run_id=run,taken_at=at_ms,finished_at=at_ms WHERE workspace_id=t.site AND package_id=t.task
   AND target_agent=t.id AND state='open' AND reason IN ('schedule','user_start_now');
  IF to_regclass('jobs.agent_start') IS NOT NULL THEN
   UPDATE jobs.agent_start SET outcome='started' WHERE wake_id IN (SELECT id FROM jobs.task_wake WHERE run_id=run);
  END IF;
  made:=made||jsonb_build_object('runId',run,'generation',1,'model',chosen,'program',c.program,'models',c.models);
 END LOOP;
 RETURN made;
END $$;

CREATE FUNCTION jobs.computer_offer(run uuid,gen integer,content jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 UPDATE jobs.computer_order SET body=content WHERE run_id=r.id AND generation=gen AND closed_at IS NULL AND body IS NULL;
 RETURN FOUND;
END $$;

-- Renews the lease and returns what the device left. A lost computer, another
-- environment, a stopped agent or a decided task ends the run.
CREATE FUNCTION jobs.computer_poll(run uuid,gen integer,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); o jobs.computer_order; c app.agent_computer; allowed boolean;
BEGIN
 UPDATE jobs.agent_run SET lease_until=greatest(lease_until,at_ms+600000) WHERE id=r.id;
 SELECT * INTO STRICT o FROM jobs.computer_order WHERE run_id=r.id;
 SELECT * INTO c FROM app.agent_computer WHERE id=o.computer_id;
 allowed:=app.agents_enabled(r.organization_id) AND app.environment_card(r.organization_id)->>'kind'='own_computer'
  AND EXISTS(SELECT FROM app.agent a WHERE a.id=r.agent_id AND (a.state='active' OR (a.state='paused' AND a.paused_by='budget')))
  AND EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id AND p.decision IS NULL);
 IF allowed AND to_regclass('jobs.agent_stop') IS NOT NULL THEN allowed:=NOT EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id); END IF;
 RETURN jsonb_build_object('stop',NOT allowed,
  'end',CASE WHEN o.ended IS NOT NULL THEN o.ended
   WHEN c.id IS NULL OR c.seen_at<at_ms-180000 OR (NOT o.taken AND o.created_at<at_ms-180000)
   THEN jsonb_build_object('outcome','failed','failure','device_lost') END,
  'calls',coalesce((SELECT jsonb_agg(jsonb_build_object('callId',k.call_id,'name',k.name,'arguments',k.arguments) ORDER BY k.seq)
   FROM jobs.computer_call k WHERE k.run_id=r.id AND k.reply IS NULL),'[]'::jsonb));
END $$;

CREATE FUNCTION jobs.computer_answer(run uuid,gen integer,call uuid,answer jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 UPDATE jobs.computer_call SET reply=answer WHERE run_id=r.id AND call_id=call AND reply IS NULL;
 RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION app.computer_view(uuid),app.computer_code(uuid,text,text,text,bigint),app.drop_computer(uuid,uuid),
 app.computer_remove(uuid,uuid),app.computer_pair(text,text,text,text,bigint),app.computer_auth(text,bigint),
 app.computer_beat(text,text,jsonb,bigint),app.computer_call(text,uuid,integer,uuid,text,text,bigint),
 app.computer_end(text,uuid,integer,jsonb,bigint),jobs.computer_sweep(bigint),jobs.computer_admit(boolean,text,text,bigint),
 jobs.computer_offer(uuid,integer,jsonb),jobs.computer_poll(uuid,integer,bigint),
 jobs.computer_answer(uuid,integer,uuid,jsonb),jobs.computer_due(uuid,uuid,uuid,uuid,text),
 app.computer_fits(app.agent_computer,app.agent) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.computer_view(uuid),app.computer_code(uuid,text,text,text,bigint),app.computer_remove(uuid,uuid),
 app.computer_pair(text,text,text,text,bigint),app.computer_beat(text,text,jsonb,bigint),
 app.computer_call(text,uuid,integer,uuid,text,text,bigint),app.computer_end(text,uuid,integer,jsonb,bigint) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.computer_sweep(bigint),jobs.computer_admit(boolean,text,text,bigint),
 jobs.computer_offer(uuid,integer,jsonb),jobs.computer_poll(uuid,integer,bigint),
 jobs.computer_answer(uuid,integer,uuid,jsonb) TO cf_worker;
-- The isolated agent login is optional (agent_worker_role.sql).
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='cf_agent') THEN
  GRANT EXECUTE ON FUNCTION jobs.computer_sweep(bigint),jobs.computer_admit(boolean,text,text,bigint),
   jobs.computer_offer(uuid,integer,jsonb),jobs.computer_poll(uuid,integer,bigint),
   jobs.computer_answer(uuid,integer,uuid,jsonb) TO cf_agent;
 END IF;
END $$;
