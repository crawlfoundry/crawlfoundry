-- Recurring local-tracking location, grid and schedule definitions.
-- Uses the existing keyword module gate, workspace customer/org boundary,
-- admission authority and cost ceiling rules without building a separate wallet.

CREATE TABLE jobs.area_schedule (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id),
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 customer_id uuid NOT NULL,
 epoch uuid NOT NULL,
 actor text NOT NULL,
 access_stamp text NOT NULL,
 modules_stamp text NOT NULL,
 version integer NOT NULL DEFAULT 0,
 config jsonb NOT NULL,
 points_count integer NOT NULL,
 units_per_run integer NOT NULL,
 cadence text NOT NULL,
 maximum_runs integer NOT NULL,
 admitted integer NOT NULL DEFAULT 0,
 first_at bigint,
 next_at bigint,
 resume_at bigint,
 state text NOT NULL DEFAULT 'draft',
 reason text,
 cap_per_run_cents integer,
 cap_total_cents integer,
 quoted_per_run_cents integer,
 quoted_total_cents integer,
 quoted_external_usd text,
 quoted_total_external_usd text,
 price_version integer,
 valid_until bigint,
 channel text,
 simulated boolean,
 approval_hash text,
 confirmed_at bigint,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT area_schedule_shape CHECK (
   jsonb_typeof(config)='object'
   AND octet_length(config::text)<=32768
   AND jsonb_typeof(config->'location')='string'
   AND length(btrim(config->>'location')) BETWEEN 2 AND 64
   AND config->>'engine'='google'
   AND config->>'market' IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT')
   AND config->>'language' IN ('de','en')
   AND (config#>>'{center,lat}')::float8 BETWEEN -80 AND 80
   AND (config#>>'{center,lon}')::float8>=-180 AND (config#>>'{center,lon}')::float8<180
   AND (config->>'radiusM')::int BETWEEN 500 AND 100000
   AND config->>'grid' IN ('ring9','3x3','5x5','7x7','9x9','11x11','13x13','15x15')
   AND jsonb_array_length(config->'keywords') BETWEEN 1 AND 20
   AND jsonb_array_length(config->'devices') BETWEEN 1 AND 2
   AND (config->>'depth')::int IN (10,100)
   AND points_count BETWEEN 9 AND 225
   AND units_per_run BETWEEN 9 AND 9000
 ),
 CONSTRAINT area_schedule_bounds CHECK (
   cadence IN ('daily','weekly','monthly')
   AND maximum_runs BETWEEN 1 AND 366
   AND admitted BETWEEN 0 AND maximum_runs
   AND version>=0
   AND (cap_per_run_cents IS NULL OR cap_per_run_cents>=0)
   AND (cap_total_cents IS NULL OR (cap_total_cents>=0 AND (cap_per_run_cents IS NULL OR cap_total_cents>=cap_per_run_cents)))
   AND (approval_hash IS NULL OR approval_hash ~ '^[0-9a-f]{64}$')
 ),
 CONSTRAINT area_schedule_state CHECK (
   state IN ('draft','active','paused','blocked','ended','complete')
   AND (state='active')=(next_at IS NOT NULL)
   AND (state='blocked')=(reason IS NOT NULL)
   AND (reason IS NULL OR reason IN ('permission','rates','budget','selection'))
 )
);

CREATE INDEX area_schedule_site ON jobs.area_schedule(workspace_id,created_at DESC,id);
CREATE INDEX area_schedule_due ON jobs.area_schedule(next_at,id) WHERE state='active';

ALTER TABLE jobs.area_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_schedule FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.area_schedule TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.area_schedule FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.area_schedule_authorized(subject text,w uuid,access text,mod text,cust uuid,org uuid,ep uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ep=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(subject,w) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.user_id=subject AND m.organization_id=p.org CROSS JOIN app.installation i
   WHERE p.site=w AND p.org=org AND p.customer=cust AND m.active AND p.writable
     AND (m.role IN ('owner','admin') OR m.level='manage')
     AND p.stamp=access AND i.enabled AND i.epoch=ep AND mod=app.module_stamp(p.org)
     AND 'keywords'=ANY(app.features()) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
$$;

CREATE FUNCTION jobs.end_area_schedules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.area_schedule
 SET state='ended',reason=NULL,next_at=NULL,confirmed_at=NULL,approval_hash=NULL,version=version+1,
     updated_at=floor(extract(epoch FROM clock_timestamp())*1000)::bigint
 WHERE workspace_id=OLD.id AND customer_id=OLD.customer_id AND state NOT IN ('draft','ended');
 DELETE FROM jobs.area_schedule WHERE workspace_id=OLD.id AND state='draft' AND admitted=0;
 RETURN NEW;
END $$;
CREATE TRIGGER end_area_schedules AFTER UPDATE OF customer_id,organization_id ON app.workspace
 FOR EACH ROW WHEN ((OLD.customer_id,OLD.organization_id) IS DISTINCT FROM (NEW.customer_id,NEW.organization_id))
 EXECUTE FUNCTION jobs.end_area_schedules();

CREATE FUNCTION jobs.area_schedule_summary(c jobs.area_schedule,now_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'id',c.id,'version',c.version,'workspaceId',c.workspace_id,'config',c.config,
   'pointsCount',c.points_count,'unitsPerRun',c.units_per_run,'cadence',c.cadence,
   'maximumRuns',c.maximum_runs,'admitted',c.admitted,'firstAt',c.first_at,'nextAt',c.next_at,
   'resumeAt',c.resume_at,'state',c.state,'reason',c.reason,
   'capPerRunCents',c.cap_per_run_cents,'capTotalCents',c.cap_total_cents,
   'quotedPerRunCents',c.quoted_per_run_cents,'quotedTotalCents',c.quoted_total_cents,
   'quotedExternalUsd',c.quoted_external_usd,'quotedTotalExternalUsd',c.quoted_total_external_usd,
   'priceVersion',c.price_version,'validUntil',c.valid_until,'channel',c.channel,'simulated',c.simulated,
   'canResume',(c.state IN ('paused','blocked') AND c.admitted<c.maximum_runs AND c.actor=app.config('actor')
     AND jobs.area_schedule_authorized(c.actor,c.workspace_id,c.access_stamp,c.modules_stamp,c.customer_id,c.organization_id,c.epoch)) IS TRUE,
   'canEdit',(c.state IN ('draft','active','paused','blocked') AND jobs.area_schedule_authorized(
     app.config('actor'),c.workspace_id,app.config('stamp'),app.module_stamp(c.organization_id),c.customer_id,c.organization_id,c.epoch)) IS TRUE,
   'createdAt',c.created_at,'updatedAt',c.updated_at
 )
$$;

CREATE FUNCTION jobs.area_schedules(w uuid,p integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS MATERIALIZED (
   SELECT c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS now_ms
   FROM jobs.area_schedule c JOIN app.workspace a ON a.id=w
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND w=app.module_site('keywords',false) AND c.workspace_id=w
     AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id
     AND c.organization_id=app.config('org')::uuid AND c.epoch=app.config('epoch')::uuid
     AND app.preferences(w)->>'canManage'='true'
 )
 SELECT jsonb_build_object('workspaceId',w,'total',(SELECT count(*) FROM visible),
   'items',coalesce((SELECT jsonb_agg(jobs.area_schedule_summary(v.c,v.now_ms)
     ORDER BY (v.c).created_at DESC,(v.c).id) FROM (SELECT * FROM visible
     ORDER BY (c).created_at DESC,(c).id OFFSET 30*(greatest(1,least(p,9999))-1) LIMIT 30) v),'[]'::jsonb))
$$;

CREATE FUNCTION jobs.change_area_schedule(w uuid,cmd jsonb,pricing jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 action_name text:=cmd->>'action'; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 stamp_val text:=app.config('stamp'); ep uuid:=app.config('epoch')::uuid; mod_val text;
 client uuid; c jobs.area_schedule; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 start_ms bigint; due_ms bigint; approval text; per_cents int; tot_cents bigint;
 effective_per int; effective_tot bigint; pts int; units int;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 SELECT customer_id INTO STRICT client FROM app.workspace WHERE id=w AND organization_id=team;
 mod_val:=app.module_stamp(team);

 IF action_name='save' THEN
   pts:=CASE cmd#>>'{config,grid}' WHEN 'ring9' THEN 9
     ELSE power(split_part(cmd#>>'{config,grid}','x',1)::int,2)::int END;
   units:=pts*jsonb_array_length(cmd#>'{config,keywords}')*jsonb_array_length(cmd#>'{config,devices}');
   start_ms:=(cmd->>'firstAt')::bigint;
   IF start_ms IS NOT NULL AND start_ms<at_ms-60000 THEN RETURN '"invalid_start"'::jsonb; END IF;
   IF cmd ? 'id' THEN
     SELECT * INTO c FROM jobs.area_schedule WHERE id=(cmd->>'id')::uuid AND workspace_id=w
       AND organization_id=team AND customer_id=client AND epoch=ep
       AND version=(cmd->>'version')::int AND state IN ('draft','active','paused','blocked') FOR UPDATE;
     IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
     IF (cmd->>'maximumRuns')::int < c.admitted THEN RETURN '"conflict"'::jsonb; END IF;
     UPDATE jobs.area_schedule SET
       config=cmd->'config',points_count=pts,units_per_run=units,cadence=cmd->>'cadence',
       maximum_runs=(cmd->>'maximumRuns')::int,first_at=start_ms,
       cap_per_run_cents=(cmd->>'capPerRunCents')::int,cap_total_cents=(cmd->>'capTotalCents')::int,
       state='draft',reason=NULL,next_at=NULL,resume_at=NULL,
       quoted_per_run_cents=NULL,quoted_total_cents=NULL,quoted_external_usd=NULL,
       quoted_total_external_usd=NULL,price_version=NULL,valid_until=NULL,channel=NULL,
       simulated=NULL,approval_hash=NULL,confirmed_at=NULL,
       actor=who,access_stamp=stamp_val,modules_stamp=mod_val,
       version=c.version+1,updated_at=at_ms
     WHERE id=c.id RETURNING * INTO c;
   ELSE
     IF (SELECT count(*) FROM jobs.area_schedule WHERE workspace_id=w AND organization_id=team AND customer_id=client AND epoch=ep AND state<>'ended')>=100 THEN
       RETURN '"limit_reached"'::jsonb;
     END IF;
     INSERT INTO jobs.area_schedule(
       workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
       config,points_count,units_per_run,cadence,maximum_runs,first_at,
       cap_per_run_cents,cap_total_cents,created_at,updated_at)
     VALUES(
       w,team,client,ep,who,stamp_val,mod_val,
       cmd->'config',pts,units,cmd->>'cadence',(cmd->>'maximumRuns')::int,start_ms,
       (cmd->>'capPerRunCents')::int,(cmd->>'capTotalCents')::int,at_ms,at_ms)
     RETURNING * INTO c;
   END IF;
   PERFORM app.changed(w);
   RETURN jsonb_build_object('removed',false,'item',jobs.area_schedule_summary(c,at_ms));
 END IF;

 SELECT * INTO c FROM jobs.area_schedule WHERE id=(cmd->>'id')::uuid AND workspace_id=w
   AND organization_id=team AND customer_id=client AND epoch=ep
   AND version=(cmd->>'version')::int FOR UPDATE;
 IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;

 IF action_name='delete' THEN
   IF c.state NOT IN ('draft','ended','complete') AND NOT (c.state IN ('paused','blocked') AND c.admitted=0) THEN
     RETURN 'null'::jsonb;
   END IF;
   DELETE FROM jobs.area_schedule WHERE id=c.id;
   PERFORM app.changed(w);
   RETURN jsonb_build_object('removed',true,'item',NULL);
 END IF;

 IF c.state='ended' OR c.state='complete' THEN RETURN 'null'::jsonb; END IF;

 IF action_name='pause' THEN
   IF c.state<>'active' THEN RETURN 'null'::jsonb; END IF;
   UPDATE jobs.area_schedule SET state='paused',next_at=NULL,reason=NULL,version=c.version+1,updated_at=at_ms
     WHERE id=c.id RETURNING * INTO c;
   PERFORM app.changed(w);
   RETURN jsonb_build_object('removed',false,'item',jobs.area_schedule_summary(c,at_ms));
 END IF;

 IF action_name='end' THEN
   UPDATE jobs.area_schedule SET state='ended',next_at=NULL,reason=NULL,version=c.version+1,updated_at=at_ms
     WHERE id=c.id RETURNING * INTO c;
   PERFORM app.changed(w);
   RETURN jsonb_build_object('removed',false,'item',jobs.area_schedule_summary(c,at_ms));
 END IF;

 IF action_name IN ('activate','resume') THEN
   IF pricing IS NULL OR cmd->'confirmed'<>'true'::jsonb THEN RETURN '"rates_unavailable"'::jsonb; END IF;
   per_cents:=(pricing->>'maximumCents')::int;
   tot_cents:=(pricing->>'totalCents')::bigint;
   IF (cmd->>'priceVersion')::int IS DISTINCT FROM (pricing->>'priceVersion')::int
      OR (cmd->>'maximumCents')::int IS DISTINCT FROM per_cents
      OR (cmd->>'totalCents')::bigint IS DISTINCT FROM tot_cents
      OR (cmd->>'externalUsd') IS DISTINCT FROM (pricing->>'externalUsd')
      OR (cmd->>'totalExternalUsd') IS DISTINCT FROM (pricing->>'totalExternalUsd')
      OR (cmd->>'maximumRuns')::int IS DISTINCT FROM c.maximum_runs
      OR tot_cents<>per_cents::bigint*c.maximum_runs THEN
     RETURN 'null'::jsonb;
   END IF;
   effective_per:=CASE WHEN pricing->>'channel'='selfhost' THEN (pricing->>'exposureCents')::int ELSE per_cents END;
   effective_tot:=effective_per::bigint*c.maximum_runs;
   IF (c.cap_per_run_cents IS NOT NULL AND effective_per>c.cap_per_run_cents)
      OR (c.cap_total_cents IS NOT NULL AND effective_tot>c.cap_total_cents) THEN
     RETURN '"cap_exceeded"'::jsonb;
   END IF;
   IF action_name='activate' THEN
     IF c.state<>'draft' THEN RETURN 'null'::jsonb; END IF;
     start_ms:=coalesce((cmd->>'firstAt')::bigint,at_ms);
     IF start_ms<at_ms-60000 OR start_ms>at_ms+7776000000 OR start_ms>=(pricing->>'validUntil')::bigint THEN
       RETURN '"invalid_start"'::jsonb;
     END IF;
     due_ms:=start_ms;
   ELSE
     IF c.state NOT IN ('paused','blocked') OR c.admitted>=c.maximum_runs THEN RETURN 'null'::jsonb; END IF;
     start_ms:=coalesce(c.first_at,at_ms);
     due_ms:=jobs.campaign_after(start_ms,c.cadence,at_ms);
     IF due_ms IS DISTINCT FROM (cmd->>'resumeAt')::bigint OR due_ms<=at_ms OR due_ms>=(pricing->>'validUntil')::bigint THEN
       RETURN 'null'::jsonb;
     END IF;
   END IF;
   IF tot_cents>2147483647 THEN RETURN '"cap_exceeded"'::jsonb; END IF;
   approval:=encode(sha256(convert_to(cmd::text,'UTF8')),'hex');
   UPDATE jobs.area_schedule SET
     state='active',reason=NULL,first_at=start_ms,next_at=due_ms,resume_at=NULL,
     quoted_per_run_cents=per_cents,quoted_total_cents=tot_cents::int,
     quoted_external_usd=pricing->>'externalUsd',quoted_total_external_usd=pricing->>'totalExternalUsd',
     price_version=(pricing->>'priceVersion')::int,valid_until=(pricing->>'validUntil')::bigint,
     channel=pricing->>'channel',simulated=(pricing->>'simulated')::boolean,
     approval_hash=approval,confirmed_at=at_ms,
     actor=who,access_stamp=stamp_val,modules_stamp=mod_val,
     version=c.version+1,updated_at=at_ms
   WHERE id=c.id RETURNING * INTO c;
   PERFORM app.changed(w);
   RETURN jsonb_build_object('removed',false,'item',jobs.area_schedule_summary(c,at_ms));
 END IF;

 RETURN 'null'::jsonb;
EXCEPTION WHEN data_exception THEN RETURN 'null'::jsonb;
END $$;

CREATE FUNCTION jobs.area_schedule_row(w uuid,sid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.area_schedule_summary(c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
 FROM jobs.area_schedule c JOIN app.workspace a ON a.id=w
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND w=app.module_site('keywords',false) AND c.id=sid AND c.workspace_id=w
   AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id
   AND c.organization_id=app.config('org')::uuid AND c.epoch=app.config('epoch')::uuid
   AND app.preferences(w)->>'canManage'='true'
$$;

REVOKE ALL ON FUNCTION jobs.area_schedule_authorized(text,uuid,text,text,uuid,uuid,uuid),
 jobs.end_area_schedules(),jobs.area_schedule_summary(jobs.area_schedule,bigint),
 jobs.area_schedule_row(uuid,uuid),
 jobs.area_schedules(uuid,integer),jobs.change_area_schedule(uuid,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.area_schedule_row(uuid,uuid),
 jobs.area_schedules(uuid,integer),jobs.change_area_schedule(uuid,jsonb,jsonb) TO cf_app;
