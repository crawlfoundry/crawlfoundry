-- A schedule issues a new edition of one report at fixed UTC slots. Each
-- edition is an ordinary report document frozen from stored measurements. It
-- never purchases data. Delivery channels attach to the schedule identity in
-- their own tables later, so this table carries no recipient fields.
CREATE TABLE app.report_schedule (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL,
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 customer_id uuid NOT NULL,
 cadence text NOT NULL,
 day smallint NOT NULL,
 state text NOT NULL,
 version integer NOT NULL DEFAULT 0,
 actor text NOT NULL,
 authority text NOT NULL,
 next_at bigint,
 created_at bigint NOT NULL,
 epoch uuid NOT NULL,
 CONSTRAINT report_schedule_template UNIQUE (workspace_id,document_id),
 CONSTRAINT report_schedule_document FOREIGN KEY (workspace_id,document_id)
   REFERENCES data.document(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT report_schedule_bound CHECK (
   ((cadence='weekly' AND day BETWEEN 1 AND 7) OR (cadence='monthly' AND day BETWEEN 1 AND 28))
   AND state IN ('active','paused','ended') AND (state='active')=(next_at IS NOT NULL)
   AND version>=0 AND authority ~ '^[0-9a-f]{64}$')
);
CREATE INDEX report_schedule_due ON app.report_schedule(next_at) WHERE state='active';

-- One row per schedule slot. The primary key makes a slot idempotent and the
-- delivery doubles as the document identity, so a retried job cannot add a copy.
CREATE TABLE app.report_edition (
 schedule_id uuid NOT NULL REFERENCES app.report_schedule(id) ON DELETE CASCADE,
 due_at bigint NOT NULL,
 workspace_id uuid NOT NULL,
 delivery uuid NOT NULL UNIQUE,
 period_from date NOT NULL,
 period_to date NOT NULL,
 state text NOT NULL DEFAULT 'pending',
 document_id uuid,
 created_at bigint NOT NULL,
 finished_at bigint,
 PRIMARY KEY (schedule_id,due_at),
 CONSTRAINT report_edition_document FOREIGN KEY (workspace_id,document_id)
   REFERENCES data.document(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT report_edition_bound CHECK (period_from<=period_to
   AND state IN ('pending','ready','empty','skipped')
   AND (state='ready')=(document_id IS NOT NULL) AND (state='pending')=(finished_at IS NULL))
);
CREATE INDEX report_edition_recent ON app.report_edition(schedule_id,due_at DESC);

ALTER TABLE app.report_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_schedule FORCE ROW LEVEL SECURITY;
ALTER TABLE app.report_edition ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_edition FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_schedule TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON app.report_edition TO cf_migrate USING (true) WITH CHECK (true);

-- Editions are issued at 06:00 UTC on the chosen ISO weekday or day of month.
CREATE FUNCTION app.report_slot(cadence text,d int,after bigint) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE base date:=(to_timestamp(after/1000.0) AT TIME ZONE 'UTC')::date; candidate date; at_ms bigint;
BEGIN
 FOR step IN 0..2 LOOP
   IF cadence='weekly' THEN
     candidate:=base+((d-extract(isodow FROM base)::int+7)%7)+7*step;
   ELSE
     candidate:=(date_trunc('month',base)+make_interval(months=>step))::date+(d-1);
   END IF;
   at_ms:=(extract(epoch FROM (candidate+time '06:00') AT TIME ZONE 'UTC')*1000)::bigint;
   IF at_ms>after THEN RETURN at_ms; END IF;
 END LOOP;
 RAISE EXCEPTION 'No report slot';
END $$;

-- Weekly editions cover the last complete Monday to Sunday week. Monthly
-- editions cover the previous calendar month.
CREATE FUNCTION app.report_period(cadence text,slot bigint) RETURNS daterange
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE cadence
   WHEN 'weekly' THEN daterange(sd-extract(isodow FROM sd)::int-6,sd-extract(isodow FROM sd)::int,'[]')
   ELSE daterange((date_trunc('month',sd)-interval '1 month')::date,(date_trunc('month',sd)-interval '1 day')::date,'[]')
 END FROM (SELECT (to_timestamp(slot/1000.0) AT TIME ZONE 'UTC')::date AS sd) x
$$;

-- Unrelated assignment revisions keep the schedule. A lost write permission,
-- another role, customer, organization, reactivation or installation does not.
CREATE FUNCTION app.report_schedule_authority(subject text,w uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(m.incarnation,m.role,m.level,s.access_revision,
   a.site,a.org,a.customer,i.epoch,i.policy)::text,'UTF8')),'hex')
 FROM app.authority(subject,w) a
 JOIN app.membership m ON m.organization_id=a.org AND m.user_id=subject AND m.active
 JOIN app.workspace s ON s.id=a.site
 JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
 WHERE a.writable AND i.epoch=app.config('epoch')::uuid
   AND 'reports'=ANY(app.features()) AND NOT 'reports'=ANY(i.disabled_modules||o.disabled_modules)
$$;

CREATE FUNCTION app.report_schedule_view(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan app.report_schedule;
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report') THEN RETURN NULL; END IF;
 SELECT r.* INTO plan FROM app.report_schedule r JOIN app.workspace s ON s.id=r.workspace_id
 WHERE r.workspace_id=w AND r.document_id=doc AND r.organization_id=s.organization_id;
 RETURN jsonb_build_object('id',doc,
   'canChange',app.module_site('reports',true) IS NOT DISTINCT FROM w,
   'schedule',CASE WHEN plan.id IS NOT NULL THEN jsonb_build_object('version',plan.version,'cadence',plan.cadence,
     'day',plan.day,'state',plan.state,'nextAt',plan.next_at) END,
   'editions',coalesce((SELECT jsonb_agg(jsonb_build_object('dueAt',e.due_at,
       'period',jsonb_build_object('from',e.period_from::text,'to',e.period_to::text),
       'state',e.state,'documentId',e.document_id) ORDER BY e.due_at DESC)
     FROM (SELECT * FROM app.report_edition x WHERE x.schedule_id=plan.id AND x.workspace_id=w
       ORDER BY x.due_at DESC LIMIT 50) e),'[]'::jsonb));
END $$;

CREATE FUNCTION app.change_report_schedule(w uuid,doc uuid,expected int,action_name text,cadence_name text,day_no int)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan app.report_schedule; who text:=app.config('actor'); stamp text; site app.workspace;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'reports');
 IF action_name IS NULL OR action_name NOT IN ('save','pause','resume','end')
    OR (action_name='save' AND ((cadence_name='weekly' AND day_no BETWEEN 1 AND 7)
      OR (cadence_name='monthly' AND day_no BETWEEN 1 AND 28)) IS NOT TRUE)
 THEN RETURN 'invalid_request'; END IF;
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 PERFORM FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report' FOR SHARE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 SELECT * INTO plan FROM app.report_schedule WHERE workspace_id=w AND document_id=doc FOR UPDATE;
 IF plan.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF action_name IN ('save','resume') THEN
   stamp:=app.report_schedule_authority(who,w);
   IF stamp IS NULL THEN RAISE insufficient_privilege; END IF;
 END IF;
 IF plan.id IS NULL THEN
   IF action_name<>'save' THEN RETURN 'not_found'; END IF;
   INSERT INTO app.report_schedule(workspace_id,document_id,organization_id,customer_id,cadence,day,state,
     actor,authority,next_at,created_at,epoch)
   VALUES(w,doc,site.organization_id,site.customer_id,cadence_name,day_no,'active',who,stamp,
     app.report_slot(cadence_name,day_no,at_ms),at_ms,app.config('epoch')::uuid);
 ELSIF action_name='save' THEN
   UPDATE app.report_schedule SET cadence=cadence_name,day=day_no,state='active',actor=who,authority=stamp,
     organization_id=site.organization_id,customer_id=site.customer_id,epoch=app.config('epoch')::uuid,
     next_at=app.report_slot(cadence_name,day_no,at_ms),version=version+1
   WHERE id=plan.id;
 ELSIF (action_name='pause' AND plan.state<>'active') OR (action_name='resume' AND plan.state<>'paused')
    OR (action_name='end' AND plan.state='ended') THEN
   RETURN 'conflict';
 ELSIF action_name='resume' THEN
   UPDATE app.report_schedule SET state='active',actor=who,authority=stamp,epoch=app.config('epoch')::uuid,
     organization_id=site.organization_id,customer_id=site.customer_id,
     next_at=app.report_slot(cadence,day,at_ms),version=version+1 WHERE id=plan.id;
 ELSE
   UPDATE app.report_schedule SET state=CASE action_name WHEN 'pause' THEN 'paused' ELSE 'ended' END,
     next_at=NULL,version=version+1 WHERE id=plan.id;
   -- A queued slot of a stopped schedule never becomes a report.
   UPDATE app.report_edition SET state='skipped',finished_at=at_ms WHERE schedule_id=plan.id AND state='pending';
 END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

CREATE FUNCTION app.report_schedule_valid(r app.report_schedule) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.state='active' AND r.epoch=app.config('epoch')::uuid
   AND app.report_schedule_authority(r.actor,r.workspace_id) IS NOT DISTINCT FROM r.authority
   AND EXISTS(SELECT FROM app.workspace s WHERE s.id=r.workspace_id
     AND s.organization_id=r.organization_id AND s.customer_id=r.customer_id)
$$;

-- Missed slots collapse into the latest one. A schedule whose author lost
-- write access pauses until a current writer resumes it.
CREATE FUNCTION app.due_report_editions() RETURNS TABLE(delivery_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); r app.report_schedule;
 slot bigint; following bigint; span daterange; issued uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 FOR r IN SELECT * FROM app.report_schedule s WHERE s.state='active' AND s.next_at<=at_ms
   ORDER BY s.next_at,s.id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
   IF NOT app.report_schedule_valid(r) THEN
     UPDATE app.report_schedule SET state='paused',next_at=NULL,version=version+1 WHERE id=r.id;
     CONTINUE;
   END IF;
   slot:=r.next_at;
   LOOP
     following:=app.report_slot(r.cadence,r.day,slot);
     EXIT WHEN following>at_ms;
     slot:=following;
   END LOOP;
   span:=app.report_period(r.cadence,slot);
   INSERT INTO app.report_edition(schedule_id,due_at,workspace_id,delivery,period_from,period_to,created_at)
   VALUES(r.id,slot,r.workspace_id,gen_random_uuid(),lower(span),upper(span)-1,at_ms)
   ON CONFLICT DO NOTHING RETURNING delivery INTO issued;
   UPDATE app.report_schedule SET next_at=following WHERE id=r.id;
   IF issued IS NOT NULL THEN delivery_id:=issued; RETURN NEXT; END IF;
 END LOOP;
END $$;

-- Only aggregate daily series and audit totals leave the database. Groups,
-- pages, queries, credentials and account labels stay in their tools.
CREATE FUNCTION app.report_edition_input(message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; d data.document; s app.workspace; enabled text[];
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message FOR UPDATE;
 IF NOT FOUND OR e.state<>'pending' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id FOR SHARE;
 IF NOT app.report_schedule_valid(r) THEN
   UPDATE app.report_edition SET state='skipped',finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE delivery=message;
   RETURN NULL;
 END IF;
 SELECT * INTO STRICT d FROM data.document WHERE workspace_id=r.workspace_id AND id=r.document_id AND kind='report';
 SELECT * INTO STRICT s FROM app.workspace WHERE id=r.workspace_id;
 SELECT ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(i.disabled_modules||o.disabled_modules))
   INTO enabled FROM app.installation i CROSS JOIN app.organization o WHERE o.id=s.organization_id;
 RETURN jsonb_build_object('delivery',message,'cadence',r.cadence,'domain',s.domain,'title',d.title,
   'language',coalesce(d.body->>'language','de'),'layout',d.body->'layout','intro',d.body->>'intro',
   'period',jsonb_build_object('from',e.period_from::text,'to',e.period_to::text),
   'measurements',coalesce((SELECT jsonb_agg(jsonb_build_object('feature',m.feature,'fetchedAt',m.fetched_at,
       'kind',m.snapshot->>'kind','measuredThrough',m.snapshot->'measuredThrough',
       'currentTo',m.snapshot#>'{current,period,to}',
       'days',(SELECT coalesce(jsonb_agg(x.day),'[]'::jsonb) FROM (
          SELECT a.day FROM unnest(ARRAY['current','previous']) part
          CROSS JOIN LATERAL jsonb_array_elements(coalesce(m.snapshot#>ARRAY[part,'days'],'[]'))
            WITH ORDINALITY a(day,idx)
          WHERE a.idx<=550 AND a.day->>'date'>=coalesce(m.snapshot#>>ARRAY[part,'availableFrom'],'')
            AND a.day->>'date' BETWEEN (e.period_from-31)::text AND e.period_to::text) x))
     ORDER BY m.feature)
     FROM data.measurement_source m
     WHERE m.workspace_id=s.id AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id
       AND m.epoch=r.epoch AND m.feature=ANY(enabled) AND m.snapshot IS NOT NULL
       AND m.fetched_at>=m.created_at),'[]'::jsonb),
   'audit',(SELECT jsonb_build_object('checkedAt',a.checked_at,'pagesChecked',a.pages_checked,
       'findingCount',a.finding_count,'warningCount',a.warning_count,'coverage',a.coverage,'nextAction',a.next_action)
     FROM data.audit a WHERE a.workspace_id=s.id AND a.domain=s.domain AND a.source<>'sample'
       AND a.checked_at>=extract(epoch FROM e.period_from::timestamp AT TIME ZONE 'UTC')*1000
       AND a.checked_at<extract(epoch FROM (e.period_to+1)::timestamp AT TIME ZONE 'UTC')*1000
     ORDER BY a.checked_at DESC,a.revision DESC LIMIT 1));
END $$;

-- The delivery is the document identity. Repeated or late deliveries are no-ops.
CREATE FUNCTION app.finish_report_edition(message uuid,heading text,value jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; author uuid;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message FOR UPDATE;
 IF NOT FOUND OR e.state<>'pending' THEN RETURN 'same'; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id FOR SHARE;
 IF NOT app.report_schedule_valid(r) THEN
   UPDATE app.report_edition SET state='skipped',finished_at=at_ms WHERE delivery=message;
   RETURN 'skipped';
 END IF;
 IF value IS NULL THEN
   UPDATE app.report_edition SET state='empty',finished_at=at_ms WHERE delivery=message;
   RETURN 'empty';
 END IF;
 IF value->>'kind' IS DISTINCT FROM 'report' OR heading IS NULL OR length(heading) NOT BETWEEN 1 AND 200
    OR value#>>'{period,from}' IS DISTINCT FROM e.period_from::text OR value#>>'{period,to}' IS DISTINCT FROM e.period_to::text
    OR coalesce(value->'draft','false'::jsonb)<>'false'::jsonb
    OR EXISTS(SELECT FROM jsonb_array_elements(value->'sections') x(p) WHERE p->>'date'>e.period_to::text)
    OR app.report_projection(heading,value) IS NULL
 THEN RAISE EXCEPTION 'Invalid report edition' USING ERRCODE='22023'; END IF;
 SELECT m.incarnation INTO author FROM app.membership m
 WHERE m.organization_id=r.organization_id AND m.user_id=r.actor AND m.active;
 INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint,author_incarnation)
 VALUES(r.workspace_id,message,'report',heading,value,at_ms,at_ms,
   encode(sha256(convert_to('edition:'||message::text,'UTF8')),'hex'),author)
 ON CONFLICT DO NOTHING;
 UPDATE app.report_edition SET state='ready',document_id=message,finished_at=at_ms WHERE delivery=message;
 UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN 'ready';
END $$;

REVOKE ALL ON FUNCTION app.report_slot(text,int,bigint),app.report_period(text,bigint),
 app.report_schedule_authority(text,uuid),app.report_schedule_view(uuid,uuid),
 app.change_report_schedule(uuid,uuid,int,text,text,int),app.report_schedule_valid(app.report_schedule),
 app.due_report_editions(),app.report_edition_input(uuid),app.finish_report_edition(uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_schedule_view(uuid,uuid),
 app.change_report_schedule(uuid,uuid,int,text,text,int) TO cf_app;
GRANT EXECUTE ON FUNCTION app.due_report_editions(),app.report_edition_input(uuid),
 app.finish_report_edition(uuid,text,jsonb) TO cf_worker;
