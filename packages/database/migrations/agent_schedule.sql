-- Agents start on their own once a person confirmed pace and cost limit. The
-- confirmation names the payer, each agent's pace and its monthly maximum.
-- A faster pace, a higher limit or another payer needs a new confirmation.
CREATE TABLE app.agent_schedule (
 organization_id uuid PRIMARY KEY REFERENCES app.organization(id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK (revision>0),
 active boolean NOT NULL,
 approved_by text NOT NULL CHECK (length(approved_by) BETWEEN 1 AND 200),
 approved_at bigint NOT NULL CHECK (approved_at>0),
 terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object' AND octet_length(terms::text)<=65536)
);
-- The latest planned time of an agent on a website and what became of it. A
-- missed time is made up once, never several times.
CREATE TABLE jobs.agent_start (
 agent_id uuid NOT NULL REFERENCES app.agent(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 slot bigint NOT NULL CHECK (slot>0),
 outcome text NOT NULL CHECK (outcome IN ('started','waiting','nothing_to_do','stopped','busy','off','changed','approver','payer',
   'spending','agent_budget','site_cap','limit','balance','no_model','refused')),
 checked_at bigint NOT NULL CHECK (checked_at>0),
 wake_id uuid REFERENCES jobs.task_wake(id) ON DELETE SET NULL,
 PRIMARY KEY (agent_id,workspace_id)
);
CREATE INDEX agent_start_site ON jobs.agent_start(workspace_id);
CREATE INDEX agent_start_wake ON jobs.agent_start(wake_id);
-- A person asked a running agent to stop. It ends before its next model call
-- and pays what it used.
CREATE TABLE jobs.agent_stop (
 run_id uuid PRIMARY KEY REFERENCES jobs.agent_run(id) ON DELETE CASCADE,
 requested_by text NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 210),
 requested_at bigint NOT NULL CHECK (requested_at>0)
);
DO $$ DECLARE t regclass; BEGIN
 FOREACH t IN ARRAY ARRAY['app.agent_schedule','jobs.agent_start','jobs.agent_stop']::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',t);
 END LOOP;
END $$;

CREATE FUNCTION app.pace_rank(pace text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_position(ARRAY['weekly','every_2_days','daily','twice_daily'],pace)
$$;
-- Null means no personal limit. The limit per person installs its own function.
CREATE FUNCTION jobs.schedule_allowance(team uuid,who text,at_ms bigint) RETURNS bigint
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE cents bigint;
BEGIN
 IF to_regprocedure('billing.member_state(uuid,text,bigint)') IS NULL THEN RETURN NULL; END IF;
 EXECUTE 'SELECT CASE WHEN maximum<2147483647 THEN greatest(0,maximum-used) END FROM billing.member_state($1,$2,$3)'
   INTO cents USING team,who,at_ms;
 RETURN cents;
END $$;
-- Who pays for runs of this website, when this person confirms them.
CREATE FUNCTION jobs.schedule_payer(w uuid,who text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.agent_source()
  WHEN 'connect' THEN (SELECT 'connect:'||g.id FROM jobs.agent_connect_grant(w) g WHERE g.id IS NOT NULL)
  WHEN 'own_key' THEN (SELECT 'own_key:'||(p->>'grantId') FROM jobs.agent_profile(w) p WHERE p->>'operator'=who)
  WHEN 'cloud' THEN (SELECT 'cloud:'||c.approval_id FROM billing.agent_seller c WHERE c.workspace_id=w AND c.revoked_at IS NULL
    AND c.expires_at>extract(epoch FROM statement_timestamp())*1000 ORDER BY c.expires_at DESC LIMIT 1) END
$$;
CREATE FUNCTION app.schedule_terms(team uuid,who text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('place',place,'source',CASE WHEN place='crawlfoundry' THEN app.agent_source() END,
  'payers',CASE WHEN place='crawlfoundry' THEN coalesce((SELECT jsonb_agg(DISTINCT p) FROM app.authority(who) s
     CROSS JOIN LATERAL jobs.schedule_payer(s.site,who) p WHERE s.org=team AND p IS NOT NULL),'[]'::jsonb) ELSE '[]'::jsonb END,
  'agents',coalesce((SELECT jsonb_object_agg(a.id,jsonb_build_object('pace',a.pace,'budgetCents',a.budget_cents))
     FROM app.agent a WHERE a.organization_id=team AND a.state='active'),'{}'::jsonb))
 FROM (SELECT app.environment_card(team)->>'kind' AS place) x
$$;
-- Null when this agent may start on this website, else the first reason.
CREATE FUNCTION jobs.schedule_block(a app.agent,w uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.agent_schedule; c jsonb; place text; payer text;
BEGIN
 SELECT * INTO s FROM app.agent_schedule WHERE organization_id=a.organization_id;
 IF s.active IS NOT TRUE OR a.state<>'active' OR NOT app.agents_enabled(a.organization_id) THEN RETURN 'off'; END IF;
 c:=s.terms->'agents'->a.id::text; place:=app.environment_card(a.organization_id)->>'kind';
 IF c IS NULL OR a.budget_cents>(c->>'budgetCents')::int OR app.pace_rank(a.pace)>app.pace_rank(c->>'pace')
   OR place IS DISTINCT FROM s.terms->>'place'
   OR (place='crawlfoundry' AND app.agent_source() IS DISTINCT FROM s.terms->>'source') THEN RETURN 'changed'; END IF;
 IF NOT EXISTS(SELECT FROM app.membership m JOIN LATERAL app.authority(m.user_id,w) x ON x.org=m.organization_id AND x.writable
     WHERE m.user_id=s.approved_by AND m.organization_id=a.organization_id AND m.active
       AND (m.role IN ('owner','admin') OR (m.level='manage' AND m.scope='all')))
   OR NOT app.agent_costs(a.organization_id,s.approved_by) THEN RETURN 'approver'; END IF;
 IF place='crawlfoundry' THEN
   payer:=jobs.schedule_payer(w,s.approved_by);
   IF payer IS NULL THEN RETURN 'payer'; END IF;
   IF NOT s.terms->'payers' ? payer THEN RETURN 'changed'; END IF;
 END IF;
 RETURN NULL;
END $$;

-- Agents with a confirmed schedule. The worker compares their pace with slot.
CREATE FUNCTION jobs.agent_starts(own boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',a.id,'workspaceId',w.id,'role',a.role,'pace',a.pace,
     'timeZone',o.time_zone,'slot',x.slot,'outcome',x.outcome,'checkedAt',x.checked_at))
   FROM app.agent_schedule s JOIN app.organization o ON o.id=s.organization_id
   JOIN app.agent a ON a.organization_id=o.id AND a.state='active'
   JOIN app.workspace w ON w.organization_id=o.id AND (a.workspace_id IS NULL OR a.workspace_id=w.id)
   LEFT JOIN jobs.agent_start x ON x.agent_id=a.id AND x.workspace_id=w.id
   WHERE s.active AND app.agents_enabled(o.id) AND jobs.platform_environment(o.id)<>own),'[]'::jsonb);
END $$;

-- The next task of this agent, or why none starts. Both steps of a start use
-- it, so a change in between ends in a refusal.
CREATE FUNCTION jobs.start_candidate(a app.agent,w uuid,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE reason text:=jobs.schedule_block(a,w); own boolean:=NOT jobs.platform_environment(a.organization_id);
 found_task record; who text;
BEGIN
 IF reason IS NOT NULL THEN RETURN jsonb_build_object('blocked',reason); END IF;
 -- An unsettled run still holds its maximum. Nothing starts next to it.
 IF EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.agent_id=a.id AND r.settled_at IS NULL
     AND (r.state<>'claimed' OR r.lease_until>at_ms))
   OR (NOT own AND EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.target_agent=a.id AND k.state='open'
     AND k.reason IN ('schedule','user_start_now'))) THEN RETURN jsonb_build_object('blocked','busy'); END IF;
 -- A computer that was away finds one task waiting, however long it took.
 IF own AND EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.target_agent=a.id AND k.state='open'
     AND k.reason='schedule') THEN RETURN jsonb_build_object('blocked','waiting'); END IF;
 SELECT approved_by INTO who FROM app.agent_schedule WHERE organization_id=a.organization_id;
 -- A brief that already had its paid run waits for a person or a new brief.
 SELECT p.id,b.version,b.body INTO found_task FROM data.work_package p
 LEFT JOIN LATERAL (SELECT x.version,x.body FROM data.work_brief x WHERE x.workspace_id=w AND x.package_id=p.id
   ORDER BY x.version DESC LIMIT 1) b ON true
 WHERE p.workspace_id=w AND p.decision IS NULL AND data.task_target(w,p.id)=a.id
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
   AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state IN ('ready','approved'))
   AND NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=p.id AND (
     (r.settled_at IS NULL AND (r.state<>'claimed' OR r.lease_until>at_ms))
     OR (r.agent_id=a.id AND coalesce(r.brief_version,1)=coalesce(b.version,1)
       AND (r.charged_cents>0 OR r.state IN ('completed','cancelled') OR (r.runner='external_mcp' AND r.state<>'expired')))))
   AND NOT EXISTS(SELECT FROM data.task_progress(w,p.id,false) q WHERE q.waiting)
   -- Only what data.proposer_pull hands out. Else a task would wait forever.
   AND (NOT own OR ((b.body->>'goal' IS NOT NULL OR jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>0)
     AND a.fixed_connection IS NULL AND (a.model_policy='fixed' OR jsonb_typeof(b.body->'assignment')='object')))
   AND (own OR app.agent_source()<>'cloud' OR jobs.instruction_scope(w,p.id,who) IS NOT NULL)
 ORDER BY p.created_at,p.id LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('blocked','nothing_to_do'); END IF;
 RETURN jsonb_build_object('packageId',found_task.id,'brief',coalesce(found_task.version,1),'own',own,'source',app.agent_source(),
   'model',app.agent_card(a)->'model','role',a.role,'capCents',found_task.body->'budgetCapCents',
   'assignment',CASE WHEN jsonb_typeof(found_task.body->'assignment')='object' THEN found_task.body->'assignment' END,
   'models',CASE WHEN own THEN NULL WHEN app.agent_source()='own_key' THEN jobs.agent_profile(w)->'models'
     WHEN app.agent_source()='cloud' THEN jsonb_build_array(jobs.instruction_scope(w,found_task.id,who)->'model') END);
END $$;
CREATE FUNCTION jobs.next_start(target uuid,w uuid,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a app.agent;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO a FROM app.agent WHERE id=target AND state='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"blocked":"off"}'::jsonb; END IF;
 PERFORM FROM app.organization WHERE id=a.organization_id FOR KEY SHARE;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=a.organization_id AND (a.workspace_id IS NULL OR a.workspace_id=w) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"blocked":"off"}'::jsonb; END IF;
 RETURN jobs.start_candidate(a,w,at_ms);
END $$;
CREATE FUNCTION jobs.note_start(target uuid,w uuid,due bigint,result text,wake uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 INSERT INTO jobs.agent_start AS x VALUES(target,w,due,result,at_ms,wake)
 ON CONFLICT(agent_id,workspace_id) DO UPDATE SET slot=excluded.slot,outcome=excluded.outcome,checked_at=excluded.checked_at,
   wake_id=coalesce(excluded.wake_id,CASE WHEN excluded.outcome='waiting' THEN x.wake_id END) WHERE x.slot<=excluded.slot;
END $$;

-- Turns a confirmed schedule into the same single approval a person gives with
-- a click: one task, one model, one maximum, five minutes. Admission checks
-- it like any other. Returns the reason when a limit leaves too little.
CREATE FUNCTION jobs.begin_start(target uuid,w uuid,due bigint,task uuid,model_name text,rates jsonb,cap integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a app.agent; c jsonb:=jobs.next_start(target,w,at_ms); s app.agent_schedule; wake jsonb; terms jsonb; short text; left_cents bigint; least_cents integer;
 profile jsonb; g billing.connect_grant; own boolean; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF c ? 'blocked' OR c->>'packageId' IS DISTINCT FROM task::text THEN RETURN coalesce(c->>'blocked','busy'); END IF;
 SELECT * INTO STRICT a FROM app.agent WHERE id=target;
 SELECT * INTO STRICT s FROM app.agent_schedule WHERE organization_id=a.organization_id FOR SHARE;
 own:=(c->>'own')::boolean;
 IF NOT own THEN
   -- One run never gets more than the agent may use in a month.
   cap:=least(cap,a.budget_cents,(c->>'capCents')::int);
   IF cap IS NULL OR cap NOT BETWEEN 1 AND 500 THEN RETURN 'agent_budget'; END IF;
   IF c->>'source'='connect' THEN
     g:=jobs.agent_connect_grant(w); left_cents:=billing.connect_remaining(g,a.organization_id,now_ms); short:='balance';
     terms:=jsonb_build_object('grantId',g.id,'priceVersion',g.price_version);
   ELSIF c->>'source'='own_key' THEN
     profile:=jobs.agent_profile(w); short:='limit';
     left_cents:=(profile->>'limit')::bigint-app.provider_spent('openrouter',app.month_start(now_ms));
     IF ((rates->>'inputUsdPer1M')::numeric>0 AND (rates->>'outputUsdPer1M')::numeric>0
       AND profile->'models' ? model_name) IS NOT TRUE THEN RETURN 'no_model'; END IF;
     terms:=jsonb_build_object('inputUsdPer1M',rates->'inputUsdPer1M','outputUsdPer1M',rates->'outputUsdPer1M',
       'profile',encode(sha256(convert_to(profile::text,'UTF8')),'hex'),'grantId',profile->'grantId',
       'eurPerUsd',profile->'eurPerUsd','version',profile->'version');
   ELSE
     terms:=jobs.instruction_scope(w,task,s.approved_by); short:='balance';
     IF terms->>'model' IS DISTINCT FROM model_name THEN RETURN 'no_model'; END IF;
     cap:=(terms->>'maximumCents')::int;
     SELECT coalesce(billing.cloud_funds(f,now_ms),0) INTO left_cents FROM billing.agent_seller x
       JOIN billing.cloud_approval f ON f.id=x.approval_id WHERE x.id=(terms->>'sellerId')::uuid;
     terms:=terms||jsonb_build_object('inputUsdPer1M',rates->'inputUsdPer1M','outputUsdPer1M',rates->'outputUsdPer1M');
   END IF;
   -- A run may get less than usual, but not so little that it ends half done.
   -- A Cloud order has one fixed maximum.
   least_cents:=CASE c->>'source' WHEN 'cloud' THEN cap ELSE least(cap,50) END;
   FOR short,left_cents IN SELECT x.name,x.cents FROM (VALUES (1,short,coalesce(left_cents,0)),
       (2,'agent_budget',a.budget_cents-jobs.agent_used(a.id,now_ms)),
       (3,'site_cap',(SELECT monthly_cents FROM app.agent_site_cap WHERE workspace_id=w)-jobs.site_used(w,now_ms)),
       (4,'spending',jobs.schedule_allowance(a.organization_id,s.approved_by,now_ms))) x(n,name,cents) WHERE x.cents IS NOT NULL ORDER BY x.n LOOP
     IF left_cents<least_cents THEN RETURN short; END IF;
     cap:=least(cap,left_cents);
   END LOOP;
 END IF;
 PERFORM data.ensure_brief(w,task,now_ms);
 -- A hint from another agent never had an approval. This start replaces it.
 UPDATE jobs.task_wake SET state='cancelled',finished_at=now_ms WHERE workspace_id=w AND package_id=task AND target_agent=a.id
   AND state='open' AND run_id IS NULL AND reason IN ('agent','handback');
 wake:=jobs.request_wake(a.organization_id,w,task,a.id,'user:'||s.approved_by,'schedule',NULL,CASE WHEN own THEN 0 ELSE cap END,now_ms);
 IF NOT (wake->>'created')::boolean THEN RETURN 'busy'; END IF;
 IF c->>'source'='cloud' AND NOT own THEN
   INSERT INTO billing.agent_instruction VALUES((wake->>'wakeId')::uuid,(terms->>'sellerId')::uuid,gen_random_uuid(),
     terms||jsonb_build_object('expiresAt',now_ms+300000),now_ms+300000);
 ELSIF NOT own THEN
   terms:=terms||jsonb_build_object('agentId',a.id,'revision',a.revision,'brief',c->'brief','model',model_name,'cap',cap,'expiresAt',now_ms+300000);
   IF c->>'source'='connect' THEN INSERT INTO billing.agent_connect VALUES((wake->>'wakeId')::uuid,terms);
   ELSE INSERT INTO billing.agent_direct VALUES((wake->>'wakeId')::uuid,terms); END IF;
 END IF;
 PERFORM jobs.note_start(a.id,w,due,CASE WHEN own THEN 'waiting' ELSE 'started' END,(wake->>'wakeId')::uuid,now_ms);
 PERFORM data.write_step(w,task,'system','woken','Scheduled start',NULL,'agent:'||a.id,NULL,NULL,NULL,NULL,now_ms);
 PERFORM data.agent_touch(w);
 RETURN NULL;
END $$;
-- Admission said no after all. Nothing was reserved, so the start is void.
CREATE FUNCTION jobs.refuse_start(wake uuid,result text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE id=wake AND state='open' AND reason='schedule' AND run_id IS NULL;
 IF FOUND THEN UPDATE jobs.agent_start SET outcome=result,checked_at=at_ms WHERE wake_id=wake; END IF;
END $$;
-- A scheduled approval counts only while the schedule it came from does.
CREATE FUNCTION jobs.start_allowed(k jobs.task_wake,starting boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT k.reason='user_start_now' OR (k.reason='schedule' AND EXISTS(SELECT FROM jobs.agent_start x JOIN app.agent a ON a.id=x.agent_id
   WHERE x.workspace_id=k.workspace_id AND a.id=k.target_agent
     AND (NOT starting OR (x.wake_id=k.id AND jobs.schedule_block(a,k.workspace_id) IS NULL))))
$$;

-- Schedule for people ---------------------------------------------------------
CREATE FUNCTION app.agent_schedule_view(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text; s app.agent_schedule; costs boolean; manager boolean; terms jsonb;
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 costs:=app.agent_costs(team,who);
 manager:=costs AND (card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND card->>'scope'='all'));
 SELECT * INTO s FROM app.agent_schedule WHERE organization_id=team;
 terms:=app.schedule_terms(team,who);
 RETURN jsonb_build_object('organizationId',team,'revision',coalesce(s.revision,0),'active',coalesce(s.active,false),
  'approvedAt',CASE WHEN s.active THEN s.approved_at END,'approvedByMe',coalesce(s.active AND s.approved_by=who,false),
  'canConfirm',manager,'place',terms->'place','source',terms->'source',
  'blockedBy',CASE WHEN terms->'agents'='{}'::jsonb THEN 'no_agent'
    WHEN terms->>'place'='crawlfoundry' AND terms->'payers'='[]'::jsonb THEN 'payer'
    WHEN terms->>'place'='crawlfoundry' AND jobs.schedule_allowance(team,who,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)=0
      THEN 'spending' END,
  'monthCents',CASE WHEN NOT costs THEN NULL WHEN terms->>'place'<>'crawlfoundry' THEN 0
    ELSE coalesce((SELECT sum((x.value->>'budgetCents')::bigint) FROM jsonb_each(terms->'agents') x),0) END,
  'stamp',encode(sha256(convert_to(terms::text,'UTF8')),'hex'),
  'starts',coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',a.id,'workspaceId',w.id,'pace',a.pace,'blockedBy',jobs.schedule_block(a,w.id),
      'slot',x.slot,'outcome',
      -- Connect knows its balance. It refused this run before any model call.
      CASE WHEN r.failure='connect_denied' THEN 'balance' ELSE x.outcome END,
      'checkedAt',x.checked_at,'packageId',k.package_id,'runId',k.run_id) ORDER BY a.created_at,a.id,w.id)
    FROM app.agent a JOIN app.workspace w ON w.organization_id=team AND (a.workspace_id IS NULL OR a.workspace_id=w.id)
    JOIN LATERAL app.authority(who,w.id) y ON y.org=team
    LEFT JOIN jobs.agent_start x ON x.agent_id=a.id AND x.workspace_id=w.id
    LEFT JOIN jobs.task_wake k ON k.id=x.wake_id LEFT JOIN jobs.agent_run r ON r.id=k.run_id
    WHERE a.organization_id=team AND a.state='active' AND s.active),'[]'::jsonb),
  'timeZone',(SELECT time_zone FROM app.organization WHERE id=team));
END $$;
CREATE FUNCTION app.set_agent_schedule(team uuid,turn_on boolean,expected integer,stamp text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.agent_manager(team,NULL); s app.agent_schedule; terms jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF turn_on IS NULL OR NOT app.agent_costs(team,who) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM app.agent_schedule WHERE organization_id=team FOR UPDATE;
 IF coalesce(s.revision,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF turn_on THEN
   terms:=app.schedule_terms(team,who);
   IF stamp IS DISTINCT FROM encode(sha256(convert_to(terms::text,'UTF8')),'hex') OR terms->'agents'='{}'::jsonb
     OR (terms->>'place'='crawlfoundry' AND terms->'payers'='[]'::jsonb) THEN RETURN 'conflict'; END IF;
   IF terms->>'place'='crawlfoundry' AND jobs.schedule_allowance(team,who,at_ms)=0 THEN RETURN 'spending'; END IF;
   INSERT INTO app.agent_schedule AS x VALUES(team,1,true,who,at_ms,terms) ON CONFLICT(organization_id) DO UPDATE
     SET revision=x.revision+1,active=true,approved_by=excluded.approved_by,approved_at=excluded.approved_at,terms=excluded.terms;
   RETURN 'changed';
 END IF;
 IF s.active IS NOT TRUE THEN RETURN 'same'; END IF;
 UPDATE app.agent_schedule SET active=false,revision=revision+1 WHERE organization_id=team;
 -- A running agent finishes. What nobody picked up yet does not start.
 WITH gone AS (UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE organization_id=team AND state='open' AND reason='schedule'
   RETURNING id) UPDATE jobs.agent_start x SET outcome='off',checked_at=at_ms FROM gone WHERE x.wake_id=gone.id;
 RETURN 'changed';
END $$;
-- Stops the work on one task. Nothing new is bought afterwards.
CREATE FUNCTION data.stop_task(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); r jobs.agent_run; result text:='idle';
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 WITH gone AS (UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE workspace_id=w AND package_id=task AND state='open'
   RETURNING id), noted AS (UPDATE jobs.agent_start x SET outcome='stopped',checked_at=at_ms FROM gone WHERE x.wake_id=gone.id)
 SELECT 'stopped' INTO result FROM gone LIMIT 1;
 result:=coalesce(result,'idle');
 FOR r IN SELECT * FROM jobs.agent_run WHERE workspace_id=w AND package_id=task AND settled_at IS NULL
   AND state IN ('queued','running','claimed') ORDER BY created_at,id FOR UPDATE LOOP
   IF r.state='claimed' THEN
     PERFORM jobs.close_proposer_run(r,'cancelled','Stopped',at_ms);
     IF result='idle' THEN result:='stopped'; END IF;
   ELSE
     INSERT INTO jobs.agent_stop VALUES(r.id,'user:'||app.config('actor'),at_ms) ON CONFLICT DO NOTHING;
     result:='stopping';
   END IF;
 END LOOP;
 IF result<>'idle' THEN PERFORM app.changed(w); END IF;
 RETURN result;
END $$;

-- Every claim, renewal and new model call passes this check already.
ALTER FUNCTION jobs.live_agent(jobs.agent_run) RENAME TO agent_permitted;
CREATE FUNCTION jobs.live_agent(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id) AND jobs.agent_permitted(r)
$$;
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.agent_direct_allowed(jobs.task_wake,text,text,integer,integer,integer,boolean)'::regprocedure,
  $a$k.reason='user_start_now'$a$,'jobs.start_allowed(k,starting)'),
 ('jobs.agent_connect_allowed(jobs.task_wake,text,integer,integer,integer,boolean)'::regprocedure,
  $a$k.reason='user_start_now'$a$,'jobs.start_allowed(k,starting)'),
 ('jobs.instruction_allowed(jobs.task_wake,text,integer,integer,integer,boolean)'::regprocedure,
  $a$k.reason='user_start_now'$a$,'jobs.start_allowed(k,starting)'),
 -- With a schedule a customer computer takes only tasks that are due. What
 -- waits here is what the app shows as waiting for the computer.
 ('data.proposer_pull(uuid,text,text,uuid,text,uuid)'::regprocedure,$a$ORDER BY p.created_at,p.id LIMIT 1 FOR UPDATE OF p;$a$,
  $b$AND (NOT EXISTS(SELECT FROM app.agent_schedule WHERE organization_id=g.organization_id AND active) OR EXISTS(
     SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=p.id AND k.target_agent=assigned.id AND k.state='open'
       AND k.reason IN ('schedule','user_start_now')))
 ORDER BY p.created_at,p.id LIMIT 1 FOR UPDATE OF p;$b$),
 ('data.proposer_pull(uuid,text,text,uuid,text,uuid)'::regprocedure,
  $a$PERFORM jobs.remember(g.organization_id,actor_ref,'proposer.pull',idem,payload,taken);$a$,
  $b$PERFORM jobs.remember(g.organization_id,actor_ref,'proposer.pull',idem,payload,taken);
 WITH done AS (UPDATE jobs.task_wake SET state='done',run_id=taken,taken_at=r.created_at,finished_at=r.created_at FROM jobs.agent_run r
   WHERE r.id=taken AND task_wake.workspace_id=w AND task_wake.package_id=r.package_id AND task_wake.target_agent=r.agent_id
     AND task_wake.state='open' AND task_wake.reason IN ('schedule','user_start_now') RETURNING task_wake.id)
 UPDATE jobs.agent_start x SET outcome='started' FROM done WHERE x.wake_id=done.id;$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent schedule in %: %',fn,marker; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;

DO $$ DECLARE fn regprocedure; runner text; BEGIN
 FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE (n.nspname,p.proname) IN (('app','pace_rank'),('app','schedule_terms'),('app','agent_schedule_view'),('app','set_agent_schedule'),
    ('data','stop_task'),('jobs','schedule_allowance'),('jobs','schedule_payer'),('jobs','schedule_block'),('jobs','agent_starts'),
    ('jobs','start_candidate'),('jobs','next_start'),('jobs','note_start'),('jobs','begin_start'),('jobs','refuse_start'),
    ('jobs','start_allowed'),('jobs','live_agent'))
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',fn); END LOOP;
 FOREACH runner IN ARRAY ARRAY['cf_worker','cf_agent'] LOOP
   IF to_regrole(runner) IS NOT NULL THEN EXECUTE format('GRANT EXECUTE ON FUNCTION jobs.agent_starts(boolean),jobs.next_start(uuid,uuid,bigint),
    jobs.note_start(uuid,uuid,bigint,text,uuid,bigint),jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint),
    jobs.refuse_start(uuid,text,bigint) TO %I',runner); END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.agent_schedule_view(uuid),app.set_agent_schedule(uuid,boolean,integer,text),data.stop_task(uuid,uuid) TO cf_app;
