-- How far a measurement is. A running one counts the checks whose answer has arrived.
CREATE FUNCTION jobs.area_checked(r jobs.area_run,units integer) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.id IS NULL THEN 0 WHEN r.state='running' THEN least(units,r.position_index
     +(SELECT count(*) FROM jsonb_array_elements(r.polled) answer WHERE answer<>'null'::jsonb)::integer)
   ELSE greatest(0,units-r.missing) END
$$;
REVOKE ALL ON FUNCTION jobs.area_checked(jobs.area_run,integer) FROM PUBLIC;

DO $change$
DECLARE source text:=replace(pg_get_functiondef('jobs.area_runs(uuid,uuid,integer)'::regprocedure),E'\r\n',E'\n');
 prior text:=$old$'missing',(x.r).missing,$old$;
BEGIN
 IF (cardinality(string_to_array(source,prior))=2) IS NOT TRUE THEN RAISE EXCEPTION 'Unexpected definition of jobs.area_runs'; END IF;
 EXECUTE replace(source,prior,prior||$new$'done',jobs.area_checked(x.r,(x.c).units_per_run),$new$);
END $change$;

-- The stored grid behind a measurement, or the one named, with the measurement that is open or came
-- last outside its schedule. A run of the schedule counts while it is open, because it blocks another one.
CREATE FUNCTION jobs.area_now(w uuid,doc uuid,sid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH home AS (SELECT coalesce(sid,(SELECT coalesce(c.source,c.id) FROM jobs.area_schedule c JOIN jobs.area_run r ON r.schedule_id=c.id
     WHERE c.workspace_id=w AND c.config->>'grid'<>'point' AND r.documents @> ARRAY[doc] LIMIT 1)) AS id),
   grid AS MATERIALIZED (SELECT h.id,jobs.area_schedule_row(w,h.id) AS item FROM home h WHERE session_user='cf_app'),
   last AS (SELECT c,x.r,(x.r).id IS NULL AND c.state='active' OR (x.r).state='running' AS open
     FROM grid g JOIN jobs.area_schedule c ON c.id=g.id OR c.source=g.id LEFT JOIN LATERAL (SELECT r FROM jobs.area_run r
       WHERE r.schedule_id=c.id ORDER BY r.accepted_at DESC,r.id LIMIT 1) x ON true
     WHERE g.item IS NOT NULL AND c.workspace_id=w AND CASE WHEN c.source IS NULL THEN (x.r).state='running'
       ELSE c.state IN ('active','blocked') OR (x.r).id IS NOT NULL END
     ORDER BY 3 DESC,coalesce((x.r).accepted_at,c.updated_at) DESC,c.id LIMIT 1)
 SELECT jsonb_build_object('workspaceId',w,'grid',g.item,'run',(SELECT jobs.area_report(l.c)||jsonb_build_object(
     'keywords',(l.c).config->'keywords','devices',(l.c).config->'devices','once',(l.c).source IS NOT NULL,'open',l.open,'units',(l.c).units_per_run,'done',jobs.area_checked(l.r,(l.c).units_per_run),
     'startsAt',CASE WHEN l.open AND (l.r).id IS NULL THEN (l.c).next_at END,'finishedAt',(l.r).settled_at,
     'quotedPerRunCents',CASE WHEN billing.connect_grant_used((l.c).provider_grant) THEN (l.r).maximum_cents ELSE (l.c).quoted_per_run_cents END,
     'quotedExternalUsd',CASE WHEN NOT billing.connect_grant_used((l.c).provider_grant) THEN (l.c).quoted_external_usd END,
     'measurements',(SELECT coalesce(jsonb_agg(d.id ORDER BY u.n),'[]') FROM unnest((l.r).documents) WITH ORDINALITY u(id,n)
       JOIN data.document d ON d.workspace_id=w AND d.id=u.id)) FROM last l)) FROM grid g
$$;
REVOKE ALL ON FUNCTION jobs.area_now(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.area_now(uuid,uuid,uuid) TO cf_app;
