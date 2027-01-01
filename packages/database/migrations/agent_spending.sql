-- Use the same purchase areas for individual jobs, exports and sums.
-- spending_between already restricts rows to the caller's websites.
CREATE FUNCTION billing.granted_spending(team uuid,zone text,as_of bigint,since date)
RETURNS TABLE(id uuid,day date,at bigint,tool text,site uuid,domain text,who text,planned boolean,
 link text,client text,started bigint,ended bigint,result text,unit text,size bigint,cents bigint,
 held bigint,direct boolean,usd numeric,lost numeric,open_usd numeric,hidden boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH rights AS MATERIALIZED (
   SELECT c.scope<>'connection' AS person,ARRAY(
     SELECT g.area FROM app.identity() i JOIN app.grant_right g ON g.grant_id=app.bound_grant(i.binding)
     WHERE g.need='buy' AND i.granted_org=team
   ) AS areas FROM billing.spending_caller(team) c
 )
 SELECT r.id,r.day,r.at,r.tool,r.site,r.domain,r.who,r.planned,r.link,r.client,r.started,r.ended,
   r.result,r.unit,r.size,CASE WHEN p.allowed THEN r.cents END,CASE WHEN p.allowed THEN r.held END,
   r.direct,CASE WHEN p.allowed THEN r.usd END,CASE WHEN p.allowed THEN r.lost END,
   CASE WHEN p.allowed THEN r.open_usd END,p.allowed IS NOT TRUE
 FROM billing.spending_between(team,zone,as_of,since) r CROSS JOIN rights a
 CROSS JOIN LATERAL (SELECT a.person OR CASE WHEN r.tool IN ('chat','connect')
   THEN cardinality(a.areas)>0 ELSE jobs.run_area(r.tool,NULL)=ANY(a.areas) END AS allowed) p
$$;

-- An incomplete sum must not look like the full price.
CREATE FUNCTION billing.granted_sum(n bigint,cents numeric,usd numeric,hidden boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.spending_sum(n,cents,usd) || CASE WHEN hidden THEN '{"hidden":true}' ELSE '{}' END::jsonb
$$;
REVOKE ALL ON FUNCTION billing.granted_spending(uuid,text,bigint,date),
 billing.granted_sum(bigint,numeric,numeric,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $jobs$
DECLARE source text:=pg_get_functiondef('billing.spending_jobs(uuid,jsonb)'::regprocedure);
 marker text:='FROM billing.spending_between(team,zone,as_of,';
BEGIN
 IF cardinality(string_to_array(source,marker)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected definition of billing.spending_jobs';
 END IF;
 EXECUTE replace(source,marker,'FROM billing.granted_spending(team,zone,as_of,');
END $jobs$;

CREATE OR REPLACE FUNCTION billing.spending_overview(team uuid,request jsonb) RETURNS jsonb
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
   SELECT r.hidden,r.day,r.domain,r.cents,r.usd,r.lost,r.day BETWEEN first_day AND last_day AS now,coalesce(r.day BETWEEN early AND late,false) AS before,
     coalesce(CASE request->>'group' WHEN 'tool' THEN r.tool WHEN 'site' THEN r.site::text ELSE r.result END,'none') AS key
   FROM billing.granted_spending(team,zone,as_of,least(first_day,early)) r
   WHERE (request->>'site' IS NULL OR coalesce(r.site::text,'none')=request->>'site')
     AND (request->>'tool' IS NULL OR coalesce(r.tool,'none')=request->>'tool')
 ), parts AS (
   SELECT key,bool_or(hidden) FILTER(WHERE now) AS hidden,min(domain) AS domain,count(*) FILTER(WHERE now) AS jobs,sum(cents) FILTER(WHERE now) AS cents,sum(usd) FILTER(WHERE now) AS usd,
     CASE WHEN early IS NOT NULL THEN billing.granted_sum(count(*) FILTER(WHERE before),sum(cents) FILTER(WHERE before),sum(usd) FILTER(WHERE before),bool_or(hidden) FILTER(WHERE before)) END AS previous
   FROM jobs WHERE now OR before GROUP BY key
 ), ranked AS (
   SELECT p.*,row_number() OVER(ORDER BY coalesce(cents,0) DESC,coalesce(usd,0) DESC,jobs DESC,domain,key) AS place FROM parts p
 ), course AS (
   SELECT date_trunc(width,day::timestamp)::date AS start,bool_or(hidden) AS hidden,count(*) AS jobs,sum(cents) AS cents,sum(usd) AS usd FROM jobs WHERE now GROUP BY 1
 )
 SELECT jsonb_build_object('organizationId',team,'asOf',as_of,
   'total',billing.granted_sum(count(*) FILTER(WHERE now),sum(cents) FILTER(WHERE now),sum(usd) FILTER(WHERE now),bool_or(hidden) FILTER(WHERE now))
     ||jsonb_build_object('undeliveredUsd',trim_scale(coalesce(sum(lost) FILTER(WHERE now),0))::text),
   'previous',CASE WHEN early IS NOT NULL THEN billing.granted_sum(count(*) FILTER(WHERE before),sum(cents) FILTER(WHERE before),sum(usd) FILTER(WHERE before),bool_or(hidden) FILTER(WHERE before))
     ||jsonb_build_object('undeliveredUsd',trim_scale(coalesce(sum(lost) FILTER(WHERE before),0))::text) END,
   'groups',coalesce((SELECT jsonb_agg(jsonb_build_object('key',r.key,'domain',r.domain,'previous',r.previous)
     ||billing.granted_sum(r.jobs,r.cents,r.usd,r.hidden) ORDER BY r.place) FROM ranked r WHERE r.place<=most),'[]'::jsonb),
   'more',(SELECT greatest(count(*)-most,0) FROM parts),
   'course',coalesce((SELECT jsonb_agg(jsonb_build_object('date',c.start)||billing.granted_sum(c.jobs,c.cents,c.usd,c.hidden) ORDER BY c.start) FROM course c),'[]'::jsonb))
  FROM jobs);
END $$;
