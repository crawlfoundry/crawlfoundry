-- Spending and activity over a free period of up to 16 months, with the rules of the readers
-- from before. Who may read is still decided in billing.spending_caller and app.activity_admin.
DO $$ DECLARE patches jsonb; patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 -- The same jobs from any first day on. The 30 days of the page "Balance" become one case of it.
 source:=pg_get_functiondef('billing.spending_rows(uuid,text,bigint)'::regprocedure);
 patches:=jsonb_build_array(
  jsonb_build_array('billing.spending_rows(team uuid, zone text, as_of bigint)','billing.spending_between(team uuid, zone text, as_of bigint, since date)'),
  jsonb_build_array('SELECT today-29 AS first_day,','SELECT since AS first_day,'),
  jsonb_build_array('(extract(epoch FROM (today-29)::timestamp AT TIME ZONE zone)*1000)::bigint-7200000 AS from_ms','(extract(epoch FROM since::timestamp AT TIME ZONE zone)*1000)::bigint-7200000 AS from_ms'),
  jsonb_build_array('
   FROM (SELECT (to_timestamp(as_of/1000.0) AT TIME ZONE zone)::date AS today) d',''));
 FOR part IN SELECT value FROM jsonb_array_elements(patches) LOOP
  IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of billing.spending_rows'; END IF;
  source:=replace(source,part->>0,part->>1);
 END LOOP;
 EXECUTE source;

 patches:=jsonb_build_array(
  jsonb_build_array('billing.spending_jobs(uuid,jsonb)',
   jsonb_build_array('FROM billing.spending_rows(team,zone,as_of) r
   WHERE ','FROM billing.spending_between(team,zone,as_of,coalesce((request#>>''{period,from}'')::date,(to_timestamp(as_of/1000.0) AT TIME ZONE zone)::date-29)) r
   WHERE (request->''period'' IS NULL OR r.day<=(request#>>''{period,to}'')::date) AND ')),
  jsonb_build_array('app.activity_accepted(jsonb)',
   jsonb_build_array('(request->>''period'')::integer IN (14,30,60)','CASE jsonb_typeof(request->''period'') WHEN ''object'' THEN
     (request#>>''{period,to}'')::date-(request#>>''{period,from}'')::date BETWEEN 0 AND 489
     AND (request#>>''{period,from}'')::date<=(statement_timestamp() AT TIME ZONE (request->>''zone''))::date
    ELSE (request->>''period'')::integer IN (14,30,60) END')),
  jsonb_build_array('app.activity_overview(uuid,jsonb)',
   jsonb_build_array('today:=(statement_timestamp() AT TIME ZONE (request->>''zone''))::date;
 first_day:=today-(request->>''period'')::integer+1;','SELECT s.first_day,s.last_day INTO first_day,today FROM app.activity_span(request) s;')),
  jsonb_build_array('app.activity_days(uuid,jsonb)',
   jsonb_build_array('today:=(statement_timestamp() AT TIME ZONE (request->>''zone''))::date;
 first_day:=greatest(today-(request->>''period'')::integer+1,(request->>''day'')::date);','SELECT greatest(s.first_day,(request->>''day'')::date),s.last_day INTO first_day,today FROM app.activity_span(request) s;')));
 FOR patch IN SELECT value FROM jsonb_array_elements(patches) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION billing.spending_rows(team uuid,zone text,as_of bigint)
RETURNS TABLE(id uuid,day date,at bigint,tool text,site uuid,domain text,who text,planned boolean,link text,client text,started bigint,ended bigint,
 result text,unit text,size bigint,cents bigint,held bigint,direct boolean,usd numeric,lost numeric,open_usd numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM billing.spending_between(team,zone,as_of,(to_timestamp(as_of/1000.0) AT TIME ZONE zone)::date-29)
$$;
-- The first and the last day of a request. A last day in the future ends today.
CREATE FUNCTION app.activity_span(request jsonb) RETURNS TABLE(first_day date,last_day date)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE jsonb_typeof(request->'period') WHEN 'object' THEN (request#>>'{period,from}')::date
     ELSE t.today-(request->>'period')::integer+1 END,
   CASE jsonb_typeof(request->'period') WHEN 'object' THEN least(t.today,(request#>>'{period,to}')::date) ELSE t.today END
 FROM (SELECT (statement_timestamp() AT TIME ZONE (request->>'zone'))::date AS today) t
$$;

-- Sums of a period and of the one compared with, by tool, website or result.
CREATE FUNCTION billing.spending_overview(team uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE as_of bigint:=floor(extract(epoch FROM statement_timestamp())*1000); zone text:=request->>'zone';
 first_day date:=request#>>'{period,from}'; last_day date:=request#>>'{period,to}';
 early date:=request#>>'{compare,from}'; late date:=request#>>'{compare,to}';
 width text:=coalesce(request->>'interval','day'); most integer:=request->>'limit';
BEGIN
 IF NOT EXISTS(SELECT FROM billing.spending_caller(team)) OR app.known_time_zone(zone) IS NOT TRUE
   OR (last_day-first_day BETWEEN 0 AND 489 AND coalesce(late-early,0) BETWEEN 0 AND 489 AND most BETWEEN 1 AND 500
     AND width IN ('day','week','month') AND request->>'group' IN ('tool','site','result')) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH jobs AS MATERIALIZED (
   SELECT r.day,r.domain,r.cents,r.usd,r.lost,r.day BETWEEN first_day AND last_day AS now,coalesce(r.day BETWEEN early AND late,false) AS before,
     coalesce(CASE request->>'group' WHEN 'tool' THEN r.tool WHEN 'site' THEN r.site::text ELSE r.result END,'none') AS key
   FROM billing.spending_between(team,zone,as_of,least(first_day,early)) r
   WHERE (request->>'site' IS NULL OR coalesce(r.site::text,'none')=request->>'site')
     AND (request->>'tool' IS NULL OR coalesce(r.tool,'none')=request->>'tool')
 ), parts AS (
   SELECT key,min(domain) AS domain,count(*) FILTER(WHERE now) AS jobs,sum(cents) FILTER(WHERE now) AS cents,sum(usd) FILTER(WHERE now) AS usd,
     CASE WHEN early IS NOT NULL THEN billing.spending_sum(count(*) FILTER(WHERE before),sum(cents) FILTER(WHERE before),sum(usd) FILTER(WHERE before)) END AS previous
   FROM jobs WHERE now OR before GROUP BY key
 ), ranked AS (
   SELECT p.*,row_number() OVER(ORDER BY coalesce(cents,0) DESC,coalesce(usd,0) DESC,jobs DESC,domain,key) AS place FROM parts p
 ), course AS (
   SELECT date_trunc(width,day::timestamp)::date AS start,count(*) AS jobs,sum(cents) AS cents,sum(usd) AS usd FROM jobs WHERE now GROUP BY 1
 )
 SELECT jsonb_build_object('organizationId',team,'asOf',as_of,
   'total',billing.spending_sum(count(*) FILTER(WHERE now),sum(cents) FILTER(WHERE now),sum(usd) FILTER(WHERE now))
     ||jsonb_build_object('undeliveredUsd',trim_scale(coalesce(sum(lost) FILTER(WHERE now),0))::text),
   'previous',CASE WHEN early IS NOT NULL THEN billing.spending_sum(count(*) FILTER(WHERE before),sum(cents) FILTER(WHERE before),sum(usd) FILTER(WHERE before))
     ||jsonb_build_object('undeliveredUsd',trim_scale(coalesce(sum(lost) FILTER(WHERE before),0))::text) END,
   'groups',coalesce((SELECT jsonb_agg(jsonb_build_object('key',r.key,'domain',r.domain,'previous',r.previous)
     ||billing.spending_sum(r.jobs,r.cents,r.usd) ORDER BY r.place) FROM ranked r WHERE r.place<=most),'[]'::jsonb),
   'more',(SELECT greatest(count(*)-most,0) FROM parts),
   'course',coalesce((SELECT jsonb_agg(jsonb_build_object('date',c.start)||billing.spending_sum(c.jobs,c.cents,c.usd) ORDER BY c.start) FROM course c),'[]'::jsonb))
  FROM jobs);
END $$;

REVOKE ALL ON FUNCTION billing.spending_between(uuid,text,bigint,date),app.activity_span(jsonb),billing.spending_overview(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.spending_overview(uuid,jsonb) TO cf_app;
