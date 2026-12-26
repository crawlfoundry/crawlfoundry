-- One schedule for every tool: a total limit, a version, a binding preview, a list of all runs and a
-- deletion that keeps them. A schedule from before has no total and runs on exactly as agreed.

ALTER TABLE jobs.automation_schedule
 ADD COLUMN cap_total_cents integer CHECK(cap_total_cents>0),
 -- Runs from here on count towards the total: the moment someone agreed to it.
 ADD COLUMN total_since bigint,
 -- Deleted schedules are paused and shown nowhere. Their runs and receipts stay readable.
 ADD COLUMN deleted_at bigint,
 ADD CONSTRAINT automation_schedule_total CHECK((cap_total_cents IS NULL)=(total_since IS NULL)),
 ADD CONSTRAINT automation_schedule_deleted CHECK(deleted_at IS NULL OR state='paused');

-- What the agreed total has left. AI questions keep theirs with the approval. NULL: no total.
CREATE FUNCTION jobs.automation_total_room(s jobs.automation_schedule) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.cap-coalesce((SELECT sum(r.cost_cents) FROM jobs.automation_run r WHERE r.schedule_id=s.id
   AND r.created_at>=x.since AND r.status IN ('started','completed','failed')),0)
 FROM (SELECT coalesce(s.cap_total_cents,(s.scope#>>'{agreed,totalCents}')::bigint) AS cap,
   coalesce(s.total_since,(s.scope#>>'{agreed,agreedAt}')::bigint) AS since) x
$$;

-- Every function below keeps its body, only the named line changes.
CREATE FUNCTION jobs.amend(target regprocedure,VARIADIC pairs text[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE body text:=pg_get_functiondef(target); i integer;
BEGIN
 FOR i IN 1..array_length(pairs,1) BY 2 LOOP
  IF (length(body)-length(replace(body,pairs[i],'')))/length(pairs[i])<>1 THEN
   RAISE EXCEPTION '% changed: %',target,pairs[i];
  END IF;
  body:=replace(body,pairs[i],pairs[i+1]);
 END LOOP;
 EXECUTE body;
END $$;
SELECT
 jobs.amend('jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint)',
  $x$'monthSpentCents',jobs.$x$,
  $x$'capTotalCents',coalesce(s.cap_total_cents,(s.scope#>>'{agreed,totalCents}')::integer),
    'totalLeftCents',(SELECT CASE WHEN r<0 THEN 0 ELSE r END FROM jobs.automation_total_room(s) r),'version',s.consent,
    'agreedAt',coalesce(s.total_since,(s.scope#>>'{agreed,agreedAt}')::bigint),
    'monthSpentCents',jobs.$x$),
 jobs.amend('jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint)',
  $x$IF payload->>'toolKind'='visibility' AND$x$,
  $x$IF payload->>'toolKind' IN ('competitors','market') THEN RAISE check_violation; END IF;
  IF payload->>'toolKind'='visibility' AND$x$,
  $x$quota_ref, estimated_run_cents, created_at, updated_at$x$,
  $x$quota_ref, estimated_run_cents, created_at, updated_at, cap_total_cents, total_since$x$,
  $x$greatest(0, coalesce(est_cents, 0)), at_ms, at_ms$x$,
  $x$greatest(0, coalesce(est_cents, 0)), at_ms, at_ms,
    (payload->>'capTotalCents')::integer, CASE WHEN payload->>'capTotalCents' IS NOT NULL THEN at_ms END$x$),
 -- renew: someone agreed to these limits now, so the total starts again. Lowering it does not.
 jobs.amend('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)',
  $x$organization_id = app.config('org')::uuid FOR UPDATE$x$,
  $x$organization_id = app.config('org')::uuid AND deleted_at IS NULL FOR UPDATE$x$,
  $x$    estimated_run_cents = greatest$x$,
  $x$    cap_total_cents = CASE WHEN payload ? 'capTotalCents' THEN (payload->>'capTotalCents')::integer ELSE s.cap_total_cents END,
    total_since = CASE WHEN payload ? 'capTotalCents' AND payload->>'capTotalCents' IS NULL THEN NULL
      WHEN payload ? 'capTotalCents' AND (s.total_since IS NULL OR payload->'renew'='true') THEN at_ms ELSE s.total_since END,
    estimated_run_cents = greatest$x$),
 jobs.amend('jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint)',
  $x$organization_id = app.config('org')::uuid
  RETURNING$x$,$x$organization_id = app.config('org')::uuid AND deleted_at IS NULL
  RETURNING$x$),
 jobs.amend('jobs.automation_schedules(uuid,bigint,bigint)',
  $x$WHERE s.workspace_id = w AND$x$,$x$WHERE s.deleted_at IS NULL AND s.workspace_id = w AND$x$),
 jobs.amend('jobs.automation_schedule_get(uuid,uuid,bigint,bigint)',
  $x$WHERE s.id = sid AND$x$,$x$WHERE s.deleted_at IS NULL AND s.id = sid AND$x$),
 jobs.amend('jobs.automation_job_backref(uuid,uuid)',
  $x$WHERE s.id = sid AND$x$,$x$WHERE s.deleted_at IS NULL AND s.id = sid AND$x$),
 jobs.amend('jobs.report_automation(uuid,uuid)',
  $x$WHERE a.workspace_id=w AND$x$,$x$WHERE a.deleted_at IS NULL AND a.workspace_id=w AND$x$),
 jobs.amend('jobs.retire_visibility_plans(uuid)',
  $x$tool_kind='visibility'$x$,$x$tool_kind='visibility' AND deleted_at IS NULL$x$),
 jobs.amend('data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,text,integer,integer,integer,integer)',
  $x$tool_kind='visibility'$x$,$x$tool_kind='visibility' AND deleted_at IS NULL$x$),
 jobs.amend('app.change_report_schedule(uuid,uuid,integer,text,text,integer)',
  $x$DELETE FROM jobs.automation_schedule WHERE id=a.id$x$,
  $x$UPDATE jobs.automation_schedule SET state='paused',deleted_at=at_ms,next_run_at=NULL,consent=consent+1,updated_at=at_ms WHERE id=a.id$x$),
 -- A deleted schedule sends nothing more, its last run still ends.
 jobs.amend('jobs.complete_automation_runs(bigint)',
  $x$WHERE rl.schedule_id=s.id AND rl.enabled$x$,$x$WHERE rl.schedule_id=s.id AND rl.enabled AND s.deleted_at IS NULL$x$),
 jobs.amend('app.schedule_notification_context(uuid)',
  $x$WHERE s.id=sid$x$,$x$WHERE s.id=sid AND s.deleted_at IS NULL$x$,
  $x$     -- Only members who may still read$x$,
  $x$     'memberLanguages',coalesce((SELECT jsonb_object_agg(l.user_id,l.locale) FROM app.appearance l
       JOIN app.membership m ON m.user_id=l.user_id AND m.organization_id=s.organization_id AND m.active
       WHERE l.locale IS NOT NULL),'{}'::jsonb),
     -- Only members who may still read$x$),
 jobs.amend('app.pending_automation_digests(bigint)',
  $x$'recipientEmail', u.email,$x$,
  $x$'recipientEmail', u.email,
      'language', coalesce((SELECT l.locale FROM app.appearance l WHERE l.user_id=u.id), 'de'),$x$),
 jobs.amend('app.save_automation_rules(uuid,uuid,jsonb)',
  $x$organization_id = app.config('org')::uuid FOR UPDATE$x$,
  $x$organization_id = app.config('org')::uuid AND deleted_at IS NULL FOR UPDATE$x$,
  'SET updated_at = at_ms','SET updated_at = at_ms, consent = consent + 1'),
 jobs.amend('jobs.guard_automation_schedule()',
  $x$     OR NEW.cap_per_month_cents IS DISTINCT$x$,
  $x$     OR NEW.cap_total_cents IS DISTINCT FROM OLD.cap_total_cents OR NEW.total_since IS DISTINCT FROM OLD.total_since
     OR NEW.cap_per_month_cents IS DISTINCT$x$),
 -- least leaves out a missing total.
 jobs.amend('jobs.automation_tracking_room(uuid,bigint)',
  'RETURN least(s.cap_per_run_cents::bigint,','RETURN least(jobs.automation_total_room(s),s.cap_per_run_cents::bigint,'),
 jobs.amend('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',
  $x$'blocked_budget','month_cap_exceeded');
 END IF;$x$,$x$'blocked_budget','month_cap_exceeded');
 END IF;
 IF eff_cents>jobs.automation_total_room(s) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','total_cap_exceeded');
 END IF;$x$),
 jobs.amend('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',
  $x$'blocked_budget','month_cap_exceeded');
 END IF;$x$,$x$'blocked_budget','month_cap_exceeded');
 END IF;
 IF cents>jobs.automation_total_room(s) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','total_cap_exceeded');
 END IF;$x$),
 -- The run counts itself, so nothing may be left over.
 jobs.amend('jobs.keyword_access_valid(jobs.keyword_order)',
  '<=a.cap_per_month_cents)','<=a.cap_per_month_cents AND coalesce(jobs.automation_total_room(a),0)>=0)'),
 -- Local grids have a name of their own. A blocked series is shown as paused, with its state beside it.
 jobs.amend('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',
  $x$WHERE s.workspace_id = w AND s.organization_id = team$x$,
  $x$WHERE s.deleted_at IS NULL AND s.workspace_id = w AND s.organization_id = team$x$,
  $x$'toolKind', 'competitors',$x$,$x$'toolKind', 'local',$x$,
  $x$'Wettbewerbsraster (' || coalesce(ar.config->>'phrase', ar.cadence) || ')'$x$,
  $x$concat_ws(' · ', coalesce(ar.config#>>'{business,name}', ar.config#>>'{keywords,0}'), ar.config->>'location')$x$,
  $x$concat(ar.points_count, ' Rasterpunkte')$x$,$x$concat_ws(' · ', ar.config->>'grid', ar.config->>'surface')$x$,
  $x$AND ar.state IN ('active','paused')$x$,$x$AND ar.state IN ('active','paused','blocked')$x$,
  $x$AND ms.state IN ('active','paused')$x$,$x$AND ms.state IN ('active','paused','blocked')$x$);
DROP FUNCTION jobs.amend(regprocedure,text[]);

-- Alerts keep their identifier, so one of them can be changed or deleted and messages stay linked.
CREATE OR REPLACE FUNCTION jobs._upsert_automation_rules(sid uuid,w uuid,rules jsonb,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jsonb; who text; kept uuid[];
BEGIN
 IF jsonb_typeof(rules) IS DISTINCT FROM 'array' THEN rules:='[]'; END IF;
 IF jsonb_array_length(rules)>8 THEN RAISE insufficient_privilege; END IF;
 SELECT coalesce(array_agg(x.id),'{}') INTO kept FROM app.automation_rule x
  WHERE x.schedule_id=sid AND x.workspace_id=w AND rules @> jsonb_build_array(jsonb_build_object('id',x.id));
 DELETE FROM app.automation_rule WHERE schedule_id=sid AND workspace_id=w AND id<>ALL(kept);
 FOR r IN SELECT * FROM jsonb_array_elements(rules) LOOP
  IF jsonb_typeof(r->'recipients') IS DISTINCT FROM 'array' OR jsonb_array_length(r->'recipients')>50
  THEN RAISE insufficient_privilege; END IF;
  FOR who IN SELECT jsonb_array_elements_text(r->'recipients') LOOP
   IF NOT EXISTS(SELECT FROM app.authority(who,w) p WHERE p.site=w) THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  INSERT INTO app.automation_rule AS x(id,schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,created_at,updated_at)
  VALUES(CASE WHEN (r->>'id')::uuid=ANY(kept) THEN (r->>'id')::uuid ELSE gen_random_uuid() END,sid,w,r->>'event',
   coalesce((r->>'enabled')::boolean,true),nullif(r->'threshold','null'::jsonb),
   ARRAY(SELECT jsonb_array_elements_text(nullif(r->'channels','null'))),
   ARRAY(SELECT jsonb_array_elements_text(r->'recipients')),coalesce(r->>'bundling','immediate'),at_ms,at_ms)
  ON CONFLICT(id) DO UPDATE SET event=excluded.event,enabled=excluded.enabled,threshold=excluded.threshold,
   channels=excluded.channels,recipients=excluded.recipients,bundling=excluded.bundling,updated_at=at_ms
  WHERE (x.event,x.enabled,x.threshold,x.channels,x.recipients,x.bundling) IS DISTINCT FROM
   (excluded.event,excluded.enabled,excluded.threshold,excluded.channels,excluded.recipients,excluded.bundling);
 END LOOP;
END $$;

-- First step of every change: takes the row, so nobody overwrites what they have not seen.
CREATE FUNCTION jobs.lock_automation_schedule(w uuid,sid uuid,expected bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid FOR KEY SHARE;
 SELECT consent INTO current FROM jobs.automation_schedule s WHERE s.id=sid AND s.workspace_id=w
  AND s.organization_id=app.config('org')::uuid AND s.deleted_at IS NULL FOR UPDATE;
 RETURN CASE WHEN current IS NULL THEN 'not_found' WHEN current<>expected THEN 'conflict' ELSE 'ok' END;
END $$;

-- Deleting: 30 days in the trash, paused. Afterwards only its runs are left.
CREATE FUNCTION jobs.trash_find_schedule(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.name FROM jobs.automation_schedule s WHERE s.workspace_id=w AND s.id::text=item
  AND s.organization_id=app.config('org')::uuid AND jobs.automation_buyer(app.config('actor'),w)
  AND (s.deleted_at IS NULL OR app.in_trash(w,'automation.schedule',item))
$$;
CREATE FUNCTION jobs.trash_park_schedule(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE jobs.automation_schedule SET state='paused',next_run_at=NULL,deleted_at=at_ms,consent=consent+1,updated_at=at_ms
 WHERE workspace_id=w AND id=item::uuid;
 RETURN NULL;
END $$;
-- Comes back paused. One schedule per website and tool, and per report.
CREATE FUNCTION jobs.trash_restore_schedule(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule;
BEGIN
 SELECT * INTO STRICT s FROM jobs.automation_schedule WHERE workspace_id=w AND id=item::uuid FOR UPDATE;
 IF EXISTS(SELECT FROM jobs.automation_schedule o WHERE o.workspace_id=w AND o.deleted_at IS NULL AND o.tool_kind=s.tool_kind
   AND (s.tool_kind IN ('visibility','links','index') OR (s.tool_kind='reports' AND o.scope->>'reportId'=s.scope->>'reportId')))
 THEN RETURN 'conflict'; END IF;
 UPDATE jobs.automation_schedule SET deleted_at=NULL,consent=consent+1,
  updated_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=s.id;
 RETURN NULL;
END $$;
CREATE FUNCTION jobs.trash_erase_schedule(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM app.automation_rule WHERE workspace_id=w AND schedule_id=item::uuid
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('automation.schedule','site',NULL,'jobs.trash_find_schedule','jobs.trash_erase_schedule',
  'jobs.trash_park_schedule','jobs.trash_restore_schedule');
CREATE OR REPLACE FUNCTION jobs.delete_automation_schedule(w uuid,sid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF jobs.lock_automation_schedule(w,sid,NULL)='not_found' THEN RETURN false; END IF;
 RETURN app.trash_put(w,NULL,'automation.schedule',sid::text)->>'error' IS NULL;
END $$;

-- All runs of a schedule, newest first, also of a deleted one.
CREATE FUNCTION jobs.automation_run_page(w uuid,sid uuid,wanted text[],before_at bigint,before_id uuid,size integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM jobs.automation_schedule s WHERE s.id=sid AND s.workspace_id=w AND s.organization_id=app.config('org')::uuid)
 THEN RETURN NULL; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'scheduleId',r.schedule_id,'slotAt',r.slot_at,
   'workspaceId',r.workspace_id,'status',r.status,'operationId',r.operation_id,'keywordOrderId',r.keyword_order_id,
   'costCents',r.cost_cents,'reason',r.reason,'summary',r.summary,'createdAt',r.created_at,'finishedAt',r.finished_at,
   'runNumber',r.n,'reportDocumentId',r.report_delivery,'requestedBy',r.requested_by,
   'requestedByName',(SELECT q.name FROM auth."user" q WHERE q.id=r.requested_by)) ORDER BY r.slot_at DESC,r.id DESC)
  FROM (SELECT * FROM (SELECT x.*,(row_number() OVER (ORDER BY x.slot_at,x.id))::integer AS n FROM jobs.automation_run x WHERE x.schedule_id=sid) x
   WHERE (wanted IS NULL OR x.status=ANY(wanted)) AND (before_at IS NULL OR (x.slot_at,x.id)<(before_at,before_id))
   ORDER BY x.slot_at DESC,x.id DESC LIMIT least(size,201)) r),'[]');
END $$;

-- What a local grid and domain data store about their dates and limits, for the common list.
-- The areas own these rows and change them.
CREATE FUNCTION jobs.series_schedules(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM (
  SELECT jsonb_build_object('id',c.id,'version',c.version,'state',c.state,'reason',c.reason,'cadence',c.cadence,
   'firstAt',c.first_at,'resumeAt',jobs.campaign_after(c.first_at,c.cadence,at_ms),'maximumRuns',c.maximum_runs,'runs',c.admitted,'perRunCents',coalesce(c.cap_per_run_cents,c.quoted_per_run_cents),
   'totalCents',coalesce(c.cap_total_cents,c.quoted_total_cents)) AS x
  FROM jobs.area_schedule c JOIN app.workspace a ON a.id=c.workspace_id AND a.customer_id=c.customer_id
  WHERE c.workspace_id=w AND c.organization_id=team AND c.epoch=app.config('epoch')::uuid AND c.config->>'grid'<>'point'
   AND c.state IN ('active','paused','blocked')
  UNION ALL
  SELECT jsonb_build_object('id',c.id,'version',c.version,'state',c.state,'reason',c.reason,'cadence',c.cadence,
   'firstAt',c.slots[1],'resumeAt',(SELECT min(d) FROM unnest(c.slots) d WHERE d>at_ms),'maximumRuns',cardinality(c.slots),
   'runs',(SELECT count(*) FROM jobs.market_order j WHERE j.series_id=c.id AND j.accepted_at IS NOT NULL),
   'perRunCents',(c.plan->>'maximumCents')::integer,'totalCents',(c.plan->>'maximumCents')::integer*cardinality(c.slots))
  FROM jobs.market_series c JOIN app.workspace a ON a.id=c.workspace_id AND a.customer_id=c.customer_id
  WHERE c.workspace_id=w AND c.organization_id=team AND c.epoch=app.config('epoch')::uuid AND c.state IN ('active','paused','blocked')) y);
END $$;

-- A binding preview: exactly what will be saved, for one person and five minutes. Confirming it twice
-- answers with the same schedule.
CREATE TABLE jobs.schedule_offer(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 actor text NOT NULL,
 terms jsonb NOT NULL CHECK(octet_length(terms::text)<=65536),
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL CHECK(expires_at BETWEEN created_at+1 AND created_at+300000),
 -- The schedule it became.
 schedule_id uuid
);
CREATE INDEX schedule_offer_actor ON jobs.schedule_offer(workspace_id,actor);
ALTER TABLE jobs.schedule_offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.schedule_offer FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.schedule_offer TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'jobs.schedule_offer','erase','workspace_id=$1','organization_id=$1','actor=$1','{}'::jsonb,'' FROM app.erasure_rule;

CREATE FUNCTION jobs.schedule_buyer(w uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN app.config('actor');
END $$;
-- Every change in a dialog asks again, so only the last 30 open previews of a person count.
CREATE FUNCTION jobs.offer_schedule(w uuid,content jsonb,until_ms bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=jobs.schedule_buyer(w); offer uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 DELETE FROM jobs.schedule_offer o WHERE o.workspace_id=w AND (o.expires_at<=at_ms-CASE WHEN o.schedule_id IS NULL THEN 0 ELSE 86400000 END
  OR o.id IN (SELECT x.id FROM jobs.schedule_offer x WHERE x.workspace_id=w AND x.actor=who AND x.schedule_id IS NULL
   ORDER BY x.created_at DESC,x.id OFFSET 29));
 INSERT INTO jobs.schedule_offer(workspace_id,organization_id,actor,terms,created_at,expires_at)
 VALUES(w,app.config('org')::uuid,who,content,at_ms,least(until_ms,at_ms+300000)) RETURNING id INTO offer;
 RETURN offer;
END $$;
-- Locks it until the schedule is saved. NULL: unknown, foreign or expired.
CREATE FUNCTION jobs.take_schedule_offer(w uuid,offer uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.schedule_offer; who text:=jobs.schedule_buyer(w);
BEGIN
 SELECT * INTO o FROM jobs.schedule_offer x WHERE x.id=offer AND x.workspace_id=w AND x.organization_id=app.config('org')::uuid
  AND x.actor=who FOR UPDATE;
 IF o.id IS NULL OR (o.schedule_id IS NULL AND o.expires_at<=floor(extract(epoch FROM clock_timestamp())*1000)) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('terms',o.terms,'scheduleId',o.schedule_id);
END $$;
CREATE FUNCTION jobs.close_schedule_offer(w uuid,offer uuid,schedule uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE jobs.schedule_offer SET schedule_id=schedule WHERE id=offer AND workspace_id=w AND actor=jobs.schedule_buyer(w)
$$;

GRANT EXECUTE ON FUNCTION jobs.lock_automation_schedule(uuid,uuid,bigint),
 jobs.automation_run_page(uuid,uuid,text[],bigint,uuid,integer),jobs.series_schedules(uuid),
 jobs.offer_schedule(uuid,jsonb,bigint),jobs.take_schedule_offer(uuid,uuid),jobs.close_schedule_offer(uuid,uuid,uuid) TO cf_app;
