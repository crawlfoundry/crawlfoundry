-- One origin per period. Keep the same watched questions, settled runs and
-- recount boundary for the visibility page and the dashboard. RLS stays on.
CREATE FUNCTION data.visibility_origins(w uuid, reader jsonb)
RETURNS TABLE(origin text,recent bigint,answers bigint,waiting bigint,"before" bigint,mentioned bigint,at_ms bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.origin,count(*) FILTER (WHERE x.recent),
   count(*) FILTER (WHERE x.recent AND x.mentioned IS NOT NULL),
   count(*) FILTER (WHERE x.recent AND x.open),count(*) FILTER (WHERE NOT x.recent AND x.open),
   count(*) FILTER (WHERE x.recent AND x.mentioned),
   max(x.measured_at) FILTER (WHERE x.recent AND x.mentioned IS NOT NULL)
 FROM (SELECT a.origin,a.mentioned,a.measured_at,a.measured_at>=(reader->>'since')::bigint AS recent,
     a.counted_at IS NULL OR (c.workspace_id IS NOT NULL AND (c.reached IS NULL OR a.answer>c.reached)) AS open
   FROM data.visibility_answer a LEFT JOIN data.visibility_recount c ON c.workspace_id=a.workspace_id
   WHERE a.workspace_id=w AND a.prompt IN (SELECT (q->>'id')::uuid FROM jsonb_array_elements(reader->'questions') q)
     AND (a.run IS NULL OR a.run NOT IN (SELECT (r->>'id')::uuid FROM jsonb_array_elements(reader->'runs') r
       WHERE r->>'settled'='false'))
     AND a.measured_at>=(reader->>'before')::bigint AND a.measured_at<(reader->>'until')::bigint) x
 GROUP BY x.origin ORDER BY 3 DESC,1
$$;

-- Use the report library's own draft, trash, sharing and membership checks.
CREATE FUNCTION app.dashboard_reports(team uuid,w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE batch jsonb; total integer:=0; drafts integer:=0; scheduled integer:=0; newest bigint;
BEGIN
 LOOP
   batch:=app.report_directory(team,w,'{}',(batch->(-1)->>'updatedAt')::bigint,
     (batch->(-1)->>'id')::uuid,501);
   newest:=coalesce(newest,(batch->0->>'updatedAt')::bigint);
   total:=total+jsonb_array_length(batch);
   SELECT drafts+count(*) FILTER(WHERE e->>'draft'='true'),
     scheduled+count(*) FILTER(WHERE e#>>'{schedule,state}'='active')
   INTO drafts,scheduled FROM jsonb_array_elements(batch) e;
   EXIT WHEN jsonb_array_length(batch)<501;
 END LOOP;
 RETURN jsonb_build_object('value',total-drafts,'asOf',newest,'reports',total,
   'drafts',drafts,'scheduled',scheduled);
END $$;

CREATE FUNCTION data.dashboard_audits(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('auditId',id,'checkedAt',checked_at,
   'pagesChecked',pages_checked,'findingCount',finding_count,'warningCount',warning_count,
   'coverage',coverage,'checked',(stats->>'checked')::int,'errors',(stats->>'errors')::int,
   'affected',(stats->>'affected')::int,'levels',stats->'levels') ORDER BY checked_at DESC NULLS LAST,revision DESC NULLS LAST),'[]')
 FROM (SELECT id,checked_at,pages_checked,finding_count,warning_count,coverage,stats,revision
   FROM data.audit WHERE workspace_id=w ORDER BY checked_at DESC NULLS LAST,revision DESC NULLS LAST LIMIT 2) a
$$;

-- Invoker rights are intentional. Each statement runs with the same bound
-- workspace as a single read. Never switch RLS settings in a query plan.
CREATE FUNCTION app.dashboard_inputs(w uuid,team uuid,person text,revision text,targets text[],
 since_ms bigint,until_ms bigint,figures boolean,current_agents boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb:='{}'; features jsonb; a uuid; v jsonb; last_day date; day_no integer;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF w IS NOT NULL THEN
   PERFORM set_config('cf.site',w::text,true),set_config('cf.org',team::text,true),
     set_config('cf.actor',person,true),set_config('cf.action','read',true),set_config('cf.stamp',revision,true);
   -- module_settings requires a session and active membership.
   features:=app.module_settings(w);
   IF features IS NULL OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 END IF;
 SELECT jsonb_build_object('entries',coalesce(jsonb_agg(jsonb_build_object(
   'operation_id',e.operation_id,'kind',e.kind,'status',e.status,'created_at',e.created_at,
   'detail',e.detail,'crawl',CASE WHEN e.kind='audit' THEN
     (SELECT jsonb_build_array(j.input->'mode',j.input->'scope',j.input->'urls',j.input->'packageId',j.input->'render')
      FROM jobs.operation j WHERE j.workspace_id=w AND j.id=e.operation_id AND j.organization_id=team) END,'grant_id',e.grant_id,
   'grant_client',e.grant_client,'grant_kind',e.grant_kind,'mine',e.mine,'origin',e.origin)), '[]')) INTO result
 FROM (
   SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.run_entries(w,NULL,NULL,since_ms,until_ms,false,false) WHERE w IS NOT NULL
   UNION ALL SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.purchase_entries(w,NULL,false,NULL,NULL,since_ms,until_ms,false,false) WHERE w IS NOT NULL
   UNION ALL SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.work_entries(w,NULL,NULL,since_ms,until_ms,false,false) WHERE w IS NOT NULL
   UNION ALL SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.work_entries(w,NULL,ARRAY['agent'],0,since_ms,false,true)
     WHERE current_agents AND w IS NOT NULL AND since_ms>0
       AND (status IN ('queued','running') OR detail->>'awaiting'='true')
   UNION ALL SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.link_check_entries(w,NULL,NULL,since_ms,until_ms,false,false) WHERE w IS NOT NULL
   UNION ALL SELECT operation_id,kind,status,created_at,mine,origin,detail,grant_id,grant_client,grant_kind
     FROM jobs.check_entries(team,w,NULL,NULL,since_ms,until_ms,false,false)
 ) e;
 IF w IS NULL THEN RETURN result; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(result->'entries') e WHERE e->>'kind' IN ('serp','tracking')
    AND e->>'status'='failed') THEN
   result:=result||jsonb_build_object('gaps',(SELECT coalesce(jsonb_agg(operation_id),'[]')
     FROM jobs.ranking_gaps(w,since_ms)));
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(result->'entries') e WHERE e->>'kind'='metrics'
    AND e->>'status'='failed') THEN
   SELECT result||jsonb_build_object('metrics',coalesce(jsonb_object_agg(k.operation_id,k.ids),'{}'))
   INTO result FROM (
     SELECT p.operation_id,jsonb_agg(t->>'id' ORDER BY t->>'id') AS ids
     FROM jsonb_array_elements(result->'entries') e
     CROSS JOIN LATERAL jobs.purchase_entries(w,(e->>'operation_id')::uuid,false,NULL,ARRAY['metrics'],
       since_ms,until_ms,false,false) p
     CROSS JOIN LATERAL jsonb_array_elements(p.detail->'targets') t
     WHERE e->>'kind'='metrics' AND p.kind='metrics' AND p.operation_id=(e->>'operation_id')::uuid
     GROUP BY p.operation_id,p.detail->>'requested'
     HAVING count(*)=(p.detail->>'requested')::integer
   ) k;
 END IF;
 IF NOT figures THEN RETURN result; END IF;
 result:=result||jsonb_build_object('audit',data.dashboard_audits(w),'enabled',(features->'installation'),'allowed',features->'organization');
 IF app.module_site('keywords',false)=w THEN
   day_no:=(statement_timestamp() AT TIME ZONE 'UTC')::date-date '1970-01-01';
   SELECT jsonb_build_object('at',max(observed_at),'pos1',count(*) FILTER (WHERE pos=1),
     'pos2_3',count(*) FILTER (WHERE pos BETWEEN 2 AND 3),'pos4_10',count(*) FILTER (WHERE pos BETWEEN 4 AND 10))
   INTO v FROM (SELECT DISTINCT ON (keyword_id) observed_at,"position" pos
     FROM data.rank_latest WHERE workspace_id=w AND day<=day_no
     ORDER BY keyword_id,day DESC,observed_at DESC,profile DESC) latest;
   result:=result||jsonb_build_object('rankings',v);
 END IF;
 IF app.module_site('visibility',false)=w THEN
   v:=data.visibility_reader(w,NULL,NULL,1);
   SELECT least((to_timestamp(max(measured_at)/1000.0) AT TIME ZONE (v->>'zone'))::date,
     (v#>>'{period,to}')::date) INTO last_day FROM data.visibility_answer WHERE workspace_id=w;
   SELECT jsonb_build_object('answers',answers,'mentioned',mentioned,'at',at_ms,'partial',answers<recent) INTO v
   FROM data.visibility_origins(w,data.visibility_reader(w,last_day-29,last_day,NULL))
   WHERE answers>0 ORDER BY answers DESC,origin LIMIT 1;
   result:=result||jsonb_build_object('visibility',v);
 END IF;
 IF app.module_site('content',false)=w THEN
   a:=data.content_basis(w);
   SELECT jsonb_build_object('at',r.checked_at,'origin',x.origin,'pages',data.content_pages(w,a),
     'metrics',data.insight_link_metrics(w,a,NULL::int[],NULL::int),
     'source',CASE WHEN r.source<>'sample' AND app.module_site('googleSearch',false)=w
       THEN data.source_status(w,'googleSearch') END,
     'decisions',coalesce((SELECT jsonb_agg(jsonb_build_object('path',d.source,'until',d.until))
       FROM data.content_decision d WHERE d.workspace_id=w AND d.kind='page'),'[]'))
   INTO v FROM data.audit r JOIN app.workspace x ON x.id=r.workspace_id AND x.organization_id=team
   WHERE r.workspace_id=w AND r.id=a;
   result:=result||jsonb_build_object('content',v);
 END IF;
 IF app.module_site('backlinks',false)=w THEN
   SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') INTO v
   FROM data.domain_documents(w,targets,ARRAY['linkReport'],(statement_timestamp() AT TIME ZONE 'UTC')::date::text,4,1,NULL) d
   WHERE d.body#>>'{report,type}'='linkTotals';
   result:=result||jsonb_build_object('backlinks',v);
 END IF;
 IF app.module_site('reports',false)=w THEN
   result:=result||jsonb_build_object('reports',app.dashboard_reports(team,w));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION data.dashboard_audits(uuid),data.visibility_origins(uuid,jsonb),app.dashboard_reports(uuid,uuid),
 app.dashboard_inputs(uuid,uuid,text,text,text[],bigint,bigint,boolean,boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.dashboard_audits(uuid),data.visibility_origins(uuid,jsonb),app.dashboard_reports(uuid,uuid),
 app.dashboard_inputs(uuid,uuid,text,text,text[],bigint,bigint,boolean,boolean) TO cf_app;
