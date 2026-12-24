-- The daily fetch also stores the last 30 days with the visits from AI services. Members without the right
-- to manage a source only see stored periods, and every fetch clears the ones from the day before. It is a
-- second step after the report: a failure here never touches the report.
CREATE FUNCTION data.daily_period_open(s data.measurement_source,d data.daily_report,grant_id uuid,now_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.feature='monitoring' AND d.version=grant_id AND d.lease IS NULL AND d.failure IS NULL AND d.finished_at>now_ms-300000
   AND s.failure IS NULL AND coalesce(d.authority=data.daily_authority(d.actor,s,d.version),false) AND data.period_binding(s) IS NOT NULL
$$;

-- NULL: nothing to load, or somebody else is loading a period of this source.
CREATE FUNCTION data.take_daily_period(source_id uuid,grant_id uuid,days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; d data.daily_report; token uuid:=gen_random_uuid(); at_ms bigint;
BEGIN
 IF NOT data.lock_daily(source_id) THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO s FROM data.measurement_source x WHERE x.id=source_id;
 SELECT * INTO d FROM data.daily_report x WHERE x.source=source_id;
 IF data.daily_period_open(s,d,grant_id,at_ms) IS NOT TRUE OR (s.lease IS NOT NULL AND s.attempted_at>at_ms-90000)
   OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND ((p.lease IS NOT NULL AND p.attempted_at>at_ms-90000)
     OR (p.span=days AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s) AND p.failure IS NULL AND p.fetched_at>=s.fetched_at)))
   THEN RETURN NULL; END IF;
 INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,lease)
 VALUES(s.id,days,'{}'::jsonb,data.period_binding(s),at_ms,token)
 ON CONFLICT(source,span,selection) DO UPDATE SET lease=excluded.lease,attempted_at=excluded.attempted_at,binding=excluded.binding,
   fetched_at=CASE WHEN data.dashboard_period.binding=excluded.binding THEN data.dashboard_period.fetched_at END,
   series=CASE WHEN data.dashboard_period.binding=excluded.binding THEN data.dashboard_period.series END,failure=NULL;
 RETURN jsonb_build_object('lease',token,'through',s.snapshot#>>'{current,period,to}',
   'measuredAt',coalesce((s.snapshot->>'measuredThrough')::bigint,s.fetched_at));
END $$;

-- Before every request: the approval, the connection and its report are still the same.
CREATE FUNCTION data.continue_daily_period(source_id uuid,grant_id uuid,token uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential') IS NULL AND app.ready() AND EXISTS(
  SELECT FROM data.measurement_source s JOIN data.daily_report d ON d.source=s.id
  JOIN data.dashboard_period p ON p.source=s.id AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s)
  WHERE s.id=source_id AND p.lease=token AND p.attempted_at>extract(epoch FROM statement_timestamp())*1000-90000
   AND data.daily_period_open(s,d,grant_id,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
$$;

CREATE FUNCTION data.finish_daily_period(source_id uuid,grant_id uuid,token uuid,value jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; at_ms bigint;
BEGIN
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
  THEN RAISE insufficient_privilege; END IF;
 IF NOT data.lock_daily(source_id) OR NOT data.continue_daily_period(source_id,grant_id,token) THEN RETURN false; END IF;
 SELECT * INTO s FROM data.measurement_source x WHERE x.id=source_id;
 IF value IS NOT NULL AND (value->>'kind' IS DISTINCT FROM s.snapshot->>'kind'
   OR value#>>'{current,period,to}' IS DISTINCT FROM s.snapshot#>>'{current,period,to}') THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.dashboard_period p SET lease=NULL,failure=issue,series=coalesce(value,p.series),
   fetched_at=CASE WHEN value IS NOT NULL THEN at_ms ELSE p.fetched_at END WHERE p.source=s.id AND p.lease=token;
 UPDATE app.workspace a SET revision=a.revision+1 WHERE a.id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.daily_period_open(data.measurement_source,data.daily_report,uuid,bigint),
 data.take_daily_period(uuid,uuid,integer),data.continue_daily_period(uuid,uuid,uuid),
 data.finish_daily_period(uuid,uuid,uuid,jsonb,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.take_daily_period(uuid,uuid,integer),data.continue_daily_period(uuid,uuid,uuid),
 data.finish_daily_period(uuid,uuid,uuid,jsonb,text) TO cf_app;
