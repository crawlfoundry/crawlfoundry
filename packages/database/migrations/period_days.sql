-- Every period counts fixed days back from its last day: 7, 30, 90, 180, 365 and 480.
-- No calendar months any more. A report saved for a calendar month keeps its row. It
-- only stands for its span when it covers exactly that many days, otherwise the
-- window is loaded again. Nothing is rewritten or deleted.
CREATE OR REPLACE FUNCTION data.period_calendar(p data.dashboard_period, cutoff text) RETURNS boolean
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.series#>>'{current,period,to}'=cutoff AND (p.series#>>'{current,period,from}')::date=
   cutoff::date+1-p.span
$$;


CREATE OR REPLACE FUNCTION data.save_search_work(w uuid, task uuid, choice jsonb, expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s data.measurement_source; site app.workspace; original data.search_evidence; current_task data.work_package;
 source_key text; measured bigint; moment bigint; span_days integer; selection jsonb; subject jsonb;
 report jsonb; breakdown jsonb; rows_json jsonb; item jsonb; prior jsonb; values_now jsonb;
 start_day date; end_day date; criterion text; page text; term text; group_name text; frozen jsonb; ref text;
BEGIN
 PERFORM app.lock_module(w,'googleSearch');
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 SELECT * INTO s FROM data.measurement_source WHERE workspace_id=w AND organization_id=site.organization_id
   AND customer_id=site.customer_id AND feature='googleSearch' FOR SHARE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 source_key:=data.search_binding(s);
 IF source_key IS NULL THEN RETURN 'not_found'; END IF;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF s.failure IS NOT NULL OR s.fetched_at>moment OR s.fetched_at<=moment-86400000 THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   selection:=choice->'selection';
   span_days:=(choice->>'span')::integer;
   subject:=data.period_match(s,selection);
   IF subject->>'page' IS NULL OR data.period_binding(s) IS DISTINCT FROM choice->>'key' OR expected IS NOT NULL
      OR (selection ? 'saved' AND selection#>'{saved,span}' IS DISTINCT FROM choice->'span') THEN RETURN 'conflict'; END IF;
   page:=subject->>'page'; term:=subject->>'query';
 ELSE
   SELECT * INTO original FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
     AND e.baseline AND e.binding=source_key;
   IF NOT FOUND THEN RETURN 'not_found'; END IF;
   IF original.snapshot IS NULL OR original.expires_at<=moment THEN RETURN 'detail_expired'; END IF;
   SELECT * INTO STRICT current_task FROM data.work_package WHERE workspace_id=w AND id=task;
   IF current_task.decision IS DISTINCT FROM 'applied' OR site.revision IS DISTINCT FROM expected OR choice IS NOT NULL
      THEN RETURN 'conflict'; END IF;
   span_days:=(original.snapshot->>'span')::integer;
   criterion:=original.snapshot->>'criterion';
   page:=original.snapshot->>'url'; term:=original.snapshot->>'query';
 END IF;
 IF span_days IS NULL OR span_days NOT IN (7,28,30,60,90,180,365,480) OR
    NOT (starts_with(page,'https://'||site.domain||'/') OR starts_with(page,'http://'||site.domain||'/'))
    OR (site.origin IS NOT NULL AND NOT starts_with(page,site.origin||'/'))
    OR page ~ '[?#@[:space:][:cntrl:]]' OR position(chr(92) in page)>0
    OR (CASE WHEN starts_with(s.target,'sc-domain:') THEN
       right('.'||site.domain,length(substr(s.target,11))+1)<>'.'||substr(s.target,11)
       ELSE NOT starts_with(page,s.target) END)
    THEN RETURN 'conflict'; END IF;
 group_name:=CASE WHEN term IS NULL THEN 'page' ELSE 'queryPage' END;
 end_day:=(s.snapshot#>>'{current,period,to}')::date;
 start_day:=end_day+1-span_days;
 IF (task IS NULL AND NOT selection ? 'saved') OR (task IS NOT NULL AND
     s.snapshot#>>'{current,period,from}'=start_day::text) THEN
   report:=s.snapshot; breakdown:=report; measured:=s.fetched_at;
 ELSE
   SELECT p.series,p.series->'breakdown',p.fetched_at INTO report,breakdown,measured
   FROM data.dashboard_period p WHERE p.source=s.id AND p.binding=data.period_binding(s) AND p.span=span_days
     AND p.selection='{}'::jsonb AND p.failure IS NULL AND p.fetched_at BETWEEN s.fetched_at AND moment
     AND data.period_calendar(p,end_day::text)
     AND (task IS NOT NULL OR choice#>'{selection,saved,at}'=to_jsonb(p.fetched_at));
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 END IF;
 IF report->>'kind' IS DISTINCT FROM 'search' OR breakdown IS NULL OR
    report#>'{current,period}' IS DISTINCT FROM jsonb_build_object('from',start_day,'to',end_day) OR
    report->'current' ? 'availableFrom' OR end_day>=(to_timestamp(measured/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
    OR breakdown->'unavailable' ? group_name OR breakdown->'limited' ? group_name
    OR (breakdown->>'partial'='true' AND breakdown->>'totals' IS DISTINCT FROM 'direct')
   THEN RETURN 'conflict'; END IF;
 rows_json:=CASE WHEN term IS NULL THEN breakdown#>'{groups,page}' ELSE breakdown->'queryPages' END;
 -- A query-only list cannot prove where the query landed. Missing or duplicate
 -- rows are not observations, including when a page drops out of the top list.
 SELECT CASE WHEN count(*)=1 THEN jsonb_agg(r)->0 END INTO item FROM jsonb_array_elements(rows_json) r
 WHERE r->>'name'=coalesce(term,page) AND (term IS NULL OR r->>'page'=page);
 values_now:=data.search_values(item);
 IF values_now IS NULL THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   IF choice->'period' IS DISTINCT FROM report#>'{current,period}' OR breakdown->'unavailable' ? 'previous'
      OR report->'previous' ? 'availableFrom' OR report#>'{previous,period}' IS DISTINCT FROM
       jsonb_build_object('from',start_day-(end_day-start_day+1),'to',start_day-1)
      OR data.search_values(item->'previous') IS NULL THEN RETURN 'conflict'; END IF;
   prior:=jsonb_build_object('period',report#>'{previous,period}','values',data.search_values(item->'previous'));
   IF (item->>'clicks')::bigint < (item#>>'{previous,clicks}')::bigint THEN criterion:='clicks';
   ELSIF (item->>'position')::numeric > (item#>>'{previous,position}')::numeric THEN criterion:='position';
   ELSE RETURN 'conflict'; END IF;
 ELSE
   IF measured<=current_task.decided_at OR measured<=original.checked_at
     OR start_day<=(to_timestamp(current_task.decided_at/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
     OR start_day<=(original.snapshot#>>'{period,to}')::date
     OR end_day-start_day<>(original.snapshot#>>'{period,to}')::date-(original.snapshot#>>'{period,from}')::date
     OR values_now->>criterion IS NULL OR EXISTS(
       SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
         AND (e.checked_at>=measured OR (e.snapshot#>>'{period,to}')::date>=end_day))
     THEN RETURN 'conflict'; END IF;
   IF (SELECT count(*) FROM data.search_evidence WHERE workspace_id=w AND package_id=task)>=33
     THEN RETURN 'limit_reached'; END IF;
 END IF;
 frozen:=jsonb_build_object('url',page,'query',term,'criterion',criterion,'span',span_days,
   'period',report#>'{current,period}','values',values_now,'previous',prior);
 IF task IS NULL THEN
   ref:=encode(sha256(convert_to(jsonb_build_array('gsc',source_key,page,term,span_days,start_day,end_day)::text,'UTF8')),'hex');
   SELECT id INTO task FROM data.work_package WHERE workspace_id=w AND fingerprint=ref;
   IF FOUND THEN RETURN task::text; END IF;
   IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL)>=200 THEN RETURN 'limit_reached'; END IF;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,assignee)
    SELECT w,app.config('actor'),ref,moment,id FROM data.work_members(w) WHERE mine RETURNING id INTO STRICT task;
 END IF;
 INSERT INTO data.search_evidence(workspace_id,package_id,baseline,checked_at,expires_at,binding,snapshot)
 VALUES(w,task,original.id IS NULL,measured,data.expiry(measured),source_key,frozen);
 PERFORM app.changed(w);
 RETURN task::text;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range
  THEN RETURN 'conflict';
END $$;

