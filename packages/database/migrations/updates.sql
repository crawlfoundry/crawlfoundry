-- What is new since the last question, for programs nobody can call back, and what waits for a person.
-- Finished runs come from the list of runs. Keys order entries of the same moment.

-- Done by the reader, or by a connected agent in their name.
CREATE FUNCTION app.reader_acted(who text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT who='user:'||app.config('actor') OR who LIKE 'proposer:%' AND EXISTS(SELECT FROM app.access_grant g
  WHERE g.user_id=app.config('actor') AND who='proposer:'||g.id)
$$;
-- Steps of tasks and messages to the reader on one website, oldest first.
CREATE FUNCTION app.site_events(w uuid,after_at bigint,after_id text,until_ms bigint,size integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE me text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(e.body||jsonb_build_object('kind',e.kind,'at',e.at,'id',e.id,'workspaceId',w) ORDER BY e.at,e.id) FROM (
  SELECT * FROM (
   SELECT t.at,concat(t.package_id,':',lpad(t.seq::text,3,'0')) COLLATE "C" AS id,'task' AS kind,
    jsonb_build_object('taskId',t.package_id,'number',p.number,'step',t.kind,'summary',t.summary,'mine',app.reader_acted(t.actor)) AS body
   FROM data.task_step t JOIN data.work_package p ON p.workspace_id=w AND p.id=t.package_id
   WHERE t.workspace_id=w AND t.at BETWEEN after_at AND until_ms AND app.module_site('agents',false)=w
   UNION ALL
   SELECT n.created_at,n.id::text,'notification',
    jsonb_build_object('scheduleId',n.schedule_id,'event',n.event,'title',n.title,'message',n.message)
   FROM app.automation_notification n WHERE n.workspace_id=w AND n.organization_id=app.config('org')::uuid
    AND n.recipient_user_id=me AND n.created_at BETWEEN after_at AND until_ms) x
  WHERE (x.at,x.id)>(after_at,after_id) AND x.at<until_ms ORDER BY x.at,x.id LIMIT least(size,201)) e),'[]');
END $$;

-- Requests between people of an organization that concern the reader: to decide, or asked by them.
CREATE FUNCTION app.reader_requests(team uuid) RETURNS TABLE(request app.access_request,mine boolean,person text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r,r.requester_id=m.user_id,CASE WHEN r.requester_id=m.user_id THEN coalesce(d.name,a.name) ELSE u.name END
 FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=team AND m.active
 JOIN app.access_request r ON r.organization_id=team
 JOIN app.membership q ON q.user_id=r.requester_id AND q.organization_id=team AND q.active
 JOIN auth."user" u ON u.id=r.requester_id JOIN auth."user" a ON a.id=r.approver_id LEFT JOIN auth."user" d ON d.id=r.decided_by
 WHERE app.org_info(team) IS NOT NULL AND (r.requester_id=m.user_id OR CASE WHEN r.kind='spending' THEN app.spending_decider(m,q)
  ELSE app.request_decider(m,q,r.kind,r.target_id,r.level) END)
$$;
CREATE FUNCTION app.organization_events(team uuid,after_at bigint,after_id text,until_ms bigint,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind','approval','at',e.at,'id',e.id,'state',e.state,'mine',e.mine,'person',e.person,
   'workspaceId',CASE WHEN (e.r).kind='site' THEN (e.r).target_id END,'requestId',(e.r).id,
   'ask',CASE WHEN (e.r).kind='spending' THEN 'spending' ELSE 'access' END,'amountCents',(e.r).amount_cents,
   'reason',CASE e.state WHEN 'open' THEN (e.r).reason ELSE (e.r).decision_reason END) ORDER BY e.at,e.id),'[]')
 FROM (SELECT x.request AS r,x.mine,x.person,v.* FROM app.reader_requests(team) x CROSS JOIN LATERAL (VALUES
    -- Somebody asks the reader. Asking again shows it again.
    ((x.request).last_asked_at,concat((x.request).id,':open') COLLATE "C",'open',NOT x.mine AND (x.request).state='open'),
    ((x.request).decided_at,concat((x.request).id,':',(x.request).state),(x.request).state,x.mine AND (x.request).state IN ('approved','declined'))
   ) v(at,id,state,shown)
  WHERE v.shown AND (v.at,v.id)>(after_at,after_id) AND v.at<until_ms ORDER BY v.at,v.id LIMIT least(size,201)) e
$$;

-- Finished changes, questions of agents and a proposed company profile.
CREATE FUNCTION app.site_approvals(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE decides boolean; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.module_site('agents',false) IS DISTINCT FROM w THEN RETURN '[]'; END IF;
 decides:=EXISTS(SELECT FROM app.sites(w) s WHERE s.writable);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'kind',x.kind,'workspaceId',w,'title',left(x.title,300),
   'taskId',x.task,'mine',x.mine,'decides',decides,'since',x.at)) FROM (
  SELECT c.id,'result' AS kind,c.summary AS title,c.package_id AS task,c.created_at AS at,app.reader_acted(c.actor) AS mine
  FROM data.change_proposal c JOIN data.work_package p ON p.workspace_id=w AND p.id=c.package_id AND p.decision IS NULL
  WHERE c.workspace_id=w AND c.state='ready' AND c.approved_by IS NULL
  UNION ALL
  SELECT p.id,'result',q.summary,p.id,q.at,app.reader_acted(q.actor)
  FROM data.task_progress(w,NULL) s JOIN data.work_package p ON p.workspace_id=w AND p.id=s.package_id AND p.decision IS NULL
  CROSS JOIN LATERAL (SELECT t.summary,t.at,t.actor FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id AND t.kind='waitingForUser'
   ORDER BY t.seq DESC LIMIT 1) q
  WHERE s.waiting AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state IN ('ready','approved'))
   AND NOT EXISTS(SELECT FROM data.company_proposal c WHERE c.workspace_id=w AND c.package_id=p.id AND c.state='open')
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL
    AND (d.until IS NULL OR d.until>at_ms))
  UNION ALL
  SELECT c.id,'profile',a.domain,c.package_id,c.created_at,false
  FROM data.company_proposal c JOIN app.workspace a ON a.id=w
  WHERE c.workspace_id=w AND c.state='open' AND app.module_site('knowledge',false)=w) x),'[]');
END $$;
CREATE FUNCTION app.organization_approvals(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',(x.request).id,
  'kind',CASE WHEN (x.request).kind='spending' THEN 'purchase' ELSE 'access' END,
  'workspaceId',CASE WHEN (x.request).kind='site' THEN (x.request).target_id END,
  'title',nullif(app.request_target(team,(x.request).kind,(x.request).target_id),'*'),'level',CASE WHEN (x.request).kind<>'spending' THEN (x.request).level END,
  'amountCents',(x.request).amount_cents,'reason',(x.request).reason,'person',x.person,'mine',x.mine,'decides',NOT x.mine,
  'since',(x.request).created_at,'expiresAt',(x.request).expires_at)),'[]')
 FROM app.reader_requests(team) x
 WHERE (x.request).state='open' AND (x.request).expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
$$;
GRANT EXECUTE ON FUNCTION app.site_events(uuid,bigint,text,bigint,integer),app.organization_events(uuid,bigint,text,bigint,integer),
 app.site_approvals(uuid),app.organization_approvals(uuid) TO cf_app;
