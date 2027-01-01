-- Keep the existing access checks and grants of the projections.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.work_entries(uuid)', $a$app.agent_costs(a.organization_id,app.config('actor')) AS costs$a$,
    $b$app.agent_costs(a.organization_id,app.config('actor')) AS costs,
   (app.channel() IN ('api','mcp') OR (app.channel()='app' AND app.preferences(w)->>'canBuy'='true')) AS research_costs$b$),
   ('jobs.work_entries(uuid)', $a$'maximumCents',CASE WHEN t.kind='collect'$a$,
    $b$'maximumCents',CASE WHEN s.research_costs IS NOT TRUE THEN NULL WHEN t.kind='collect'$b$),
   ('jobs.work_entries(uuid)', $a$'chargedCents',CASE WHEN t.kind='collect'$a$,
    $b$'chargedCents',CASE WHEN s.research_costs IS NOT TRUE THEN NULL WHEN t.kind='collect'$b$),
   ('jobs.work_entries(uuid)', $a$'heldCents',CASE WHEN t.kind='collect'$a$,
    $b$'heldCents',CASE WHEN s.research_costs IS NOT TRUE THEN NULL WHEN t.kind='collect'$b$),
   ('jobs.run_supplier_usd(uuid,uuid,text,uuid)', $a$WHERE run_kind='discovery' AND$a$,
    $b$WHERE run_kind='discovery' AND (app.channel() IN ('api','mcp')
     OR (app.channel()='app' AND app.preferences(w)->>'canBuy'='true')) AND$b$),
   ('jobs.check_entries(uuid,uuid)', $a$'cancellable',coalesce(x.current AND$a$,
    $b$'cancellable',coalesce((app.channel()<>'app' OR EXISTS(
      SELECT FROM data.check_member(team,c.kind,true) m WHERE m.user_id=c.actor
        OR m.role IN ('owner','admin') OR m.level='manage')) AND x.current AND$b$),
   ('jobs.run_entries(uuid)', $a$'cancelRequested',j.cancel_requested_at IS NOT NULL$a$,
    $b$'cancelRequested',j.cancel_requested_at IS NOT NULL,
      'currentAccess',coalesce(app.channel()<>'app' OR (SELECT app.cancel_manager(t.team))
        OR (j.access_revision=app.config('stamp') AND j.customer_id=t.customer),false)$b$),
   ('jobs.work_entries(uuid)', $a$'taskId',r.package_id$a$,
    $b$'taskId',r.package_id,'agentId',r.agent_id,
   'awaiting',CASE WHEN s.works AND app.channel()='app' AND r.state='completed' THEN r.id IN (
     SELECT DISTINCT ON (t.package_id) t.run_id
     FROM jsonb_array_elements(app.site_approvals(w)) a
     JOIN data.task_step t ON t.workspace_id=w AND t.package_id=(a->>'taskId')::uuid
     WHERE a->>'decides'='true' AND t.kind IN ('asked','waitingForUser','submitted') AND t.run_id IS NOT NULL
     ORDER BY t.package_id,t.seq DESC
   ) ELSE false END$b$),
   ('jobs.work_entries(uuid)', $a$CASE WHEN s.costs AND r.settled_at IS NULL THEN r.maximum_cents ELSE 0 END$a$,
    $b$CASE WHEN s.costs THEN CASE WHEN r.settled_at IS NULL THEN r.maximum_cents ELSE 0 END END$b$),
   ('jobs.work_entries(uuid)', $a$'done',greatest(0,r.position_index-r.missing)$a$,
    $b$'sent',r.sent_index,'documentId',CASE WHEN app.channel()='app' THEN (SELECT d.id FROM unnest(r.documents) WITH ORDINALITY u(id,n)
      JOIN data.document d ON d.workspace_id=w AND d.id=u.id ORDER BY u.n LIMIT 1) END,'done',greatest(0,r.position_index-r.missing)$b$),
   ('jobs.work_entries(uuid)', $a$'nextCheckAt',c.next_at$a$, $b$'sent',0,'nextCheckAt',c.next_at$b$),
   ('jobs.work_entries(uuid)', $a$'reason',t.issue$a$,
    $b$'reason',t.issue,'sent',(SELECT count(*) FROM data.discovery_send d WHERE d.task_id=t.id)$b$),
   ('jobs.purchase_entries(uuid,uuid,boolean)', $a$'finishedAt',b.settled_at)$a$,
    $b$'finishedAt',b.settled_at)||CASE WHEN b.source='analysis' THEN coalesce((
      SELECT jsonb_build_object('stopping',a.state='cancelling')
      FROM jobs.knowledge_analysis a WHERE a.id=b.id AND a.workspace_id=b.workspace_id
        AND a.organization_id=b.organization_id),'{}'::jsonb) ELSE '{}'::jsonb END$b$),
   ('jobs.check_entries(uuid,uuid)', $a$'number',c.number$a$,
    $b$'number',c.number,'sent',(SELECT count(*) FROM jobs.check_call k WHERE k.order_id=o.id)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Filter inside the security boundary. Keep the original predicates and grants intact.
-- The first pass needs keys, status and attribution. Fetch receipts only for the page.
DO $build$
DECLARE
 routine regprocedure; source text; marker text; clause text; part record; family_name text; signature text;
 args text:='wanted_ids uuid[], wanted_kinds text[], since_ms bigint, until_ms bigint, open_only boolean, brief_only boolean';
BEGIN
 FOREACH routine IN ARRAY ARRAY['jobs.run_entries(uuid)'::regprocedure,
   'jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure,'jobs.work_entries(uuid)'::regprocedure,
   'jobs.link_check_entries(uuid)'::regprocedure,'jobs.check_entries(uuid,uuid)'::regprocedure] LOOP
   source:=pg_get_functiondef(routine);
   SELECT proname INTO STRICT family_name FROM pg_proc WHERE oid=routine;
   marker:='('||pg_get_function_identity_arguments(routine)||')';
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected arguments of %',routine; END IF;
   source:=replace(source,marker,left(marker,-1)||', '||args||')');
   IF family_name='link_check_entries' THEN
     marker:='FROM data.link_check_row r WHERE ';
     IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected link rows'; END IF;
     source:=replace(source,marker,marker||'NOT brief_only AND ');
   END IF;
   FOR part IN SELECT * FROM (VALUES
     ('run','JOIN jobs.operation j ON ','''audit''','j.id','j.created_at','j.status NOT IN (''completed'',''cancelled'')'),
     ('run','JOIN jobs.visibility_batch b ON ','''visibility''','b.id','b.measured_at','true'),
     ('run','JOIN data.visibility_run r ON ','''visibility''','r.id','r.started_at','r.finished_at IS NULL OR r.failure IS NOT NULL'),
     ('purchase','JOIN jobs.keyword_order j ON ','j.plan#>>''{quote,kind}''','j.id','j.accepted_at','j.state NOT IN (''completed'',''cancelled'')'),
     ('purchase','JOIN jobs.market_order j ON ','j.kind','j.id','j.accepted_at','j.state NOT IN (''complete'',''cancelled'')'),
     ('purchase','JOIN jobs.local_volume_order j ON ','''localVolume''','j.id','j.accepted_at','true'),
     ('purchase','JOIN jobs.company_brief b ON ','jobs.brief_tool(b.source)','b.id','b.created_at','true'),
     ('work','JOIN jobs.area_run r ON ','''area''','r.id','r.accepted_at','r.state<>''ready'''),
     ('work','WHERE s.keywords AND s.manages AND ','''area''','c.id','c.confirmed_at','true'),
     ('work','JOIN data.discovery_task t ON ','''discovery''','t.id','coalesce(t.accepted_at,t.created_at)','t.state NOT IN (''completed'',''cancelled'')'),
     ('work','JOIN jobs.agent_run r ON ','''agent''','r.id','r.created_at','true'),
     ('link_check','WHERE session_user=''cf_app'' AND ','''linkCheck''','c.id','c.created_at','c.state=''running'''),
     ('check','WHERE session_user=''cf_app'' AND ','''domainCheck''','coalesce(o.id,c.id)','coalesce(o.accepted_at,c.created_at)','true')
   ) v(family,anchor,kind,id,started,active)
   WHERE family_name=v.family||'_entries' LOOP
     marker:=part.anchor;
     IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected source in %: %',routine,marker; END IF;
     clause:=format('(wanted_ids IS NULL OR %s=ANY(wanted_ids)) AND (wanted_kinds IS NULL OR %s=ANY(wanted_kinds))
       AND %s>=since_ms AND (until_ms IS NULL OR %s<until_ms) AND (NOT open_only OR (%s))',
       part.id,part.kind,part.started,part.started,part.active);
     -- Group all attempts before testing the date, kind and state of a bundle.
     IF part.kind='j.kind' THEN
       clause:='((j.bundle_id IS NOT NULL AND wanted_ids IS NULL) OR ('||clause||'))';
     END IF;
     source:=replace(source,marker,marker||clause||' AND ');
   END LOOP;
   -- Keep bundle parts together. Agent selection needs the name and pending decisions.
   FOR part IN SELECT * FROM (VALUES
     ('run',$a$jsonb_build_object('channel','audit'$a$,'j.grant_id,j.grant_client,j.grant_kind','target t JOIN jobs.operation'),
     ('run',$a$jsonb_build_object('channel','visibilityRun'$a$,'NULL::uuid,NULL::text,NULL::text','target t JOIN jobs.visibility_batch'),
     ('run',$a$jsonb_build_object('channel','visibility'$a$,'r.grant_id,r.grant_client,r.grant_kind','target t JOIN data.visibility_run'),
     ('purchase',$a$jsonb_build_object(
     'targets',CASE WHEN j.id=selected$a$,'j.grant_id,j.grant_client,j.grant_kind','scope s JOIN jobs.keyword_order'),
     ('purchase',$a$jsonb_build_object(
     'channel','market'$a$,'j.grant_id,j.grant_client,j.grant_kind','scope s JOIN jobs.market_order'),
     ('purchase',$a$jsonb_build_object('channel','localVolume'$a$,'NULL::uuid,NULL::text,NULL::text','scope s JOIN jobs.local_volume_order'),
     ('purchase',$a$jsonb_build_object('channel','brief'$a$,'NULL::uuid,NULL::text,NULL::text','scope s JOIN jobs.company_brief'),
     ('work',$a$jsonb_build_object('subject',coalesce(d.seeds$a$,'b.buyer,b.client,b.kind','scope s JOIN data.discovery_task'),
     ('work',$a$jsonb_build_object('subject',coalesce(c.config#>>'{business,name}',c.config->>'location',c.config#>>'{place,name}'),
   'scheduleId',c.id,'finishedAt',r.settled_at$a$,'b.buyer,b.client,b.kind','scope s JOIN jobs.area_run'),
     ('work',$a$jsonb_build_object('subject',(SELECT coalesce(g.name,g.role)$a$,'r.grant_id,r.grant_client,r.grant_kind','scope s JOIN jobs.agent_run'),
     ('link_check',$a$jsonb_build_object('subject',c.domain$a$,'NULL::uuid,NULL::text,NULL::text','data.link_check c'),
     ('check',$a$jsonb_build_object('subject',c.domain$a$,'g.id,g.id::text,g.kind','data.domain_check c')
   ) v(family,start_at,buyer,relation) WHERE family_name=v.family||'_entries' LOOP
     marker:=part.start_at;
     IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected detail in %: %',routine,marker; END IF;
     clause:=CASE WHEN part.relation='scope s JOIN jobs.market_order' THEN ' AND j.bundle_id IS NULL' ELSE '' END;
     IF part.relation='scope s JOIN jobs.agent_run' THEN
       marker:=$a$,'finishedAt',r.finished_at,'maximumCents',CASE WHEN s.costs$a$;
       IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent amounts'; END IF;
       source:=replace(source,marker,$b$) || CASE WHEN brief_only THEN '{}'::jsonb ELSE
         jsonb_build_object('finishedAt',r.finished_at,'maximumCents',CASE WHEN s.costs$b$);
     ELSE
       source:=replace(source,marker,'CASE WHEN brief_only'||clause||' THEN NULL::jsonb ELSE '||marker);
     END IF;
     marker:=E',\n'||CASE WHEN part.family IN ('run','purchase') THEN '   ' ELSE '  ' END||part.buyer||E'\n FROM '||part.relation;
     IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected buyer in %: %',routine,marker; END IF;
     source:=replace(source,marker,' END'||marker);
   END LOOP;
   EXECUTE source;
   signature:=format('jobs.%I(%s,uuid[],text[],bigint,bigint,boolean,boolean)',family_name,
     (SELECT oidvectortypes(proargtypes) FROM pg_proc WHERE oid=routine));
   EXECUTE 'REVOKE ALL ON FUNCTION '||signature||' FROM PUBLIC,cf_worker';
   EXECUTE 'GRANT EXECUTE ON FUNCTION '||signature||' TO cf_app';
 END LOOP;
END $build$;

-- A repeated stop of an older purchase must never stop its replacement.
CREATE FUNCTION jobs.stop_check_run(team uuid,n integer,run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM jobs.check_order o JOIN data.domain_check c ON c.id=o.check_id
   WHERE o.id=run AND o.organization_id=team AND c.organization_id=team AND c.number=n
     AND c.purchase_id=run AND data.check_visible(c) FOR UPDATE OF o;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM FROM data.domain_check c WHERE c.organization_id=team AND c.number=n
   AND c.purchase_id=run AND data.check_visible(c) FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN jobs.stop_check(team,n);
END $$;
REVOKE ALL ON FUNCTION jobs.stop_check_run(uuid,integer,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.stop_check_run(uuid,integer,uuid) TO cf_app;
