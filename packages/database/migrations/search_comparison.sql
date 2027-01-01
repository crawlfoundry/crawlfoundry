-- Old snapshots and calls keep the preceding period.
ALTER TABLE data.search_row_set ADD COLUMN compare text NOT NULL DEFAULT 'previous',
 ADD CONSTRAINT search_compare CHECK (compare='previous' OR
   (compare='year' AND span<=90 AND period_to-period_from+1=span AND
     (previous_from IS NULL OR (previous_from=(period_from-interval '1 year')::date
       AND previous_to-previous_from+1=span)))) NOT VALID;
-- @online
ALTER TABLE data.search_row_set VALIDATE CONSTRAINT search_compare;
CREATE UNIQUE INDEX search_row_set_compared ON data.search_row_set(workspace_id,span,compare) WHERE state='active';
DROP INDEX data.search_row_set_active;

-- Called only after the parent function verified the current source and workspace.
CREATE FUNCTION data.search_row_start(w uuid, source uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('availableFrom',min(coalesce(x.previous_from,x.period_from)))
 FROM data.search_row_set x WHERE x.workspace_id=w AND x.source_id=source AND x.state='active'
   AND x.organization_id=app.config('org')::uuid
$$;
REVOKE ALL ON FUNCTION data.search_row_start(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- Classify the requested window before an empty delivery can clear its dates.
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.begin_search_row_sync(uuid,uuid,integer,date,date,date,date)',
     'source_id,span,period_from','source_id,span,compare,period_from'),
   ('data.begin_search_row_sync(uuid,uuid,integer,date,date,date,date)',
     's.id,span_days,p_from', $year$s.id,span_days,
       CASE WHEN span_days<=90 AND prev_from=(p_from-interval '1 year')::date THEN 'year' ELSE 'previous' END,p_from$year$),
   ('data.commit_search_row_sync(uuid,uuid,uuid,text,jsonb,jsonb,boolean)',
     'span=r.span OR period_to<>r.period_to',
     'compare=r.compare AND (span=r.span OR period_to<>r.period_to)'),
   ('data.commit_search_row_sync(uuid,uuid,uuid,text,jsonb,jsonb,boolean)',
     'RETURN jsonb_build_object(',
     $body$RETURN (CASE WHEN r.compare='year' AND NOT keep_prev THEN data.search_row_start(w,r.source_id)
       ELSE '{}'::jsonb END) || jsonb_build_object($body$),
   ('data.search_around(uuid,text,text,date)','p_day>r.previous_from','r.compare=''previous'' AND p_day>r.previous_from'),
   ('data.search_gap(uuid,date)','r.state=''active'' AND p_day','r.state=''active'' AND r.compare=''previous'' AND p_day'),
   ('data.evidence_search(uuid,text,text,integer)','x.state=''active''','x.state=''active'' AND x.compare=''previous''')
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $$;

-- Keep the original signature for existing callers. Both readers use the same access checks.
DO $$
DECLARE source text:=pg_get_functiondef('data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer)'::regprocedure);
 marker text:='AND (span_days IS NULL OR r.span=span_days)';
 signature text:='page_size integer)';
 result_marker text:='RETURN payload;';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 OR cardinality(string_to_array(source,signature))<>2
    OR cardinality(string_to_array(source,result_marker))<>2
 THEN RAISE EXCEPTION 'Unexpected search row reader'; END IF;
 EXECUTE replace(source,marker,marker||' AND r.compare=''previous''');
 source:=replace(source,result_marker,$body$RETURN (CASE WHEN comparison='year' AND NOT has_comp
   THEN data.search_row_start(w,active_run.source_id) ELSE '{}'::jsonb END) || payload;$body$);
 EXECUTE replace(replace(source,signature,'page_size integer, comparison text)'),marker,marker||' AND r.compare=comparison');
END $$;
REVOKE ALL ON FUNCTION data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer,text) TO cf_app;
