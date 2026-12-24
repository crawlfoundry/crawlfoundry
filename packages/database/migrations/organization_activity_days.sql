-- The page "Activity" by whole calendar days in the time zone of the reader.
-- Like app.org_timeline it is private to administrators and never returns a
-- provider payload, credential, query text of a purchase or price. Rows of
-- disabled areas are missing, and so are jobs of websites that moved away.
CREATE FUNCTION app.activity_admin(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND coalesce(app.org_info(team)->>'role','') IN ('owner','admin')
$$;
-- "since" is when a website was received from another organization, else 0. What
-- was done there before belongs to the other one and would name its people.
CREATE FUNCTION app.activity_sites(team uuid,requested uuid)
RETURNS TABLE(site uuid,customer uuid,domain text,modules text[],since bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.site,a.customer,a.domain,ARRAY(SELECT f FROM unnest(app.features()) f
   WHERE NOT f=ANY(o.disabled_modules||i.disabled_modules)),coalesce(r.at,0)
 FROM app.sites(requested) a JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
 LEFT JOIN (SELECT e.subject,max(e.at) AS at FROM app.organization_event e
   WHERE e.organization_id=team AND e.action='receiveSite' GROUP BY e.subject) r ON r.subject=a.site::text
 WHERE a.org=team AND i.enabled
$$;

-- The evidence a task was made from. An agent writes its own title instead.
-- Expired evidence names no page, query or link.
CREATE FUNCTION app.activity_subject(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(
   (SELECT jsonb_build_object('from','audit','rule',e.snapshot->>'rule','path',CASE WHEN e.expires_at>t.now_ms THEN e.snapshot->>'path' END)
     FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND e.snapshot IS NOT NULL),
   (SELECT jsonb_build_object('from','search','criterion',e.snapshot->>'criterion',
       'detail',CASE WHEN e.expires_at>t.now_ms THEN coalesce(e.snapshot->>'query',e.snapshot->>'url') END)
     FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND e.snapshot IS NOT NULL),
   (SELECT jsonb_build_object('from','data','source',e.source,'detail',CASE WHEN e.expires_at>t.now_ms THEN
       e.snapshot->>CASE e.source WHEN 'link' THEN 'url' WHEN 'spam' THEN 'domain' ELSE 'keyword' END END)
     FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline),
   (SELECT jsonb_build_object('from','agent','title',s.summary) FROM data.task_step s
     WHERE s.workspace_id=w AND s.package_id=task AND s.kind='created'
       AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline)
       AND NOT EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline)
     ORDER BY s.seq LIMIT 1))
 FROM (SELECT extract(epoch FROM statement_timestamp())*1000 AS now_ms) t
$$;

CREATE FUNCTION app.activity_tasks(team uuid,requested uuid,from_ms bigint)
RETURNS TABLE(event text,id uuid,site uuid,domain text,at bigint,who text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.event,p.id,s.site,s.domain,v.at,v.who
 FROM app.activity_sites(team,requested) s JOIN data.work_package p ON p.workspace_id=s.site
 CROSS JOIN LATERAL (VALUES('created',p.created_at,p.creator),(p.decision,p.decided_at,p.decided_by)) v(event,at,who)
 WHERE v.event IS NOT NULL AND v.at>=greatest(from_ms,s.since) AND CASE
   WHEN EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=s.site AND e.package_id=p.id AND e.baseline) THEN true
   WHEN EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=s.site AND e.package_id=p.id AND e.baseline)
     THEN 'googleSearch'=ANY(s.modules)
   ELSE coalesce((SELECT data.data_feature(e.source) FROM data.data_evidence e
     WHERE e.workspace_id=s.site AND e.package_id=p.id AND e.baseline),'agents')=ANY(s.modules) END
$$;

-- Every entry since from_ms. A job is dated by its recorded request, its state
-- can still change. "who" is a user or agent:<id>, as stored.
CREATE FUNCTION app.activity_entries(team uuid,requested uuid,from_ms bigint)
RETURNS TABLE(part text,tag text,id uuid,site uuid,domain text,at bigint,who text,planned boolean,link text,client text,
 state text,target text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS MATERIALIZED (SELECT * FROM app.activity_sites(team,requested))
 SELECT 'changes',e.action,e.id,s.site,s.domain,e.at,e.actor,false,NULL::text,NULL::text,NULL::text,e.target
 FROM app.organization_event e LEFT JOIN LATERAL (SELECT x.site,x.domain FROM sites x
   WHERE (e.action IN ('addSite','assign') AND e.subject=x.site::text)
     OR (e.action IN ('releaseReport','withdrawReport') AND e.target=x.domain) ORDER BY x.site LIMIT 1) s ON true
 WHERE e.organization_id=team AND e.at>=from_ms AND (requested IS NULL OR s.site=requested)
 UNION ALL
 SELECT 'tasks',t.event,t.id,t.site,t.domain,t.at,t.who,false,NULL,NULL,NULL,NULL FROM app.activity_tasks(team,requested,from_ms) t
 UNION ALL
 SELECT 'jobs','audit',j.id,s.site,s.domain,j.created_at,j.actor,
   j.automation_schedule_id IS NOT NULL OR EXISTS(SELECT FROM jobs.public_https_slot x WHERE x.operation_id=j.id),
   j.grant_kind,j.grant_client,j.status,NULL
 FROM sites s JOIN jobs.operation j ON j.workspace_id=s.site AND j.organization_id=team AND j.created_at>=from_ms
 UNION ALL
 SELECT 'jobs',j.plan#>>'{quote,kind}',j.id,s.site,s.domain,j.accepted_at,j.actor,
   j.campaign_id IS NOT NULL OR j.automation_schedule_id IS NOT NULL,j.grant_kind,j.grant_client,j.state,NULL
 -- A quote ends after minutes, so it is never accepted a day after it was made.
 FROM sites s JOIN jobs.keyword_order j ON j.workspace_id=s.site AND j.customer_id=s.customer AND j.organization_id=team
   AND j.created_at>=from_ms-86400000 AND j.accepted_at>=from_ms AND j.state<>'quoted'
 WHERE 'keywords'=ANY(s.modules) AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
 UNION ALL
 SELECT 'jobs',j.kind,j.id,s.site,s.domain,j.accepted_at,j.actor,j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL,
   j.grant_kind,j.grant_client,CASE j.state WHEN 'complete' THEN 'completed' ELSE j.state END,NULL
 FROM sites s JOIN jobs.market_order j ON j.workspace_id=s.site AND j.customer_id=s.customer AND j.organization_id=team
   AND j.accepted_at>=from_ms AND j.state<>'quoted'
 WHERE data.document_module(j.kind)=ANY(s.modules) AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
 UNION ALL
 SELECT 'jobs','visibility',r.id,s.site,s.domain,r.started_at,r.actor,r.plan IS NOT NULL,r.grant_kind,r.grant_client,
   CASE WHEN r.failure IS NOT NULL OR (r.finished_at IS NULL AND r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000)
     THEN 'failed' WHEN r.finished_at IS NULL THEN 'running' ELSE 'completed' END,NULL
 FROM sites s JOIN data.visibility_run r ON r.workspace_id=s.site AND r.started_at>=greatest(from_ms,s.since)
 WHERE 'visibility'=ANY(s.modules)
 UNION ALL
 -- The same states as in jobs.purchase_entries. One that starts itself does so in the request of this person.
 SELECT 'jobs','companyBrief',b.id,s.site,s.domain,b.created_at,b.actor,false,NULL,NULL,
   CASE WHEN u.cost_cents IS NOT NULL THEN CASE WHEN b.result IN ('ready','little') THEN 'completed' ELSE 'failed' END
     WHEN b.created_at>extract(epoch FROM statement_timestamp())*1000-300000 THEN 'running' ELSE 'unresolved' END,NULL
 FROM sites s JOIN jobs.company_brief b ON b.workspace_id=s.site AND b.organization_id=team AND b.created_at>=from_ms
 JOIN app.provider_usage u ON u.id=b.id
 WHERE 'knowledge'=ANY(s.modules)
$$;

-- The time of the oldest entry, read per source instead of listing all history.
CREATE FUNCTION app.activity_first(team uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS MATERIALIZED (SELECT * FROM app.activity_sites(team,NULL))
 SELECT min(v.at) FROM (
   SELECT min(e.at) AS at FROM app.organization_event e WHERE e.organization_id=team
   UNION ALL
   SELECT (SELECT min(j.created_at) FROM jobs.operation j WHERE j.workspace_id=s.site AND j.organization_id=team) FROM sites s
   UNION ALL
   -- Whatever was accepted before the oldest order was also made before that moment.
   SELECT (SELECT min(j.accepted_at) FROM jobs.keyword_order j WHERE j.workspace_id=s.site AND j.customer_id=s.customer
     AND j.organization_id=team AND j.state<>'quoted' AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
     AND j.created_at<=(SELECT x.accepted_at FROM jobs.keyword_order x WHERE x.workspace_id=s.site AND x.customer_id=s.customer
       AND x.organization_id=team AND x.accepted_at IS NOT NULL AND x.state<>'quoted'
       AND (x.epoch=app.config('epoch')::uuid OR x.settled_at IS NOT NULL) ORDER BY x.created_at NULLS FIRST LIMIT 1))
   FROM sites s WHERE 'keywords'=ANY(s.modules)
   UNION ALL
   SELECT min(j.accepted_at) FROM sites s JOIN jobs.market_order j ON j.workspace_id=s.site AND j.customer_id=s.customer
     AND j.organization_id=team AND j.state<>'quoted' AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
   WHERE data.document_module(j.kind)=ANY(s.modules)
   UNION ALL
   -- The sum keeps the planner on the index of the website instead of the one by time.
   SELECT (SELECT min(r.started_at+0) FROM data.visibility_run r WHERE r.workspace_id=s.site AND r.started_at+0>=s.since)
   FROM sites s WHERE 'visibility'=ANY(s.modules)
   UNION ALL
   SELECT (SELECT min(b.created_at) FROM jobs.company_brief b WHERE b.workspace_id=s.site AND b.organization_id=team)
   FROM sites s WHERE 'knowledge'=ANY(s.modules)
   UNION ALL
   SELECT min(t.at) FROM app.activity_tasks(team,NULL,0) t
 ) v
$$;

-- The entries of the period behind the filters, with their day and key.
CREATE FUNCTION app.activity_rows(team uuid,request jsonb,first_day date,last_day date)
RETURNS TABLE(day date,part text,tag text,id uuid,site uuid,at bigint,who text,planned boolean,link text,client text,
 state text,key text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH input AS (
   SELECT casefold(normalize(request->>'term') COLLATE pg_catalog.pg_unicode_fast) AS needle,
     (extract(epoch FROM first_day::timestamp AT TIME ZONE (request->>'zone'))*1000)::bigint-7200000 AS from_ms
 ), dated AS MATERIALIZED (
   SELECT e.*,(to_timestamp(e.at/1000.0) AT TIME ZONE (request->>'zone'))::date AS day,app.trigger_key(e.who,e.planned,e.client) AS key
   FROM input i,app.activity_entries(team,(request->>'workspaceId')::uuid,i.from_ms) e
 ), names AS MATERIALIZED (
   SELECT w.who,coalesce(u.name,a.name) AS name FROM (SELECT DISTINCT who FROM dated) w
   LEFT JOIN auth."user" u ON u.id=w.who LEFT JOIN app.agent a ON 'agent:'||a.id=w.who AND a.organization_id=team
 )
 SELECT d.day,d.part,d.tag,d.id,d.site,d.at,d.who,d.planned,d.link,d.client,d.state,d.key
 FROM dated d CROSS JOIN input i LEFT JOIN names n ON n.who=d.who
 WHERE d.day BETWEEN first_day AND last_day AND (i.needle IS NULL
   OR strpos(casefold(normalize(n.name) COLLATE pg_catalog.pg_unicode_fast),i.needle)>0
   OR strpos(casefold(normalize(d.domain) COLLATE pg_catalog.pg_unicode_fast),i.needle)>0
   OR strpos(casefold(normalize(d.target) COLLATE pg_catalog.pg_unicode_fast),i.needle)>0)
$$;

CREATE FUNCTION app.activity_accepted(request jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.known_time_zone(request->>'zone') AND (request->>'period')::integer IN (14,30,60)
   AND coalesce(length(request->>'term'),0)<=100,false)
$$;

CREATE FUNCTION app.activity_overview(team uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE today date; first_day date;
BEGIN
 IF app.activity_admin(team) IS NOT TRUE OR NOT app.activity_accepted(request) THEN RETURN NULL; END IF;
 today:=(statement_timestamp() AT TIME ZONE (request->>'zone'))::date;
 first_day:=today-(request->>'period')::integer+1;
 RETURN (WITH every AS MATERIALIZED (
   SELECT * FROM app.activity_rows(team,request,first_day,today)
 ), chosen AS MATERIALIZED (
   SELECT * FROM every e WHERE request->>'by' IS NULL OR e.key=request->>'by'
 ), daily AS (
   SELECT day,count(*) FILTER(WHERE part='changes') AS changes,count(*) FILTER(WHERE part='tasks') AS tasks FROM chosen GROUP BY day
 ), states AS (
   SELECT day,jsonb_object_agg(state,n) AS value FROM (SELECT day,state,count(*) AS n FROM chosen WHERE part='jobs' GROUP BY day,state) s
   GROUP BY day
 ), started AS (
   -- Several people can stand behind one schedule or connection. Then no name fits.
   SELECT key,count(*) AS n,CASE WHEN count(DISTINCT who)=1 THEN min(who) END AS who,bool_or(planned) AS planned,
     min(link) AS link,min(client) FILTER(WHERE NOT planned) AS client
   FROM every GROUP BY key ORDER BY n DESC,key LIMIT 200
 )
 SELECT jsonb_build_object('organizationId',team,'first',(to_timestamp(app.activity_first(team)/1000.0) AT TIME ZONE (request->>'zone'))::date,
   'days',(SELECT jsonb_agg(jsonb_build_object('date',g.day,'changes',coalesce(d.changes,0),'tasks',coalesce(d.tasks,0),
       'states',coalesce(s.value,'{}'::jsonb)) ORDER BY g.day)
     FROM (SELECT today-n AS day FROM generate_series(0,today-first_day) n) g
     LEFT JOIN daily d ON d.day=g.day LEFT JOIN states s ON s.day=g.day),
   'actions',coalesce((SELECT jsonb_object_agg(c.tag,c.n) FROM (SELECT tag,count(*) AS n FROM chosen WHERE part='changes' GROUP BY tag) c),'{}'::jsonb),
   'tasks',(SELECT jsonb_object_agg(v.event,(SELECT count(*) FROM chosen c WHERE c.part='tasks' AND c.tag=v.event))
     FROM (VALUES('created'),('applied'),('declined')) v(event)),
   'kinds',coalesce((SELECT jsonb_object_agg(k.tag,k.n) FROM (SELECT tag,count(*) AS n FROM chosen WHERE part='jobs' GROUP BY tag) k),'{}'::jsonb),
   'triggers',coalesce((SELECT jsonb_agg(jsonb_build_object('key',t.key,'trigger',app.trigger_card(t.who,t.planned,t.link,t.client))
     ORDER BY t.n DESC,t.key) FROM started t),'[]'::jsonb)));
END $$;

CREATE FUNCTION app.activity_days(team uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE today date; first_day date; last_day date; most integer:=CASE WHEN (request->>'full')::boolean THEN 500 ELSE 50 END;
BEGIN
 IF app.activity_admin(team) IS NOT TRUE OR NOT app.activity_accepted(request) THEN RETURN NULL; END IF;
 today:=(statement_timestamp() AT TIME ZONE (request->>'zone'))::date;
 first_day:=greatest(today-(request->>'period')::integer+1,(request->>'day')::date);
 last_day:=least(today,(request->>'day')::date,(request->>'before')::date-1);
 RETURN (WITH chosen AS MATERIALIZED (
   SELECT * FROM app.activity_rows(team,request,first_day,last_day) e
   WHERE (request->>'by' IS NULL OR e.key=request->>'by') AND (request->>'group' IS NULL OR e.part=request->>'group')
 ), days AS MATERIALIZED (
   SELECT day,count(*) FILTER(WHERE part='changes') AS changes,count(*) FILTER(WHERE part='tasks') AS tasks
   FROM chosen GROUP BY day ORDER BY day DESC LIMIT 10
 ), listed AS MATERIALIZED (
   SELECT * FROM (SELECT c.*,row_number() OVER(PARTITION BY c.day,c.part,CASE WHEN c.part='jobs' THEN c.tag END
     ORDER BY c.at DESC,c.id,c.tag,c.site) AS place FROM chosen c JOIN days d ON d.day=c.day) r WHERE r.place<=most
 ), carded AS MATERIALIZED (
   SELECT k.who,k.planned,k.link,k.client,app.trigger_card(k.who,k.planned,k.link,k.client) AS card
   FROM (SELECT DISTINCT who,planned,link,client FROM listed) k
 ), shown AS MATERIALIZED (
   SELECT l.*,c.card FROM listed l JOIN carded c ON c.who IS NOT DISTINCT FROM l.who AND c.planned=l.planned
     AND c.link IS NOT DISTINCT FROM l.link AND c.client IS NOT DISTINCT FROM l.client
 ), changes AS (
   SELECT s.day,jsonb_agg(jsonb_build_object('id',s.id,'action',s.tag,'at',s.at,'target',e.target,'before',e.before,'after',e.after,
     'workspaceId',s.site,'trigger',s.card) ORDER BY s.place) AS list
   FROM shown s JOIN app.organization_event e ON e.id=s.id WHERE s.part='changes' GROUP BY s.day
 ), tasks AS (
   SELECT s.day,jsonb_agg(jsonb_build_object('id',s.id,'workspaceId',s.site,'at',s.at,'event',s.tag,
     'subject',app.activity_subject(s.site,s.id),'trigger',s.card) ORDER BY s.place) AS list
   FROM shown s WHERE s.part='tasks' GROUP BY s.day
 ), rows AS MATERIALIZED (
   SELECT s.day,s.tag,jsonb_agg(jsonb_build_object('id',s.id,'workspaceId',s.site,'at',s.at,'status',s.state,'trigger',s.card)
     || CASE s.tag
       WHEN 'audit' THEN (SELECT jsonb_build_object('number',j.number,'recheck',j.input->>'packageId' IS NOT NULL)
         FROM jobs.operation j WHERE j.id=s.id)
       WHEN 'visibility' THEN (SELECT jsonb_build_object('model',r.model) FROM data.visibility_run r WHERE r.id=s.id)
       ELSE '{}'::jsonb END ORDER BY s.place) AS list
   FROM shown s WHERE s.part='jobs' GROUP BY s.day,s.tag
 ), counted AS MATERIALIZED (
   SELECT c.day,c.tag,sum(c.n) AS n,jsonb_object_agg(c.state,c.n) AS states FROM (SELECT day,tag,state,count(*) AS n FROM chosen
     WHERE part='jobs' GROUP BY day,tag,state) c GROUP BY c.day,c.tag
 ), spans AS MATERIALIZED (
   SELECT day,tag,min(at) AS first_at,max(at) AS last_at,count(DISTINCT site) AS sites,count(DISTINCT key) AS triggers
   FROM chosen WHERE part='jobs' GROUP BY day,tag
 ), jobs AS (
   SELECT r.day,jsonb_agg(jsonb_build_object('kind',r.tag,'count',c.n,'states',c.states,'from',x.first_at,'to',x.last_at,
     'sites',x.sites,'triggers',x.triggers,'rows',r.list) ORDER BY x.last_at DESC,r.tag) AS list
   FROM rows r JOIN counted c ON c.day=r.day AND c.tag=r.tag JOIN spans x ON x.day=r.day AND x.tag=r.tag
   GROUP BY r.day
 )
 SELECT jsonb_build_object('organizationId',team,
   'remaining',(SELECT count(DISTINCT day) FROM chosen)-(SELECT count(*) FROM days),
   'days',coalesce((SELECT jsonb_agg(jsonb_build_object('date',d.day,'changeCount',d.changes,'taskCount',d.tasks,
       'changes',coalesce(c.list,'[]'::jsonb),'tasks',coalesce(t.list,'[]'::jsonb),'jobs',coalesce(j.list,'[]'::jsonb)) ORDER BY d.day DESC)
     FROM days d LEFT JOIN changes c ON c.day=d.day LEFT JOIN tasks t ON t.day=d.day LEFT JOIN jobs j ON j.day=d.day),'[]'::jsonb)));
END $$;

DO $$
DECLARE f text;
BEGIN
 FOREACH f IN ARRAY ARRAY['app.activity_admin(uuid)','app.activity_sites(uuid,uuid)','app.activity_subject(uuid,uuid)',
   'app.activity_tasks(uuid,uuid,bigint)','app.activity_entries(uuid,uuid,bigint)','app.activity_first(uuid)','app.activity_rows(uuid,jsonb,date,date)','app.activity_accepted(jsonb)',
   'app.activity_overview(uuid,jsonb)','app.activity_days(uuid,jsonb)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.activity_overview(uuid,jsonb),app.activity_days(uuid,jsonb) TO cf_app;
