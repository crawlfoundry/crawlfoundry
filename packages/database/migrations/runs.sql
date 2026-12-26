-- One view on everything that runs, and stopping what could not be stopped before: a grid
-- measurement, a run of AI questions and a single agent run. Stopping only ever keeps back what was
-- not sent yet. What was sent is collected and paid as agreed, the worker settles as always.

ALTER TABLE jobs.visibility_batch ADD COLUMN cancelled_at bigint, ADD COLUMN cancelled_by text,
 ADD CONSTRAINT visibility_batch_cancelled CHECK((cancelled_at IS NULL)=(cancelled_by IS NULL));
DO $$ DECLARE name text; BEGIN
 SELECT conname INTO STRICT name FROM pg_constraint WHERE conrelid='jobs.area_run'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%stopped = ANY%';
 EXECUTE format('ALTER TABLE jobs.area_run DROP CONSTRAINT %I',name);
END $$;
ALTER TABLE jobs.area_run ADD CONSTRAINT area_run_stopped
 CHECK(stopped IN ('permission','rates','budget','selection','day','cancelled'));

-- The two functions of visibility_apps.sql and visibility_schedules.sql with the new reason in front.
DO $$ DECLARE body text; marker text; BEGIN
 body:=pg_get_functiondef('jobs.visibility_batch_stop(jobs.visibility_batch)'::regprocedure);
 marker:=E' SELECT CASE\n   WHEN NOT jobs.visibility_site_open';
 IF (length(body)-length(replace(body,marker,'')))/length(marker)<>1 THEN RAISE EXCEPTION 'visibility_batch_stop changed'; END IF;
 EXECUTE replace(body,marker,E' SELECT CASE WHEN b.cancelled_at IS NOT NULL THEN ''cancelled''\n   WHEN NOT jobs.visibility_site_open');
 body:=pg_get_functiondef('jobs.visibility_batch_status(uuid)'::regprocedure);
 marker:=E'WHEN bool_or(a.state=''unresolved'') THEN ''unresolved'' ELSE ''failed'' END';
 IF (length(body)-length(replace(body,marker,'')))/length(marker)<>1 THEN RAISE EXCEPTION 'visibility_batch_status changed'; END IF;
 body:=replace(body,marker,E'WHEN bool_or(a.state=''unresolved'') THEN ''unresolved''\n   WHEN b.cancelled_at IS NOT NULL THEN ''cancelled'' ELSE ''failed'' END');
 marker:='GROUP BY b.state';
 IF (length(body)-length(replace(body,marker,'')))/length(marker)<>1 THEN RAISE EXCEPTION 'visibility_batch_status changed'; END IF;
 EXECUTE replace(body,marker,'GROUP BY b.state,b.cancelled_at');
END $$;

-- The answer of all three: ok, ended, already_sent, forbidden or not_found.
CREATE FUNCTION jobs.may_cancel(w uuid,starter text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN starter=app.config('actor') OR app.cancel_manager(app.config('org')::uuid);
END $$;
-- The lock order of the worker, so sending and stopping never cross.
CREATE FUNCTION jobs.lock_run(w uuid,team uuid,customer uuid,starter text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,customer,starter);
END $$;
CREATE FUNCTION jobs.cancel_visibility_batch(w uuid,run uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b jobs.visibility_batch; at_ms bigint; team uuid:=app.config('org')::uuid;
BEGIN
 SELECT * INTO b FROM jobs.visibility_batch WHERE id=run AND workspace_id=w AND organization_id=team;
 IF jobs.may_cancel(w,b.actor) IS NOT TRUE THEN RETURN CASE WHEN b.id IS NULL THEN 'not_found' ELSE 'forbidden' END; END IF;
 PERFORM jobs.lock_run(w,team,(SELECT x.customer_id FROM app.workspace x WHERE x.id=w),b.actor);
 SELECT * INTO STRICT b FROM jobs.visibility_batch WHERE id=run FOR UPDATE;
 IF b.state<>'running' THEN RETURN 'ended'; END IF;
 IF b.cancelled_at IS NOT NULL THEN RETURN 'ok'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT EXISTS(SELECT FROM jobs.visibility_ask WHERE run_id=run AND state='waiting') THEN RETURN 'already_sent'; END IF;
 UPDATE jobs.visibility_batch SET cancelled_at=at_ms,cancelled_by=app.config('actor') WHERE id=run;
 UPDATE jobs.visibility_ask SET state='not_asked',reason='cancelled',touched_at=at_ms WHERE run_id=run AND state='waiting';
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;
CREATE FUNCTION jobs.cancel_area_run(w uuid,run uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; c jobs.area_schedule; team uuid:=app.config('org')::uuid;
BEGIN
 SELECT * INTO r FROM jobs.area_run WHERE id=run AND workspace_id=w AND organization_id=team;
 SELECT * INTO c FROM jobs.area_schedule WHERE id=r.schedule_id;
 IF jobs.may_cancel(w,c.actor) IS NOT TRUE THEN RETURN CASE WHEN r.id IS NULL THEN 'not_found' ELSE 'forbidden' END; END IF;
 PERFORM jobs.lock_run(w,team,c.customer_id,c.actor);
 SELECT * INTO STRICT c FROM jobs.area_schedule WHERE id=c.id FOR UPDATE;
 SELECT * INTO STRICT r FROM jobs.area_run WHERE id=run FOR UPDATE;
 IF r.state<>'running' THEN RETURN 'ended'; END IF;
 IF r.stopped='cancelled' THEN RETURN 'ok'; END IF;
 IF r.stopped IS NOT NULL OR r.sent_index>=c.units_per_run THEN RETURN 'already_sent'; END IF;
 -- The next pass of the worker collects what is open and settles. The schedule keeps its next date.
 UPDATE jobs.area_run SET stopped='cancelled',next_check=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=run;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;
-- The same two ways and the same people as data.stop_task, for one run and without the waiting starts of its task.
CREATE FUNCTION jobs.cancel_agent_run(w uuid,run uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; at_ms bigint;
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM FROM data.work_package p WHERE p.workspace_id=w AND p.id=(SELECT x.package_id FROM jobs.agent_run x WHERE x.id=run) FOR UPDATE;
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND workspace_id=w AND organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF r.settled_at IS NOT NULL OR r.state NOT IN ('queued','running','claimed') THEN RETURN 'ended'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF r.state='claimed' THEN PERFORM jobs.close_proposer_run(r,'cancelled','Stopped',at_ms);
 ELSE INSERT INTO jobs.agent_stop VALUES(r.id,'user:'||app.config('actor'),at_ms) ON CONFLICT DO NOTHING; END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- What jobs.run_entries and jobs.purchase_entries leave out, in the same columns. All kinds share one detail.
-- A grid is complete when every point has its results, even if a place has fewer hits than asked for.
-- While a receipt of a discovery can still arrive, its whole maximum stays reserved.
CREATE FUNCTION jobs.work_entries(w uuid) RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,
 origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (
  SELECT a.id,a.organization_id AS team,a.customer_id AS customer,app.config('actor') AS actor,
   app.module_site('keywords',false)=w AS keywords,app.module_site('agents',false)=w AS agents,EXISTS(SELECT FROM app.sites(w) x WHERE x.writable) AS works,
   app.preferences(w)->>'canManage'='true' AS manages,app.agent_costs(a.organization_id,app.config('actor')) AS costs
  FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND session_user='cf_app' AND app.permits(w,false)
 )
 SELECT r.id,'area',CASE WHEN r.state='ready' OR (r.state='partial' AND r.missing=0 AND r.position_index>=c.units_per_run) THEN 'completed' WHEN r.state='failed' AND r.stopped='cancelled' THEN 'cancelled' ELSE r.state END,
  r.accepted_at,c.actor=s.actor,'schedule',NULL,
  jsonb_build_object('subject',coalesce(c.config#>>'{business,name}',c.config->>'location',c.config#>>'{place,name}'),
   'scheduleId',c.id,'finishedAt',r.settled_at,'done',greatest(0,r.position_index-r.missing),'total',c.units_per_run,
   'maximumCents',r.maximum_cents,'chargedCents',CASE WHEN r.state<>'running' THEN coalesce(o.charged,r.cost_cents) END,
   'heldCents',CASE WHEN r.state='running' THEN r.maximum_cents ELSE 0 END,
   'reason',r.stopped,'nextCheckAt',CASE WHEN r.state='running' THEN r.next_check END,
   'cancellable',r.state='running' AND r.stopped IS NULL AND r.sent_index<c.units_per_run,
   'stopping',r.state='running' AND r.stopped='cancelled'),
  NULL::uuid,NULL::text,NULL::text
 FROM scope s JOIN jobs.area_run r ON s.keywords AND s.manages AND r.workspace_id=s.id AND r.organization_id=s.team AND r.customer_id=s.customer
 JOIN jobs.area_schedule c ON c.id=r.schedule_id LEFT JOIN billing.connect_order o ON o.id=r.id
 UNION ALL
 SELECT t.id,'discovery',t.state,coalesce(t.accepted_at,t.created_at),t.actor=s.actor,'manual',NULL,
  jsonb_build_object('subject',d.seeds->>0,'number',d.number,'step',t.kind,'finishedAt',t.finished_at,
   'maximumCents',CASE WHEN t.kind='collect' THEN 0 ELSE t.maximum_cents END,'chargedCents',CASE WHEN t.kind='collect' THEN 0 ELSE t.charged_cents END,
   'heldCents',CASE WHEN t.kind='collect' THEN 0 WHEN t.state IN ('queued','running') OR t.held_cents>0 THEN t.maximum_cents ELSE t.held_cents END,
   'reason',t.issue,'cancellable',t.state IN ('queued','running')),
  NULL,NULL,NULL
 FROM scope s JOIN data.discovery_task t ON s.keywords AND t.workspace_id=s.id AND t.organization_id=s.team AND t.state NOT IN ('quoted','expired')
 JOIN data.discovery_run d ON d.workspace_id=s.id AND d.id=t.run_id
 UNION ALL
 SELECT r.id,'agent',CASE WHEN r.state='claimed' THEN 'running' WHEN r.state='released' THEN 'cancelled'
   WHEN r.state IN ('timed_out','budget_exhausted','revoked','expired') THEN 'failed' ELSE r.state END,
  r.created_at,coalesce(k.by_actor,r.actor)='user:'||s.actor,CASE WHEN k.reason='schedule' THEN 'schedule' WHEN k.reason IN ('agent','handback') THEN 'automatic' ELSE 'manual' END,NULL,
  jsonb_build_object('subject',(SELECT coalesce(g.name,g.role) FROM app.agent g WHERE g.id=r.agent_id),
   'taskId',r.package_id,'finishedAt',r.finished_at,'maximumCents',CASE WHEN s.costs THEN r.maximum_cents END,
   'chargedCents',CASE WHEN s.costs THEN r.charged_cents END,'heldCents',CASE WHEN s.costs AND r.settled_at IS NULL THEN r.maximum_cents ELSE 0 END,
   'reason',CASE WHEN r.state IN ('timed_out','budget_exhausted','revoked','expired') THEN r.state ELSE left(r.failure,80) END,
   'cancellable',s.works AND r.settled_at IS NULL AND r.state IN ('queued','running','claimed') AND NOT EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id),
   'stopping',r.settled_at IS NULL AND EXISTS(SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id)),
  r.grant_id,r.grant_client,r.grant_kind
 FROM scope s JOIN jobs.agent_run r ON s.agents AND r.workspace_id=s.id AND r.organization_id=s.team
 LEFT JOIN jobs.task_wake k ON k.id=r.wake_id
$$;
-- Checks of domains and brands belong to the organization, a question asked for a website to that website.
CREATE FUNCTION jobs.check_entries(team uuid,home uuid) RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,
 mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.id,'domainCheck',CASE WHEN c.state='complete' THEN 'completed' ELSE c.state END,c.created_at,
  c.actor=(SELECT p.actor FROM app.identity() p),'manual',NULL,
  jsonb_build_object('subject',c.domain,'number',c.number,'step',c.kind,'finishedAt',c.finished_at,
   'done',(SELECT count(DISTINCT p.module) FROM data.domain_check_page p WHERE p.check_id=c.id),
   'total',jsonb_array_length(CASE WHEN jsonb_typeof(c.scope->'modules')='array' THEN c.scope->'modules' ELSE '[]' END),
   'maximumCents',billing.check_limit(o),'chargedCents',CASE WHEN o.payer='wallet' THEN o.charged_cents END,
   'heldCents',CASE WHEN o.state='accepted' THEN billing.check_limit(o) ELSE 0 END,'reason',c.reason,
   'cancellable',coalesce(c.state='running' AND o.state='accepted' AND o.stopped_at IS NULL,false),
   'stopping',c.state='running' AND o.stopped_at IS NOT NULL),
  NULL::uuid,NULL::text,NULL::text
 FROM data.domain_check c LEFT JOIN jobs.check_order o ON o.id=c.purchase_id
 WHERE session_user='cf_app' AND c.organization_id=team AND c.workspace_id IS NOT DISTINCT FROM home AND data.check_visible(c)
$$;
-- One word per state for all kinds. A receipt that is still looked for is work in progress.
CREATE FUNCTION jobs.run_state(status text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN status IN ('running','checking','acceptance_unknown') THEN 'running' WHEN status IN ('queued','waiting') THEN 'queued'
  WHEN status='blocked' THEN 'failed' ELSE status END
$$;
GRANT EXECUTE ON FUNCTION jobs.cancel_visibility_batch(uuid,uuid),jobs.cancel_area_run(uuid,uuid),jobs.cancel_agent_run(uuid,uuid),
 jobs.work_entries(uuid),jobs.check_entries(uuid,uuid),jobs.run_state(text) TO cf_app;
