-- Keyword research and local checks paid from the balance name their website in the spending report
-- and stand there as running from the reservation on. Until now only the charge was known.
-- The activity lists both like every other purchase. Search volume per place already does all of this
-- (local_volume_records.sql). Amounts, days and sums stay those of the ledger.
CREATE INDEX area_run_payer ON jobs.area_run(organization_id,accepted_at);

-- The balance paid, so no dollars show. What the operator's own account paid is in billing.spending_usage:
-- research only while the installation is self-hosted, local checks by the channel of their schedule.
CREATE FUNCTION billing.spending_research(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric,open_usd numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH booked AS MATERIALIZED (
   SELECT e.source,e.source_id,max(e.at) FILTER(WHERE e.kind<>'reserve') AS closed FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.source IN ('discovery','area') AND e.at>=from_ms AND e.at<=as_of
   GROUP BY e.source,e.source_id
 ), searched AS (
   SELECT d.id,d.workspace_id,d.customer_id,d.actor,d.accepted_at,d.finished_at,d.state
   FROM booked b JOIN data.discovery_task d ON d.id=b.source_id AND d.organization_id=team WHERE b.source='discovery'
   UNION ALL
   -- A removed research keeps its receipt, but not who asked for it.
   SELECT d.id,d.workspace_id,d.customer_id,NULL,d.accepted_at,d.finished_at,d.state
   FROM booked b JOIN billing.discovery_archive d ON d.id=b.source_id AND d.organization_id=team WHERE b.source='discovery'
 )
 SELECT d.id,'discovery',d.workspace_id,d.customer_id,d.actor,false,NULL::text,NULL::text,d.accepted_at,
   CASE WHEN d.finished_at<=as_of THEN d.finished_at END,
   CASE WHEN d.state='unresolved' THEN 'unclear' WHEN d.state='completed' THEN 'delivered'
     WHEN d.state IN ('partial','cancelled') THEN d.state ELSE 'none' END,
   NULL::text,NULL::bigint,false,NULL::numeric,NULL::numeric,NULL::numeric
 FROM searched d WHERE app.service_mode()<>'selfhost'
 UNION ALL
 -- A run stores no end. The balance is settled in the moment it closes.
 SELECT r.id,'area',r.workspace_id,r.customer_id,s.actor,s.config->>'grid' IS DISTINCT FROM 'point',NULL,NULL,r.accepted_at,
   b.closed,
   CASE r.state WHEN 'unresolved' THEN 'unclear' WHEN 'ready' THEN 'delivered' WHEN 'partial' THEN 'partial' ELSE 'none' END,
   NULL,NULL,false,NULL,NULL,NULL
 FROM booked b JOIN jobs.area_run r ON r.id=b.source_id AND r.organization_id=team
 JOIN jobs.area_schedule s ON s.id=r.schedule_id AND s.channel='cloud' WHERE b.source='area'
$$;

-- Research that was ordered, not the free collection of ideas, and every run of a local check.
CREATE FUNCTION app.activity_research(team uuid,requested uuid,from_ms bigint)
RETURNS TABLE(part text,tag text,id uuid,site uuid,domain text,at bigint,who text,planned boolean,link text,client text,
 state text,target text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS MATERIALIZED (SELECT * FROM app.activity_sites(team,requested) s WHERE 'keywords'=ANY(s.modules))
 SELECT 'jobs','discovery',d.id,s.site,s.domain,d.accepted_at,d.actor,false,NULL::text,NULL::text,d.state,NULL::text
 FROM sites s JOIN data.discovery_task d ON d.workspace_id=s.site AND d.customer_id=s.customer AND d.organization_id=team
   AND d.accepted_at>=from_ms
 WHERE d.kind<>'collect' AND (coalesce(d.plan->>'epoch',app.config('epoch'))=app.config('epoch') OR d.finished_at IS NOT NULL)
 UNION ALL
 SELECT 'jobs','area',r.id,s.site,s.domain,r.accepted_at,c.actor,c.config->>'grid' IS DISTINCT FROM 'point',NULL,NULL,
   CASE r.state WHEN 'ready' THEN 'completed' ELSE r.state END,NULL
 FROM sites s JOIN jobs.area_run r ON r.workspace_id=s.site AND r.customer_id=s.customer AND r.organization_id=team
   AND r.accepted_at>=from_ms
 JOIN jobs.area_schedule c ON c.id=r.schedule_id
 WHERE r.epoch=app.config('epoch')::uuid OR r.state<>'running'
$$;

DO $change$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
  ('billing.spending_rows(uuid,text,bigint)',
   $old$UNION ALL SELECT l.* FROM span s,billing.spending_local_volume(team,s.from_ms,as_of) l$old$,
   $new$UNION ALL SELECT l.* FROM span s,billing.spending_local_volume(team,s.from_ms,as_of) l
   UNION ALL SELECT r.* FROM span s,billing.spending_research(team,s.from_ms,as_of) r$new$),
  ('app.activity_entries(uuid,uuid,bigint)',
   $old$SELECT l.* FROM app.activity_local_volume(team,requested,from_ms) l$old$,
   $new$SELECT l.* FROM app.activity_local_volume(team,requested,from_ms) l
 UNION ALL
 SELECT r.* FROM app.activity_research(team,requested,from_ms) r$new$),
  ('app.activity_first(uuid)',
   $old$SELECT min(l.at) FROM app.activity_local_volume(team,NULL,0) l$old$,
   $new$SELECT min(l.at) FROM app.activity_local_volume(team,NULL,0) l
   UNION ALL
   SELECT min(r.at) FROM app.activity_research(team,NULL,0) r$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,replace(step.prior,E'\r\n',E'\n')))<>2
   THEN RAISE EXCEPTION 'Unexpected definition of %',step.target; END IF;
   EXECUTE replace(source,replace(step.prior,E'\r\n',E'\n'),replace(step.replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;

REVOKE ALL ON FUNCTION billing.spending_research(uuid,bigint,bigint),app.activity_research(uuid,uuid,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
