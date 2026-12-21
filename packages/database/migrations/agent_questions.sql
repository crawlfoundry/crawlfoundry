-- A later check does not answer a question. Compute the state since the last
-- human action once per website (or one leased package), before paging steps.
CREATE FUNCTION data.task_progress(w uuid,task uuid)
RETURNS TABLE(package_id uuid,total bigint,handed bigint,waiting boolean,last_kind text)
LANGUAGE sql STABLE AS $$
 SELECT t.package_id,count(*),
   count(*) FILTER (WHERE t.kind='handedBack' AND t.seq>t.last_user),
   bool_or(t.kind='waitingForUser' AND t.seq>t.last_user),
   (array_agg(t.kind ORDER BY t.seq DESC))[1]
 FROM (
   SELECT s.package_id,s.seq,s.kind,
     coalesce(max(s.seq) FILTER (WHERE s.actor LIKE 'user:%') OVER (PARTITION BY s.package_id),0) AS last_user
   FROM data.task_step s WHERE s.workspace_id=w AND (task IS NULL OR s.package_id=task)
 ) t GROUP BY t.package_id
$$;
REVOKE ALL ON FUNCTION data.task_progress(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- A second worker may have read the brief before the question was recorded.
-- Serialize with data.agent_step and data.task_instruct on the same package.
CREATE OR REPLACE FUNCTION data.agent_brief(run uuid,gen integer,task uuid,why text,body jsonb,expected integer,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); a app.agent; v integer;
BEGIN
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;
 IF why IS NULL OR why NOT IN ('created','assigned','handed_back','replanned','woken')
    OR (a.role<>'strategist' AND why<>'handed_back') THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=task FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM data.task_progress(r.workspace_id,task) s WHERE s.waiting)
 THEN RETURN NULL; END IF;
 IF expected=0 AND why<>'created' THEN PERFORM data.ensure_brief(r.workspace_id,task,at_ms); RETURN NULL; END IF;
 v:=data.write_brief(r.workspace_id,task,why,body,expected,'agent:'||a.id,at_ms);
 IF v IS NOT NULL THEN PERFORM data.agent_touch(r.workspace_id); END IF;
 RETURN v;
END $$;

CREATE OR REPLACE FUNCTION jobs.agent_wake(run uuid,gen integer,task uuid,target uuid,why text,note_text text,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF NOT jobs.lock_platform(r.organization_id,r.environment) OR why IS NULL OR why NOT IN ('agent','handback')
    OR target IS NULL OR NOT EXISTS(SELECT FROM app.agent a
   WHERE a.id=target AND a.organization_id=r.organization_id AND a.state='active'
     AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id)) THEN RETURN jsonb_build_object('status','invalid'); END IF;
 IF task IS NOT NULL THEN
   PERFORM FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=task FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
   IF EXISTS(SELECT FROM data.task_progress(r.workspace_id,task) s WHERE s.waiting)
   THEN RETURN jsonb_build_object('status','invalid'); END IF;
 END IF;
 RETURN jsonb_build_object('status','ok')||jobs.request_wake(r.organization_id,r.workspace_id,task,target,'agent:'||r.agent_id,
   why,note_text,NULL,at_ms);
END $$;

-- Do not attach a late result to a newer instruction. Keep the existing
-- cloud receipt checks and the idempotent retry of a recorded proposal.
CREATE OR REPLACE FUNCTION data.agent_propose(run uuid,gen integer,task uuid,proposal uuid,summary_text text,steps jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); v integer; old data.change_proposal;
BEGIN
 IF (SELECT role FROM app.agent WHERE id=r.agent_id)<>'maker' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.work_package WHERE workspace_id=r.workspace_id AND id=task AND decision IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF app.service_mode()='cloud' AND (task IS DISTINCT FROM r.package_id OR NOT jobs.live_instruction(r)
    OR EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state IN ('ready','approved'))
    OR NOT EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON d.ref=u.id
       WHERE d.run_id=r.id AND u.cost_cents IS NOT NULL AND u.receipt->>'hash' IS NOT NULL AND u.receipt->>'usd' IS NOT NULL))
    THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM data.change_proposal WHERE id=proposal) THEN RETURN 'same'; END IF;
 IF EXISTS(SELECT FROM data.task_progress(r.workspace_id,task) s WHERE s.waiting)
    OR EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state='approved')
 THEN RETURN 'conflict'; END IF;
 v:=data.ensure_brief(r.workspace_id,task,at_ms);
 IF task=r.package_id AND r.brief_version IS NOT NULL AND r.brief_version<>v THEN RETURN 'conflict'; END IF;
 SELECT * INTO old FROM data.change_proposal WHERE workspace_id=r.workspace_id AND package_id=task AND state='ready' FOR UPDATE;
 IF FOUND THEN UPDATE data.change_proposal SET state='superseded',superseded_by=proposal WHERE id=old.id; END IF;
 INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,brief_version,created_at)
 VALUES(proposal,r.workspace_id,task,r.id,'instruction',steps,left(summary_text,4000),'ready','agent:'||r.agent_id,v,at_ms);
 PERFORM data.agent_touch(r.workspace_id);
 RETURN 'ready';
EXCEPTION WHEN check_violation OR not_null_violation THEN RETURN 'invalid';
END $$;

CREATE OR REPLACE FUNCTION data.task_overlay(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,
     'requester',coalesce(b.requester,data.task_origin(w,p.id)->>'requester'),
     'agentId',b.agent_id,
     'assignment',CASE WHEN jsonb_typeof(b.body->'assignment')='object' THEN jsonb_build_object(
       'agent',b.body#>'{assignment,agent}','provider',b.body#>'{assignment,provider}',
       'model',b.body#>'{assignment,model}','chosenBy',b.body#>'{assignment,chosenBy}') END,
     'briefVersion',coalesce(b.version,0),
     'steps',jsonb_build_object('count',coalesce(s.total,0),'handedBack',coalesce(s.handed,0)),
     'lastStep',s.last_kind,'waitingForUser',coalesce(s.waiting,false),
     'wake',EXISTS(SELECT FROM jobs.task_wake k WHERE k.workspace_id=w AND k.package_id=p.id AND k.state IN ('open','taken')),
     'running',EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=p.id AND r.state IN ('queued','running','claimed')),
     'deferredUntil',(SELECT d.until FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
       AND d.code='not_now' AND d.revoked_at IS NULL AND d.until>at_ms),
     'proposal',(SELECT c.state FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state IN ('ready','approved')))
   ORDER BY p.created_at DESC,p.id)
   FROM data.work_package p
   LEFT JOIN LATERAL (SELECT * FROM data.work_brief x WHERE x.workspace_id=w AND x.package_id=p.id ORDER BY x.version DESC LIMIT 1) b ON true
   LEFT JOIN data.task_progress(w,NULL) s ON s.package_id=p.id
   WHERE p.workspace_id=w),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION data.run_agenda(run uuid,gen integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); since bigint;
BEGIN
 SELECT coalesce(max(x.created_at),0) INTO since FROM jobs.agent_run x
 WHERE x.agent_id=r.agent_id AND x.workspace_id=r.workspace_id AND x.id<>r.id AND x.created_at<=r.created_at;
 RETURN jsonb_build_object('workspaceId',r.workspace_id,'agent',(SELECT app.agent_card(a) FROM app.agent a WHERE a.id=r.agent_id),
   'domain',(SELECT domain FROM app.workspace WHERE id=r.workspace_id),
   'run',jsonb_build_object('runId',r.id,'packageId',r.package_id,'wakeId',r.wake_id,'provider',r.provider,'model',r.model,
     'chosenBy',r.chosen_by,'connectionId',r.connection_id,'maximumCents',r.maximum_cents,
     'spentCents',(SELECT coalesce(sum(t.cost_cents),0)::integer FROM data.task_step t
       WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id),
     'priceVersion',r.price_version,'playbookVersion',r.playbook_version,'knowledgeVersion',r.knowledge_version,
     'briefVersion',r.brief_version,'generation',r.generation,'leaseUntil',r.lease_until,'createdAt',r.created_at)
     ||coalesce((SELECT jsonb_build_object('cloud',jsonb_build_object(
       'grantId',i.terms->'accountId','version',i.terms->'accountVersion','eurPerUsd',i.terms->'eurPerUsd',
       'inputUsdPer1M',i.terms->'inputUsdPer1M','outputUsdPer1M',i.terms->'outputUsdPer1M'))
       FROM billing.agent_instruction i WHERE i.wake_id=r.wake_id),'{}'::jsonb)
     ||coalesce((SELECT jsonb_build_object('direct',jsonb_build_object(
       'grantId',d.terms->'grantId','eurPerUsd',d.terms->'eurPerUsd','inputUsdPer1M',d.terms->'inputUsdPer1M',
       'outputUsdPer1M',d.terms->'outputUsdPer1M')) FROM billing.agent_direct d WHERE d.wake_id=r.wake_id),'{}'::jsonb),
   'team',coalesce((SELECT jsonb_agg(app.agent_card(a) ORDER BY a.created_at,a.id) FROM app.agent a
     WHERE a.organization_id=r.organization_id AND a.state<>'removed'
       AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id)),'[]'::jsonb),
   'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,'createdAt',p.created_at,'fingerprint',p.fingerprint,
       'origin',data.task_origin(r.workspace_id,p.id),
       'progress',jsonb_build_object('handbacks',coalesce(s.handed,0),'waitingForUser',coalesce(s.waiting,false)),
       'brief',(SELECT data.brief_card(b) FROM data.work_brief b WHERE b.workspace_id=r.workspace_id AND b.package_id=p.id
         ORDER BY b.version DESC LIMIT 1),
       'steps',coalesce((SELECT jsonb_agg(data.step_card(t,true) ORDER BY t.seq) FROM (SELECT * FROM data.task_step t
         WHERE t.workspace_id=r.workspace_id AND t.package_id=p.id ORDER BY t.seq DESC LIMIT 20) t),'[]'::jsonb))
     ORDER BY p.created_at,p.id)
     FROM data.work_package p
     LEFT JOIN data.task_progress(r.workspace_id,r.package_id) s ON s.package_id=p.id
     WHERE p.workspace_id=r.workspace_id AND p.decision IS NULL AND (r.package_id IS NULL OR p.id=r.package_id)
       AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=p.workspace_id AND d.fingerprint=p.fingerprint
         AND d.revoked_at IS NULL)),'[]'::jsonb),
   'dismissals',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',d.package_id,'code',d.code,'note',d.note,'at',d.at,
       'until',d.until,'source',d.source) ORDER BY d.at)
     FROM data.work_dismissal d WHERE d.workspace_id=r.workspace_id AND d.at>since),'[]'::jsonb));
END $$;
