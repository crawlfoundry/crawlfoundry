-- A computer starts with an order, without a paid wake or a separate MCP client.
-- Only discovery may precede delivery. The worker has no general catalog access.
CREATE FUNCTION jobs.computer_project(r jobs.agent_run,discovery boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.environment='own_computer' AND r.runner='platform' AND r.wake_id IS NULL
   AND r.maximum_cents=0 AND r.price_version IS NULL AND r.connection_id IS NULL
   AND app.service_mode() IN ('selfhost','connect-local','cloud')
   AND app.agents_enabled(r.organization_id,r.workspace_id)
   AND NOT EXISTS(SELECT FROM jobs.agent_stop WHERE run_id=r.id)
   AND EXISTS(
     SELECT FROM jobs.computer_order o JOIN app.agent_computer c ON c.id=o.computer_id
     JOIN app.agent a ON a.id=r.agent_id AND a.organization_id=r.organization_id
     JOIN data.work_brief b ON b.workspace_id=r.workspace_id AND b.package_id=r.package_id
       AND b.version=r.brief_version AND b.agent_id=a.id AND b.body->>'assignee'=a.id::text
     WHERE o.run_id=r.id AND o.generation=r.generation AND o.organization_id=r.organization_id
       AND o.closed_at IS NULL AND o.ended IS NULL AND c.organization_id=r.organization_id
       AND ((discovery AND NOT o.taken AND o.body IS NULL) OR (o.taken AND o.body IS NOT NULL))
       AND a.role='maker' AND app.computer_fits(c,a)
       AND c.epoch=app.config('epoch') AND c.sign_in='in' AND c.problem IS NULL AND c.version IS NOT NULL
       AND c.seen_at>extract(epoch FROM clock_timestamp())*1000-180000
       AND c.key_until>extract(epoch FROM clock_timestamp())*1000
       AND app.account_open(c.owner_id) AND NOT EXISTS(SELECT FROM app.account_state s
         WHERE s.user_id=c.owner_id AND s.access_ended_at>=c.paired_at)
       AND app.environment_card(r.organization_id)->>'kind'='own_computer'
       AND EXISTS(SELECT FROM app.authority(c.owner_id,r.workspace_id) x WHERE x.writable
         AND x.org=r.organization_id AND x.site=r.workspace_id AND x.customer=r.customer_id)
       AND (c.method='key' OR (c.method IN ('subscription','other') AND c.program<>'gemini'
         AND coalesce(b.body->'userInstructions'->-1->>'by',b.requester)='user:'||c.owner_id))
       -- Admission consumes any pending starts. Recheck their authority while working.
       AND NOT EXISTS(SELECT FROM jobs.task_wake k WHERE k.run_id=r.id AND (
         k.state='done' AND k.organization_id=r.organization_id AND k.workspace_id=r.workspace_id
         AND k.package_id=r.package_id AND k.target_agent=a.id AND k.by_actor LIKE 'user:%'
         AND jobs.agent_order_stop('agent_wake',k.id) IS NULL
         AND EXISTS(SELECT FROM app.authority(substr(k.by_actor,6),r.workspace_id) x
           WHERE x.writable AND x.org=r.organization_id AND x.site=r.workspace_id AND x.customer=r.customer_id)
         AND (c.method='key' OR k.by_actor='user:'||c.owner_id)
         AND (k.reason='user_start_now' OR (k.reason='schedule' AND jobs.schedule_block(a,r.workspace_id) IS NULL
           AND (c.method='key' OR c.allow_scheduled)))
       ) IS NOT TRUE)
   )
$$;
REVOKE ALL ON FUNCTION jobs.computer_project(jobs.agent_run,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE edit record; source text;
 proposal text:='data.make_agent_proposal(jobs.agent_run,uuid,uuid,text,jsonb,bigint)';
 wake text:=$a$EXISTS(SELECT FROM jobs.task_wake k CROSS JOIN LATERAL app.authority(substr(k.by_actor,6),w.id) x
     WHERE k.id=r.wake_id AND k.run_id=r.id AND k.by_actor LIKE 'user:%' AND x.writable
       AND x.org=w.organization_id AND x.site=w.id AND x.customer=w.customer_id)$a$;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- A signed-in person can request a free start without a platform price.
   ('data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)',
    $a$IF app.agent_source() IS DISTINCT FROM 'own_key' THEN RETURN refused; END IF;$a$,
    $b$IF app.service_mode()='cloud' AND cap=0 AND terms IS NULL AND session_user='cf_app'
    AND app.channel()='app' AND app.config('credential')::jsonb->>'kind'='session'
    AND jobs.agent_access_reason(app.config('org')::uuid,w) IS NULL THEN
   RETURN data.task_start(w,task,cap,idem);
 END IF;
 IF app.agent_source() IS DISTINCT FROM 'own_key' THEN RETURN refused; END IF;$b$),
   -- Lock the choice before checking the pairing. Never reuse a paid wake.
   ('data.task_start(uuid,uuid,integer,uuid)',
    'IF NOT jobs.lock_platform(team) THEN',
    $b$IF app.service_mode()='cloud' AND cap=0 THEN
   PERFORM FROM app.organization WHERE id=team FOR KEY SHARE;
   IF NOT FOUND OR app.environment_card(team)->>'kind' IS DISTINCT FROM 'own_computer'
     OR NOT EXISTS(SELECT FROM app.agent a JOIN app.agent_computer c ON c.organization_id=a.organization_id
       WHERE a.organization_id=team AND a.id=data.task_target(w,task) AND c.epoch=app.config('epoch')
         AND jobs.computer_takes(c,a,w,task,app.config('actor')))
     OR EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=task
       AND k.state='open' AND (k.maximum_cents IS DISTINCT FROM 0 OR k.reason<>'user_start_now'
         OR k.by_actor<>actor_ref OR k.target_agent IS DISTINCT FROM data.task_target(w,task)))
     OR EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task
       AND c.state IN ('ready','approved'))
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 ELSIF NOT jobs.lock_platform(team) THEN$b$),
   -- Pin the repository at admission, just as claim_agent_run does for queued runs.
   ('jobs.computer_admit(boolean,text,text,bigint)',
    'INSERT INTO jobs.computer_order(run_id,organization_id,computer_id,generation,created_at)',
    $b$IF t.role='maker' THEN
    PERFORM jobs.agent_event(run,1,'note',jsonb_build_object('projectGeneration',1,
      'projectBinding',encode(sha256(convert_to(app.repository_binding(t.site)::text,'UTF8')),'hex')),at_ms);
  END IF;
  INSERT INTO jobs.computer_order(run_id,organization_id,computer_id,generation,created_at)$b$),
   ('jobs.bind_agent_proof(uuid,integer,text)','AND jobs.live_agent(r)',
    $b$AND CASE WHEN r.environment='own_computer' THEN jobs.computer_project(r,true)
      ELSE jobs.live_agent(r) END$b$),
   ('data.agent_project(jsonb)',$a$r.environment='crawlfoundry'$a$,
    $b$r.environment IN ('crawlfoundry','own_computer')$b$),
   ('data.agent_project(jsonb)',$a$app.own_agent_environment(r,a)
   AND jobs.live_agent(r)$a$,
    $b$CASE WHEN r.environment='own_computer' THEN jobs.computer_project(r,p->'discovery'='true'::jsonb)
     ELSE app.own_agent_environment(r,a) AND jobs.live_agent(r) END$b$),
   ('data.agent_project(jsonb)',wake,$b$(r.environment='own_computer' OR $b$||wake||')'),
   -- Keep task and proposal conflicts for both paths. Only platform calls have receipts.
   (proposal,'OR NOT (jobs.live_instruction(r) OR jobs.live_sale(r))',
    $b$OR CASE WHEN r.environment='own_computer' THEN
      (jobs.computer_project(r,false) AND app.own_agent_task(r) AND NOT data.awaits_person(r.workspace_id,task)) IS NOT TRUE
      ELSE NOT (jobs.live_instruction(r) OR jobs.live_sale(r)) END$b$),
   (proposal,'OR NOT EXISTS(SELECT FROM billing.agent_dispatch d',
    $b$OR r.environment IS DISTINCT FROM 'own_computer' AND NOT EXISTS(SELECT FROM billing.agent_dispatch d$b$),
   ('data.agent_change(jsonb,jsonb,uuid,text,jsonb,text,jsonb)','IF binding IS NULL OR',
    $b$IF p ? 'discovery' OR binding IS NULL OR$b$),
   -- Automatic starts have no wake. Lock the pairing and its owner as well.
   ('data.agent_change(jsonb,jsonb,uuid,text,jsonb,text,jsonb)','PERFORM FROM app.workspace WHERE',
    $b$IF r.environment='own_computer' THEN
   PERFORM FROM app.membership m JOIN app.agent_computer c ON c.organization_id=m.organization_id AND c.owner_id=m.user_id
     JOIN jobs.computer_order o ON o.computer_id=c.id AND o.organization_id=c.organization_id
     WHERE o.run_id=r.id AND o.generation=r.generation AND m.organization_id=r.organization_id FOR SHARE OF m,c,o;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 PERFORM FROM app.workspace WHERE$b$),
   -- Replays of a stored reply must still pass the live project check.
   ('app.computer_call(text,uuid,integer,uuid,text,text,bigint)','RETURN CASE WHEN k.reply IS NULL THEN',
    $b$IF tool='read_files' AND k.reply->>'finish'='false' AND NOT EXISTS(
   SELECT FROM jobs.agent_run r WHERE r.id=o.run_id AND r.organization_id=c.organization_id
     AND r.environment='own_computer' AND data.agent_project(jsonb_build_object(
       'runId',r.id,'generation',o.generation,'proof',r.proof_hash,'organizationId',r.organization_id,
       'workspaceId',r.workspace_id,'packageId',r.package_id)) IS NOT NULL
 ) THEN
   RETURN jsonb_build_object('status','answered','reply',jsonb_build_object('content','{"error":"forbidden"}','finish',false));
 END IF;
 RETURN CASE WHEN k.reply IS NULL THEN$b$)
 ) edits(fn,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.fn::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.fn;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
