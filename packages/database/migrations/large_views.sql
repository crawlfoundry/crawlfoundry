-- The program list needs the same filters and evidence, without the folder rollup.
-- Limit the switch to this call, including the existing enrichment wrappers.
CREATE FUNCTION data.inventory_rows(w uuid,a uuid,kind text,ordering text,reverse_order boolean,
 page_number int,structure_filter text,needle text,criterion text,directory text,markup_type text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM set_config('cf.inventory_rows','on',true);
 result:=data.insight_inventory(w,a,NULL,kind,ordering,reverse_order,page_number,
   structure_filter,needle,criterion,directory,false,markup_type)-'stats';
 PERFORM set_config('cf.inventory_rows','',true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.inventory_rows(uuid,uuid,text,text,boolean,int,text,text,text,text,text)
 FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.inventory_rows(uuid,uuid,text,text,boolean,int,text,text,text,text,text) TO cf_app;

DO $inventory$
DECLARE
 source text:=pg_get_functiondef('data.inventory_window(uuid,uuid,uuid,text,text,boolean,integer,text,text,text,text,boolean,text)'::regprocedure);
 start_at text:='RETURN (WITH connected AS MATERIALIZED (';
 rollup text:='), groups AS MATERIALIZED (';
 page_at text:='), candidates AS (';
 finish text:='AND p.ordinal=s.ordinal);';
 projection text:='SELECT m.* FROM measured m';
 marker text;
 narrow text;
BEGIN
 FOREACH marker IN ARRAY ARRAY[start_at,rollup,page_at,finish,projection] LOOP
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected inventory definition'; END IF;
 END LOOP;
 -- force_custom_plan prunes the unused facts expressions before the narrow CTE is filled.
 narrow:=substr(source,strpos(source,start_at),strpos(source,rollup)-strpos(source,start_at))
   ||rollup||' SELECT NULL::text AS folder,count(*) AS amount,NULL::jsonb AS stats FROM filtered '
   ||substr(source,strpos(source,page_at),strpos(source,finish)+length(finish)-strpos(source,page_at));
 narrow:=replace(narrow,projection,'SELECT m.ordinal,m.path,m.metric FROM measured m');
 -- Keep the narrow plan in one query, called once after the window's access checks.
 EXECUTE format($ddl$
   CREATE FUNCTION data.inventory_page_rows(w uuid,a uuid,kind text,ordering text,reverse_order boolean,
     page_number int,structure_filter text,needle text,criterion text,directory text,markup_type text,is_static boolean)
   RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
   SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS %L
 $ddl$,'DECLARE focus CONSTANT uuid:=NULL; by_folder CONSTANT boolean:=false; BEGIN '||narrow||' END');
 EXECUTE replace(source,start_at,$call$IF NOT by_folder AND focus IS NULL AND app.config('inventory_rows')='on' THEN
   RETURN data.inventory_page_rows(w,a,kind,ordering,reverse_order,page_number,
     structure_filter,needle,criterion,directory,markup_type,is_static);
 END IF;
 $call$||start_at);
END $inventory$;
REVOKE ALL ON FUNCTION data.inventory_page_rows(uuid,uuid,text,text,boolean,int,text,text,text,text,text,boolean)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- One authorized directory, one rate per installation and one allowance per team.
-- Bind in a separate statement before calling any site-bound reader.
CREATE FUNCTION app.dashboard_sites()
RETURNS TABLE(site uuid,org uuid,person text,stamp text,card jsonb,activity boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; received uuid[]; features jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app' OR app.ready() IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 FOR r IN
   WITH scope AS MATERIALIZED (SELECT * FROM app.sites(NULL)),
   teams AS MATERIALIZED (
     SELECT t.org,billing.free_audit_pages(t.org) AS free FROM (SELECT DISTINCT s.org FROM scope s) t
   )
   SELECT s.site,s.org,s.actor,s.stamp,w.origin,w.offline,w.display_name,w.page_limit,w.overview_hidden,
     p.granted_site IS NULL AND (m.role IN ('owner','admin') OR m.level='manage') AS manager,
     (SELECT billing.compute_rates()) AS rates,t.free,coalesce(l.pages,10) AS sample,
     EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=s.site AND j.organization_id=s.org
       AND (m.role IN ('owner','admin') OR j.customer_id=s.customer)) AS jobs,
     EXISTS(SELECT FROM data.transferred_audit a WHERE a.workspace_id=s.site AND a.organization_id=s.org) AS transfer,
     EXISTS(SELECT FROM data.measurement_source a WHERE a.workspace_id=s.site AND a.organization_id=s.org
       AND a.customer_id=s.customer) AS indicators
   FROM scope s JOIN teams t ON t.org=s.org
   JOIN app.identity() p ON p.actor=s.actor AND p.binding=s.binding
   JOIN app.workspace w ON w.id=s.site AND w.organization_id=s.org AND w.customer_id=s.customer
   JOIN app.membership m ON m.organization_id=s.org AND m.user_id=s.actor AND m.active
   LEFT JOIN app.audit_lab_setting l ON l.workspace_id=s.site
 LOOP
   site:=r.site; org:=r.org; person:=r.actor; stamp:=r.stamp;
   PERFORM set_config('cf.site',site::text,true),set_config('cf.org',org::text,true),
     set_config('cf.actor',person,true),set_config('cf.action','read',true),set_config('cf.stamp',stamp,true);
   features:=app.module_settings(site);
   IF features IS NULL THEN RAISE insufficient_privilege; END IF;
   received:=CASE WHEN r.transfer THEN nullif(data.received_audits(site),'{}'::uuid[]) END;
   activity:=r.jobs OR received IS NOT NULL;
   card:=jsonb_build_object('origin',r.origin,'offline',r.offline,'displayName',r.display_name,
     'pageLimit',r.page_limit,'overviewHidden',r.overview_hidden,'canManage',r.manager,
     'httpReady',CASE WHEN r.origin IS NULL THEN false ELSE app.http_ready(site) END,
     'features',features,'indicators',CASE WHEN r.indicators THEN data.site_indicators(site) END,
     'rates',r.rates,'sample',r.sample,'free',r.free,'receivedAudits',received);
   RETURN NEXT;
 END LOOP;
END $$;

-- Keep job, publication and transfer RLS on the calling role. Rebind even on
-- direct calls. The boolean only requests a lookup, never grants an audit.
CREATE FUNCTION app.dashboard_activity(w uuid,team uuid,person text,revision_stamp text,received boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp
 SET plan_cache_mode=force_custom_plan AS $$
DECLARE result jsonb;
BEGIN
 PERFORM set_config('cf.site',w::text,true),set_config('cf.org',team::text,true),
   set_config('cf.actor',person,true),set_config('cf.action','read',true),set_config('cf.stamp',revision_stamp,true);
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app' OR app.permits(w,false) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 WITH recent AS MATERIALIZED (
   SELECT j.id AS "operationId",j.input->>'packageId' AS "packageId",j.workspace_id AS "workspaceId",j.status,
     j.status IN ('queued','running','acceptance_unknown') AND j.cancel_requested_at IS NULL
       AND app.config('credential')::jsonb->>'kind'='session'
       AND ((j.actor=person AND j.access_revision=revision_stamp) OR app.cancel_manager(team)) AS "canCancel",
     j.cancel_requested_at IS NOT NULL AS "cancelRequested",
     CASE WHEN j.status IN ('completed','blocked','unresolved','failed','cancelled') THEN
       CASE WHEN j.compute_lab_urls IS NOT NULL THEN billing.audit_capture(j.id)
       ELSE coalesce(j.compute_charged,CASE WHEN j.price=0 AND j.compute_version IS NULL THEN 0 END) END
     END AS "chargedCents",
     CASE WHEN j.status IN ('blocked','unresolved','failed','cancelled')
       THEN j.price+coalesce(j.compute_maximum,0) END AS "retryCents",
     CASE WHEN j.compute_version IS NOT NULL THEN
       (CASE WHEN j.compute_lab_urls IS NOT NULL THEN '{"combined":true}'::jsonb ELSE '{}'::jsonb END)
       ||jsonb_build_object('priceVersion',j.compute_version,'maximumCents',j.compute_maximum,
         'chargedCents',j.compute_charged,'pages',j.compute_pages,'renderedPages',j.compute_rendered,
         'lighthouse',CASE WHEN j.compute_lab>0 THEN coalesce(billing.lab_charge_of(j.id),
           jsonb_build_object('maximumCents',j.compute_lab,'chargedCents',NULL,'urls',NULL,
            'reserved',j.compute_lab_urls IS NOT NULL AND j.status IN ('queued','running','acceptance_unknown'),
            'skipped',billing.lab_skipped(j.id))) END) END AS "crawlCharge",
     j.created_at AS "createdAt",CASE WHEN j.status='running' AND j.public_https_approval_id IS NOT NULL
       THEN jobs.crawl_progress(w,j.id) END AS progress,j.reason,
     CASE WHEN j.status='completed' THEN j.result_id END AS "auditId"
   FROM jobs.operation j WHERE j.workspace_id=w AND j.organization_id=team
   ORDER BY j.created_at DESC,j.id DESC LIMIT 50
 ), totals AS MATERIALIZED (
   SELECT j.status,count(*) AS n FROM jobs.operation j
   WHERE j.workspace_id=w AND j.organization_id=team AND (SELECT count(*)=50 FROM recent) GROUP BY j.status
 ), latest AS (
   SELECT a.id AS "auditId",a.workspace_id AS "workspaceId",a.domain,a.revision,a.source,
     a.checked_at AS "checkedAt",a.page_limit AS "pageLimit",a.pages_checked AS "pagesChecked",
     a.finding_count AS "findingCount",a.warning_count AS "warningCount",a.coverage,a.next_action AS "nextAction",
     CASE WHEN a.source IN ('http','rendered') THEN (
       SELECT jsonb_strip_nulls(jsonb_build_object('publicHttps',true,
         'renderFallback',CASE WHEN a.source='http' AND j.input ? 'render' THEN true END,
         'crawlLimits',CASE WHEN j.input ? 'scope' THEN jsonb_build_object(
           'maxDepth',j.input#>'{scope,maxDepth}','included',coalesce(jsonb_array_length(j.input#>'{scope,include}'),0),
           'excluded',coalesce(jsonb_array_length(j.input#>'{scope,exclude}'),0)) END,
         'interrupted',CASE WHEN a.source='http' AND a.coverage='partial' AND a.interrupted
           AND j.input->>'mode'='http' AND j.https_approval_id IS NULL AND j.price=0
           AND NOT j.input ?| ARRAY['render','packageId'] THEN true END,
         'extent',CASE WHEN a.crawl_mode IS NOT NULL THEN jsonb_build_object(
           'pageLimit',a.page_limit,'pagesChecked',a.pages_checked,
           'end',CASE WHEN a.interrupted THEN jsonb_build_object('code','interrupted')
             WHEN a.crawl_stop='limit' THEN jsonb_build_object('code','page_limit','value',a.page_limit)
             WHEN a.crawl_stop='time' THEN jsonb_build_object('code','time_limit')
             WHEN a.crawl_stop='throttled' THEN jsonb_build_object('code','rate_limited','value',a.crawl_throttled)
             WHEN a.crawl_stop='unreachable' THEN jsonb_build_object('code','unreachable')
             WHEN a.crawl_stop='skipped' THEN jsonb_build_object('code','pages_skipped','value',nullif(a.crawl_blocked,0))
             ELSE jsonb_build_object('code','site_complete','value',a.pages_checked) END,
           'linkMetrics',CASE WHEN a.coverage='complete' AND NOT a.interrupted AND a.crawl_mode='links'
             AND NOT j.input ?| ARRAY['scope','urls'] THEN 'assessable' ELSE 'not_assessable' END) END,
         'render',a.render,'device',a.device))
       FROM jobs.operation j WHERE j.workspace_id=w AND j.result_id=a.id AND j.public_https_approval_id IS NOT NULL
     ) END AS capture
   FROM data.audit a WHERE a.workspace_id=ANY(ARRAY[w])
   ORDER BY a.checked_at DESC NULLS LAST,a.revision DESC NULLS LAST LIMIT 1
 )
 SELECT jsonb_build_object(
   'latest',CASE WHEN received OR EXISTS(SELECT FROM recent WHERE status='completed')
     OR EXISTS(SELECT FROM totals WHERE status='completed')
     THEN (SELECT (to_jsonb(latest)-'capture')||coalesce(capture,'{}') FROM latest) END,
   'operations',coalesce((SELECT jsonb_agg(r ORDER BY r."createdAt" DESC,r."operationId" DESC) FROM recent r),'[]'),
   'counts',(SELECT jsonb_object_agg(status,n) FROM totals)) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION app.dashboard_sites(),app.dashboard_activity(uuid,uuid,text,text,boolean)
 FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.dashboard_sites(),app.dashboard_activity(uuid,uuid,text,text,boolean) TO cf_app;

-- Skip entire projections before planning their grants and costs. Presence
-- checks stay private. Only the original authorized entries can leave here.
CREATE FUNCTION jobs.dashboard_entries(w uuid,team uuid,since_ms bigint,until_ms bigint,current_agents boolean)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,
 terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app' OR app.ready() IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF w IS NOT NULL THEN
   IF w IS DISTINCT FROM app.config('site')::uuid OR team IS DISTINCT FROM app.config('org')::uuid
     OR app.config('action') IS DISTINCT FROM 'read' OR app.permits(w,false) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF EXISTS(SELECT FROM jobs.operation AS src WHERE src.workspace_id=w
         AND src.created_at>=since_ms AND (until_ms IS NULL OR src.created_at<until_ms))
      OR EXISTS(SELECT FROM jobs.visibility_batch AS src WHERE src.workspace_id=w
         AND measured_at>=since_ms AND (until_ms IS NULL OR measured_at<until_ms))
      OR EXISTS(SELECT FROM data.visibility_run AS src WHERE src.workspace_id=w
         AND started_at>=since_ms AND (until_ms IS NULL OR started_at<until_ms)) THEN
     RETURN QUERY SELECT e.* FROM jobs.run_entries(w,NULL,NULL,since_ms,until_ms,false,false) e;
   END IF;
   IF EXISTS(SELECT FROM jobs.keyword_order AS src WHERE src.workspace_id=w
         AND accepted_at>=since_ms AND (until_ms IS NULL OR accepted_at<until_ms))
      OR EXISTS(SELECT FROM jobs.market_order AS src WHERE src.workspace_id=w AND (bundle_id IS NOT NULL
         OR (accepted_at>=since_ms AND (until_ms IS NULL OR accepted_at<until_ms))))
      OR EXISTS(SELECT FROM jobs.local_volume_order AS src WHERE src.workspace_id=w
         AND accepted_at>=since_ms AND (until_ms IS NULL OR accepted_at<until_ms))
      OR EXISTS(SELECT FROM jobs.company_brief AS src WHERE src.workspace_id=w
         AND src.created_at>=since_ms AND (until_ms IS NULL OR src.created_at<until_ms)) THEN
     RETURN QUERY SELECT e.* FROM jobs.purchase_entries(w,NULL,false,NULL,NULL,since_ms,until_ms,false,false) e;
   END IF;
   IF EXISTS(SELECT FROM jobs.agent_run AS src WHERE src.workspace_id=w
         AND src.created_at>=since_ms AND (until_ms IS NULL OR src.created_at<until_ms))
      OR EXISTS(SELECT FROM jobs.area_run AS src WHERE src.workspace_id=w
         AND accepted_at>=since_ms AND (until_ms IS NULL OR accepted_at<until_ms))
      OR EXISTS(SELECT FROM jobs.area_schedule AS src WHERE src.workspace_id=w
         AND confirmed_at>=since_ms AND (until_ms IS NULL OR confirmed_at<until_ms))
      OR EXISTS(SELECT FROM data.discovery_task AS src WHERE src.workspace_id=w AND coalesce(accepted_at,src.created_at)>=since_ms
         AND (until_ms IS NULL OR coalesce(accepted_at,src.created_at)<until_ms)) THEN
     RETURN QUERY SELECT e.* FROM jobs.work_entries(w,NULL,NULL,since_ms,until_ms,false,false) e;
   END IF;
   IF current_agents AND since_ms>0 AND EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w
     AND r.created_at>=0 AND r.created_at<since_ms) THEN
     RETURN QUERY SELECT e.* FROM jobs.work_entries(w,NULL,ARRAY['agent'],0,since_ms,false,true) e
       WHERE e.status IN ('queued','running') OR e.detail->>'awaiting'='true';
   END IF;
   IF EXISTS(SELECT FROM data.link_check c WHERE c.workspace_id=w
     AND c.created_at>=since_ms AND (until_ms IS NULL OR c.created_at<until_ms)) THEN
     RETURN QUERY SELECT e.* FROM jobs.link_check_entries(w,NULL,NULL,since_ms,until_ms,false,false) e;
   END IF;
 END IF;
 IF EXISTS(SELECT FROM data.domain_check c WHERE c.organization_id=team) THEN
   RETURN QUERY SELECT e.* FROM jobs.check_entries(team,w,NULL,NULL,since_ms,until_ms,false,false) e;
 END IF;
END $$;
REVOKE ALL ON FUNCTION jobs.dashboard_entries(uuid,uuid,bigint,bigint,boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.dashboard_entries(uuid,uuid,bigint,bigint,boolean) TO cf_app;

-- Only authorized receipts. As for a single receipt, deleted keywords never
-- supply a retry key. One missing target invalidates the entire set.
CREATE FUNCTION jobs.dashboard_metric_ids(w uuid,ids uuid[],since_ms bigint,until_ms bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH receipts AS MATERIALIZED (
   SELECT p.operation_id,(p.detail->>'requested')::int AS requested
   FROM jobs.purchase_entries(w,NULL,false,ids,ARRAY['metrics'],since_ms,until_ms,false,false) p
   WHERE session_user='cf_app' AND app.channel()='app' AND (SELECT app.permits(w,false))
     AND p.kind='metrics' AND p.operation_id=ANY(ids)
 ), complete AS (
   SELECT p.operation_id,jsonb_agg(k.id::text ORDER BY k.id::text) AS targets
   FROM receipts p JOIN app.workspace a ON a.id=w AND a.organization_id=app.config('org')::uuid
   JOIN jobs.keyword_order j ON j.workspace_id=w AND j.id=p.operation_id
     AND j.organization_id=a.organization_id AND j.customer_id=a.customer_id
   CROSS JOIN LATERAL jsonb_array_elements(j.plan#>'{quote,items}') i
   JOIN data.keyword k ON k.workspace_id=w AND k.id=(i->>'id')::uuid
   GROUP BY p.operation_id,p.requested HAVING count(*)=p.requested
 )
 SELECT coalesce(jsonb_object_agg(operation_id,targets),'{}') FROM complete
$$;
REVOKE ALL ON FUNCTION jobs.dashboard_metric_ids(uuid,uuid[],bigint,bigint) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.dashboard_metric_ids(uuid,uuid[],bigint,bigint) TO cf_app;

-- The profile may belong to another website of the same customer.
DO $links$
DECLARE source text:=pg_get_functiondef('data.domain_lists(uuid,text[],text[],text)'::regprocedure);
 marker text:='WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w))';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected domain scope'; END IF;
 EXECUTE replace(source,marker,$new$WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)
   WHERE EXISTS(SELECT FROM data.domain_profile p JOIN app.workspace a ON a.id=w
     AND p.organization_id=a.organization_id AND p.customer_id=a.customer_id WHERE p.domain=ANY(targets)))$new$);
END $links$;

DO $reports$
DECLARE source text:=pg_get_functiondef('app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer)'::regprocedure);
 marker text:='RETURN (WITH entries AS (';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected report directory'; END IF;
 EXECUTE replace(source,marker,$new$IF website IS NOT NULL AND NOT EXISTS(
   SELECT FROM data.document d WHERE d.workspace_id=website AND d.kind='report')
 THEN RETURN '[]'::jsonb; END IF;
 $new$||marker);
END $reports$;

-- Reuse the bound session's module_settings result. It already calls permits
-- and includes the site's setup exclusions. Keep every data read under RLS.
DO $figures$
DECLARE
 source text:=pg_get_functiondef('app.dashboard_inputs(uuid,uuid,text,text,text[],bigint,bigint,boolean,boolean)'::regprocedure);
 edit record;
 first_part text:=$a$FROM (
   SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind$a$;
 last_part text:=') e LEFT JOIN jobs.operation j ON';
BEGIN
 IF cardinality(string_to_array(source,first_part))<>2 OR cardinality(string_to_array(source,last_part))<>2
 THEN RAISE EXCEPTION 'Unexpected dashboard sources'; END IF;
 source:=replace(source,substr(source,strpos(source,first_part),strpos(source,last_part)-strpos(source,first_part)+1),
   'FROM jobs.dashboard_entries(w,team,since_ms,until_ms,current_agents)');
 FOR edit IN SELECT * FROM (VALUES
   ($old$SELECT result||jsonb_build_object('metrics',coalesce(jsonb_object_agg(k.operation_id,k.ids),'{}'))
   INTO result FROM (
     SELECT p.operation_id,jsonb_agg(t->>'id' ORDER BY t->>'id') AS ids
     FROM jsonb_array_elements(result->'entries') e
     CROSS JOIN LATERAL jobs.purchase_entries(w,(e->>'operation_id')::uuid,false,NULL,ARRAY['metrics'],
       since_ms,until_ms,false,false) p
     CROSS JOIN LATERAL jsonb_array_elements(p.detail->'targets') t
     WHERE e->>'kind'='metrics' AND p.kind='metrics' AND p.operation_id=(e->>'operation_id')::uuid
     GROUP BY p.operation_id,p.detail->>'requested'
     HAVING count(*)=(p.detail->>'requested')::integer
   ) k;$old$,
   $new$result:=result||jsonb_build_object('metrics',jobs.dashboard_metric_ids(w,ARRAY(
     SELECT (e->>'operation_id')::uuid FROM jsonb_array_elements(result->'entries') e
     WHERE e->>'kind'='metrics'),since_ms,until_ms));$new$),
   ('features jsonb;', 'features jsonb; last_answer bigint;'),
   ('IF features IS NULL OR app.permits(w,false) IS NOT TRUE THEN',
    'IF features IS NULL OR features->>''workspaceId'' IS DISTINCT FROM w::text THEN'),
   ($old$v:=data.visibility_reader(w,NULL,NULL,1);
   SELECT least((to_timestamp(max(measured_at)/1000.0) AT TIME ZONE (v->>'zone'))::date,
     (v#>>'{period,to}')::date) INTO last_day FROM data.visibility_answer WHERE workspace_id=w;$old$,
    $new$SELECT max(measured_at) INTO last_answer FROM data.visibility_answer WHERE workspace_id=w;
   v:=NULL;
   IF last_answer IS NOT NULL THEN
   v:=data.visibility_reader(w,NULL,NULL,1);
   last_day:=least((to_timestamp(last_answer/1000.0) AT TIME ZONE (v->>'zone'))::date,
     (v#>>'{period,to}')::date);$new$),
   ('WHERE answers>0 ORDER BY answers DESC,origin LIMIT 1;',
    'WHERE answers>0 ORDER BY answers DESC,origin LIMIT 1; END IF;'),
   ('a:=data.content_basis(w);',
    $new$v:=NULL;
   IF result->'audit'<>'[]'::jsonb THEN
   a:=data.content_basis(w);$new$),
   ('WHERE r.workspace_id=w AND r.id=a;', 'WHERE r.workspace_id=w AND r.id=a; END IF;')
 ) changes(marker,replacement)
 UNION ALL
 SELECT format('IF app.module_site(%L,false)=w THEN',f),
   format('IF features->''installation'' ? %L AND features->''organization'' ? %L THEN',f,f)
 FROM unnest(ARRAY['keywords','visibility','content','backlinks','reports']) f
 LOOP
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected dashboard definition'; END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $figures$;

-- Same module and settlement checks as visibility_origin, once per result page.
CREATE FUNCTION data.visibility_run_origins(w uuid,docs uuid[]) RETURNS TABLE(answer uuid,origin text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id,CASE WHEN r.plan IS NULL OR b.source='manual' THEN 'once' ELSE 'scheduled' END
 FROM data.visibility_run r LEFT JOIN jobs.visibility_batch b ON b.id=r.plan
 WHERE r.workspace_id=w AND w=(SELECT app.module_site('visibility',false)) AND r.id=ANY(docs)
   AND r.finished_at IS NOT NULL AND r.failure IS NULL
$$;
REVOKE ALL ON FUNCTION data.visibility_run_origins(uuid,uuid[]) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.visibility_run_origins(uuid,uuid[]) TO cf_app;
