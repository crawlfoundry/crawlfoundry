-- Workers pass only the SHA-256 digest. A generation gets one proof.
CREATE FUNCTION jobs.bind_agent_proof(run uuid,gen integer,digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE held jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF digest IS NULL OR digest !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 UPDATE jobs.agent_run r SET proof_hash=digest,proof_generation=gen
 WHERE r.id=held.id AND r.generation=gen AND gen>0 AND r.runner='platform' AND r.state='running'
   AND r.settled_at IS NULL AND r.failure IS NULL AND r.finished_at IS NULL
   AND r.lease_until>extract(epoch FROM clock_timestamp())*1000
   AND r.proof_generation IS DISTINCT FROM gen AND jobs.live_agent(r);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.bind_agent_proof(uuid,integer,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.bind_agent_proof(uuid,integer,text) TO cf_worker;
DO $$
BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.bind_agent_proof(uuid,integer,text) TO cf_agent;
 END IF;
END $$;

-- The read subset of allowedFor. The area is the registered prefix of the capability.
CREATE FUNCTION app.own_agent_rights() RETURNS TABLE(type text,capability text,area text)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.kind,c.id,split_part(c.id,'.',1) FROM (VALUES
   ('strategist',ARRAY[
     'actions.events','actions.impact','actions.suggestions','actions.task','actions.task_impact',
     'actions.tasks','audit.anchors','audit.chrome_speed','audit.chrome_speed_compare',
     'audit.chrome_speed_pages','audit.compare','audit.compare_findings','audit.compare_links',
     'audit.compare_pages','audit.devices','audit.exception','audit.exceptions',
     'audit.external_links','audit.finding_pages','audit.findings','audit.link_depth',
     'audit.link_summary','audit.links','audit.log','audit.overview','audit.page','audit.page_by_id',
     'audit.page_history','audit.page_links','audit.page_performance','audit.page_resources',
     'audit.pages','audit.performance','audit.progress','audit.repeated_links','audit.rule',
     'audit.rules','audit.run','audit.runs','audit.site_comparison','audit.statistics',
     'audit.structured_data','audit.timeline','audit.tree','audit.trends','competitors.duel',
     'competitors.get','competitors.history','competitors.keyword_gaps','competitors.keywords',
     'competitors.list','competitors.overview','competitors.topics','content.brief',
     'content.brief_preview','content.briefs','content.care','content.check','content.clicks',
     'content.links','content.links_for_text','content.opportunities','content.overlaps',
     'content.page','content.page_by_id','content.pages','content.plan','content.score',
     'domains.changes','domains.check','domains.check.candidates','domains.checked','domains.checks',
     'domains.compare','domains.history','domains.keyword_history','domains.keywords','domains.list',
     'domains.market','domains.opportunities','domains.overview','domains.page_keywords',
     'domains.pages','domains.rankings','domains.rivals','domains.second_source','domains.snapshot',
     'domains.snapshots','domains.status','domains.summary','domains.timeline','domains.trends',
     'keywords.chances','keywords.compare','keywords.get','keywords.groups','keywords.history',
     'keywords.list','keywords.list_preview','keywords.lists','keywords.lookup','keywords.matrix',
     'keywords.moves','keywords.opportunities','keywords.overlaps','keywords.results',
     'keywords.spread','keywords.stages','keywords.summary','keywords.tags','keywords.target_pages',
     'keywords.topics','keywords.views','knowledge.analysis','knowledge.briefing',
     'knowledge.chapter','knowledge.document','knowledge.documents','knowledge.profile',
     'knowledge.rule','knowledge.rules','knowledge.search','knowledge.skill','knowledge.skills',
     'knowledge.statements','knowledge.topic','knowledge.topics','rankings.cannibalization',
     'rankings.competitor_timeline','rankings.competitors','rankings.diagnosis','rankings.groups',
     'rankings.heatmap','rankings.history','rankings.keyword','rankings.matrix',
     'rankings.movers','rankings.overlap',
     'rankings.results','rankings.scatter','rankings.serp_features','rankings.serp_keywords',
     'rankings.suggestions','rankings.summary','rankings.table','rankings.timeline','rankings.views',
     'search_console.breakdown','search_console.index','search_console.index_history',
     'search_console.index_page','search_console.index_page_by_id','search_console.index_pages',
     'search_console.movers','search_console.opportunities','search_console.pages',
     'search_console.queries','search_console.query_pages','search_console.series',
     'search_console.sitemaps','search_console.summary']),
   ('watcher',ARRAY[
     'audit.anchors','audit.chrome_speed','audit.chrome_speed_compare','audit.chrome_speed_pages',
     'audit.compare','audit.compare_findings','audit.compare_links','audit.compare_pages',
     'audit.devices','audit.exception','audit.exceptions','audit.external_links',
     'audit.finding_pages','audit.findings','audit.link_depth','audit.link_summary','audit.links',
     'audit.log','audit.overview','audit.page','audit.page_by_id','audit.page_history',
     'audit.page_links','audit.page_performance','audit.page_resources','audit.pages',
     'audit.performance','audit.progress','audit.repeated_links','audit.rule','audit.rules',
     'audit.run','audit.runs','audit.site_comparison','audit.statistics','audit.structured_data',
     'audit.timeline','audit.tree','audit.trends','competitors.duel','competitors.get',
     'competitors.history','competitors.keyword_gaps','competitors.keywords','competitors.list',
     'competitors.overview','competitors.topics','rankings.cannibalization',
     'rankings.competitor_timeline','rankings.competitors','rankings.diagnosis','rankings.groups',
     'rankings.heatmap','rankings.history','rankings.keyword','rankings.matrix',
     'rankings.movers','rankings.overlap',
     'rankings.results','rankings.scatter','rankings.serp_features','rankings.serp_keywords',
     'rankings.suggestions','rankings.summary','rankings.table','rankings.timeline','rankings.views',
     'search_console.breakdown','search_console.index','search_console.index_history',
     'search_console.index_page','search_console.index_page_by_id','search_console.index_pages',
     'search_console.movers','search_console.opportunities','search_console.pages',
     'search_console.queries','search_console.query_pages','search_console.series',
     'search_console.sitemaps','search_console.summary','visitors.ai','visitors.behavior',
     'visitors.behavior_page','visitors.breakdown','visitors.conversions','visitors.ecommerce',
     'visitors.events','visitors.goal_events','visitors.goal_pages','visitors.goals',
     'visitors.page','visitors.series','visitors.site_search','visitors.summary',
     'visitors.web_vital_pages','visitors.web_vitals']),
   ('content_maker',ARRAY[
     'actions.task','content.brief','content.brief_preview','content.briefs','content.care',
     'content.check','content.clicks','content.links','content.links_for_text',
     'content.opportunities','content.overlaps','content.page','content.page_by_id','content.pages',
     'content.plan','content.score','keywords.chances','keywords.compare','keywords.get',
     'keywords.groups','keywords.history','keywords.list','keywords.list_preview','keywords.lists',
     'keywords.lookup','keywords.matrix','keywords.moves','keywords.opportunities',
     'keywords.overlaps','keywords.results','keywords.spread','keywords.stages','keywords.summary',
     'keywords.tags','keywords.target_pages','keywords.topics','keywords.views','knowledge.analysis',
     'knowledge.briefing','knowledge.chapter','knowledge.document','knowledge.documents',
     'knowledge.profile','knowledge.rule','knowledge.rules','knowledge.search','knowledge.skill',
     'knowledge.skills','knowledge.statements','knowledge.topic','knowledge.topics',
     'search_console.breakdown','search_console.index','search_console.index_history',
     'search_console.index_page','search_console.index_page_by_id','search_console.index_pages',
     'search_console.movers','search_console.opportunities','search_console.pages',
     'search_console.queries','search_console.query_pages','search_console.series',
     'search_console.sitemaps','search_console.summary']),
   ('technical_maker',ARRAY[
     'actions.task','audit.anchors','audit.chrome_speed',
     'audit.chrome_speed_compare','audit.chrome_speed_pages','audit.compare',
     'audit.compare_findings','audit.compare_links','audit.compare_pages','audit.devices',
     'audit.exception','audit.exceptions','audit.external_links','audit.finding_pages',
     'audit.findings','audit.link_depth','audit.link_summary','audit.links','audit.log',
     'audit.overview','audit.page','audit.page_by_id','audit.page_history','audit.page_links',
     'audit.page_performance','audit.page_resources','audit.pages','audit.performance',
     'audit.progress','audit.repeated_links','audit.rule','audit.rules','audit.run','audit.runs',
     'audit.site_comparison','audit.statistics','audit.structured_data','audit.timeline',
     'audit.tree','audit.trends']),
   ('reviewer',ARRAY[
     'actions.events','actions.impact','actions.results',
     'actions.task','actions.task_impact','audit.compare','audit.compare_findings',
     'audit.compare_links','audit.compare_pages','audit.finding_pages','audit.findings',
     'audit.overview','audit.page','audit.page_by_id','audit.page_history','audit.page_resources',
     'audit.pages','audit.rule','audit.rules','audit.run','audit.runs','audit.statistics'])
 ) r(kind,ids) CROSS JOIN LATERAL unnest(r.ids) c(id)
$$;
REVOKE ALL ON FUNCTION app.own_agent_rights() FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION app.channel() RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user<>'cf_app' THEN 'app' ELSE
   CASE app.config('credential')::jsonb->>'kind' WHEN 'session' THEN 'app' WHEN 'api' THEN 'api'
     WHEN 'mcp' THEN 'mcp' WHEN 'own_agent' THEN 'agent' ELSE 'none' END END $$;

-- Check the primary feature even for reads that only need app.permits.
CREATE FUNCTION app.own_agent_feature(field text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE field WHEN 'audit' THEN '' WHEN 'actions' THEN 'agents'
   WHEN 'competitors' THEN 'keywords' WHEN 'domains' THEN 'keywords' WHEN 'rankings' THEN 'keywords'
   WHEN 'keywords' THEN 'keywords' WHEN 'content' THEN 'content' WHEN 'knowledge' THEN 'knowledge'
   WHEN 'search_console' THEN 'googleSearch' WHEN 'visitors' THEN 'monitoring' END
$$;

CREATE FUNCTION app.own_agent_task(r jobs.agent_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.package_id IS NULL THEN r.wake_id IS NULL AND r.brief_version IS NULL
 ELSE EXISTS(
   SELECT FROM data.work_package p
   LEFT JOIN LATERAL (SELECT b.version,b.agent_id FROM data.work_brief b
     WHERE b.workspace_id=p.workspace_id AND b.package_id=p.id ORDER BY b.version DESC LIMIT 1) latest ON true
   WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id AND p.decision IS NULL
     AND r.brief_version=coalesce(latest.version,1) AND data.task_target(p.workspace_id,p.id)=r.agent_id
     AND (latest.agent_id IS NULL OR latest.agent_id=r.agent_id)
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=p.workspace_id
       AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
     AND NOT EXISTS(SELECT FROM data.task_progress(p.workspace_id,p.id,true) t WHERE t.waiting)
     AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=p.workspace_id
       AND c.package_id=p.id AND c.state IN ('ready','approved'))
     AND NOT EXISTS(SELECT FROM data.company_proposal c WHERE c.workspace_id=p.workspace_id
       AND c.package_id=p.id AND c.state='open')
     AND (r.wake_id IS NULL OR EXISTS(SELECT FROM jobs.task_wake k
       WHERE k.id=r.wake_id AND k.run_id=r.id AND k.state='taken' AND k.target_agent=r.agent_id
         AND k.workspace_id=r.workspace_id AND k.organization_id=r.organization_id AND k.package_id=r.package_id))
 ) END
$$;

CREATE FUNCTION app.own_agent_environment(r jobs.agent_run,a app.agent) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE r.environment
   WHEN 'crawlfoundry' THEN jobs.platform_environment(r.organization_id)
   WHEN 'own_computer' THEN EXISTS(
     SELECT FROM jobs.computer_order o JOIN app.agent_computer c ON c.id=o.computer_id
     WHERE o.run_id=r.id AND o.generation=r.generation AND o.organization_id=r.organization_id
       AND o.taken AND o.closed_at IS NULL AND o.ended IS NULL AND c.organization_id=r.organization_id
       AND c.epoch=app.config('epoch') AND c.sign_in='in' AND c.problem IS NULL AND c.version IS NOT NULL
       AND c.seen_at>extract(epoch FROM clock_timestamp())*1000-180000
       AND app.environment_card(r.organization_id)->>'kind'='own_computer'
       AND app.agent_device_seen(r.organization_id)>extract(epoch FROM clock_timestamp())*1000-86400000
       AND app.computer_fits(c,a) AND EXISTS(SELECT FROM app.authority(c.owner_id,r.workspace_id) x WHERE x.writable)
       AND (c.method='key' OR EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=r.workspace_id
         AND b.package_id=r.package_id AND b.version=r.brief_version
         AND coalesce(b.body->'userInstructions'->-1->>'by',b.requester)='user:'||c.owner_id)))
   ELSE false END
$$;
REVOKE ALL ON FUNCTION app.own_agent_task(jobs.agent_run),app.own_agent_environment(jobs.agent_run,app.agent),
 app.own_agent_feature(text) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION app.own_agent()
RETURNS TABLE(run_id uuid,agent_id uuid,type text,organization_id uuid,workspace_id uuid,customer_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jsonb:=app.config('credential')::jsonb;
BEGIN
 IF (session_user='cf_app' AND app.ready() AND current_setting('transaction_read_only')='on'
   AND c->>'kind'='own_agent' AND c->>'right'='read' AND c->>'proof' ~ '^[0-9a-f]{64}$'
   AND c-ARRAY['kind','runId','generation','proof','capability','area','right']='{}'::jsonb
   AND pg_input_is_valid(c->>'runId','uuid') AND jsonb_typeof(c->'generation')='number') IS NOT TRUE
   THEN RETURN; END IF;
 RETURN QUERY
 SELECT r.id,a.id,a.type,r.organization_id,w.id,w.customer_id
 FROM jobs.agent_run r JOIN app.agent a ON a.id=r.agent_id AND a.organization_id=r.organization_id
 JOIN app.workspace w ON w.id=r.workspace_id AND w.organization_id=r.organization_id AND w.customer_id=r.customer_id
 JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 WHERE r.id=(c->>'runId')::uuid AND r.generation::text=c->>'generation'
   AND r.proof_generation=r.generation AND r.proof_hash=c->>'proof'
   AND r.runner='platform' AND r.actor='agent:'||a.id AND r.state='running'
   AND r.settled_at IS NULL AND r.charged_cents IS NULL AND r.finished_at IS NULL AND r.failure IS NULL
   AND r.lease_until>extract(epoch FROM clock_timestamp())*1000
   AND a.state='active' AND a.paused_by IS NULL AND a.removed_at IS NULL AND a.role=app.agent_role(a.type)
   AND (a.workspace_id IS NULL OR a.workspace_id=w.id)
   AND i.enabled AND app.closure_state(w.id) IS NULL AND NOT app.transfer_pending(w.id)
   AND app.agents_enabled(o.id) AND jobs.live_agent(r)
   AND app.own_agent_environment(r,a) AND app.own_agent_task(r)
   AND EXISTS(SELECT FROM app.own_agent_rights() g WHERE g.type=a.type AND g.capability=c->>'capability'
     AND app.own_agent_feature(g.area)=ANY(app.features()||ARRAY[''])
     AND (c->>'area' IN (g.area,'any') OR EXISTS(
       SELECT FROM app.own_agent_rights() side
       WHERE side.type=g.type AND side.area=c->>'area'
         AND NOT app.own_agent_feature(side.area)=ANY(i.disabled_modules||o.disabled_modules)
         AND ((g.area='content' AND side.area IN ('search_console','keywords','knowledge'))
         OR (g.capability,side.area) IN (
         ('content.care','actions'),('content.pages','actions'),('content.page','actions'),
         ('content.page_by_id','actions'),
         ('audit.compare_pages','search_console'),('audit.link_depth','search_console'),
         ('audit.pages','search_console'),('audit.chrome_speed_pages','search_console'),
         ('audit.site_comparison','search_console'),
         ('audit.site_comparison','rankings'),('audit.site_comparison','domains'),
         ('audit.page','search_console'),('audit.page_by_id','search_console'),
         ('audit.page','visitors'),('audit.page_by_id','visitors'),
         ('audit.page','keywords'),('audit.page_by_id','keywords'),
         ('audit.page','rankings'),('audit.page_by_id','rankings'),
         ('actions.suggestions','audit')))))
     AND NOT app.own_agent_feature(g.area)=ANY(i.disabled_modules||o.disabled_modules));
END $$;
REVOKE ALL ON FUNCTION app.own_agent() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.own_agent() TO cf_app;

-- The proof never enters the public access stamp.
DO $$
DECLARE source text:=pg_get_functiondef('app.identity()'::regprocedure);
 marker text:='WHERE g.selection IS NOT NULL AND a.org=g.organization_id AND a.customer=x.customer_id';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected identity definition'; END IF;
 EXECUTE replace(source,marker,marker||$add$
 UNION ALL
 SELECT 'agent:'||a.agent_id,a.workspace_id,a.organization_id,'run:'||a.run_id||':'||(c.value->>'generation')
 FROM c CROSS JOIN app.own_agent() a WHERE c.value->>'kind'='own_agent'$add$);
END $$;

CREATE FUNCTION app.agent_site_stamp(binding text,w app.workspace,actor text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(binding,w.id,w.organization_id,w.customer_id,w.access_revision,
   actor,app.config('epoch'),app.config('policy'))::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION app.agent_site_stamp(text,app.workspace,text) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION app.sites(requested uuid DEFAULT NULL)
RETURNS TABLE(actor text,binding text,site uuid,org uuid,customer uuid,domain text,organization text,stamp text,writable boolean,revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT id.actor,id.binding,a.site,a.org,a.customer,a.domain,a.organization,a.stamp,
   a.writable AND CASE WHEN id.granted_site IS NULL THEN true
     WHEN id.granted_site=app.grant_marker() THEN app.config('credential')::jsonb->>'right'<>'read' AND app.grant_opens(a.site,NULL)
     ELSE false END,w.revision
 FROM app.identity() id CROSS JOIN LATERAL app.authority(id.actor,requested) a
 JOIN app.workspace w ON w.id=a.site
 WHERE app.channel()<>'agent' AND (id.granted_site IS NULL OR (id.granted_site=a.site AND id.granted_org=a.org)
   OR (id.granted_site=app.grant_marker() AND id.granted_org=a.org AND EXISTS(SELECT FROM app.grant_site t
     WHERE t.grant_id=app.bound_grant(id.binding) AND t.workspace_id=a.site AND t.customer_id=a.customer OFFSET 0)))
 UNION ALL
 SELECT id.actor,id.binding,w.id,w.organization_id,w.customer_id,w.domain,o.name,
   app.agent_site_stamp(id.binding,w,id.actor),false,w.revision
 FROM app.identity() id JOIN app.workspace w ON w.id=id.granted_site AND w.organization_id=id.granted_org
 JOIN app.organization o ON o.id=w.organization_id
 WHERE app.channel()='agent' AND id.binding LIKE 'run:%' AND (requested IS NULL OR w.id=requested)
 ORDER BY 7,6,3
$$;

-- Keep the role's live read areas separate from the area selected for this call. Few capabilities
-- need a second module, which connections get from the same row of app.grant_opening.
CREATE FUNCTION app.agent_read_scope()
RETURNS TABLE(site uuid,area text,feature text,task uuid,selected boolean,bound boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.id,o.area,o.feature,r.package_id,
   app.config('credential')::jsonb->>'area' IN (o.area,'any'),
   w.id::text=app.config('site') AND w.organization_id::text=app.config('org')
     AND app.config('action')='read' AND r.actor=app.config('actor')
     AND app.agent_site_stamp('run:'||r.id||':'||r.generation,w,r.actor)=app.config('stamp')
 FROM app.own_agent() a JOIN jobs.agent_run r ON r.id=a.run_id
 JOIN app.workspace w ON w.id=a.workspace_id JOIN app.organization org ON org.id=a.organization_id
 CROSS JOIN app.installation i CROSS JOIN app.grant_opening o
 WHERE o.need='read' AND EXISTS(SELECT FROM app.own_agent_rights() g WHERE g.type=a.type AND g.area=o.area)
   AND (o.feature='' OR o.feature=app.own_agent_feature(o.area)
     OR (app.config('credential')::jsonb->>'capability',o.area,o.feature) IN (
       ('keywords.compare','keywords','competition'),
       ('domains.compare','domains','backlinks'),('domains.status','domains','backlinks'),
       ('domains.summary','domains','backlinks'),('domains.timeline','domains','backlinks'),
       ('domains.trends','domains','backlinks')))
   AND app.own_agent_feature(o.area)=ANY(app.features()||ARRAY[''])
   AND o.feature=ANY(app.features()||ARRAY[''])
   AND NOT app.own_agent_feature(o.area)=ANY(i.disabled_modules||org.disabled_modules)
   AND NOT o.feature=ANY(i.disabled_modules||org.disabled_modules)
$$;

CREATE FUNCTION app.own_agent_reads(w uuid,field text,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.agent_read_scope() s WHERE s.site=w
   AND (s.selected OR (app.config('credential')::jsonb->>'area'='content'
     AND field IN ('search_console','keywords','knowledge') AND module IS NULL))
   AND (field IS NULL OR s.area=field) AND (module IS NULL OR s.feature=module))
$$;
REVOKE ALL ON FUNCTION app.agent_read_scope(),app.own_agent_reads(uuid,text,text) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION app.grant_allows(w uuid,field text,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN
   CASE WHEN wanted='read' AND field IS NOT NULL THEN app.own_agent_reads(w,field,NULL) ELSE false END
 ELSE EXISTS(SELECT FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text AND i.granted_site=app.grant_marker()
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=w
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area=field AND r.need=wanted
   CROSS JOIN LATERAL app.authority(g.user_id,w) a
   WHERE a.org=g.organization_id AND a.customer=g.customer_id AND (wanted='read' OR a.writable)) END $$;

CREATE OR REPLACE FUNCTION app.grant_reads(w uuid,team uuid,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN team IS NULL AND app.own_agent_reads(w,NULL,module)
 ELSE EXISTS(SELECT FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text AND i.granted_site=app.grant_marker()
   JOIN app.grant_right r ON r.grant_id=g.id AND r.need='read'
   JOIN app.grant_opening o ON o.area=r.area AND o.need='read' AND (module IS NULL OR o.feature=module)
   WHERE CASE WHEN w IS NULL THEN i.granted_org=team ELSE EXISTS(SELECT FROM app.grant_site t CROSS JOIN LATERAL app.authority(g.user_id,w) a
     WHERE t.grant_id=g.id AND t.workspace_id=w AND a.org=g.organization_id AND a.customer=g.customer_id) END) END $$;

CREATE OR REPLACE FUNCTION app.grant_opens(w uuid,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN app.grant_reads(w,NULL,module)
 WHEN app.config('credential')::jsonb->>'area'='any'
   THEN app.config('credential')::jsonb->>'right'='read' AND app.grant_reads(w,NULL,module)
 ELSE EXISTS(SELECT FROM (SELECT app.config('credential')::jsonb AS v) c
   WHERE c.v->>'kind' IN ('api','mcp') AND EXISTS(SELECT FROM app.grant_opening o
     WHERE o.area=c.v->>'area' AND o.need=c.v->>'right' AND (module IS NULL OR o.feature=module))
   AND app.grant_allows(w,c.v->>'area',c.v->>'right')) END $$;

-- A bound run checks the stamp and its grant from the same statement snapshot.
DO $$
DECLARE source text:=pg_get_functiondef('app.permits(uuid,boolean)'::regprocedure);
 marker text:='WHEN session_user=''cf_app'' THEN app.site_open(target,writing)';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected permits definition'; END IF;
 EXECUTE replace(source,marker,$guard$WHEN app.channel()='agent' THEN NOT writing AND EXISTS(
   SELECT FROM app.agent_read_scope() s WHERE s.bound AND s.selected AND s.site=target AND s.feature='')
 $guard$||marker);
END $$;

CREATE OR REPLACE FUNCTION app.module_site(feature text,writing boolean) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN (
   SELECT s.site FROM app.agent_read_scope() s WHERE s.bound AND s.selected AND NOT writing
     AND s.feature=$1 AND s.feature<>'' LIMIT 1)
 ELSE (SELECT app.config('site')::uuid FROM app.organization o CROSS JOIN app.installation i
   WHERE session_user='cf_app' AND (app.channel()='app' OR app.grant_opens(app.config('site')::uuid,feature))
     AND o.id=app.config('org')::uuid AND feature=ANY(app.features()) AND NOT feature=ANY(i.disabled_modules||o.disabled_modules)
     AND app.site_open(app.config('site')::uuid,writing)) END
$$;

CREATE OR REPLACE FUNCTION app.person_or_grant(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR (app.channel()<>'agent' AND app.grant_opens(w,NULL)) $$;

-- Only for SELECT helpers. A NULL field uses the current read area. The channel is only a claim
-- of the caller, so the server role also needs the open site behind it.
CREATE FUNCTION app.catalog_reader(w uuid,field text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN EXISTS(
   SELECT FROM app.agent_read_scope() s WHERE s.site=w AND s.bound AND s.selected
     AND (field IS NULL OR s.area=field))
   WHEN session_user='cf_app' AND app.site_open(w,false) IS NOT TRUE THEN false
   ELSE app.person_or_grant(w) END
$$;
REVOKE ALL ON FUNCTION app.catalog_reader(uuid,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.catalog_reader(uuid,text) TO cf_app;

CREATE OR REPLACE FUNCTION app.site_market(w uuid) RETURNS TABLE(market text,language text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.market,s.language FROM app.workspace s
 WHERE s.id=w AND session_user='cf_app' AND app.site_open(w,false) AND app.catalog_reader(w,NULL)
$$;

CREATE OR REPLACE FUNCTION data.insight_visible(w uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.catalog_reader(w,'audit')
   AND app.config('action')='read' AND data.accessible_audit(w,a)
   AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
       AND data.expiry(r.checked_at)>extract(epoch FROM statement_timestamp())*1000)
$$;

-- Rankings can borrow audit and search data only from the same role and site.
CREATE OR REPLACE FUNCTION data.lends(w uuid,field text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='agent' THEN EXISTS(
   SELECT FROM app.agent_read_scope() s WHERE s.bound AND s.site=w AND s.area=field
     AND (s.selected OR (field IN ('audit','search_console') AND app.config('credential')::jsonb->>'area'='rankings')))
 ELSE coalesce(app.site_open(w,false) AND (app.channel()='app' OR
   (app.catalog_reader(w,field) AND app.grant_allows(w,field,'read'))),false) END
$$;

-- pg_get_functiondef emits CREATE OR REPLACE with the installed projections and release checks.
DO $$
DECLARE r record; source text; marker constant text:='app.person_or_grant(w)';
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.received_audits(uuid)','audit'),
   ('data.crawl_durations(uuid,uuid[])','audit'),
   ('jobs.crawl_live(uuid,uuid)','audit'),
   ('data.read_chrome_speed(uuid,text,text,integer)','audit'),
   ('data.read_chrome_pages(uuid,text,integer)','audit'),
   ('data.read_site_comparison(uuid,uuid)','audit'),
   ('data.domain_visible(uuid)',NULL),
   ('data.lists_released(uuid,uuid[])',NULL)
 ) v(routine,field) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,marker))<>2 OR
      (SELECT provolatile FROM pg_proc WHERE oid=r.routine::regprocedure)<>'s'
     THEN RAISE EXCEPTION 'Unexpected reader %',r.routine; END IF;
   EXECUTE replace(source,marker,CASE r.routine
     WHEN 'data.received_audits(uuid)' THEN '(app.catalog_reader(w,''audit'') OR app.catalog_reader(w,''content''))'
     WHEN 'data.lists_released(uuid,uuid[])' THEN
       '(app.catalog_reader(w,NULL) AND (app.config(''credential'')::jsonb->>''kind''<>''own_agent'' OR app.module_site(''keywords'',false)=w))'
     ELSE format('app.catalog_reader(w,%L)',r.field) END);
 END LOOP;
END $$;

-- Content reads its existing projections without direct access to audit rows or operations.
CREATE FUNCTION data.agent_content_audits(w uuid,details boolean) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id FROM data.audit a JOIN app.workspace s ON s.id=a.workspace_id
 WHERE a.workspace_id=w AND (SELECT app.channel()='agent' AND app.catalog_reader(w,'content'))
   AND (NOT details OR data.expiry(a.checked_at)>extract(epoch FROM statement_timestamp())*1000)
   AND (EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND j.organization_id=s.organization_id
       AND j.customer_id=s.customer_id AND j.result_id=a.id AND j.status='completed')
     OR a.id=ANY((SELECT data.received_audits(w))::uuid[]))
$$;
REVOKE ALL ON FUNCTION data.agent_content_audits(uuid,boolean) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.content_basis(uuid)','data.accessible_audit(w,a.id)','a.id',false),
   ('data.content_pages(uuid,uuid)','data.insight_visible(w,a)','a',true),
   ('data.content_links(uuid,uuid,integer[])','data.insight_visible(w,a)','a',true),
   ('data.content_scores(uuid,uuid,uuid)','data.insight_visible(w,a.id)','a.id',true)
 ) v(routine,marker,audit,details) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected reader %',r.routine; END IF;
   source:=replace(source,'app.module_site(''content'',false)=w','(SELECT app.module_site(''content'',false)=w)');
   EXECUTE replace(source,r.marker,format(
     '(CASE WHEN (SELECT app.channel())=''agent'' THEN %s IN (SELECT data.agent_content_audits(w,%L)) ELSE %s END)',
     r.audit,r.details,r.marker));
 END LOOP;
END $$;

CREATE FUNCTION data.agent_content_run(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('summary',jsonb_build_object('auditId',a.id,'checkedAt',a.checked_at,
   'pagesChecked',a.pages_checked,'coverage',a.coverage,'source',a.source),'ruleVersion',a.rule_version,
   'retention',CASE WHEN data.expiry(a.checked_at)>extract(epoch FROM statement_timestamp())*1000
     THEN data.link_retention(w,a.id) ELSE 'none' END)
 FROM data.audit a WHERE (SELECT app.channel())='agent' AND a.workspace_id=w AND a.id=(SELECT data.content_basis(w))
$$;
REVOKE ALL ON FUNCTION data.agent_content_run(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.agent_content_run(uuid) TO cf_app;

-- NULL denies, an empty requirement permits any task, otherwise the row must match the assignment.
CREATE FUNCTION app.agent_task_scope(w uuid,assigned boolean) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.task IS NOT NULL THEN ARRAY[s.task]
   WHEN NOT assigned THEN ARRAY[]::uuid[] END
 FROM app.agent_read_scope() s WHERE s.bound AND s.selected AND s.site=w AND s.area='actions' AND s.feature=''
$$;
REVOKE ALL ON FUNCTION app.agent_task_scope(uuid,boolean) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.agent_task_scope(uuid,boolean) TO cf_app;
-- Same baseline and handover checks as data.audit_package, with the assignment resolved once.
CREATE FUNCTION data.agent_audit_packages(w uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id FROM data.work_package p WHERE p.workspace_id=w
   AND ARRAY[p.id] @> (SELECT app.agent_task_scope(w,false))
   AND (p.received_audit_id IS NULL OR p.received_audit_id=ANY((SELECT data.received_audits(w))::uuid[]))
   AND EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=p.id AND e.baseline)
$$;
REVOKE ALL ON FUNCTION data.agent_audit_packages(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.agent_audit_packages(uuid) TO cf_app;
ALTER POLICY audit_reader ON data.work_package USING (
 CASE WHEN (SELECT app.channel())='agent' THEN id IN (SELECT data.agent_audit_packages(app.config('site')::uuid))
 ELSE data.audit_package(workspace_id,id) END);

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.find_work(uuid,text[])','JOIN data.work_package p ON p.workspace_id=w','p.id'),
   ('data.previous_task(uuid,text)','WHERE NOT data.withheld_work(w,p.id)','p.id'),
   ('app.site_events(uuid,bigint,text,bigint,integer)','ON p.workspace_id=w AND p.id=t.package_id','p.id'),
   ('app.workspace_numbers(uuid)','FROM data.work_package WHERE workspace_id=w','id'),
   ('data.company_overview(uuid)','WHERE team AND p.workspace_id=w AND p.decision IS NULL','p.id'),
   ('data.company_overview(uuid)','WHERE team AND p.workspace_id=w AND p.fingerprint LIKE ''company:profile%''','p.id'),
   ('data.company_overview(uuid)','FROM data.company_proposal p WHERE p.workspace_id=w AND p.state=''open''','p.package_id'),
   ('data.task_record(uuid,uuid)','WHERE workspace_id=w AND id=task','task'),
   ('data.task_overlay(uuid)','WHERE p.workspace_id=w','p.id'),
   ('data.task_impact(uuid,uuid)','WHERE workspace_id=w AND id=task','task'),
   ('data.impact_list(uuid)','WHERE m.workspace_id=w','m.package_id'),
   ('data.action_events(uuid,bigint,integer)','ON p.workspace_id=w AND p.id=x.package_id','p.id'),
   ('data.free_work(uuid,uuid)','(task IS NULL OR x.id=task)','x.id'),
   ('data.project_proofs(uuid,uuid)','(task IS NULL OR e.package_id=task)','e.package_id'),
   ('data.project_work_context(uuid,uuid)','(task IS NULL OR p.id=task)','p.id'),
   ('data.publications(uuid,uuid)','(task IS NULL OR c.package_id=task)','c.package_id'),
   ('data.read_data_work(uuid,uuid)','(task IS NULL OR p.id=task)','p.id')
 ) v(routine,marker,task) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.marker,r.marker||format(
     ' AND ((SELECT app.channel())<>''agent'' OR ARRAY[%s] @> (SELECT app.agent_task_scope(w,%L)))',
     r.task,r.routine='data.publications(uuid,uuid)'));
 END LOOP;
END $$;

-- The run is a distinct recipient. A release to an individual connection does not transfer.
CREATE OR REPLACE FUNCTION app.market_recipient(w uuid,channel text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
 JOIN app.workspace s ON s.id=w AND s.organization_id=a.granted_org
 WHERE g.kind=channel AND ((a.granted_site=w AND EXISTS(SELECT FROM app.market_reader r WHERE r.grant_id=g.id))
   OR (a.granted_site=app.grant_marker() AND app.grant_opens(w,NULL)))
 UNION ALL
 SELECT a.run_id FROM app.own_agent() a WHERE channel='mcp' AND a.workspace_id=w AND app.channel()='agent'
   AND app.grant_opens(w,'keywords')
$$;

CREATE FUNCTION app.sharing_channel() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.channel() WHEN 'agent' THEN 'mcp' ELSE app.channel() END
$$;
REVOKE ALL ON FUNCTION app.sharing_channel() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.sharing_channel() TO cf_app;

-- Only the release checks use the MCP channel. Connection lookups stay closed.
DO $$
DECLARE routine text; source text; name text;
BEGIN
 FOREACH routine IN ARRAY ARRAY[
   'app.agent_bound()',
   'app.report_readings(uuid,date,date,uuid)',
   'billing.discovery_uncovered(uuid)','billing.supplier_released(text,text,text)',
   'data.ai_check_shared(uuid,integer)','data.area_run_shared(jobs.area_run)',
   'data.check_page_released(data.domain_check,data.domain_check_page)',
   'data.document_shared(uuid,uuid,text)','data.finding_shared(uuid,text,uuid,uuid,bigint)',
   'data.grids_withheld(uuid,uuid)','data.lists_released(uuid,uuid[])','data.market_local(uuid,uuid)',
   'data.market_source(uuid,data.domain_observation)','data.market_withheld(uuid,text[])',
   'data.purchases_released(text[])','data.report_withheld(uuid,jsonb)',
   'data.visibility_asked(uuid,uuid[],bigint)','data.visibility_open()',
   'data.visibility_withheld(uuid,bigint,bigint,uuid)','data.website_delivery(uuid,text,text,boolean,uuid)',
   'data.withheld_market()','data.withheld_serps()','data.withheld_supplied_keywords(uuid)',
   'jobs.keyword_readable(uuid,uuid)','jobs.shared_keyword_orders(uuid)','jobs.shared_volume_orders()',
   'jobs.withheld_keyword_data(uuid)'
 ] LOOP
   source:=pg_get_functiondef(routine::regprocedure);
   IF position('app.channel()' IN source)=0 THEN RAISE EXCEPTION 'Unexpected definition of %',routine; END IF;
   EXECUTE replace(source,'app.channel()','app.sharing_channel()');
 END LOOP;
 FOREACH name IN ARRAY ARRAY['visibility_answer','visibility_citation','visibility_mention'] LOOP
   EXECUTE format('ALTER POLICY shared_only_in_app ON data.%I USING ((SELECT app.channel())=''app''
     OR ((SELECT app.channel())<>''agent'' AND (SELECT app.current_connection()) IS NULL)
     OR answer IN (SELECT data.visibility_open()))',name);
 END LOOP;
END $$;

-- Uncorrelated subqueries are InitPlans. No row supplies a site to a permission check.
DO $$
DECLARE relation regclass; name text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['data.audit_page'::regclass,'data.audit_edge'::regclass,
   'data.audit_exception'::regclass] LOOP
   EXECUTE format('ALTER POLICY visible ON %s USING (workspace_id=(SELECT app.config(''site'')::uuid)
     AND (SELECT CASE WHEN app.channel()=''agent'' THEN app.catalog_reader(app.config(''site'')::uuid,''audit'')
       ELSE app.permits(app.config(''site'')::uuid,false) END))',relation);
 END LOOP;
 FOREACH relation IN ARRAY ARRAY['data.url_ref'::regclass,'data.site_host'::regclass,
   'data.work_package'::regclass,'data.evidence'::regclass] LOOP
   EXECUTE format('ALTER POLICY visible ON %s USING (
     workspace_id=(SELECT app.config(''site'')::uuid) AND (SELECT app.permits(app.config(''site'')::uuid,false)))',relation);
 END LOOP;
 FOREACH name IN ARRAY ARRAY['keyword_list','keyword_saved_view','keyword_stage','keyword_tag'] LOOP
   EXECUTE format('ALTER POLICY %I ON data.%I USING (workspace_id=(SELECT app.module_site(''keywords'',false)))',
     name||'_select',name);
   EXECUTE format('ALTER POLICY %I ON data.%I USING (workspace_id=(SELECT app.module_site(''keywords'',true)))',
     name||'_change',name);
 END LOOP;
END $$;
ALTER POLICY workspace_read ON app.workspace USING (
 id=(SELECT app.config('site')::uuid) AND
 ((SELECT app.permits(app.config('site')::uuid,false)) OR (SELECT app.site_open(app.config('site')::uuid,false))));
-- Resolve the same completed jobs as jobs.published without re-entering operation RLS per audit.
ALTER POLICY result_read ON data.audit USING (
 workspace_id=(SELECT app.config('site')::uuid) AND (SELECT app.permits(app.config('site')::uuid,false))
 AND CASE WHEN (SELECT app.channel())='agent' THEN (operation_id,id) IN (
   SELECT j.id,j.result_id FROM jobs.operation j
   WHERE j.workspace_id=(SELECT app.config('site')::uuid) AND j.status='completed')
 ELSE jobs.published(workspace_id,operation_id,id) END);
ALTER POLICY detail_lifetime ON data.audit_page USING (
 workspace_id=(SELECT app.config('site')::uuid) AND audit_id IN (
   SELECT a.id FROM data.audit a WHERE a.workspace_id=(SELECT app.config('site')::uuid)
     AND data.expiry(a.checked_at)>extract(epoch FROM transaction_timestamp())*1000));
ALTER POLICY read_decision ON data.content_decision USING (workspace_id=(SELECT app.module_site('content',false)));
ALTER POLICY read_brief ON data.content_brief USING (
 workspace_id=(SELECT app.module_site('content',false)) AND NOT app.in_trash(workspace_id,'content.brief',id::text));

-- The document kind and view area vary by row. Compare them to the bound site's open modules.
CREATE FUNCTION app.agent_read_modules() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT s.feature FROM app.agent_read_scope() s WHERE s.bound AND s.selected AND s.feature<>''
$$;
REVOKE ALL ON FUNCTION app.agent_read_modules() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.agent_read_modules() TO cf_app;
ALTER POLICY read_document ON data.document USING (
 CASE WHEN (SELECT app.channel())='agent' THEN workspace_id=(SELECT app.config('site')::uuid)
   AND data.document_module(kind) IN (SELECT app.agent_read_modules())
 ELSE workspace_id=app.module_site(data.document_module(kind),false) END);
ALTER POLICY saved_view_own ON app.saved_view USING (user_id=app.config('actor') AND
 CASE WHEN (SELECT app.channel())='agent' THEN workspace_id=(SELECT app.config('site')::uuid)
   AND app.view_module(area) IN (SELECT app.agent_read_modules())
 ELSE workspace_id=app.module_site(app.view_module(area),false) END);

-- These tables used the general website permission before catalog reads.
DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY['data.audit'::regclass,'jobs.operation'::regclass] LOOP
   EXECUTE format('CREATE POLICY agent_audit ON %s AS RESTRICTIVE FOR SELECT TO cf_app
     USING ((SELECT app.channel())<>''agent'' OR
       (SELECT app.grant_allows(app.config(''site'')::uuid,''audit'',''read'')))',relation);
 END LOOP;
END $$;
CREATE POLICY agent_assignment ON data.evidence AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())<>'agent' OR ARRAY[package_id] @> (SELECT app.agent_task_scope(app.config('site')::uuid,false)));

-- Deny before opening a file or resolving people. Keep the existing purchase checks.
DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.task_holder()','LEFT JOIN app.access_grant g ON ''grant:''||g.id=p.binding',
     'LEFT JOIN app.access_grant g ON ''grant:''||g.id=p.binding WHERE app.channel()<>''agent'''),
   ('jobs.agent_runs(uuid,integer)','BEGIN',
     'BEGIN IF app.channel()=''agent'' THEN RAISE insufficient_privilege; END IF;'),
   ('jobs.find_agent_runs(uuid,jsonb)','BEGIN',
     'BEGIN IF app.channel()=''agent'' THEN RAISE insufficient_privilege; END IF;'),
   ('jobs.work_entries(uuid)','JOIN jobs.agent_run r ON s.agents',
     'JOIN jobs.agent_run r ON s.agents AND (SELECT app.channel())<>''agent'''),
   ('app.service_overview(uuid,text)','OR NOT EXISTS(SELECT FROM app.identity())',
     'OR app.channel()=''agent'' OR NOT EXISTS(SELECT FROM app.identity())'),
   ('app.program_consent_missing()','SELECT EXISTS(SELECT FROM app.identity())',
     'SELECT app.channel()<>''agent'' AND EXISTS(SELECT FROM app.identity())'),
   ('data.insight_link_metrics(uuid,uuid,integer[],integer)','IF data.insight_visible(w,a) IS NOT TRUE',
     'IF (data.insight_visible(w,a) OR (ordinals IS NULL AND trail IS NULL
       AND a=data.content_basis(w) AND a IN (SELECT data.agent_content_audits(w,true)))) IS NOT TRUE'),
   ('data.accessible_audit(uuid,uuid)','AND app.permits(w,false)',
     'AND app.permits(w,false) AND (app.channel()<>''agent'' OR app.grant_allows(w,''audit'',''read''))'),
   ('app.site_approvals(uuid)','IF session_user<>''cf_app'' OR app.permits(w,false) IS NOT TRUE',
     'IF session_user<>''cf_app'' OR app.channel()=''agent'' OR app.permits(w,false) IS NOT TRUE'),
   ('app.export_open(uuid,uuid,text,text,text)','IF (CASE WHEN w IS NULL THEN',
     'IF app.channel()=''agent'' OR (CASE WHEN w IS NULL THEN'),
   ('data.work_team(uuid)','AND app.permits(w,false)','AND app.channel()<>''agent'' AND app.permits(w,false)'),
   ('data.market_readable(data.document)','WHEN ''mcp'' THEN ''mcp'' END',
     'WHEN ''mcp'' THEN ''mcp'' WHEN ''own_agent'' THEN ''mcp'' END')
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $$;
