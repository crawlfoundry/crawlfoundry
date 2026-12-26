-- Tasks a person's own agent works on through a connection (ADR 0012). The run belongs to the
-- connection, no agent of the team is involved. Every step stands in the history of the task, where
-- the person answers and approves. A connection never approves anything.
ALTER TABLE jobs.agent_run ALTER COLUMN agent_id DROP NOT NULL, DROP CONSTRAINT agent_run_kind,
 ADD CONSTRAINT agent_run_kind CHECK(environment IN ('crawlfoundry','own_computer','own_server')
  AND runner IN ('platform','external_mcp','connection') AND (runner='connection')=(agent_id IS NULL)
  AND provider IN ('crawlfoundry','anthropic','openai','google') AND length(model) BETWEEN 1 AND 100
  AND chosen_by IN ('strategist','user','fixed','fallback') AND input_digest ~ '^[0-9a-f]{64}$'
  AND length(playbook_version) BETWEEN 1 AND 80 AND length(knowledge_version) BETWEEN 1 AND 80 AND length(failure)<=80);
ALTER TABLE data.task_step ADD COLUMN reply_to integer, ADD COLUMN options jsonb, DROP CONSTRAINT task_step_bound,
 ADD CONSTRAINT task_step_bound CHECK(seq BETWEEN 1 AND 200 AND kind IN ('created','decided','worked','handedBack','checked',
   'waitingForUser','planned','instructed','woken','removed','fallback','claimed','noted','asked','answered','submitted',
   'withdrawn','linked','restored')
  AND length(summary) BETWEEN 1 AND 500 AND length(result)<=300 AND brief_version>=0 AND cost_cents>=0
  AND actor ~ '^(agent:[0-9a-f-]{36}|proposer:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$'
  AND (to_actor IS NULL OR to_actor ~ '^(agent:[0-9a-f-]{36}|proposer:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$')
  AND provider IN ('crawlfoundry','anthropic','openai','google') AND length(model) BETWEEN 1 AND 100
  AND (reply_to IS NULL OR (kind='answered' AND reply_to<seq))
  AND (options IS NULL OR (kind='asked' AND jsonb_typeof(options)='array' AND jsonb_array_length(options) BETWEEN 2 AND 6)));
ALTER TABLE data.change_proposal DROP CONSTRAINT change_proposal_bound,
 ADD CONSTRAINT change_proposal_bound CHECK(source IN ('instruction','research','artifact','pull_request','implemented')
  AND state IN ('ready','approved','superseded','withdrawn') AND jsonb_typeof(instruction)='object'
  AND octet_length(instruction::text)<=32768 AND length(summary)<=4000 AND (approved_by IS NULL)=(approved_at IS NULL)
  AND (state<>'approved' OR approved_at IS NOT NULL) AND (state='superseded')=(superseded_by IS NOT NULL) AND brief_version>0
  AND actor ~ '^(agent:[0-9a-f-]{36}|proposer:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$');
ALTER TABLE data.work_package ADD COLUMN priority text NOT NULL DEFAULT 'normal',
 ADD CONSTRAINT work_priority CHECK(priority IN ('high','normal','low'));

-- What belongs to a task: keyword lists, reports, other documents and orders of the same website.
CREATE TABLE data.task_link(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id),
 package_id uuid NOT NULL,
 kind text NOT NULL,
 target uuid NOT NULL,
 actor text NOT NULL,
 created_at bigint NOT NULL,
 CONSTRAINT task_link_package FOREIGN KEY(workspace_id,package_id) REFERENCES data.work_package(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT task_link_once UNIQUE(workspace_id,package_id,kind,target),
 CONSTRAINT task_link_bound CHECK(kind IN ('list','report','document','order')
  AND actor ~ '^(agent:[0-9a-f-]{36}|proposer:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$')
);
ALTER TABLE data.task_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.task_link FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.task_link TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.task_link','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- Who works: the connection of this request, or the signed-in person.
CREATE FUNCTION jobs.task_holder() RETURNS TABLE(ref text,grant_id uuid,client text,kind text,until bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.id IS NULL THEN 'user:'||p.actor ELSE 'proposer:'||g.id END,g.id,g.client,g.kind,
  floor(extract(epoch FROM g.expires_at)*1000)::bigint
 FROM app.identity() p LEFT JOIN app.access_grant g ON 'grant:'||g.id=p.binding
$$;
CREATE FUNCTION jobs.task_lease(until bigint,minutes integer,at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(at_ms+least(greatest(coalesce(minutes,60),5),240)::bigint*60000,until)
$$;
-- A person who manages the website, in the browser or through a connection with that right.
CREATE FUNCTION data.lock_manager(w uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind'='session' THEN PERFORM app.lock_management(w,false);
 ELSIF NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager) THEN RAISE insufficient_privilege; END IF;
END $$;
CREATE FUNCTION data.open_task(w uuid,task uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package;
BEGIN
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN p.decision IS NULL AND NOT data.withheld_work(w,task) AND NOT EXISTS(SELECT FROM data.work_dismissal d
   WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL);
END $$;
-- The claim of this connection, by its run or by its task.
CREATE FUNCTION jobs.held_task(w uuid,held uuid,at_ms bigint) RETURNS jobs.agent_run
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.* FROM jobs.agent_run r JOIN jobs.task_holder() h ON h.ref=r.actor
 WHERE r.workspace_id=w AND held IN (r.id,r.package_id) AND r.runner='connection' AND r.state='claimed' AND r.lease_until>at_ms
 FOR UPDATE OF r
$$;

CREATE FUNCTION data.task_claim(w uuid,task uuid,provider_name text,model_name text,minutes integer,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; h record; prior jsonb; payload jsonb; held jobs.agent_run; made uuid:=gen_random_uuid(); v integer; ready boolean;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid;
 SELECT * INTO STRICT h FROM jobs.task_holder();
 provider_name:=coalesce(provider_name,'crawlfoundry'); model_name:=coalesce(nullif(btrim(model_name),''),'external');
 IF task IS NULL OR idem IS NULL OR provider_name NOT IN ('crawlfoundry','anthropic','openai','google') OR length(model_name)>100
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,task,provider_name,model_name);
 prior:=jobs.replay(team,h.ref,'task.claim',idem,payload);
 IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 ready:=data.open_task(w,task);
 IF ready IS NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
 held:=jobs.held_task(w,task,at_ms);
 IF held.id IS NOT NULL THEN
   RETURN jsonb_build_object('status','same','runId',held.id,'leaseUntil',held.lease_until);
 END IF;
 IF NOT ready OR prior->>'state'='same' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 -- A claim whose time is over makes room. The next maintenance would do the same.
 FOR held IN SELECT * FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=task
   AND r.state IN ('queued','running','claimed') ORDER BY r.created_at,r.id FOR UPDATE LOOP
   IF held.state<>'claimed' OR held.lease_until>at_ms THEN RETURN jsonb_build_object('status','busy'); END IF;
   PERFORM jobs.close_proposer_run(held,'expired',NULL,at_ms);
 END LOOP;
 IF (SELECT count(*) FROM jobs.agent_run r WHERE r.workspace_id=w AND r.actor=h.ref AND r.runner='connection' AND r.state='claimed'
   AND r.lease_until>at_ms)>=10 THEN RETURN jsonb_build_object('status','limit'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,package_id,environment,runner,provider,model,chosen_by,state,
   actor,grant_id,grant_client,grant_kind,request,generation,lease_until,playbook_version,knowledge_version,brief_version,input_digest,
   maximum_cents,created_at,started_at)
 SELECT made,s.organization_id,w,s.customer_id,task,'own_computer','connection',provider_name,model_name,'user','claimed',h.ref,
   h.grant_id,h.client,h.kind,made,1,jobs.task_lease(h.until,minutes,at_ms),'connection','connection',v,
   encode(sha256(convert_to(jsonb_build_array('connection/v1',w,task,h.ref,v)::text,'UTF8')),'hex'),0,at_ms,at_ms
 FROM app.workspace s WHERE s.id=w;
 PERFORM data.write_step(w,task,h.ref,'claimed',model_name,NULL,NULL,made,provider_name,model_name,NULL,at_ms);
 PERFORM jobs.remember(team,h.ref,'task.claim',idem,payload,made);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','claimed','runId',made,'leaseUntil',jobs.task_lease(h.until,minutes,at_ms));
END $$;

-- An interim report or a question. Both keep the claim alive.
CREATE FUNCTION data.task_note(w uuid,ref uuid,step_kind text,words text,choices jsonb,minutes integer,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; h record; r jobs.agent_run; prior jsonb; payload jsonb; n integer; lease bigint;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid; words:=btrim(words);
 SELECT * INTO STRICT h FROM jobs.task_holder();
 IF ref IS NULL OR idem IS NULL OR step_kind IS NULL OR step_kind NOT IN ('noted','asked') OR words IS NULL
   OR length(words) NOT BETWEEN 1 AND 500 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,ref,step_kind,words,choices);
 prior:=jobs.replay(team,h.ref,'task.note',idem,payload);
 IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('status','conflict'); END IF;
 r:=jobs.held_task(w,ref,at_ms);
 IF r.id IS NULL OR data.open_task(w,r.package_id) IS NOT TRUE THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'='same' THEN RETURN jsonb_build_object('status','same','leaseUntil',r.lease_until); END IF;
 n:=data.write_step(w,r.package_id,h.ref,step_kind,words,NULL,NULL,r.id,r.provider,r.model,NULL,at_ms,NULL,choices);
 IF n IS NULL THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 lease:=greatest(r.lease_until,jobs.task_lease(h.until,minutes,at_ms));
 UPDATE jobs.agent_run SET lease_until=lease WHERE id=r.id;
 PERFORM jobs.remember(team,h.ref,'task.note',idem,payload,r.id);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','added','seq',n,'leaseUntil',lease);
END $$;
CREATE FUNCTION data.task_release(w uuid,held uuid,words text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 r:=jobs.held_task(w,held,at_ms);
 IF r.id IS NOT NULL THEN
   PERFORM jobs.close_proposer_run(r,'released',words,at_ms);
   RETURN jsonb_build_object('status','released');
 END IF;
 RETURN jsonb_build_object('status',CASE WHEN EXISTS(SELECT FROM jobs.agent_run x JOIN jobs.task_holder() h ON h.ref=x.actor
   WHERE x.workspace_id=w AND held IN (x.id,x.package_id) AND x.runner='connection') THEN 'same' ELSE 'not_found' END);
END $$;
CREATE FUNCTION data.task_claims(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',r.package_id,'runId',r.id,'leaseUntil',r.lease_until,
   'claimedAt',r.created_at) ORDER BY r.lease_until,r.id)
  FROM jobs.agent_run r JOIN jobs.task_holder() h ON h.ref=r.actor
  WHERE r.workspace_id=w AND r.runner='connection' AND r.state='claimed'
   AND r.lease_until>extract(epoch FROM clock_timestamp())*1000),'[]'::jsonb);
END $$;

-- The five kinds of result share one body: steps or findings, pages, and where the change can be seen.
CREATE FUNCTION data.task_binding(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT b FROM app.repository_binding(w) b WHERE b->>'access' IN ('pull_request','merge') AND b->>'organizationId'=app.config('org')
$$;
-- Which project is connected, for everyone who reads the tasks. NULL without one.
CREATE FUNCTION data.site_project(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN (SELECT jsonb_build_object('owner',b->'owner','repo',b->'repo','baseBranch',b->'baseBranch','root',b->'root','access',b->'access')
   FROM app.repository_binding(w) b WHERE b IS NOT NULL);
END $$;
-- The connected project, for the connection that holds one of the tasks.
CREATE FUNCTION data.task_project(w uuid,ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; binding jsonb;
BEGIN
 PERFORM app.lock_module(w,'agents');
 r:=jobs.held_task(w,ref,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 IF r.id IS NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 binding:=data.task_binding(w);
 IF binding IS NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
 RETURN jsonb_build_object('status','ready','packageId',r.package_id,'connection',binding);
END $$;
-- Files and preview of a result nobody can approve any more.
CREATE FUNCTION data.drop_change(w uuid,proposal uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.change_files WHERE workspace_id=w AND proposal_id=proposal;
 UPDATE data.repository_publication SET state='stale' WHERE workspace_id=w AND proposal_id=proposal AND state='review';
$$;
CREATE FUNCTION data.valid_result(source_kind text,i jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(source_kind IN ('instruction','research','artifact','pull_request','implemented')
  AND data.valid_instruction((i-'url'-'commit')||CASE WHEN i->'steps'='[]'::jsonb AND source_kind NOT IN ('instruction','research')
    THEN '{"steps":["-"]}'::jsonb ELSE '{}'::jsonb END)
  AND (i->'url' IS NULL OR (jsonb_typeof(i->'url')='string' AND length(i->>'url')<=1024 AND i->>'url' ~ '^https://[^/[:space:]]+/[^[:space:]]*$'))
  AND (i->'commit' IS NULL OR (jsonb_typeof(i->'commit')='string' AND i->>'commit' ~ '^[0-9a-f]{7,64}$'))
  AND (source_kind<>'pull_request' OR i ? 'url'),false)
$$;
-- "expected" is the brief the connection worked from. A later instruction asks for another look.
-- "change" holds complete new files of the connected project. They wait for the same approval.
CREATE FUNCTION data.task_submit(w uuid,ref uuid,source_kind text,summary_text text,body jsonb,change jsonb,expected integer,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; h record; r jobs.agent_run; prior jsonb; payload jsonb; old data.change_proposal; made uuid:=gen_random_uuid(); v integer;
 binding jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid; summary_text:=btrim(summary_text);
 SELECT * INTO STRICT h FROM jobs.task_holder();
 IF ref IS NULL OR idem IS NULL OR summary_text IS NULL OR length(summary_text) NOT BETWEEN 1 AND 4000
   OR NOT data.valid_result(source_kind,body) OR octet_length(body::text)>32768 OR (change IS NOT NULL AND source_kind<>'instruction')
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,ref,source_kind,summary_text,body,change);
 prior:=jobs.replay(team,h.ref,'task.submit',idem,payload);
 IF prior->>'state'<>'new' THEN RETURN jsonb_build_object('status',prior->>'state','proposalId',prior->'operation'); END IF;
 r:=jobs.held_task(w,ref,at_ms);
 IF r.id IS NULL OR data.open_task(w,r.package_id) IS NOT TRUE THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,r.package_id,at_ms);
 IF v IS DISTINCT FROM expected THEN RETURN jsonb_build_object('status','outdated'); END IF;
 IF (source_kind='artifact' AND NOT body ? 'url' AND NOT EXISTS(SELECT FROM data.task_link l WHERE l.workspace_id=w AND l.package_id=r.package_id))
   OR (source_kind='implemented' AND jsonb_array_length(body->'pages')=0 AND cardinality(data.task_pages(w,r.package_id))=0)
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 IF change IS NOT NULL THEN
   binding:=data.task_binding(w);
   IF binding IS NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
 END IF;
 SELECT * INTO old FROM data.change_proposal WHERE workspace_id=w AND package_id=r.package_id AND state IN ('ready','approved') FOR UPDATE;
 IF FOUND THEN
   -- A change on its way through GitHub ends there first. An open preview of it does not count.
   IF EXISTS(SELECT FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=old.id AND x.state NOT IN ('stale','review'))
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
   UPDATE data.change_proposal SET state='superseded',superseded_by=made WHERE id=old.id;
   PERFORM data.drop_change(w,old.id);
 END IF;
 INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,grant_id,grant_client,grant_kind,
   brief_version,created_at)
 VALUES(made,w,r.package_id,r.id,source_kind,body,summary_text,'ready',h.ref,h.grant_id,h.client,h.kind,v,at_ms);
 IF change IS NOT NULL THEN
   INSERT INTO data.change_files(proposal_id,workspace_id,repository_id,base_sha,files,digest,created_at)
   VALUES(made,w,(binding->>'repositoryId')::bigint,change->>'base',change->'files',
     encode(sha256(convert_to(jsonb_build_array((binding->>'repositoryId')::bigint,change->>'base',change->'files')::text,'UTF8')),'hex'),at_ms);
 END IF;
 UPDATE jobs.agent_run SET state='completed',charged_cents=0,settled_at=at_ms,finished_at=at_ms,lease_until=NULL WHERE id=r.id;
 PERFORM data.write_step(w,r.package_id,h.ref,'submitted',summary_text,source_kind,NULL,r.id,r.provider,r.model,NULL,at_ms);
 PERFORM jobs.remember(team,h.ref,'task.submit',idem,payload,made);
 PERFORM app.changed(w);
 -- The caller checks the paths against this connection and takes everything back otherwise.
 RETURN jsonb_strip_nulls(jsonb_build_object('status','ready','proposalId',made,'connection',binding));
END $$;
-- Only the own result, and only while nobody approved it.
CREATE FUNCTION data.task_withdraw(w uuid,task uuid,proposal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.change_proposal;
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT x.* INTO c FROM data.change_proposal x JOIN jobs.task_holder() h ON h.ref=x.actor
  WHERE x.workspace_id=w AND x.package_id=task AND x.id=proposal FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF c.state='withdrawn' THEN RETURN jsonb_build_object('status','same'); END IF;
 IF c.state<>'ready' OR EXISTS(SELECT FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id AND x.state NOT IN ('stale','review'))
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 UPDATE data.change_proposal SET state='withdrawn' WHERE id=c.id;
 PERFORM data.drop_change(w,c.id);
 PERFORM data.write_step(w,task,c.actor,'withdrawn',left(c.summary,500),c.source,NULL,c.run_id,NULL,NULL,NULL,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','withdrawn');
END $$;

-- Name of what a link leads to, NULL when it no longer exists here.
CREATE FUNCTION data.link_target(w uuid,link_kind text,goal uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE link_kind
  WHEN 'list' THEN (SELECT jsonb_build_object('title',l.name) FROM data.keyword_list l WHERE l.workspace_id=w AND l.id=goal)
  WHEN 'order' THEN (SELECT jsonb_build_object('title',o.kind) FROM (
    SELECT m.kind FROM jobs.market_order m WHERE m.workspace_id=w AND m.id=goal AND m.accepted_at IS NOT NULL
    UNION ALL SELECT 'keywords' FROM jobs.keyword_order k WHERE k.workspace_id=w AND k.id=goal AND k.accepted_at IS NOT NULL
    UNION ALL SELECT 'localVolumes' FROM jobs.local_volume_order v WHERE v.workspace_id=w AND v.id=goal AND v.accepted_at IS NOT NULL
    UNION ALL SELECT c.kind FROM jobs.check_order c WHERE c.workspace_id=w AND c.id=goal AND c.accepted_at IS NOT NULL) o LIMIT 1)
  ELSE (SELECT jsonb_build_object('title',d.title,'number',d.number) FROM data.document d
    WHERE d.workspace_id=w AND d.id=goal AND (d.kind='report')=(link_kind='report')) END
$$;
CREATE FUNCTION data.task_connect(w uuid,task uuid,link_kind text,goal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; goal_card jsonb; made uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO STRICT h FROM jobs.task_holder();
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN jsonb_build_object('status','not_found'); END IF;
 goal_card:=data.link_target(w,link_kind,goal);
 IF goal_card IS NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
 SELECT id INTO made FROM data.task_link WHERE workspace_id=w AND package_id=task AND kind=link_kind AND target=goal;
 IF FOUND THEN RETURN jsonb_build_object('status','same','linkId',made); END IF;
 IF (SELECT count(*) FROM data.task_link WHERE workspace_id=w AND package_id=task)>=50
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 INSERT INTO data.task_link(workspace_id,package_id,kind,target,actor,created_at) VALUES(w,task,link_kind,goal,h.ref,at_ms) RETURNING id INTO made;
 PERFORM data.ensure_brief(w,task,at_ms);
 PERFORM data.write_step(w,task,h.ref,'linked',left(coalesce(nullif(btrim(goal_card->>'title'),''),link_kind),500),link_kind,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','added','linkId',made);
END $$;
CREATE FUNCTION data.task_disconnect(w uuid,task uuid,link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'agents');
 DELETE FROM data.task_link l USING jobs.task_holder() h WHERE l.workspace_id=w AND l.package_id=task AND l.id=link
  AND (h.grant_id IS NULL OR l.actor=h.ref);
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','removed');
END $$;

-- Pages of a task without evidence stand in its brief.
CREATE FUNCTION data.brief_pages(w uuid,task uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.impact_pages(w,ARRAY(SELECT i->>'target' FROM (SELECT b.body FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task
  ORDER BY b.version DESC LIMIT 1) x CROSS JOIN LATERAL jsonb_array_elements(x.body->'affected') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i))
$$;
-- Whether a finished crawl read one of these pages after that moment.
CREATE FUNCTION data.crawled_since(w uuid,urls text[],since bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.audit a JOIN jobs.operation j ON j.id=a.operation_id AND j.status='completed'
  JOIN data.audit_page g ON g.workspace_id=w AND g.audit_id=a.id AND g.status=200
  JOIN data.url_ref u ON u.workspace_id=w AND u.id=g.url_id
  JOIN app.workspace s ON s.id=w LEFT JOIN data.site_host o ON o.workspace_id=w AND o.id=u.host
  WHERE a.workspace_id=w AND a.checked_at>since
   AND regexp_replace(coalesce(o.name,s.domain),'^www[.]','')||u.path=ANY(
    SELECT regexp_replace(regexp_replace(x,'^https?://',''),'^www[.]','') FROM unnest(urls) x))
$$;
-- Tasks a person, an agent or a connection wrote down without stored evidence.
CREATE FUNCTION data.free_task(w uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task)
  AND NOT EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task)
  AND NOT EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=task)
  AND EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.fingerprint NOT LIKE 'company:%')
$$;
CREATE FUNCTION data.free_work(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,'createdAt',p.created_at,'decision',p.decision,'decidedAt',p.decided_at,
   'goal',b.body->'goal','rationale',b.body->'rationale','pages',to_jsonb(data.brief_pages(w,p.id)),'state',CASE
     WHEN p.decision IS NULL THEN 'open' WHEN p.decision='declined' THEN 'declined'
     WHEN c.source IN ('research','artifact') OR cardinality(data.task_pages(w,p.id))=0
       OR data.crawled_since(w,data.task_pages(w,p.id),p.decided_at) THEN 'done' ELSE 'waiting' END) ORDER BY p.created_at DESC,p.id)
  FROM (SELECT * FROM data.work_package x WHERE x.workspace_id=w AND (task IS NULL OR x.id=task) AND data.free_task(w,x.id)
    ORDER BY x.decision IS NULL DESC,x.created_at DESC,x.id LIMIT 300) p
  JOIN LATERAL (SELECT y.body FROM data.work_brief y WHERE y.workspace_id=w AND y.package_id=p.id ORDER BY y.version DESC LIMIT 1) b ON true
  LEFT JOIN data.change_proposal c ON c.workspace_id=w AND c.package_id=p.id AND c.state='approved'),'[]'::jsonb);
END $$;
-- Ten new tasks in four hours per connection. People have no such limit.
CREATE FUNCTION data.task_quota(w uuid,h_ref text,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT h_ref LIKE 'user:%' OR (SELECT count(*) FROM data.task_step t WHERE t.workspace_id=w AND t.actor=h_ref AND t.kind='created'
  AND t.at>at_ms-14400000)<10
$$;
CREATE FUNCTION data.task_create(w uuid,fingerprint_text text,body jsonb,priority_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; d data.work_dismissal; p data.work_package; task uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO STRICT h FROM jobs.task_holder();
 IF fingerprint_text IS NULL OR fingerprint_text !~ '^free:[0-9a-f]{64}$' OR priority_name IS NULL OR priority_name NOT IN ('high','normal','low')
   OR jsonb_typeof(body) IS DISTINCT FROM 'object' OR length(btrim(body->>'goal')) NOT BETWEEN 1 AND 500 OR body->>'goal' IS NULL
   OR octet_length(body::text)>60000 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 SELECT * INTO d FROM data.work_dismissal x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text AND x.revoked_at IS NULL;
 IF FOUND THEN RETURN jsonb_build_object('status','dismissed','packageId',d.package_id); END IF;
 SELECT * INTO p FROM data.work_package x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text;
 IF FOUND THEN
   RETURN jsonb_build_object('status',CASE WHEN p.decision='declined' THEN 'dismissed' ELSE 'same' END,'packageId',p.id);
 END IF;
 IF NOT data.task_quota(w,h.ref,at_ms) THEN RETURN jsonb_build_object('status','limit'); END IF;
 IF (SELECT count(*) FROM data.work_package x WHERE x.workspace_id=w AND x.decision IS NULL)>=200
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,priority)
 VALUES(w,CASE WHEN h.grant_id IS NULL THEN app.config('actor') ELSE h.ref END,fingerprint_text,at_ms,priority_name) RETURNING id INTO task;
 IF data.write_brief(w,task,'created',data.brief_default('user',at_ms)||(SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(body) e
   WHERE e.key IN ('goal','rationale','evidence','affected','acceptance','constraints','verify')),0,h.ref,at_ms) IS NULL
 THEN RAISE insufficient_privilege; END IF;
 PERFORM data.write_step(w,task,h.ref,'created',body->>'goal',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','created','packageId',task);
END $$;
-- After a task was opened from stored evidence: whether it is new, known or was removed by people. The
-- history names the connection that opened it, and its quota counts the task.
CREATE FUNCTION data.task_opened(w uuid,task uuid,ref text,priority_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; p data.work_package; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO STRICT h FROM jobs.task_holder();
 SELECT * INTO p FROM data.work_package x WHERE x.workspace_id=w AND (x.id=task OR x.fingerprint=ref);
 IF NOT FOUND OR data.withheld_work(w,p.id) THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision='declined' OR EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 THEN RETURN jsonb_build_object('status','dismissed','packageId',p.id); END IF;
 IF p.created_at<floor(extract(epoch FROM transaction_timestamp())*1000) THEN RETURN jsonb_build_object('status','same','packageId',p.id); END IF;
 IF NOT data.task_quota(w,h.ref,at_ms) THEN RETURN jsonb_build_object('status','limit'); END IF;
 UPDATE data.work_package SET priority=priority_name WHERE workspace_id=w AND id=p.id;
 IF h.grant_id IS NOT NULL THEN
   PERFORM data.ensure_brief(w,p.id,at_ms);
   PERFORM data.write_step(w,p.id,h.ref,'created','Opened from stored evidence',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 END IF;
 RETURN jsonb_build_object('status','created','packageId',p.id);
END $$;
-- Why a task from stored evidence matters, what shows it and when it is done, in the words of the audit.
-- Written once, before anybody else writes a brief, and by nobody in particular, so nobody has to
-- confirm it. It holds no goal: agents and computers may take a task that has one.
-- The task is named by its ID or by the suggestion it comes from.
CREATE FUNCTION data.describe_task(w uuid,task uuid,ref text,body jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
 task:=coalesce(task,(SELECT p.id FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=ref));
 IF jsonb_typeof(body) IS DISTINCT FROM 'object' OR octet_length(body::text)>60000 THEN RAISE insufficient_privilege; END IF;
 IF data.open_task(w,task) IS NOT TRUE OR data.free_task(w,task) IS NOT FALSE OR EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task)
 THEN RETURN false; END IF;
 RETURN data.write_brief(w,task,'created',data.brief_default(data.task_origin(w,task)->>'kind',at_ms)||(SELECT jsonb_object_agg(e.key,e.value)
   FROM jsonb_each(body) e WHERE e.key IN ('rationale','evidence','acceptance')),0,'system',at_ms) IS NOT NULL;
END $$;
-- Priority for everybody who may write, the responsible person for managers.
CREATE FUNCTION data.task_change(w uuid,task uuid,patch jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; person uuid;
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN 'not_found'; END IF;
 IF p.decision IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF patch ? 'priority' THEN UPDATE data.work_package SET priority=patch->>'priority' WHERE workspace_id=w AND id=task; END IF;
 IF patch ? 'assignee' THEN
   PERFORM data.lock_manager(w);
   person:=(patch->>'assignee')::uuid;
   IF person IS NOT NULL AND NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.id=person) THEN RETURN 'not_found'; END IF;
   IF person IS DISTINCT FROM p.assignee THEN
     UPDATE data.work_package SET assignee=person,approved_by=NULL,approved_at=NULL WHERE workspace_id=w AND id=task;
   END IF;
 END IF;
 PERFORM app.changed(w);
 RETURN 'changed';
END $$;
CREATE FUNCTION data.task_restore(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; h record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM data.lock_manager(w);
 SELECT * INTO STRICT h FROM jobs.task_holder();
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN 'not_found'; END IF;
 IF p.decision='applied' THEN RETURN 'conflict'; END IF;
 IF p.decision='declined' AND (SELECT count(*) FROM data.work_package x WHERE x.workspace_id=w AND x.decision IS NULL)>=200
 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.work_dismissal d SET revoked_at=at_ms WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL;
 IF NOT FOUND AND p.decision IS NULL THEN RETURN 'same'; END IF;
 UPDATE data.work_package SET decision=NULL,decided_at=NULL,decided_by=NULL WHERE workspace_id=w AND id=task AND decision IS NOT NULL;
 PERFORM data.ensure_brief(w,task,at_ms);
 PERFORM data.write_step(w,task,h.ref,'restored','Restored',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM app.changed(w);
 RETURN 'restored';
END $$;
-- A person marks a task without evidence as done or takes that back.
CREATE FUNCTION data.free_decide(w uuid,task uuid,done boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; h record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 SELECT * INTO STRICT h FROM jobs.task_holder();
 -- A connection reports "implemented" and waits for the approval.
 IF h.grant_id IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR NOT data.free_task(w,task) THEN RETURN 'not_found'; END IF;
 IF (p.decision IS NOT DISTINCT FROM 'applied')=done THEN RETURN 'same'; END IF;
 IF p.decision='declined' THEN RETURN 'conflict'; END IF;
 UPDATE data.work_package SET decision=CASE WHEN done THEN 'applied' END,decided_at=CASE WHEN done THEN at_ms END,
   decided_by=CASE WHEN done THEN app.config('actor') END WHERE workspace_id=w AND id=task;
 PERFORM data.write_step(w,task,h.ref,'decided',CASE WHEN done THEN 'Marked as done' ELSE 'Opened again' END,NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM app.changed(w);
 RETURN 'changed';
END $$;

-- The next finished crawl checks every implemented finding by itself. Only a clear answer is kept, so an
-- incomparable crawl leaves the task waiting.
CREATE FUNCTION data.recheck_task(w uuid,task uuid,a data.audit) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE last text; result text;
BEGIN
 IF NOT EXISTS(SELECT FROM data.work_package p JOIN data.evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline
   WHERE p.workspace_id=w AND p.id=task AND p.decision='applied' AND p.decided_at<a.checked_at AND e.snapshot IS NOT NULL
    AND e.checked_at<a.checked_at AND e.expires_at>extract(epoch FROM statement_timestamp())*1000)
  OR (SELECT count(*)>=33 OR bool_or(e.audit_id=a.id) FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task)
 THEN RETURN NULL; END IF;
 SELECT e.outcome INTO last FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND NOT e.baseline ORDER BY e.checked_at DESC LIMIT 1;
 IF last='fixed' THEN RETURN last; END IF;
 BEGIN
   PERFORM data.follow_up(w,task,a);
   SELECT e.outcome INTO result FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.audit_id=a.id AND NOT e.baseline;
   IF result IS NULL OR result NOT IN ('fixed','still_present') OR result IS NOT DISTINCT FROM last THEN RAISE SQLSTATE 'CF012'; END IF;
 EXCEPTION WHEN SQLSTATE 'CF012' OR insufficient_privilege OR no_data_found THEN RETURN last;
 END;
 PERFORM data.ensure_brief(w,task,a.checked_at);
 PERFORM data.write_step(w,task,'source:site_audit','checked','Checked by the next crawl',result,NULL,NULL,NULL,NULL,NULL,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 RETURN result;
END $$;
CREATE FUNCTION data.recheck_tasks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit; task uuid;
BEGIN
 SELECT * INTO a FROM data.audit x WHERE x.workspace_id=NEW.workspace_id AND x.id=NEW.result_id;
 IF FOUND THEN
   FOR task IN SELECT p.id FROM data.work_package p WHERE p.workspace_id=NEW.workspace_id AND p.decision='applied'
     AND p.decided_at<a.checked_at ORDER BY p.decided_at DESC,p.id LIMIT 300 LOOP
     PERFORM data.recheck_task(NEW.workspace_id,task,a);
   END LOOP;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER recheck_tasks AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.status='completed' AND OLD.status<>'completed') EXECUTE FUNCTION data.recheck_tasks();
CREATE FUNCTION data.latest_recheck(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit;
BEGIN
 SELECT x.* INTO a FROM data.audit x JOIN jobs.operation j ON j.id=x.operation_id AND j.status='completed'
  JOIN data.work_package p ON p.workspace_id=w AND p.id=task AND p.decision='applied'
  WHERE x.workspace_id=w AND x.checked_at>p.decided_at ORDER BY x.checked_at DESC,x.id LIMIT 1;
 RETURN CASE WHEN FOUND THEN data.recheck_task(w,task,a) END;
END $$;
-- Runs of a website by state, agent, task and time, the newest first.
CREATE FUNCTION jobs.find_agent_runs(w uuid,wanted jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE costs boolean:=app.agent_costs(data.agent_team(w,false),app.config('actor'));
BEGIN
 RETURN jsonb_build_object('costs',costs,'runs',coalesce((SELECT jsonb_agg(jobs.run_card(r,costs) ORDER BY r.created_at DESC,r.id)
   FROM (SELECT * FROM jobs.agent_run r WHERE r.workspace_id=w
     AND (wanted->>'run' IS NULL OR r.id=(wanted->>'run')::uuid)
     AND (wanted->'states' IS NULL OR wanted->'states' ? r.state)
     AND (wanted->>'agent' IS NULL OR r.agent_id=(wanted->>'agent')::uuid)
     AND (wanted->>'packageId' IS NULL OR r.package_id=(wanted->>'packageId')::uuid)
     AND r.created_at BETWEEN coalesce((wanted->>'from')::bigint,0) AND coalesce((wanted->>'to')::bigint,9007199254740991)
     AND (wanted->>'beforeAt' IS NULL OR r.created_at<(wanted->>'beforeAt')::bigint
       OR (r.created_at=(wanted->>'beforeAt')::bigint AND r.id>(wanted->>'beforeId')::uuid))
     ORDER BY r.created_at DESC,r.id LIMIT least((wanted->>'limit')::integer,201)) r),'[]'::jsonb));
END $$;
-- The same on request, with crawls that are already stored.
CREATE FUNCTION data.task_check(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN 'not_found'; END IF;
 result:=data.latest_recheck(w,task);
 IF result IS NULL THEN RETURN 'waiting'; END IF;
 PERFORM app.changed(w);
 RETURN result;
END $$;

-- An ended connection gives its tasks back at once.
CREATE FUNCTION jobs.end_connection_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 FOR r IN SELECT * FROM jobs.agent_run x WHERE x.actor='proposer:'||NEW.id AND x.runner='connection' AND x.state='claimed' ORDER BY x.id FOR UPDATE LOOP
   PERFORM jobs.close_proposer_run(r,'revoked','Permission revoked',floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER connection_ended AFTER UPDATE OF revoked ON app.access_grant FOR EACH ROW
 WHEN (NEW.revoked AND NOT OLD.revoked) EXECUTE FUNCTION jobs.end_connection_runs();

-- Agents of the website with what decides their next start, for people and connections alike.
CREATE FUNCTION data.site_agents(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false);
BEGIN
 RETURN jsonb_build_object('timeZone',(SELECT o.time_zone FROM app.organization o WHERE o.id=team),
  'automaticStarts',coalesce(app.agent_source()='own_key',false) AND billing.test_profile() AND jobs.platform_environment(team),
  'agents',coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',a.id,'type',a.type,'name',a.name,'state',a.state,'pace',a.pace,
    'createdAt',a.created_at,'lastRunAt',(SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id)) ORDER BY a.created_at,a.id)
   FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed' AND (a.workspace_id IS NULL OR a.workspace_id=w)),'[]'::jsonb));
END $$;
-- Findings from stored rankings, competitors, links and the own profile that are no tasks yet.
CREATE FUNCTION data.task_suggestions(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('ref',c.fingerprint,'checkedAt',c.checked_at,'finding',c.snapshot))
  FROM data.data_candidates(w,(SELECT s.domain FROM app.workspace s WHERE s.id=w),floor(extract(epoch FROM clock_timestamp())*1000)::bigint) c
  WHERE app.module_site(data.data_feature(c.source),false) IS NOT DISTINCT FROM w
   AND NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint)
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=c.fingerprint AND d.revoked_at IS NULL)),'[]'::jsonb);
END $$;

-- What a person confirmed about the business.
CREATE FUNCTION data.company_card(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version',d.version,'brand',d.body->'brand','audience',d.body->'audience','offer',d.body->'offer','tone',d.body->'tone')
 FROM data.company_ready(w) d WHERE d.kind='profile' AND data.company_available(w) LIMIT 1
$$;
CREATE OR REPLACE FUNCTION data.proposer_company(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.proposer_grant(w);
 RETURN data.company_card(w);
END $$;
CREATE FUNCTION data.task_company(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN data.company_card(w);
END $$;

-- What needs a person or went wrong since a moment. Notification rules read it inside the database.
CREATE FUNCTION data.action_events(w uuid,since bigint,size integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',e.kind,'at',e.at,'packageId',e.package_id,'number',e.number,'reference',e.reference)
   ORDER BY e.at DESC,e.reference),'[]'::jsonb) FROM (SELECT x.*,p.number FROM (
  SELECT 'result_waiting' AS kind,c.created_at AS at,c.package_id,c.id::text AS reference FROM data.change_proposal c
   WHERE c.workspace_id=w AND c.state='ready' AND c.created_at>since
  UNION ALL
  SELECT 'question_open',t.at,t.package_id,t.package_id||':'||t.seq FROM data.task_step t WHERE t.workspace_id=w AND t.at>since
   AND (t.kind='asked' OR (t.kind='waitingForUser' AND t.actor NOT LIKE 'proposer:%'))
   AND NOT EXISTS(SELECT FROM data.task_step n WHERE n.workspace_id=w AND n.package_id=t.package_id AND n.seq>t.seq AND n.actor LIKE 'user:%')
  UNION ALL
  SELECT 'run_failed',r.finished_at,r.package_id,r.id::text FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id IS NOT NULL
   AND r.state IN ('failed','timed_out','budget_exhausted','expired') AND r.finished_at>since
  UNION ALL
  SELECT 'not_live',e.checked_at,e.package_id,e.id::text FROM data.evidence e WHERE e.workspace_id=w AND e.outcome='still_present' AND e.checked_at>since
   AND NOT EXISTS(SELECT FROM data.evidence n WHERE n.workspace_id=w AND n.package_id=e.package_id AND n.checked_at>e.checked_at)
  ) x JOIN data.work_package p ON p.workspace_id=w AND p.id=x.package_id AND p.decision IS DISTINCT FROM 'declined' AND NOT data.withheld_work(w,p.id)
  ORDER BY x.at DESC,x.reference LIMIT least(size,200)) e
$$;
CREATE FUNCTION data.read_action_events(w uuid,since bigint,size integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN data.action_events(w,since,size);
END $$;

-- The step of a question carries its choices, the step of an answer the question.
DROP FUNCTION data.write_step(uuid,uuid,text,text,text,text,text,uuid,text,text,integer,bigint);
CREATE FUNCTION data.write_step(w uuid,task uuid,actor_ref text,step_kind text,summary_text text,result_text text,to_ref text,run uuid,
 provider_name text,model_name text,cost integer,at_ms bigint,reply integer DEFAULT NULL,choices jsonb DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 SELECT coalesce(max(seq),0)+1 INTO n FROM data.task_step WHERE workspace_id=w AND package_id=task;
 IF n>200 THEN RETURN NULL; END IF;
 INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,provider,model,run_id,kind,summary,result,to_actor,brief_version,cost_cents,
   reply_to,options)
 VALUES(w,task,n,at_ms,actor_ref,provider_name,model_name,run,step_kind,left(btrim(summary_text),500),left(result_text,300),to_ref,
   coalesce((SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task),0),cost,reply,choices);
 RETURN n;
END $$;
-- A question waits until a person does something. The own report of a person never answers it.
CREATE OR REPLACE FUNCTION data.task_progress(w uuid,task uuid,include_reviews boolean)
 RETURNS TABLE(package_id uuid,total bigint,handed bigint,waiting boolean,last_kind text)
LANGUAGE sql STABLE AS $$
 SELECT t.package_id,count(*),
   count(*) FILTER (WHERE t.kind='handedBack' AND t.seq>t.last_user),
   bool_or(t.seq>t.last_user AND (t.kind='asked' OR ((t.kind='waitingForUser' OR (t.kind='submitted' AND t.seq>t.last_withdrawn))
     AND (include_reviews OR t.actor NOT LIKE 'proposer:%')))),
   (array_agg(t.kind ORDER BY t.seq DESC))[1]
 FROM (
   SELECT s.package_id,s.seq,s.kind,s.actor,
     coalesce(max(s.seq) FILTER (WHERE s.actor LIKE 'user:%' AND s.kind NOT IN ('claimed','noted','asked','submitted','withdrawn','linked'))
       OVER (PARTITION BY s.package_id),0) AS last_user,
     coalesce(max(s.seq) FILTER (WHERE s.kind='withdrawn') OVER (PARTITION BY s.package_id),0) AS last_withdrawn
   FROM data.task_step s WHERE s.workspace_id=w AND (task IS NULL OR s.package_id=task)
 ) t GROUP BY t.package_id
$$;
DROP FUNCTION data.task_instruct(uuid,uuid,text,uuid);
CREATE FUNCTION data.task_instruct(w uuid,task uuid,words text,idem uuid,reply integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; actor_ref text; p data.work_package; v integer; b data.work_brief; body jsonb; prior jsonb; payload jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid;
 SELECT h.ref INTO STRICT actor_ref FROM jobs.task_holder() h;
 words:=btrim(words);
 IF task IS NULL OR idem IS NULL OR words IS NULL OR length(words) NOT BETWEEN 1 AND 2000 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 payload:=jsonb_build_array(w,task,words)||CASE WHEN reply IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(reply) END;
 prior:=jobs.replay(team,actor_ref,'task.instruct',idem,payload);
 IF prior->>'state'<>'new' THEN
   RETURN jsonb_build_object('status',prior->>'state','briefVersion',(SELECT max(x.version) FROM data.work_brief x
     WHERE x.workspace_id=w AND x.package_id=task AND x.reason='instruction' AND x.actor=actor_ref));
 END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 -- One answer per question, and never from the connection that asked.
 IF p.decision IS NOT NULL OR (reply IS NOT NULL AND (actor_ref NOT LIKE 'user:%' OR NOT EXISTS(SELECT FROM data.task_step t
     WHERE t.workspace_id=w AND t.package_id=task AND t.seq=reply AND t.kind='asked')
   OR EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=task AND t.reply_to=reply)))
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task AND version=v;
 IF jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>=50
    OR (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 body:=jsonb_set(b.body,'{userInstructions}',coalesce(b.body->'userInstructions','[]'::jsonb)
   ||jsonb_build_array(jsonb_build_object('text',words,'by',actor_ref,'at',at_ms)));
 v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);
 PERFORM data.write_step(w,task,actor_ref,CASE WHEN reply IS NULL THEN 'instructed' ELSE 'answered' END,words,NULL,NULL,NULL,NULL,NULL,NULL,at_ms,reply);
 PERFORM jobs.remember(team,actor_ref,'task.instruct',idem,payload,NULL);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','added','briefVersion',v);
END $$;

CREATE FUNCTION data.task_extras(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('number',p.number,'priority',p.priority,'free',data.free_task(w,task),
  'results',coalesce((SELECT jsonb_agg(jsonb_build_object('proposalId',c.id,'runId',c.run_id,'source',c.source,'state',c.state,'summary',c.summary,'actor',c.actor,
     'createdAt',c.created_at,'approvedAt',c.approved_at) ORDER BY c.created_at DESC,c.id) FROM (SELECT * FROM data.change_proposal x
     WHERE x.workspace_id=w AND x.package_id=task ORDER BY x.created_at DESC,x.id LIMIT 20) c),'[]'::jsonb),
  'links',coalesce((SELECT jsonb_agg(jsonb_build_object('linkId',l.id,'kind',l.kind,'target',l.target,'actor',l.actor,'at',l.created_at)
     ||t.found ORDER BY l.created_at,l.id) FROM data.task_link l CROSS JOIN LATERAL (SELECT data.link_target(w,l.kind,l.target) AS found) t
     WHERE l.workspace_id=w AND l.package_id=task AND t.found IS NOT NULL),'[]'::jsonb),
  'connections',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'name',coalesce(to_jsonb(g)->>'label',g.client),'person',u.name) ORDER BY g.id)
     FROM app.access_grant g JOIN auth."user" u ON u.id=g.user_id
     WHERE 'proposer:'||g.id IN (p.creator) OR 'proposer:'||g.id IN (SELECT s.actor FROM data.task_step s WHERE s.workspace_id=w AND s.package_id=task)),'[]'::jsonb))
 FROM data.work_package p WHERE p.workspace_id=w AND p.id=task
$$;

DO $$
DECLARE patch jsonb; source text; target regprocedure; part jsonb; patches jsonb:=jsonb_build_array(
 jsonb_build_array('data.step_card(data.task_step,boolean)',jsonb_build_array(
   '''costCents'',CASE WHEN costs THEN s.cost_cents END)',
   '''costCents'',CASE WHEN costs THEN s.cost_cents END)||jsonb_strip_nulls(jsonb_build_object(''replyTo'',s.reply_to,''options'',s.options))')),
 jsonb_build_array('jobs.run_card(jobs.agent_run,boolean)',jsonb_build_array(
   '''startedAt'',r.started_at,''finishedAt'',r.finished_at)',
   '''startedAt'',r.started_at,''finishedAt'',r.finished_at)||jsonb_strip_nulls(jsonb_build_object(''client'',CASE WHEN r.runner=''connection'' THEN r.grant_client END))')),
 jsonb_build_array('jobs.agent_runs(uuid,integer)',jsonb_build_array(
   'r.created_at>=week_start GROUP BY','r.created_at>=week_start AND r.agent_id IS NOT NULL GROUP BY')),
 jsonb_build_array('data.agent_maintain(bigint)',jsonb_build_array(
   'runner=''external_mcp''','runner IN (''external_mcp'',''connection'')')),
 -- A task opened through a connection was requested by it.
 jsonb_build_array('data.task_origin(uuid,uuid)',
   jsonb_build_array('THEN creator WHEN kind IS NULL THEN ''user:''||creator','THEN creator WHEN creator ~ ''^proposer:'' AND kind IS NULL THEN creator WHEN kind IS NULL THEN ''user:''||creator')),
 jsonb_build_array('data.task_record(uuid,uuid)',jsonb_build_array(
   E'RETURN jsonb_build_object(''packageId'',p.id','RETURN data.task_extras(w,task)||jsonb_build_object(''packageId'',p.id')),
 jsonb_build_array('data.task_overlay(uuid)',jsonb_build_array(
   E'jsonb_agg(jsonb_build_object(''packageId'',p.id,',
   E'jsonb_agg(jsonb_build_object(''packageId'',p.id,''number'',p.number,''priority'',p.priority,''assigneeId'',p.assignee,\n     ''implemented'',EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state=''approved'' AND c.source=''implemented''),\n     ''briefed'',coalesce(b.actor<>''system'',false),\n     ''changedAt'',greatest(p.created_at,p.decided_at,p.approved_at,(SELECT max(t.at) FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id)),')),
 jsonb_build_array('data.task_pages(uuid,uuid)',jsonb_build_array(
   E'AND e.baseline AND e.snapshot->>''url'' IS NOT NULL))\n',
   E'AND e.baseline AND e.snapshot->>''url'' IS NOT NULL))\n   UNION ALL\n   SELECT 5,data.brief_pages(w,task)\n')),
 -- Findings and drafts change no page, so nothing starts to be measured.
 jsonb_build_array('data.work_live()',jsonb_build_array(
   'IF publication.state IS NULL OR publication.state=''verified'' THEN',
   E'IF (publication.state IS NULL OR publication.state=''verified'') AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=NEW.workspace_id\n     AND c.package_id=NEW.id AND c.state=''approved'' AND c.source IN (''research'',''artifact'')) THEN')),
 jsonb_build_array('data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint)',jsonb_build_array(
   'c.source<>''instruction'' OR ',''),jsonb_build_array('rev IS NULL OR p.decision IS NOT NULL OR','rev IS NULL OR (p.decision IS NOT NULL AND c.state<>''approved'') OR')),
 jsonb_build_array('data.apply_task_approval(uuid,uuid,text)',jsonb_build_array(
   E'''Result approved'',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);\n',
   E'''Result approved'',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);\n   -- "Implemented" counts from the report on. A crawl afterwards has to confirm it.\n'
   || E'   IF proposal.source=''implemented'' OR (proposal.source IN (''research'',''artifact'') AND data.free_task(w,task)) THEN\n'
   || E'     UPDATE data.work_package SET decision=''applied'',decided_at=CASE WHEN proposal.source=''implemented'' THEN proposal.created_at ELSE at_ms END,\n'
   || E'       decided_by=app.config(''actor'') WHERE workspace_id=w AND id=task;\n     PERFORM data.latest_recheck(w,task);\n   END IF;\n')),
 jsonb_build_array('data.dismiss_work(uuid,uuid,text,text,uuid)',
   jsonb_build_array('PERFORM app.lock_management(w,false);','PERFORM data.lock_manager(w);'),
   jsonb_build_array('actor_ref:=''user:''||who;','SELECT h.ref INTO STRICT actor_ref FROM jobs.task_holder() h;')),
 -- Agents that start by themselves take the most urgent task first.
 jsonb_build_array('jobs.start_candidate(app.agent,uuid,bigint)',jsonb_build_array('ORDER BY p.created_at,p.id LIMIT 1','ORDER BY array_position(''{high,normal,low}''::text[],p.priority),p.created_at,p.id LIMIT 1')),
 jsonb_build_array('data.proposer_pull(uuid,text,text,uuid,text,uuid)',jsonb_build_array('ORDER BY p.created_at,p.id LIMIT 1','ORDER BY array_position(''{high,normal,low}''::text[],p.priority),p.created_at,p.id LIMIT 1')),
 jsonb_build_array('jobs.computer_admit(boolean,text,text,bigint)',jsonb_build_array('ORDER BY p.created_at,p.id LIMIT 1','ORDER BY array_position(''{high,normal,low}''::text[],p.priority),p.created_at,p.id LIMIT 1')),
 -- The module decides who reads and writes here, for people and connections alike.
 jsonb_build_array('data.change_data_work(uuid,uuid,text,integer)',jsonb_build_array(
   'IF session_user<>''cf_app'' OR app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''','IF session_user<>''cf_app''')),
 jsonb_build_array('data.stop_task(uuid,uuid)',jsonb_build_array(
   E' IF app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session'' THEN RAISE insufficient_privilege; END IF;\n','')),
 jsonb_build_array('data.read_data_work(uuid,uuid)',jsonb_build_array(
   ' AND app.config(''credential'')::jsonb->>''kind''=''session''','')),
 jsonb_build_array('data.project_work_context(uuid,uuid)',jsonb_build_array(
   'AND (b.id IS NULL OR b.binding=',
   'AND (b.id IS NOT NULL OR EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=p.id)) AND (b.id IS NULL OR b.binding='),
   jsonb_build_array(
   'app.config(''credential'')::jsonb->>''kind''=''session''','(app.config(''credential'')::jsonb->>''kind''=''session'' OR app.module_site(''agents'',false)=w)')),
 jsonb_build_array('data.publications(uuid,uuid)',jsonb_build_array(
   'app.config(''credential'')::jsonb->>''kind''=''session''','(app.config(''credential'')::jsonb->>''kind''=''session'' OR app.module_site(''agents'',false)=w)')),
 jsonb_build_array('data.work_team(uuid)',
   jsonb_build_array('app.config(''credential'')::jsonb->>''kind''=''session''','(app.config(''credential'')::jsonb->>''kind''=''session'' OR app.module_site(''agents'',false)=w)'),
   jsonb_build_array('app.preferences(w)->>''canManage''=''true''','(app.preferences(w)->>''canManage''=''true'' OR app.config(''credential'')::jsonb->>''kind''<>''session'')')));
BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;
-- One finding, or several, or all of them.
DROP FUNCTION data.derive_data_work(uuid);
CREATE FUNCTION data.derive_data_work(w uuid,refs text[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; moment bigint; made integer:=0; room integer; c record; task uuid;
BEGIN
 PERFORM data.lock_site(w);
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 room:=200-(SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL);
 FOR c IN SELECT * FROM data.data_candidates(w,site.domain,moment) LOOP
   EXIT WHEN room<=0;
   CONTINUE WHEN c.fingerprint<>ALL(refs) OR app.module_site(data.data_feature(c.source),true) IS DISTINCT FROM w
     OR EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint);
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),c.fingerprint,moment) RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,c.source,true,c.checked_at,data.expiry(c.checked_at),'baseline',c.keyword_id,c.document_id,c.snapshot);
   made:=made+1; room:=room-1;
 END LOOP;
 IF made>0 THEN PERFORM app.changed(w); END IF;
 RETURN made;
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['jobs.task_holder()','jobs.task_lease(bigint,integer,bigint)','data.lock_manager(uuid)','data.open_task(uuid,uuid)',
  'jobs.held_task(uuid,uuid,bigint)','data.task_binding(uuid)','data.drop_change(uuid,uuid)','data.valid_result(text,jsonb)','data.link_target(uuid,text,uuid)','data.brief_pages(uuid,uuid)',
  'data.crawled_since(uuid,text[],bigint)','data.free_task(uuid,uuid)','data.task_quota(uuid,text,bigint)','data.recheck_task(uuid,uuid,data.audit)',
  'data.recheck_tasks()','data.latest_recheck(uuid,uuid)','jobs.end_connection_runs()','data.action_events(uuid,bigint,integer)',
  'data.write_step(uuid,uuid,text,text,text,text,text,uuid,text,text,integer,bigint,integer,jsonb)','data.task_extras(uuid,uuid)','data.company_card(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
 END LOOP;
 FOREACH f IN ARRAY ARRAY['data.task_claim(uuid,uuid,text,text,integer,uuid)','data.task_note(uuid,uuid,text,text,jsonb,integer,uuid)',
  'data.task_release(uuid,uuid,text)','data.task_claims(uuid)','data.site_project(uuid)','data.task_project(uuid,uuid)','data.task_submit(uuid,uuid,text,text,jsonb,jsonb,integer,uuid)',
  'data.task_withdraw(uuid,uuid,uuid)','data.task_connect(uuid,uuid,text,uuid)','data.task_disconnect(uuid,uuid,uuid)','data.free_work(uuid,uuid)',
  'data.task_create(uuid,text,jsonb,text)','data.task_opened(uuid,uuid,text,text)','data.describe_task(uuid,uuid,text,jsonb)','data.task_change(uuid,uuid,jsonb)','data.task_restore(uuid,uuid)',
  'jobs.find_agent_runs(uuid,jsonb)','data.free_decide(uuid,uuid,boolean)','data.task_check(uuid,uuid)','data.site_agents(uuid)','data.task_suggestions(uuid)','data.task_company(uuid)',
  'data.read_action_events(uuid,bigint,integer)','data.task_instruct(uuid,uuid,text,uuid,integer)','data.derive_data_work(uuid,text[])'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_app',f);
 END LOOP;
END $$;
