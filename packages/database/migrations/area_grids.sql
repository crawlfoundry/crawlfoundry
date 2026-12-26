-- A stored grid can be measured once right away. The measurement runs as a copy with a single run,
-- through the same consent, reservation and worker as every schedule. The schedule it came from keeps
-- its dates, its runs and its approved total. If that one is removed, the copy is listed on its own.
ALTER TABLE jobs.area_schedule ADD COLUMN source uuid REFERENCES jobs.area_schedule(id) ON DELETE SET NULL,
 ADD CONSTRAINT area_schedule_copy CHECK (source IS NULL OR (maximum_runs=1 AND config->>'grid'<>'point'));
CREATE INDEX area_schedule_copies ON jobs.area_schedule(source) WHERE source IS NOT NULL;

-- Copies stay out of the lists, out of the limit of stored grids and cannot be edited.
DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('jobs.area_schedules(uuid,integer)',$old$c.config->>'grid'<>'point'$old$,$new$c.config->>'grid'<>'point' AND c.source IS NULL$new$),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',$old$ar.config->>'grid'<>'point'$old$,$new$ar.config->>'grid'<>'point' AND ar.source IS NULL$new$),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$state<>'ended' AND config->>'grid'<>'point'$old$,
   $new$state<>'ended' AND config->>'grid'<>'point' AND source IS NULL$new$),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$state IN ('draft','active','paused','blocked') FOR UPDATE$old$,
   $new$state IN ('draft','active','paused','blocked') AND source IS NULL FOR UPDATE$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;

-- Prepares the copy. words and gadgets choose among those of the grid, NULL takes all of them.
CREATE FUNCTION jobs.copy_area_grid(w uuid,sid uuid,ver integer,words jsonb,gadgets jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.area_schedule; x jobs.area_schedule; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); plan jsonb;
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 SELECT s.* INTO c FROM jobs.area_schedule s JOIN app.workspace a ON a.id=w WHERE s.id=sid AND s.workspace_id=w
   AND s.organization_id=a.organization_id AND s.customer_id=a.customer_id AND a.organization_id=app.config('org')::uuid
   AND s.epoch=app.config('epoch')::uuid AND s.source IS NULL AND s.config->>'grid'<>'point' FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN '"not_found"'; END IF;
 IF c.version<>ver OR EXISTS(SELECT FROM jobs.area_run r JOIN jobs.area_schedule s ON s.id=r.schedule_id
   WHERE r.state='running' AND c.id IN (s.id,s.source)) THEN RETURN '"conflict"'; END IF;
 plan:=c.config||jsonb_build_object('keywords',coalesce(words,c.config->'keywords'),'devices',coalesce(gadgets,c.config->'devices'));
 IF NOT c.config->'keywords' @> (plan->'keywords') OR NOT c.config->'devices' @> (plan->'devices') THEN RETURN '"invalid_request"'; END IF;
 IF plan->>'surface'='maps' THEN
   -- The stored place decides, as when a grid is saved.
   plan:=jsonb_set(plan,'{business}',(SELECT jsonb_build_object('id',l.id,'cid',l.cid,'placeId',l.place_id,'name',l.name)
     FROM data.local_business l WHERE l.workspace_id=w AND l.id=(plan#>>'{business,id}')::uuid AND l.removed_at IS NULL));
   IF plan IS NULL THEN RETURN '"conflict"'; END IF;
 END IF;
 -- Only the last preparation of a person can be confirmed.
 DELETE FROM jobs.area_schedule WHERE source=c.id AND state='draft' AND admitted=0 AND actor=app.config('actor');
 INSERT INTO jobs.area_schedule(workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
   config,points_count,units_per_run,cadence,maximum_runs,source,created_at,updated_at)
 VALUES(w,c.organization_id,c.customer_id,c.epoch,app.config('actor'),app.config('stamp'),app.module_stamp(c.organization_id),
   plan,c.points_count,c.points_count*jsonb_array_length(plan->'keywords')*jsonb_array_length(plan->'devices'),c.cadence,1,c.id,at_ms,at_ms)
 RETURNING * INTO x;
 RETURN jobs.area_schedule_summary(x,at_ms);
END $$;

-- What one run cost, for the last run of a schedule and for the list of its runs alike.
CREATE FUNCTION jobs.area_run_costs(c jobs.area_schedule,r jobs.area_run) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('chargedCents',CASE WHEN r.state='running' THEN NULL WHEN o.id IS NOT NULL THEN o.charged ELSE r.cost_cents END)
   ||CASE WHEN c.channel='selfhost' AND o.id IS NULL THEN jsonb_build_object('chargedUsd',
     CASE WHEN r.state NOT IN ('running','unresolved') THEN trim_scale(r.usd)::text END) ELSE '{}'::jsonb END
 FROM (SELECT) one LEFT JOIN billing.connect_order o ON o.id=r.id
$$;
CREATE OR REPLACE FUNCTION jobs.area_report(c jobs.area_schedule) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('scheduleId',c.id,
   'state',CASE WHEN r.id IS NOT NULL THEN r.state WHEN c.state='blocked' THEN 'refused' ELSE 'waiting' END,
   'reason',c.reason,'at',coalesce(r.accepted_at,CASE WHEN c.state='blocked' THEN c.updated_at END))||jobs.area_run_costs(c,r)
 FROM (SELECT) one LEFT JOIN LATERAL (SELECT x.* FROM jobs.area_run x WHERE x.schedule_id=c.id
   ORDER BY x.accepted_at DESC,x.id LIMIT 1) r ON true
$$;

-- The runs of a stored grid, those measured right away among them.
CREATE FUNCTION jobs.area_runs(w uuid,sid uuid,p integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH grid AS (SELECT c.id FROM jobs.area_schedule c JOIN app.workspace a ON a.id=w
     WHERE session_user='cf_app' AND w=app.module_site('keywords',false) AND c.id=sid AND c.workspace_id=w
       AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id AND c.organization_id=app.config('org')::uuid
       AND c.epoch=app.config('epoch')::uuid AND app.preferences(w)->>'canManage'='true'),
   run AS MATERIALIZED (SELECT c,r FROM grid g JOIN jobs.area_schedule c ON c.id=g.id OR c.source=g.id JOIN jobs.area_run r ON r.schedule_id=c.id)
 SELECT jsonb_build_object('workspaceId',w,'total',(SELECT count(*) FROM run),'items',coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',(x.r).id,'once',(x.c).source IS NOT NULL,'surface',(x.r).surface,'state',(x.r).state,
       'at',(x.r).accepted_at,'finishedAt',(x.r).settled_at,'units',(x.c).units_per_run,'missing',(x.r).missing,
       'measurements',(SELECT coalesce(jsonb_agg(d.id ORDER BY u.n),'[]') FROM unnest((x.r).documents) WITH ORDINALITY u(id,n)
         JOIN data.document d ON d.workspace_id=w AND d.id=u.id))||jobs.area_run_costs(x.c,x.r)
     ORDER BY (x.r).accepted_at DESC,(x.r).id)
   FROM (SELECT * FROM run ORDER BY (r).accepted_at DESC,(r).id OFFSET 30*(greatest(1,least(p,9999))-1) LIMIT 30) x),'[]'))
 FROM grid
$$;
REVOKE ALL ON FUNCTION jobs.copy_area_grid(uuid,uuid,integer,jsonb,jsonb),jobs.area_run_costs(jobs.area_schedule,jobs.area_run),
 jobs.area_runs(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.copy_area_grid(uuid,uuid,integer,jsonb,jsonb),jobs.area_runs(uuid,uuid,integer) TO cf_app;
