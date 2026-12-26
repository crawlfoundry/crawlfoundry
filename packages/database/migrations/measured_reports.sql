-- Reads stored measurements for programs: every known day of a source at once, one full
-- report, and one page of the Google index by its path. All of them keep the access rules
-- of the readers the app uses. A restored or reconnected source has no report yet.
CREATE FUNCTION data.measured_source(w uuid,f text) RETURNS data.measurement_source
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.* FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
 WHERE w=app.module_site(f,false) AND s.workspace_id=w AND s.feature=f
   AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
$$;
CREATE FUNCTION data.measured_ready(s data.measurement_source) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(s.epoch=app.config('epoch')::uuid AND s.fetched_at>=s.created_at
   AND data.period_binding(s) IS NOT NULL,false)
$$;

CREATE FUNCTION data.snapshot_span(s data.measurement_source) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (s.snapshot#>>'{current,period,to}')::date-(s.snapshot#>>'{current,period,from}')::date+1
$$;
-- Saved lengths that still end on the same day as the current report.
CREATE FUNCTION data.measured_periods(s data.measurement_source) RETURNS SETOF data.dashboard_period
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.* FROM data.dashboard_period p WHERE data.measured_ready(s) AND p.source=s.id
  AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s) AND p.fetched_at IS NOT NULL
  AND data.period_calendar(p,s.snapshot#>>'{current,period,to}')
$$;
CREATE FUNCTION data.measured_head(s data.measurement_source) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',s.id,'provider',s.provider,'name',s.label,'issue',s.failure,
  'fetchedAt',CASE WHEN ready THEN s.fetched_at END,
  'through',CASE WHEN ready THEN s.snapshot#>>'{current,period,to}' END,
  'spans',to_jsonb(ARRAY(SELECT data.snapshot_span(s) WHERE ready
    UNION SELECT p.span FROM data.measured_periods(s) p ORDER BY 1)))
 FROM data.measured_ready(s) ready
$$;

-- The days of every stored report, the newest report first. Single answers, reports and watching
-- schedules calculate with the same list. Breakdowns stay out, they can be several megabytes.
CREATE FUNCTION data.measured_series(s data.measurement_source) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',r.report->'kind','current',r.report->'current',
     'previous',r.report->'previous')||CASE WHEN r.report ? 'measuredThrough'
       THEN jsonb_build_object('measuredThrough',r.report->'measuredThrough') ELSE '{}'::jsonb END
   ORDER BY r.fetched DESC,r.span),'[]'::jsonb)
 FROM (SELECT data.snapshot_span(s) AS span,s.fetched_at AS fetched,s.snapshot AS report WHERE data.measured_ready(s)
   UNION ALL SELECT p.span,p.fetched_at,p.series FROM data.measured_periods(s) p) r
$$;
CREATE FUNCTION data.measured_days(w uuid,f text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('source',data.measured_head(s),'reports',data.measured_series(s))
 FROM data.measured_source(w,f) s WHERE s.id IS NOT NULL
$$;

-- The report of one length with its breakdowns: the current one, the saved period or both.
CREATE FUNCTION data.measured_report(w uuid,f text,n integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('source',data.measured_head(s),
  'report',CASE WHEN fits THEN s.snapshot END,'period',p.series,
  'readAt',CASE WHEN fits THEN s.fetched_at ELSE p.fetched_at END)
 FROM data.measured_source(w,f) s
 CROSS JOIN LATERAL (SELECT data.measured_ready(s) AND data.snapshot_span(s)=n AS fits) k
 LEFT JOIN LATERAL (SELECT m.series,m.fetched_at FROM data.measured_periods(s) m WHERE m.span=n) p ON true
 WHERE s.id IS NOT NULL
$$;

CREATE FUNCTION data.index_page_number(w uuid,source_id uuid,wanted text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id FROM data.index_monitor m JOIN data.index_page p ON p.monitor=m.id AND p.path=wanted
 WHERE m.workspace_id=w AND (data.index_reader(w,source_id)).id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.measured_source(uuid,text),data.measured_ready(data.measurement_source),
 data.snapshot_span(data.measurement_source),data.measured_periods(data.measurement_source),
 data.measured_head(data.measurement_source),data.measured_series(data.measurement_source),
 data.measured_days(uuid,text),data.measured_report(uuid,text,integer),
 data.index_page_number(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.measured_days(uuid,text),data.measured_report(uuid,text,integer),
 data.index_page_number(uuid,uuid,text) TO cf_app;
