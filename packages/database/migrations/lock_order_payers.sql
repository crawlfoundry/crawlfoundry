-- The remaining commands that lock a website before its payer, or a wallet before
-- the budget of the installation. The order of every purchase is: module locks,
-- budget of the installation, person, wallet, membership, customer, website, then
-- the order itself. Agents, starts and runs count as part of the order.
-- Existing functions only change at the named place.

-- 1. The payer of a person who buys for this website. The command locks its module
--    afterwards. Whoever may not buy locks nobody and gets the answer from there.
CREATE FUNCTION billing.lock_buyer(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; client uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') IS DISTINCT FROM 'start' OR app.permits(w,true) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true' THEN RETURN; END IF;
 SELECT x.customer_id INTO client FROM app.workspace x WHERE x.id=w AND x.organization_id=team;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,app.config('actor'));
END $$;
REVOKE ALL ON FUNCTION billing.lock_buyer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.lock_buyer(uuid) TO cf_app;

DO $$
DECLARE
 step record; source text;
 budget constant text:='PERFORM FROM billing.budget WHERE kind=''installation'' AND subject=''local'' ORDER BY id FOR UPDATE;';
 site constant text:='PERFORM FROM app.workspace WHERE id=r.workspace_id FOR NO KEY UPDATE;';
BEGIN
 FOR step IN SELECT * FROM (VALUES
  -- 2. Planned AI questions: the payer comes before the membership and the website.
  ('data.lock_visibility(uuid,text,boolean)'::regprocedure,
   'PERFORM FROM app.membership WHERE organization_id=team AND user_id=subject FOR SHARE;',
   'PERFORM billing.lock_parents(w,team,(SELECT x.customer_id FROM app.workspace x WHERE x.id=w),subject);
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=subject FOR SHARE;'),
  -- 3. Interrupted AI questions: the loops lock websites and then refund their payers.
  ('data.recover_visibility()'::regprocedure,
   'THEN RAISE insufficient_privilege; END IF;',
   'THEN RAISE insufficient_privilege; END IF;
 DECLARE payers uuid[];
 BEGIN
   SELECT array_agg(x.team) INTO payers FROM (
     SELECT a.organization_id AS team FROM data.visibility_run r JOIN app.workspace a ON a.id=r.workspace_id
       WHERE r.finished_at IS NULL AND r.started_at<=at_ms-120000 AND r.maximum_cents>0
     UNION SELECT e.organization_id FROM data.visibility_exploration e
       WHERE e.finished_at IS NULL AND e.created_at<=at_ms-120000 AND e.maximum_cents>0
   ) x;
   IF payers IS NOT NULL THEN
     '||budget||'
     PERFORM FROM billing.wallet WHERE organization_id=ANY(payers) ORDER BY organization_id FOR NO KEY UPDATE;
   END IF;
 END;'),
  -- 4. The answer of a planned question locked its run before the payer and the website.
  --    A person who asks for the missing receipt locks the website first and then the run.
  ('data.finish_visibility(uuid,text,jsonb,text)'::regprocedure,
   'SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured FOR UPDATE;',
   'SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured;
 IF r.plan IS NOT NULL AND app.config(''credential'') IS NULL THEN PERFORM data.lock_visibility(r.workspace_id,r.actor,true); END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured FOR UPDATE;'),
  -- 5. and 6. Settling an agent run and a research order: the budget of the
  --    installation comes before the wallet, as in jobs.settle_company_brief.
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
   'IF r.maximum_cents>0 THEN',
   'IF r.maximum_cents>0 THEN
   '||budget),
  -- The website and the agent come before the other budgets, as in the admission.
  -- A run without a price has no payer and only locks these two.
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
   'FOR h IN SELECT l.*,b.period,b.unit FROM billing.agent_hold l JOIN billing.budget b ON b.id=l.budget',
   site||'
   PERFORM FROM app.agent WHERE id=r.agent_id FOR NO KEY UPDATE;
   FOR h IN SELECT l.*,b.period,b.unit FROM billing.agent_hold l JOIN billing.budget b ON b.id=l.budget'),
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
   'UPDATE jobs.agent_run SET state=final,',
   site||'
 UPDATE jobs.agent_run SET state=final,'),
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)'::regprocedure,
   'SELECT * INTO a FROM app.agent WHERE id=r.agent_id FOR UPDATE;',
   'SELECT * INTO a FROM app.agent WHERE id=r.agent_id FOR NO KEY UPDATE;'),
  ('data.settle_discovery_hold(uuid,integer,boolean,boolean)'::regprocedure,
   'PERFORM FROM billing.wallet w JOIN data.discovery_task t ON t.organization_id=w.organization_id',
   budget||'
 PERFORM FROM billing.wallet w JOIN data.discovery_task t ON t.organization_id=w.organization_id'),
  -- 7. Buying research. The command no longer locks the module first, so these two
  --    locks must come here, before the payer.
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)'::regprocedure,
   'PERFORM billing.lock_parents(w,team,t.customer_id,who);',
   'PERFORM pg_advisory_xact_lock_shared(hashtext(''cf.modules''));
 PERFORM pg_advisory_xact_lock_shared(hashtext(''cf.modules''),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,t.customer_id,who);'),
  -- 8. The answer of a receipt that is asked for later, like step 4.
  ('data.reconcile_visibility(uuid,uuid,jsonb)'::regprocedure,
   'SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND workspace_id=w',
   'IF scheduled THEN
   PERFORM data.lock_visibility(w,x.actor,true) FROM data.visibility_run x
     WHERE x.id=run_id AND x.workspace_id=w AND x.failure=''unresolved'' AND x.sent_at IS NOT NULL;
 END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND workspace_id=w'),
  -- 9. Sending a planned question, like step 4. By hand the website is already locked.
  ('data.send_visibility(uuid,text)'::regprocedure,
   'SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL FOR UPDATE;',
   'IF app.config(''credential'') IS NULL THEN
   PERFORM data.lock_visibility(x.workspace_id,x.actor,true) FROM data.visibility_run x
     WHERE x.id=run_id AND x.profile=configured AND x.finished_at IS NULL AND x.plan IS NOT NULL;
 END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL FOR UPDATE;'),
  -- 10. Admitting an agent run locked the agent, its start and the website before the
  --     payer. It now reads them to find the payer, locks the payer and the website and
  --     then reads them again. Every answer still comes from the locked rows. The
  --     organization comes before the agent, as in app.configure_agent. Rows that refer
  --     to the agent check it with FOR KEY SHARE, which FOR NO KEY UPDATE does not refuse.
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)'::regprocedure,
   'env text; b billing.budget; bucket text; amount integer;',
   'env text; b billing.budget; bucket text; amount integer; payer text; client uuid;'),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)'::regprocedure,
   'SELECT * INTO a FROM app.agent WHERE id=agent_key FOR UPDATE;',
   'SELECT * INTO a FROM app.agent WHERE id=agent_key;
 SELECT * INTO s FROM app.workspace WHERE id=w;
 IF a.id IS NULL OR s.id IS NULL OR s.organization_id<>a.organization_id THEN RETURN ''not_found''; END IF;
 client:=s.customer_id;
 payer:=coalesce((SELECT substr(x.by_actor,6) FROM jobs.task_wake x WHERE x.id=wake AND x.by_actor LIKE ''user:%''),
   substr(a.created_by,6));
 PERFORM billing.lock_parents(w,a.organization_id,client,payer);
 PERFORM FROM app.organization WHERE id=a.organization_id FOR KEY SHARE;
 SELECT * INTO a FROM app.agent WHERE id=agent_key FOR NO KEY UPDATE;'),
  -- The scheduler repeats this transaction (process) when a change named another payer
  -- meanwhile. The answer conflict would end a planned start for good.
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)'::regprocedure,
   'PERFORM billing.lock_parents(w,a.organization_id,s.customer_id,who);',
   'IF who IS DISTINCT FROM payer OR s.customer_id IS DISTINCT FROM client THEN RAISE serialization_failure; END IF;'),
  -- 11. Planning a start locked the agent before the website.
  --     The organization stays first, as in app.lock_org.
  ('jobs.next_start(uuid,uuid,bigint)'::regprocedure,
   'SELECT * INTO a FROM app.agent WHERE id=target AND state=''active'' FOR UPDATE;',
   'PERFORM FROM app.organization WHERE id=(SELECT x.organization_id FROM app.agent x WHERE x.id=target) FOR KEY SHARE;
 PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 SELECT * INTO a FROM app.agent WHERE id=target AND state=''active'' FOR NO KEY UPDATE;')
 ) steps(target,place,replacement) LOOP
   source:=pg_get_functiondef(step.target);
   IF cardinality(string_to_array(source,step.place)) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',step.target;
   END IF;
   EXECUTE replace(source,step.place,step.replacement);
 END LOOP;
END $$;
