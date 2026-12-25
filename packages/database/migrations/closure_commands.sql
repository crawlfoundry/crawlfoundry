-- Commands for archive, trash and restore. Only with a session in the browser.
-- Keys, MCP and agents never get through here.

-- Reads the session itself, because app.identity() no longer knows a scheduled account.
CREATE FUNCTION app.closure_actor() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s."userId" FROM auth.session s CROSS JOIN (SELECT app.config('credential')::jsonb AS v) c
 WHERE session_user='cf_app' AND app.ready() AND c.v->>'kind'='session' AND c.v->>'sessionId'=s.id
   AND c.v->>'subject'=s."userId" AND s."expiresAt">clock_timestamp() AND app.account_open(s."userId")
   AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;

-- The server checked the password against exactly this hash. A changed one voids the proof.
CREATE FUNCTION app.closure_proof(who text,proof text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM auth.account a WHERE a."userId"=who AND a."providerId"='credential' AND a."accountId"=who AND a.password=proof)
$$;

-- A date is only named while the final deletion really comes.
CREATE FUNCTION app.closure_due(at bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT CASE WHEN app.erasure_open() THEN $1 END $$;

-- Who may do what. Archive: also members who manage exactly this target. Delete: owners and admins.
-- Only its owner closes the organization itself.
CREATE FUNCTION app.closure_right(m app.membership,kind text,target uuid,erasing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(m.active AND CASE WHEN $2='organization' THEN m.role='owner' AND $3=m.organization_id
   WHEN $2 NOT IN ('site','customer') THEN false
   WHEN m.role IN ('owner','admin') THEN true
   WHEN erasing OR m.level<>'manage' THEN false
   ELSE m.scope='all' OR EXISTS(SELECT FROM app.assignment a WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id
     AND ((m.scope='customer' AND ($2='customer' AND a.target=$3 OR $2='site' AND a.target=
         (SELECT w.customer_id FROM app.workspace w WHERE w.id=$3 AND w.organization_id=m.organization_id)))
       OR (m.scope='site' AND $2='site' AND a.target=$3))) END,false)
$$;

-- Domain or name as typed for confirmation. NULL if the target is not part of this organization.
CREATE FUNCTION app.closure_label(team uuid,kind text,target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE $2 WHEN 'site' THEN (SELECT w.domain FROM app.workspace w WHERE w.id=$3 AND w.organization_id=team)
   WHEN 'customer' THEN (SELECT c.name FROM app.customer c WHERE c.id=$3 AND c.organization_id=team)
   WHEN 'organization' THEN (SELECT o.name FROM app.organization o WHERE o.id=$3 AND o.id=team) END
$$;

-- Stops and counts everything that costs money or runs by itself. Purchases no supplier has yet end
-- through the existing cancellations, their reservation is free at once. Runs before the closure is
-- entered, because those cancellations check write access themselves.
CREATE FUNCTION app.closure_stop(w uuid,who text,final boolean,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s record; r jobs.agent_run; entry uuid; answer jsonb; n integer; result jsonb:='{}';
 keys constant text[]:=ARRAY['site','org','actor','stamp','action']; before text[]; i integer;
BEGIN
 SELECT x.org,x.stamp INTO s FROM app.sites(w) x WHERE x.site=w AND x.writable;
 IF FOUND THEN
   before:=ARRAY(SELECT coalesce(app.config(k),'') FROM unnest(keys) WITH ORDINALITY u(k,o) ORDER BY o);
   PERFORM set_config('cf.site',w::text,true),set_config('cf.org',s.org::text,true),set_config('cf.actor',who,true),
     set_config('cf.stamp',s.stamp,true),set_config('cf.action','start',true);
   n:=0;
   FOR entry IN SELECT id FROM jobs.market_order WHERE workspace_id=w AND accepted_at IS NOT NULL AND sent_at IS NULL
     AND settled_at IS NULL ORDER BY id LOOP
     answer:=jobs.cancel_market(w,entry); n:=n+(answer->>'state' IS NOT DISTINCT FROM 'cancelled')::integer;
   END LOOP;
   FOR entry IN SELECT id FROM jobs.keyword_order WHERE workspace_id=w AND accepted_at IS NOT NULL AND sent_at IS NULL
     AND settled_at IS NULL ORDER BY id LOOP
     answer:=jobs.cancel_keyword_order(w,entry); n:=n+(answer->>'state' IS NOT DISTINCT FROM 'cancelled')::integer;
   END LOOP;
   FOR entry IN SELECT id FROM jobs.local_volume_order WHERE workspace_id=w AND accepted_at IS NOT NULL AND sent_at IS NULL
     AND settled_at IS NULL ORDER BY id LOOP
     answer:=jobs.cancel_local_volume(w,entry); n:=n+(answer->>'state' IS NOT DISTINCT FROM 'cancelled')::integer;
   END LOOP;
   FOR entry IN SELECT id FROM data.discovery_task WHERE workspace_id=w AND state IN ('queued','running') ORDER BY id LOOP
     answer:=data.cancel_discovery(w,entry); n:=n+(answer->>'state' IS NOT DISTINCT FROM 'cancelled')::integer;
   END LOOP;
   -- A running crawl ends at the next stop of the worker. A job with an open intent ends itself there.
   FOR entry IN SELECT j.id FROM jobs.operation j WHERE j.workspace_id=w AND j.cancel_requested_at IS NULL
     AND (j.status IN ('running','acceptance_unknown') OR (j.status='queued'
       AND NOT EXISTS(SELECT FROM jobs.intent x WHERE x.operation_id=j.id))) ORDER BY j.id LOOP
     PERFORM jobs.cancel_audit(w,entry); n:=n+1;
   END LOOP;
   result:=result||jsonb_build_object('orders',n);
   -- Like data.stop_task, for every task of the website.
   WITH gone AS (UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE workspace_id=w AND state='open' RETURNING id)
     UPDATE jobs.agent_start x SET outcome='stopped',checked_at=at_ms FROM gone WHERE x.wake_id=gone.id;
   FOR r IN SELECT * FROM jobs.agent_run WHERE workspace_id=w AND settled_at IS NULL
     AND state IN ('queued','running','claimed') ORDER BY created_at,id FOR UPDATE LOOP
     IF r.state='claimed' THEN PERFORM jobs.close_proposer_run(r,'cancelled','Stopped',at_ms);
     ELSE INSERT INTO jobs.agent_stop(run_id,requested_by,requested_at) VALUES(r.id,'user:'||who,at_ms) ON CONFLICT DO NOTHING; END IF;
   END LOOP;
   FOR i IN 1..cardinality(keys) LOOP PERFORM set_config('cf.'||keys[i],before[i],true); END LOOP;
 END IF;

 -- Schedules stay paused and need a new consent after restoring.
 UPDATE jobs.automation_schedule SET state='paused',next_run_at=NULL,consent=consent+1,updated_at=at_ms WHERE workspace_id=w AND state='active';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('schedules',n);
 UPDATE jobs.rank_campaign SET state='paused',reason=NULL,next_at=NULL,consent=gen_random_uuid(),version=version+1 WHERE workspace_id=w AND state='active';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('rankings',n);
 UPDATE jobs.area_schedule SET state='paused',reason=NULL,next_at=NULL,version=version+1,updated_at=at_ms WHERE workspace_id=w AND state='active';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('areas',n);
 UPDATE jobs.market_series SET state='paused',reason=NULL,next_at=NULL,consent=gen_random_uuid(),version=version+1 WHERE workspace_id=w AND state='active';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('series',n);
 UPDATE data.visibility_plan SET version=gen_random_uuid(),remaining=0,next_at=NULL WHERE workspace_id=w AND remaining>0;
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('visibility',n);
 UPDATE jobs.visibility_ask a SET state='not_asked',touched_at=at_ms FROM jobs.visibility_batch b
   WHERE b.id=a.run_id AND b.workspace_id=w AND b.state='running' AND a.state='waiting';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('questions',n);
 UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1 WHERE workspace_id=w AND state='active';
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('agents',n);
 -- A planned public crawl has no pause. Its end also ends the open dates.
 UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
   WHERE workspace_id=w AND revoked_at IS NULL AND cadence IS NOT NULL;
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('crawls',n);
 UPDATE jobs.check_order SET stopped_at=at_ms WHERE workspace_id=w AND state='accepted' AND stopped_at IS NULL;
 GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('checks',n);
 DELETE FROM app.google_request WHERE workspace_id=w;

 -- Deleting withdraws every access from outside. Restoring does not bring links and keys back.
 IF final THEN
   UPDATE app.public_report_link SET revoked_at=at_ms WHERE workspace_id=w AND revoked_at IS NULL;
   GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('links',n);
   UPDATE app.access_grant SET revoked=true WHERE workspace_id=w AND NOT revoked;
   GET DIAGNOSTICS n=ROW_COUNT; result:=result||jsonb_build_object('keys',n);
   DELETE FROM app.report_release WHERE workspace_id=w;
   DELETE FROM app.repository_invite WHERE workspace_id=w;
   DELETE FROM app.invitation v WHERE v.permission->>'scope'='site' AND v.permission->'targets'=jsonb_build_array(w::text);
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 RETURN result;
END $$;

-- cmd: action (archive, delete, restore, purge), kind, target, confirm, and withSites for a customer.
-- proof is the checked password hash, passed by the server as for a changed address. Only needed to
-- delete an organization.
CREATE FUNCTION app.closure_change(team uuid,expected text,version integer,cmd jsonb,proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE op text:=cmd->>'action'; what text:=cmd->>'kind'; goal uuid:=(cmd->>'target')::uuid; who text:=app.closure_actor();
 m app.membership; c app.closure; label text; w uuid; sites uuid[]; again uuid[]; stopped jsonb:='{}'; part jsonb; at_ms bigint;
 stale CONSTANT jsonb:='{"error":"conflict"}';
BEGIN
 IF who IS NULL OR app.person_closure(who) IS NOT NULL OR goal IS NULL OR op IS NULL OR op NOT IN ('archive','delete','restore','purge')
   OR what IS NULL OR what NOT IN ('site','customer','organization')
   OR NOT EXISTS(SELECT FROM app.membership x WHERE x.organization_id=team AND x.user_id=who AND x.active) THEN RAISE insufficient_privilege; END IF;
 -- The same order as transfer and purchase: website, modules, balance, organization.
 sites:=ARRAY(SELECT x.id FROM app.workspace x WHERE x.organization_id=team
   AND (what,goal) IN (('site',x.id),('customer',x.customer_id),('organization',x.organization_id)) ORDER BY x.id);
 FOREACH w IN ARRAY sites LOOP PERFORM pg_advisory_xact_lock(hashtextextended('site-transfer:'||w,0)); END LOOP;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 m:=app.lock_team(team,expected,version);
 IF m.user_id IS NULL THEN RETURN stale; END IF;
 IF app.closure_right(m,what,goal,op IN ('delete','purge')) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 again:=ARRAY(SELECT x.id FROM app.workspace x WHERE x.organization_id=team
   AND (what,goal) IN (('site',x.id),('customer',x.customer_id),('organization',x.organization_id)) ORDER BY x.id);
 IF again IS DISTINCT FROM sites THEN RETURN stale; END IF;
 label:=app.closure_label(team,what,goal);
 IF label IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO c FROM app.closure x WHERE x.kind=what AND x.target=goal::text FOR UPDATE;
 IF c.state IN ('erasing','erased') THEN RETURN '{"error":"not_found"}'; END IF;
 -- Only who may delete also restores from the trash.
 IF c.state='scheduled' AND app.closure_right(m,what,goal,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- If the customer or the organization is closed, it is restored there.
 IF what<>'organization' AND (app.organization_closure(team) IS NOT NULL OR (what='site' AND EXISTS(SELECT FROM app.closure x
   JOIN app.workspace s ON s.id=goal AND x.kind='customer' AND x.target=s.customer_id::text))) THEN RETURN '{"error":"closed"}'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);

 IF op='restore' THEN
   IF c.id IS NULL THEN RETURN stale; END IF;
   IF what<>'organization' AND (SELECT count(*) FROM app.workspace s WHERE s.organization_id=team AND app.closure_state(s.id) IS NULL)
     +(SELECT count(*) FROM unnest(sites) s WHERE NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='site' AND x.target=s::text AND x.id<>c.id))>100
   THEN RETURN '{"error":"limit_reached"}'; END IF;
   DELETE FROM app.closure WHERE id=c.id;
   IF what='organization' THEN
     UPDATE billing.connect_grant SET held=NULL,held_at=NULL WHERE organization_id=team AND side='cloud' AND term=2
       AND revoked_at IS NULL AND held='paused' AND held_at=c.at;
   END IF;
 ELSIF op='purge' THEN
   -- Second confirmation. It becomes final only with the next run of the worker.
   IF c.state IS DISTINCT FROM 'scheduled' OR NOT app.erasure_open() THEN RETURN stale; END IF;
   IF cmd->>'confirm' IS DISTINCT FROM label THEN RETURN '{"error":"confirm"}'; END IF;
   IF what='organization' AND app.closure_proof(who,proof) IS NOT TRUE THEN RETURN '{"error":"password"}'; END IF;
   UPDATE app.closure SET due_at=least(due_at,at_ms),actor=who WHERE id=c.id;
 ELSE
   IF c.state='scheduled' OR (op='archive' AND c.id IS NOT NULL) THEN RETURN stale; END IF;
   IF 'transfer'=ANY(app.closure_blocks(what,goal::text)) THEN RETURN '{"error":"transfer"}'; END IF;
   IF op='delete' THEN
     -- Websites only go along when chosen explicitly. Otherwise the interface removes the assignment first.
     IF what='customer' AND cardinality(sites)>0 AND cmd->'withSites' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"error":"sites"}'; END IF;
     IF cmd->>'confirm' IS DISTINCT FROM label THEN RETURN '{"error":"confirm"}'; END IF;
     IF what='organization' AND app.closure_proof(who,proof) IS NOT TRUE THEN RETURN '{"error":"password"}'; END IF;
   END IF;
   FOREACH w IN ARRAY sites LOOP
     part:=app.closure_stop(w,who,op='delete',at_ms);
     SELECT coalesce(jsonb_object_agg(k,coalesce((stopped->>k)::integer,0)+coalesce((part->>k)::integer,0)),'{}') INTO stopped
       FROM (SELECT jsonb_object_keys(stopped) UNION SELECT jsonb_object_keys(part)) u(k);
   END LOOP;
   IF what='organization' THEN
     UPDATE jobs.check_order SET stopped_at=at_ms WHERE organization_id=team AND state='accepted' AND stopped_at IS NULL;
     -- Own agents of the organization without a fixed website. Open invitations end with the deletion.
     UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1 WHERE organization_id=team AND state='active';
     UPDATE app.agent_schedule SET active=false,revision=revision+1 WHERE organization_id=team AND active;
     UPDATE billing.connect_grant SET held='paused',held_at=at_ms WHERE organization_id=team AND side='cloud' AND term=2
       AND revoked_at IS NULL AND (held IS NULL OR (held='paused' AND held_at=c.at));
     IF op='delete' THEN
       DELETE FROM app.invitation WHERE organization_id=team;
       IF EXISTS(SELECT FROM billing.checkout k WHERE k.organization_id=team AND k.provider<>'sample' AND k.paid_at IS NOT NULL
         AND billing.purchase_posts(k)) THEN
         -- If it was archived before, it opens for this one transaction. The count is kept.
         IF c.id IS NOT NULL THEN
           DELETE FROM app.closure WHERE id=c.id;
           SELECT coalesce(jsonb_object_agg(k,coalesce((c.paused->>k)::integer,0)+coalesce((stopped->>k)::integer,0)),'{}') INTO stopped
             FROM (SELECT jsonb_object_keys(c.paused) UNION SELECT jsonb_object_keys(stopped)) u(k);
         END IF;
         PERFORM billing.request_refund_rest(team);
       END IF;
     END IF;
   END IF;
   INSERT INTO app.closure AS x(kind,target,organization_id,state,actor,epoch,at,due_at,paused)
     VALUES(what,goal::text,team,CASE op WHEN 'archive' THEN 'archived' ELSE 'scheduled' END,who,app.config('epoch')::uuid,at_ms,
       CASE WHEN op='delete' THEN at_ms+2592000000 END,stopped)
   ON CONFLICT(kind,target) DO UPDATE SET state=excluded.state,actor=excluded.actor,epoch=excluded.epoch,at=excluded.at,
     due_at=excluded.due_at,released_cents=NULL,released_by=NULL,blocked=NULL,
     paused=(SELECT jsonb_object_agg(k,coalesce((x.paused->>k)::integer,0)+coalesce((excluded.paused->>k)::integer,0))
       FROM (SELECT jsonb_object_keys(x.paused) UNION SELECT jsonb_object_keys(excluded.paused)) u(k));
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=ANY(sites);
 PERFORM app.org_event(team,op||CASE what WHEN 'site' THEN 'Site' WHEN 'customer' THEN 'Customer' ELSE 'Organization' END,who,goal::text,label,NULL,NULL);
 RETURN jsonb_build_object('action',op,'dueAt',(SELECT app.closure_due(x.due_at) FROM app.closure x WHERE x.kind=what AND x.target=goal::text));
END $$;

-- Own account. During the period only keeping it is possible. The address stays taken that long.
CREATE FUNCTION app.account_closure(cmd jsonb,proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.closure_actor(); op text:=cmd->>'action'; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 c app.closure; owned uuid[];
BEGIN
 IF who IS NULL OR op IS NULL OR op NOT IN ('delete','restore') THEN RAISE insufficient_privilege; END IF;
 -- Organizations before the person, as in every command about memberships.
 PERFORM FROM app.organization o WHERE EXISTS(SELECT FROM app.membership m WHERE m.organization_id=o.id AND m.user_id=who AND m.active)
   ORDER BY o.id FOR UPDATE;
 PERFORM FROM auth."user" WHERE id=who FOR UPDATE;
 IF app.closure_actor() IS DISTINCT FROM who THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM app.closure x WHERE x.kind='person' AND x.target=who FOR UPDATE;
 IF op='restore' THEN
   IF c.state IS DISTINCT FROM 'scheduled' THEN RETURN '{"error":"conflict"}'; END IF;
   DELETE FROM app.closure WHERE id=c.id;
   INSERT INTO app.system_event(at,event,actor) VALUES(at_ms,'person_restored',who);
   RETURN '{"action":"restore"}';
 END IF;
 IF c.id IS NOT NULL THEN RETURN '{"error":"conflict"}'; END IF;
 IF EXISTS(SELECT FROM app.installation WHERE operator_id=who) THEN RETURN '{"error":"operator"}'; END IF;
 -- The entries first: nobody hands over an organization for a deletion that then fails.
 IF lower(btrim(cmd->>'confirm')) IS DISTINCT FROM (SELECT lower(u.email) FROM auth."user" u WHERE u.id=who) THEN RETURN '{"error":"confirm"}'; END IF;
 IF app.closure_proof(who,proof) IS NOT TRUE THEN RETURN '{"error":"password"}'; END IF;
 -- Every own organization is handed over before or already in the trash.
 owned:=ARRAY(SELECT m.organization_id FROM app.membership m WHERE m.user_id=who AND m.active AND m.role='owner'
   AND app.organization_closure(m.organization_id) IS DISTINCT FROM 'scheduled' ORDER BY m.organization_id);
 IF cardinality(owned)>0 THEN RETURN jsonb_build_object('error','owner','organizations',to_jsonb(owned)); END IF;
 INSERT INTO app.closure(kind,target,state,actor,epoch,at,due_at)
   VALUES('person',who,'scheduled',who,app.config('epoch')::uuid,at_ms,at_ms+2592000000);
 PERFORM app.withdraw_orders(who);
 DELETE FROM auth.session WHERE "userId"=who;
 INSERT INTO app.system_event(at,event,actor) VALUES(at_ms,'person_scheduled',who);
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('action','delete','dueAt',app.closure_due(at_ms+2592000000));
END $$;

-- Archive and trash of an organization. Only who may delete sees the trash.
CREATE FUNCTION app.closures(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH seen AS MATERIALIZED (SELECT a.site,a.customer FROM app.sites(NULL) a WHERE a.org=team)
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',c.kind,'id',c.target,'name',app.closure_label(team,c.kind,c.target::uuid),
   'state',CASE c.state WHEN 'archived' THEN 'archived' ELSE 'scheduled' END,'at',c.at,'dueAt',app.closure_due(c.due_at),'blocked',c.blocked,
   'erasing',c.state='erasing','paused',c.paused,'by',(SELECT u.name FROM auth."user" u WHERE u.id=c.actor),
   'sites',(SELECT count(*) FROM app.workspace w WHERE c.kind='customer' AND w.customer_id::text=c.target),
   'canRestore',app.closure_right(m,c.kind,c.target::uuid,c.state<>'archived'),'canErase',app.closure_right(m,c.kind,c.target::uuid,true),
   'canPurge',app.erasure_open() AND c.state='scheduled' AND app.closure_right(m,c.kind,c.target::uuid,true)) ORDER BY c.at DESC,c.id),'[]')
 FROM app.closure c JOIN app.membership m ON m.organization_id=team AND m.user_id=app.closure_actor() AND m.active
 WHERE c.organization_id=team AND c.kind IN ('site','customer','organization') AND c.state<>'erased' AND c.parent IS NULL
   AND (c.kind<>'organization' OR c.state='archived')
   AND app.person_closure(m.user_id) IS NULL AND (app.closure_right(m,c.kind,c.target::uuid,c.state<>'archived')
     -- Archived stays readable, so everybody who may read it also finds it.
     OR c.kind='organization' OR (c.state='archived' AND EXISTS(SELECT FROM seen s WHERE c.target=CASE c.kind WHEN 'site' THEN s.site ELSE s.customer END::text)))
$$;

-- What of the own directory is archived. The pages keep it out of every list and choice.
CREATE FUNCTION app.archive_scope() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH mine AS MATERIALIZED (SELECT c.kind,c.target,c.organization_id FROM app.closure c JOIN app.membership m
   ON m.organization_id=c.organization_id AND m.user_id=app.closure_actor() AND m.active WHERE c.state='archived')
 SELECT jsonb_build_object('sites',CASE WHEN EXISTS(SELECT FROM mine) THEN
     (SELECT coalesce(jsonb_agg(s.site),'[]') FROM app.sites(NULL) s WHERE app.closure_state(s.site)='archived') ELSE '[]' END,
   'organizations',(SELECT coalesce(jsonb_agg(organization_id),'[]') FROM mine WHERE kind='organization'))
$$;

-- What stands outside every page: the own account in its period and own organizations in the trash.
CREATE FUNCTION app.own_closures() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('accountClosed',app.person_closure(p.who) IS NOT NULL,'accountDueAt',app.closure_due(app.person_closure(p.who)),
   'canPurge',app.erasure_open(),'organizations',CASE WHEN app.person_closure(p.who) IS NULL THEN
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'accessRevision',app.org_stamp(m),'revision',o.revision,
     'dueAt',app.closure_due(c.due_at),'blocked',c.blocked) ORDER BY c.due_at,o.id)
     FROM app.membership m JOIN app.organization o ON o.id=m.organization_id
     JOIN app.closure c ON c.kind='organization' AND c.target=o.id::text AND c.state='scheduled'
     WHERE m.user_id=p.who AND m.active AND m.role='owner'),'[]') ELSE '[]' END)
 FROM (SELECT app.closure_actor() AS who) p WHERE p.who IS NOT NULL
$$;

-- What the dialog shows before: quantities, purchases under way with their maximum, balance and obstacles.
CREATE FUNCTION app.closure_preview(team uuid,kind text,target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH mine AS (SELECT m AS card FROM app.membership m WHERE m.organization_id=team AND m.user_id=app.closure_actor() AND m.active
     AND app.person_closure(m.user_id) IS NULL AND app.closure_right(m,$2,$3,false)),
 sites AS (SELECT w.id,w.domain FROM app.workspace w WHERE w.organization_id=team AND app.closure_state(w.id) IS DISTINCT FROM 'erased'
     AND ($2,$3) IN (('site',w.id),('customer',w.customer_id),('organization',w.organization_id))),
 sent AS (SELECT price FROM jobs.keyword_order WHERE workspace_id IN (SELECT id FROM sites) AND sent_at IS NOT NULL AND settled_at IS NULL
     UNION ALL SELECT price FROM jobs.market_order WHERE workspace_id IN (SELECT id FROM sites) AND sent_at IS NOT NULL AND settled_at IS NULL
     UNION ALL SELECT price FROM jobs.local_volume_order WHERE workspace_id IN (SELECT id FROM sites) AND sent_at IS NOT NULL AND settled_at IS NULL
     UNION ALL SELECT maximum_cents FROM jobs.area_run WHERE workspace_id IN (SELECT id FROM sites) AND state='running')
 SELECT jsonb_build_object('name',app.closure_label(team,$2,$3),'sites',(SELECT coalesce(jsonb_agg(domain ORDER BY domain),'[]') FROM sites),
   'audits',(SELECT count(*) FROM data.audit WHERE workspace_id IN (SELECT id FROM sites)),
   'pages',(SELECT coalesce(sum(pages_checked),0) FROM data.audit WHERE workspace_id IN (SELECT id FROM sites)),
   'keywords',(SELECT count(*) FROM data.keyword WHERE workspace_id IN (SELECT id FROM sites)),
   'reports',(SELECT count(*) FROM data.document d WHERE d.workspace_id IN (SELECT id FROM sites) AND d.kind='report'),
   'documents',(SELECT count(*) FROM data.document d WHERE d.workspace_id IN (SELECT id FROM sites) AND d.kind<>'report'),
   'links',(SELECT count(*) FROM app.public_report_link WHERE workspace_id IN (SELECT id FROM sites) AND revoked_at IS NULL),
   'tasks',(SELECT count(*) FROM data.work_package WHERE workspace_id IN (SELECT id FROM sites)),
   'schedules',(SELECT count(*) FROM jobs.automation_schedule WHERE workspace_id IN (SELECT id FROM sites) AND state='active'),
   'agents',(SELECT count(*) FROM app.agent a WHERE a.state='active' AND (a.workspace_id IN (SELECT id FROM sites)
     OR ($2='organization' AND a.organization_id=team))),
   'sentOrders',(SELECT count(*) FROM sent),'sentMaximumCents',(SELECT coalesce(sum(price),0) FROM sent),
   'customers',CASE WHEN $2='organization' THEN (SELECT count(*) FROM app.customer c WHERE c.organization_id=team AND c.name IS NOT NULL) END,
   'members',CASE WHEN $2='organization' THEN (SELECT count(*) FROM app.membership x WHERE x.organization_id=team AND x.active)
     WHEN $2='customer' THEN (SELECT count(*) FROM app.assignment a WHERE a.organization_id=team AND a.target=$3) END,
   'funds',CASE WHEN $2='organization' THEN (SELECT jsonb_build_object('paidCents',(r->>'paidCents')::int+(r->>'openingCents')::int,
     'giftCents',(r->>'giftCents')::int) FROM billing.reconciliation(team,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) r) END,
   'erases',app.erasure_open(),'blocks',to_jsonb(app.closure_blocks($2,$3::text)),'canErase',app.closure_right(mine.card,$2,$3,true))
 FROM mine WHERE app.closure_label(team,$2,$3) IS NOT NULL
$$;

-- The operator sees which deletion waits for purchased balance and decides about exactly this amount.
-- After a refund nothing stands in the way any more, then no release is needed.
CREATE FUNCTION app.held_closures() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'organizationId',o.id,'name',o.name,'at',c.at,'dueAt',app.closure_due(c.due_at),
   'paidCents',(r->>'paidCents')::int+(r->>'openingCents')::int,'releasedCents',c.released_cents,
   'blocks',to_jsonb(app.closure_blocks('organization',c.target))) ORDER BY c.due_at,c.id)
   FROM app.closure c JOIN app.organization o ON c.kind='organization' AND o.id::text=c.target
   CROSS JOIN LATERAL billing.reconciliation(o.id,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) r
   WHERE c.state='scheduled' AND (r->>'paidCents')::int+(r->>'openingCents')::int>0),'[]')
 WHERE app.mail_operator() IS NOT NULL
$$;
CREATE FUNCTION app.release_closure(entry uuid,cents integer,note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); team uuid; paid integer;
BEGIN
 IF note IS NULL OR length(btrim(note)) NOT BETWEEN 1 AND 500 OR cents IS NULL OR cents<1 THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO team FROM app.closure WHERE id=entry AND kind='organization' AND state='scheduled';
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 SELECT (r->>'paidCents')::int+(r->>'openingCents')::int INTO paid
   FROM billing.reconciliation(team,floor(extract(epoch FROM clock_timestamp())*1000)::bigint) r;
 IF paid IS DISTINCT FROM cents THEN RETURN 'conflict'; END IF;
 UPDATE app.closure SET released_cents=cents,released_by=who WHERE id=entry AND state='scheduled';
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM app.operator_note(gen_random_uuid(),'releaseClosure',who,NULL,team,NULL,cents||' ct: '||left(btrim(note),480));
 RETURN 'done';
END $$;
ALTER TABLE app.operator_event DROP CONSTRAINT operator_event_shape;
ALTER TABLE app.operator_event ADD CONSTRAINT operator_event_shape CHECK (at>0 AND length(reason) BETWEEN 1 AND 500
 AND (cents IS NOT NULL)=(action='credit') AND cents>0
 AND action IN ('block','unblock','endSessions','resetPassword','passwordSet','delete','invite','credit','endSession','changeEmail','releaseClosure')
 AND num_nonnulls(subject,organization_id)=1);

-- For the schedule of the worker. While the final deletion is off only receipts of a restored backup are left.
-- Websites first, then their customer or organization.
CREATE FUNCTION app.due_closures(size integer) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.id FROM app.closure c WHERE app.ready() AND (c.state='erasing' OR (c.state='scheduled' AND app.erasure_open()))
   AND c.due_at<=extract(epoch FROM statement_timestamp())*1000
 ORDER BY c.state='erasing' DESC,c.parent IS NULL,c.due_at,c.id LIMIT greatest(1,least(size,100))
$$;

-- Marks websites whose repository the GitHub service has forgotten and names the next erased ones.
CREATE FUNCTION app.erased_repositories(done uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF cardinality(done)>100 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.closure SET disconnected_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE kind='site' AND state='erased' AND disconnected_at IS NULL AND target=ANY(done::text[]);
 RETURN (SELECT coalesce(jsonb_agg(c.target),'[]') FROM (SELECT x.target FROM app.closure x
   WHERE x.kind='site' AND x.state='erased' AND x.disconnected_at IS NULL ORDER BY x.erased_at,x.id LIMIT 100) c);
END $$;

-- After restoring a backup: receipts from later erase again before anybody gets access.
CREATE FUNCTION app.repeat_erasures(receipts text[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 INSERT INTO app.closure AS x(kind,target,organization_id,state,actor,epoch,at,due_at)
   SELECT t.kind,t.target,t.team,'erasing','restore',(SELECT i.epoch FROM app.installation i),at_ms,at_ms FROM (
     SELECT 'site' AS kind,w.id::text AS target,w.organization_id AS team FROM app.workspace w
     UNION ALL SELECT 'customer',c.id::text,c.organization_id FROM app.customer c
     UNION ALL SELECT 'organization',o.id::text,o.id FROM app.organization o
     UNION ALL SELECT 'person',u.id,NULL FROM auth."user" u) t
   WHERE encode(sha256(convert_to(t.kind||':'||t.target,'UTF8')),'hex')=ANY(receipts)
 ON CONFLICT(kind,target) DO UPDATE SET state='erasing',epoch=excluded.epoch,due_at=excluded.due_at,blocked=NULL WHERE x.state<>'erased';
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;

REVOKE ALL ON FUNCTION app.closure_actor(),app.closure_proof(text,text),app.closure_right(app.membership,text,uuid,boolean),app.closure_label(uuid,text,uuid),app.closure_due(bigint),
 app.closure_stop(uuid,text,boolean,bigint),app.closure_change(uuid,text,integer,jsonb,text),app.account_closure(jsonb,text),
 app.closures(uuid),app.archive_scope(),app.own_closures(),app.closure_preview(uuid,text,uuid),app.held_closures(),
 app.release_closure(uuid,integer,text),app.erased_repositories(uuid[]),app.due_closures(integer),app.repeat_erasures(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.closure_change(uuid,text,integer,jsonb,text),app.account_closure(jsonb,text),app.closures(uuid),
 app.archive_scope(),app.own_closures(),app.closure_preview(uuid,text,uuid),app.held_closures(),app.release_closure(uuid,integer,text),
 app.erased_repositories(uuid[]) TO cf_app;
GRANT EXECUTE ON FUNCTION app.due_closures(integer) TO cf_worker;
