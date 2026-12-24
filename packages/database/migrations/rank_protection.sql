-- Schedules that buy rankings with protection against shortened result lists.
-- The maximum of a run also holds the one second measurement of a sudden loss.
-- An older schedule names no protection and keeps its price and its terms.

-- What one more run may cost under the schedule's own limits. The planner leaves
-- the second measurement out when it does not fit. The claim checks again.
CREATE FUNCTION jobs.automation_tracking_room(sid uuid,slot_ms bigint) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule; tz text; local_month timestamp;
BEGIN
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (CASE session_user WHEN 'cf_worker' THEN app.ready()
     WHEN 'cf_app' THEN s.organization_id::text=app.config('org') AND app.permits(s.workspace_id,true)
     ELSE false END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF s.cap_per_run_cents IS NULL OR s.cap_per_month_cents IS NULL THEN RETURN NULL; END IF;
 tz:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
 local_month:=date_trunc('month',to_timestamp(slot_ms/1000.0) AT TIME ZONE tz);
 RETURN least(s.cap_per_run_cents::bigint,s.cap_per_month_cents-jobs.automation_month_spent(s,
   floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000)::bigint,
   floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000)::bigint));
END $$;
REVOKE ALL ON FUNCTION jobs.automation_tracking_room(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.automation_tracking_room(uuid,bigint) TO cf_app,cf_worker;

-- Both measurements are rounded to a cent on their own, because the second one
-- becomes an order of its own.
DO $change$
DECLARE definition text;
 target constant regprocedure:=
   'jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)'::regprocedure;
 prior constant text:=$old$AND (p.v->>'exposureCents')::integer=ceil(100*(p.v#>>'{quote,externalUsd}')::numeric*
            (p.v#>>'{rates,eurPerUsd}')::numeric)) IS NOT TRUE)$old$;
BEGIN
 definition:=replace(pg_get_functiondef(target),E'\r\n',E'\n');
 IF cardinality(string_to_array(definition,prior))<>2 THEN RAISE EXCEPTION 'Unexpected schedule cost rule'; END IF;
 EXECUTE replace(definition,prior,
   $new$AND (p.v->>'exposureCents')::integer=ceil(100*(p.v#>>'{rates,eurPerUsd}')::numeric*
              ((p.v#>>'{quote,externalUsd}')::numeric-coalesce((p.v#>>'{quote,recheck,externalUsd}')::numeric,0)))
            +ceil(100*(p.v#>>'{rates,eurPerUsd}')::numeric*coalesce((p.v#>>'{quote,recheck,externalUsd}')::numeric,0))
          AND coalesce((p.v#>>'{quote,recheck,exposureCents}')::integer,0)=
            ceil(100*(p.v#>>'{rates,eurPerUsd}')::numeric*coalesce((p.v#>>'{quote,recheck,externalUsd}')::numeric,0)))
          IS NOT TRUE)$new$);
END $change$;
