-- Only the parent authenticated by this request can inspect or retire itself.
CREATE FUNCTION app.connection_self(team uuid,key_id uuid,writing boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; wanted text:=CASE WHEN writing THEN 'delete' ELSE 'read' END;
BEGIN
 IF app.channel()='app' THEN RETURN app.connection_owner(team,writing); END IF;
 SELECT i.actor INTO who FROM app.identity() i
 JOIN app.access_grant g ON g.id=app.bound_grant(i.binding) AND g.parent_id IS NULL
 JOIN app.grant_right r ON r.grant_id=g.id AND r.area='sites' AND r.need=wanted
 WHERE i.granted_site=app.grant_marker() AND i.granted_org=team AND g.id=key_id
   AND g.organization_id=team AND app.channel() IN ('api','mcp')
   AND app.config('credential')::jsonb @> jsonb_build_object('area','sites','right',wanted);
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN who;
END $$;
REVOKE ALL ON FUNCTION app.connection_self(uuid,uuid,boolean) FROM PUBLIC;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('app.connection_activity(uuid,uuid,bigint)',$old$PERFORM app.connection_owner(team,false);$old$,$new$PERFORM app.connection_self(team,key_id,false);$new$),
  ('app.connection_budget(uuid,uuid)',$old$app.purchase_payer(team)||$old$,$new$CASE WHEN app.channel()='app' THEN app.purchase_payer(team) ELSE '{}'::jsonb END ||$new$),
  ('app.connection_budget(uuid,uuid)',$old$(SELECT u.name FROM auth."user" u WHERE u.id=m.confirmed_by),'wording',m.wording$old$,$new$(SELECT u.name FROM auth."user" u WHERE app.channel()='app' AND u.id=m.confirmed_by),'wording',CASE WHEN app.channel()='app' THEN m.wording END$new$),
  ('app.connection_budget(uuid,uuid)',$old$PERFORM app.connection_owner(team,false);$old$,$new$PERFORM app.connection_self(team,key_id,false);$new$),
  ('app.end_connection(uuid,uuid)',$old$who text:=app.connection_owner(team,true);$old$,$new$who text:=app.connection_self(team,key_id,true);$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- A selection of individual sites never implies access to organization records.
CREATE FUNCTION app.whole_connection(team uuid,field text,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.identity() i
   JOIN app.access_grant g ON g.id=app.bound_grant(i.binding) AND g.parent_id IS NULL
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area=field AND r.need=wanted
   WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() AND i.granted_org=team
   AND g.organization_id=team AND g.selection IN ('allCurrent','allIncludingFuture')
   AND app.channel() IN ('api','mcp') AND app.grant_owner(g)
   AND app.config('credential')::jsonb @> jsonb_build_object('area',field,'right',wanted)
   AND cardinality(g.excluded_sites)=0
   AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=g.id AND x.revoked)
   AND NOT EXISTS(SELECT w.id,w.customer_id FROM app.workspace w WHERE w.organization_id=team
     EXCEPT SELECT t.workspace_id,t.customer_id FROM app.connection_scope(g.id) t))
$$;
REVOKE ALL ON FUNCTION app.whole_connection(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.whole_connection(uuid,text,text) TO cf_app;

CREATE FUNCTION app.program_team(team uuid,part text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT app.whole_connection(team,'team','read') THEN RETURN NULL; END IF;
 CASE part
 WHEN 'members' THEN RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.incarnation,
    'name',u.name,'maximumCents',v.maximum,'usedCents',v.used,'zone',v.zone) ORDER BY u.name,m.incarnation),'[]')
    FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
    CROSS JOIN LATERAL billing.member_state(team,m.user_id,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) v
    WHERE m.organization_id=team AND m.active AND m.level<>'customer');
 WHEN 'modules' THEN RETURN (SELECT coalesce(jsonb_agg(f ORDER BY f),'[]')
   FROM app.organization o CROSS JOIN app.installation i CROSS JOIN unnest(app.features()) f
   WHERE o.id=team AND i.enabled AND NOT f=ANY(i.disabled_modules||o.disabled_modules));
 WHEN 'installations' THEN RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,'label',g.label,'origin',g.origin,'state',CASE WHEN g.held IS NOT NULL THEN 'paused'
   WHEN g.redeemed_at IS NULL THEN 'pending' ELSE 'active' END,'since',g.issued_at,'seenAt',g.seen_at)
   ORDER BY g.issued_at,g.id),'[]') FROM billing.connect_grant g WHERE g.organization_id=team
   AND g.epoch=app.config('epoch')::uuid AND g.side='cloud' AND g.term=2 AND g.revoked_at IS NULL);
 WHEN 'closures' THEN RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind',c.kind,'id',c.target,
   'name',app.closure_label(team,c.kind,c.target::uuid),'at',c.at,'dueAt',app.closure_due(c.due_at),
   'paused',c.paused,'state',c.state) ORDER BY c.at DESC,c.id),'[]')
   FROM app.closure c JOIN app.membership m ON m.organization_id=team AND m.active
   JOIN app.identity() i ON i.actor=m.user_id
   WHERE c.organization_id=team AND c.kind IN ('site','customer','organization')
     AND c.state<>'erased' AND c.parent IS NULL
     AND app.closure_right(m,c.kind,c.target::uuid,c.state<>'archived'));
 ELSE RAISE insufficient_privilege;
 END CASE;
END $$;
REVOKE ALL ON FUNCTION app.program_team(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.program_team(uuid,text) TO cf_app;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('billing.invoice_page(uuid,integer)',$old$IF NOT EXISTS(SELECT FROM app.team_reader(team) r WHERE r.billing AND r.buys) THEN PERFORM billing.invoice_reader(team); END IF;$old$,$new$IF NOT app.whole_connection(team,'team','read') THEN PERFORM billing.invoice_reader(team); END IF;$new$),
  ('billing.read_invoice(uuid,uuid)',$old$PERFORM billing.invoice_reader(team);$old$,$new$IF NOT app.whole_connection(team,'team','read') THEN PERFORM billing.invoice_reader(team); END IF;$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- Same release, revision and projection as the customer page. Only the granted site.
CREATE FUNCTION app.program_reports(w uuid,page_no integer,request_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS MATERIALIZED (
   SELECT r.at,s.domain,d.title,d.body,
      encode(sha256(convert_to(jsonb_build_array(r.epoch,s.id,d.id,d.version,s.access_revision,r.at)::text,'UTF8')),'hex') AS ref
   FROM app.report_release r JOIN app.workspace s ON s.id=r.workspace_id AND r.organization_id=s.organization_id
     AND r.customer_id=s.customer_id AND r.access_revision=s.access_revision
   JOIN data.document d ON d.workspace_id=s.id AND d.id=r.document_id AND d.kind='report' AND d.version=r.revision
   WHERE s.id=w AND w=app.module_site('reports',false) AND app.report_manager(w)
     AND r.epoch::text=app.config('epoch') AND app.grant_allows(w,'reports','read')
     AND NOT app.in_trash(w,'reports.report',d.id::text)
     AND EXISTS(SELECT FROM app.report_recipients(w))
     AND app.report_channel(w,d.body,app.channel(),NULL)
 ), selected AS (
   SELECT ref,at,domain,app.report_projection(title,body) AS content FROM visible
   WHERE (request_key IS NULL OR ref=request_key) AND page_no BETWEEN 1 AND 5000
   ORDER BY at DESC,ref LIMIT 26 OFFSET (page_no-1)*25
 )
 SELECT CASE WHEN request_key IS NULL THEN
   jsonb_build_object('items',coalesce((SELECT jsonb_agg(summary ORDER BY at DESC,ref) FROM (
     SELECT ref,at,jsonb_build_object('key',ref,'domain',domain,'title',content->>'title','period',content->'period') AS summary
     FROM selected WHERE content IS NOT NULL ORDER BY at DESC,ref LIMIT 25) entries),'[]'::jsonb),
     'more',(SELECT count(*)>25 FROM selected))
 ELSE (SELECT jsonb_build_object('key',ref,'domain',domain)||content FROM selected WHERE content IS NOT NULL)
 END
$$;
REVOKE ALL ON FUNCTION app.program_reports(uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.program_reports(uuid,integer,text) TO cf_app;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('app.set_data_source(uuid,text,text)',$old$app.preferences(w)->>'canManage'='true'$old$,$new$(coalesce(app.preferences(w)->>'canManage'='true',false) OR (app.grant_allows(w,'sites','write')
 AND app.config('credential')::jsonb @> '{"area":"sites","right":"write"}'))$new$),
  ('app.public_https_status(uuid)',$old$app.config('credential')::jsonb->>'kind'='session'$old$,$new$(app.channel()='app' OR app.grant_opens(w,''))$new$),
  ('app.public_https_status(uuid)',$old$app.preferences(w) @> '{"owner":true,"operator":true}'$old$,$new$(coalesce(app.preferences(w) @> '{"owner":true,"operator":true}',false) OR (app.channel() IN ('api','mcp') AND app.grant_allows(w,'audit','read')
 AND app.config('credential')::jsonb @> '{"area":"audit","right":"read"}' AND EXISTS(
 SELECT FROM app.installation i JOIN app.membership m ON m.user_id=i.operator_id
 WHERE i.enabled AND m.user_id=app.config('actor') AND m.active AND m.role='owner'
 AND m.organization_id=app.config('org')::uuid)))$new$),
  ('app.schedule_public_https(uuid,jsonb)',$old$PERFORM app.lock_management(w,true);$old$,$new$IF app.channel()='app' THEN PERFORM app.lock_management(w,true);
 ELSE
   PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
   IF NOT FOUND OR NOT app.permits(w,true) OR NOT data.may_crawl(w) THEN RAISE insufficient_privilege; END IF;
 END IF;$new$),
  ('app.schedule_public_https(uuid,jsonb)',$old$app.preferences(w) @> '{"owner":true,"operator":true}'$old$,$new$(coalesce(app.preferences(w) @> '{"owner":true,"operator":true}',false) OR (app.channel() IN ('api','mcp') AND app.grant_allows(w,'audit','run')
 AND app.config('credential')::jsonb @> '{"area":"audit","right":"run"}' AND EXISTS(
 SELECT FROM app.installation i JOIN app.membership m ON m.user_id=i.operator_id
 WHERE i.enabled AND m.user_id=app.config('actor') AND m.active AND m.role='owner'
 AND m.organization_id=app.config('org')::uuid)))$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

INSERT INTO app.grant_opening(area,need,feature) VALUES ('search_console','run','keywords') ON CONFLICT DO NOTHING;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('jobs.ranking_gaps(uuid,bigint)',$old$app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canBuy'='true'$old$,$new$(app.channel()='app' AND app.preferences(w)->>'canBuy'='true' OR jobs.run_costs(w) AND jobs.run_shown(w,'rankings'))$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('app.agent_readiness(uuid)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team) IS NULL$old$,$new$((app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team) IS NULL) AND NOT (app.grant_opens_team(team,'agents') AND app.config('credential')::jsonb->>'area'='actions'))$new$),
  ('app.set_agent_schedule(uuid,boolean,integer,text)',$old$who text:=app.agent_manager(team,NULL);$old$,$new$who text:=CASE WHEN app.channel()='app' THEN app.agent_manager(team,NULL) END;$new$),
  ('app.set_agent_schedule(uuid,boolean,integer,text)',$old$IF turn_on IS NULL$old$,$new$IF app.channel()<>'app' THEN
   IF turn_on IS DISTINCT FROM false OR NOT app.whole_connection(team,'actions','run')
      OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.organization WHERE id=team FOR UPDATE;
   SELECT i.actor INTO who FROM app.identity() i WHERE app.whole_connection(team,'actions','run');
   IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 END IF;
 IF turn_on IS NULL$new$),
  ('app.set_site_cap(uuid,integer)',$old$PERFORM app.lock_management(w,false);$old$,$new$IF app.channel()='app' THEN PERFORM app.lock_management(w,false);
 ELSE
   PERFORM FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid FOR UPDATE;
   IF NOT FOUND OR cap IS NULL OR NOT app.grant_allows(w,'actions','run')
   OR app.config('credential')::jsonb @> '{"area":"actions","right":"run"}' IS NOT TRUE
   OR cap>(SELECT c.monthly_cents FROM app.agent_site_cap c WHERE c.workspace_id=w FOR UPDATE)
   THEN RAISE insufficient_privilege; END IF;
 END IF;$new$),
  ('app.agent_bound()',$old$ELSE NEW.budget_cents>OLD.budget_cents$old$,$new$ELSE NEW.budget_cents>OLD.budget_cents
     OR (NEW.state='active' AND OLD.state<>'active' AND NOT app.grant_allows(NEW.workspace_id,'actions','run'))
     OR (NEW.pace IS DISTINCT FROM OLD.pace AND (
        app.pace_rank(NEW.pace)>app.pace_rank(OLD.pace)
        OR app.config('credential')::jsonb @> '{"area":"actions","right":"run"}' IS NOT TRUE
        OR NOT app.grant_allows(NEW.workspace_id,'actions','run')))$new$),
  ('app.agent_bound()',$old$OR (NEW.model_policy,NEW.fixed_provider,NEW.fixed_model,NEW.fixed_connection)
       IS DISTINCT FROM (OLD.model_policy,OLD.fixed_provider,OLD.fixed_model,OLD.fixed_connection)$old$,$new$OR ((NEW.model_policy,NEW.fixed_provider,NEW.fixed_model,NEW.fixed_connection)
       IS DISTINCT FROM (OLD.model_policy,OLD.fixed_provider,OLD.fixed_model,OLD.fixed_connection)
       AND (app.config('credential')::jsonb @> '{"area":"actions","right":"run"}'
        AND app.grant_allows(NEW.workspace_id,'actions','run')
        AND NEW.model_policy='fixed' AND NEW.fixed_provider='crawlfoundry' AND NEW.fixed_connection IS NULL
        AND EXISTS(SELECT FROM app.agent_model_selection m WHERE m.organization_id=NEW.organization_id
          AND NEW.fixed_model=ANY(m.models))
        AND app.agent_model_open(NEW.organization_id,NEW.fixed_model)) IS NOT TRUE)$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- Only publication receipts, never the setup or an approval.
CREATE FUNCTION data.program_repository(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel()='app' THEN RETURN app.repository_settings(w)->'connection'; END IF;
 PERFORM app.lock_module(w,'agents');
 IF NOT app.grant_allows(w,'actions','run') OR
    app.config('credential')::jsonb @> '{"area":"actions","right":"run"}' IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN app.repository_binding(w);
END $$;
REVOKE ALL ON FUNCTION data.program_repository(uuid) FROM PUBLIC;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('data.repository_context(uuid,uuid)',$old$app.repository_settings(w)->'connection'$old$,$new$data.program_repository(w)$new$),
  ('data.repository_move(uuid,uuid,text,uuid,text,jsonb)',$old$IF target='review' THEN$old$,$new$IF app.channel()<>'app' AND ((phase,target) IN (
    ('draft_pending','draft'),('merge_pending','merged'),('merged','verified'),
    ('draft','merged'),('draft','stale'),('merge_pending','stale'))) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF target='review' THEN$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- Start rights never imply the right to buy, or vice versa.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('actions','buy',''),('actions','buy','agents'),('local','buy','agents'),('knowledge','buy','agents')
 ON CONFLICT DO NOTHING;

CREATE FUNCTION app.program_start(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.config('credential')::jsonb @> '{"area":"actions","right":"buy"}'
   AND app.grant_opens(w,'agents') AND app.grant_allows(w,'actions','run'),false)
$$;
REVOKE ALL ON FUNCTION app.program_start(uuid) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('data.agent_start_room(uuid,uuid)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$old$,$new$(app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' AND NOT app.program_start(w))$new$),
  ('data.agent_funding(uuid)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$old$,$new$(app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' AND NOT app.program_start(w))$new$),
  ('data.agent_connect_offer(uuid)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$old$,$new$(app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' AND NOT app.program_start(w))$new$),
  ('data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$old$,$new$(app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' AND NOT app.program_start(w))$new$),
  ('data.connect_agent_start(uuid,uuid,integer,uuid,jsonb)',$old$app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$old$,$new$(app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' AND NOT app.program_start(w))$new$),
  ('data.task_start(uuid,uuid,integer,uuid)',$old$payload:=jsonb_build_array(w,task,cap);$old$,$new$IF app.channel() IS DISTINCT FROM 'app' AND (NOT app.program_start(w) OR NOT EXISTS(
   SELECT FROM jobs.agent_purchase() o WHERE o.id=idem AND o.workspace_id=w AND o.mandate_id IS NOT NULL
     AND o.kind='actions.start' AND o.maximum_cents=cap AND o.input->>'packageId'=task::text
     AND o.grant_id=app.buying_connection()
 )) THEN RAISE insufficient_privilege; END IF;
 payload:=jsonb_build_array(w,task,cap);$new$),
  ('data.task_start(uuid,uuid,integer,uuid)',$old$PERFORM data.confirm_task(w,task);$old$,$new$IF app.channel()='app' THEN PERFORM data.confirm_task(w,task);
 ELSIF data.awaits_person(w,task) THEN RETURN jsonb_build_object('status','conflict'); END IF;$new$),
  ('data.task_start(uuid,uuid,integer,uuid)',$old$IF (wake->>'created')::boolean THEN$old$,$new$IF (wake->>'created')::boolean THEN
   IF app.program_start(w) THEN
     INSERT INTO jobs.agent_order(source,order_id,offer_id,created_at)
     VALUES('agent_wake',(wake->>'wakeId')::uuid,idem,at_ms);
   END IF;$new$),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',$old$used:=jobs.agent_used(agent_key,at_ms);$old$,$new$IF NOT jobs.agent_may_send('agent_wake',wake) THEN RETURN 'disabled'; END IF;
   PERFORM jobs.follow_agent_order('agent_wake',wake);
   used:=jobs.agent_used(agent_key,at_ms);$new$),
  ('jobs.live_agent(jobs.agent_run)',$old$jobs.agent_permitted(r)$old$,$new$jobs.agent_order_stop('agent_wake',r.wake_id) IS NULL AND jobs.agent_permitted(r)$new$),
  ('jobs.company_brief_current(uuid)',$old$SELECT coalesce((SELECT app.visibility_current$old$,$new$SELECT jobs.agent_may_send('brief',ref) AND coalesce((SELECT app.visibility_current$new$),
  ('jobs.agent_order_stop(text,uuid)',$old$IF o.mandate_id IS NOT NULL THEN$old$,$new$IF o.kind IN ('actions.start','local.answer','knowledge.brief') THEN
   IF o.mandate_id IS NULL OR (o.kind='actions.start' AND NOT EXISTS(
     SELECT FROM app.grant_right WHERE grant_id=g.id AND area='actions' AND need='run'
   )) THEN RETURN 'connection'; END IF;
   m:=app.newest_mandate(g.id);
   IF m.id IS DISTINCT FROM o.mandate_id OR o.maximum_cents>m.per_purchase_cents THEN RETURN 'budget'; END IF;
 END IF;
 IF o.mandate_id IS NOT NULL THEN$new$),
  -- Lowered limits also stop unsent orders on single-client connections.
  ('jobs.agent_order_stop(text,uuid)',$old$IF g.parent_id IS NOT NULL AND ($old$,$new$IF ($new$),
  ('jobs.ask_person(jobs.agent_offer,text,text,bigint)',$old$BEGIN$old$,$new$BEGIN
 IF o.kind IN ('actions.start','local.answer','knowledge.brief') THEN RETURN '{"error":"limit_reached"}'; END IF;$new$),
  ('jobs.note_agent_order()',$old$IF origin='check' THEN$old$,$new$IF origin='brief' AND o.kind<>'knowledge.analysis' AND (
   o.kind NOT IN ('knowledge.brief','local.answer') OR o.mandate_id IS NULL OR NEW.id IS DISTINCT FROM o.id
   OR (to_jsonb(NEW)->>'maximum_cents')::integer IS DISTINCT FROM o.maximum_cents
   OR (o.kind='local.answer' AND to_jsonb(NEW)->>'review_id' IS DISTINCT FROM o.input->>'reviewId')
   OR (to_jsonb(NEW)->>'source'='review') IS DISTINCT FROM (o.kind='local.answer')
 ) THEN RAISE insufficient_privilege; END IF;
 IF origin='check' THEN$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- A running website analysis has no buyer at the keyboard. It is bound to its own lease instead,
-- so its internal check keeps the terms of the order and stays closed to both roles.
DO $$
DECLARE
 source text:=pg_get_functiondef('jobs.connect_text_current(uuid)'::regprocedure);
 marker text:='FUNCTION jobs.connect_text_current(';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of jobs.connect_text_current(uuid)';
 END IF;
 EXECUTE replace(source,marker,'FUNCTION jobs.connect_text_live(');
END $$;
REVOKE ALL ON FUNCTION jobs.connect_text_live(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('jobs.connect_text_offer(uuid,text)',$old$app.channel()='app' AND app.config('credential')::jsonb->>'kind'='session'$old$,$new$((app.channel()='app' AND app.config('credential')::jsonb->>'kind'='session') OR (
     app.buying_connection() IS NOT NULL AND connect_text_offer.origin IN ('review','stored','address','document')
     AND app.config('credential')::jsonb->>'area'=CASE WHEN connect_text_offer.origin='review' THEN 'local' ELSE 'knowledge' END
     AND app.grant_opens(w,jobs.brief_module(connect_text_offer.origin))))$new$),
  ('jobs.connect_text_live(uuid)',$old$AND b.id=ref AND b.result IS NULL AND o.source='text'$old$,$new$AND b.id=ref AND b.result IS NULL AND o.source='text'
     AND b.source='analysis' AND jobs.agent_order_stop('brief',ref) IS NULL$new$),
  ('jobs.knowledge_allowed(jobs.knowledge_analysis)',$old$jobs.connect_text_current(a.id)$old$,$new$jobs.connect_text_live(a.id)$new$),
  -- The server still needs the original buyer at dispatch.
  ('jobs.connect_text_current(uuid)',$old$AND b.id=ref AND b.result IS NULL AND o.source='text'$old$,$new$AND b.id=ref AND b.result IS NULL AND o.source='text'
     AND EXISTS(
       SELECT FROM app.identity() i WHERE i.actor=b.actor AND o.text_intent->>'buyer'=app.session_digest()
         AND ((i.granted_site IS NULL AND app.config('credential')::jsonb->>'kind'='session')
           OR (i.granted_org=b.organization_id AND i.binding='grant:'||app.buying_connection()::text
             AND app.config('credential')::jsonb->>'sessionId' IS NULL
             AND app.config('credential')::jsonb->>'area'=CASE WHEN b.source='review' THEN 'local' ELSE 'knowledge' END
             AND app.grant_opens(s.id,jobs.brief_module(b.source)))))
     AND jobs.agent_order_stop('brief',ref) IS NULL$new$),
  ('jobs.page_grant(jobs.company_page)',$old$AND r.area=jobs.page_module(p.purpose) AND r.need='write'$old$,$new$AND r.area=jobs.page_module(p.purpose)
    AND (r.need='write' OR (r.need='buy' AND p.purpose='company' AND EXISTS(
      SELECT FROM jobs.agent_offer o WHERE o.id=p.id AND o.grant_id=g.id AND o.workspace_id=p.workspace_id
       AND o.mandate_id IS NOT NULL AND o.kind='knowledge.brief' AND o.state='accepted'
       AND jobs.agent_order_stop('brief',p.id) IS NULL)))$new$),
  ('app.agent_readiness(uuid)',$old$jobs.agent_key_blocks(team,(SELECT actor FROM app.identity() WHERE granted_site IS NULL))$old$,$new$jobs.agent_key_blocks(team,(SELECT actor FROM app.identity() WHERE granted_site IS NULL OR app.grant_opens_team(team,'agents')))$new$),
  ('app.agent_readiness(uuid)',$old$x.org=team AND x.writable) THEN 'start_forbidden'$old$,$new$x.org=team AND (x.writable OR (app.grant_allows(x.site,'actions','run') AND app.grant_allows(x.site,'actions','buy')))) THEN 'start_forbidden'$new$),
  ('app.agent_readiness(uuid)',$old$x.org=team AND x.writable AND (c.monthly_cents$old$,$new$x.org=team AND (x.writable OR (app.grant_allows(x.site,'actions','run') AND app.grant_allows(x.site,'actions','buy'))) AND (c.monthly_cents$new$),
  ('app.agent_readiness(uuid)',$old$AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team))),'[]'::jsonb)$old$,$new$AND ((app.channel()='app' AND a.workspace_id IS NULL) OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team AND x.site=a.workspace_id))),'[]'::jsonb)$new$),
  ('app.agent_readiness(uuid)',$old$AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team))$old$,$new$AND ((app.channel()='app' AND a.workspace_id IS NULL) OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team AND x.site=a.workspace_id))$new$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',change.routine;
   END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;
