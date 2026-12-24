-- Measurements of the watched questions in a period, for the AI visibility tab of the website overview.
-- A measurement is one settled run of jobs.visibility_batch with its fixed point in time. Single answers
-- without a run form one measurement per calendar day, in the time zone of the organization.
CREATE FUNCTION data.visibility_measurements(w uuid,first_day date,last_day date)
RETURNS TABLE(run uuid,day date,measured_at bigint,expected integer,answers uuid[],providers text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH site AS MATERIALIZED (
   SELECT o.time_zone AS zone,
     floor(extract(epoch FROM first_day::timestamp AT TIME ZONE o.time_zone)*1000)::bigint AS since,
     floor(extract(epoch FROM (last_day+1)::timestamp AT TIME ZONE o.time_zone)*1000)::bigint AS until
   FROM app.workspace x JOIN app.organization o ON o.id=x.organization_id
   WHERE x.id=w AND w=app.module_site('visibility',false) AND last_day-first_day BETWEEN 0 AND 540),
 tracked AS MATERIALIZED (
   SELECT q.id FROM data.document q, site WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'),
 runs AS (
   SELECT b.id AS run,(to_timestamp(b.measured_at/1000.0) AT TIME ZONE s.zone)::date AS day,b.measured_at,
     count(*)::integer AS expected,
     coalesce(array_agg(a.answer_run_id ORDER BY a.prompt,a.provider) FILTER (WHERE d.id IS NOT NULL),'{}') AS answers,
     coalesce(array_agg(a.provider ORDER BY a.prompt,a.provider) FILTER (WHERE d.id IS NOT NULL),'{}') AS providers
   FROM site s JOIN jobs.visibility_batch b ON b.workspace_id=w AND b.state='settled'
     AND b.measured_at>=s.since AND b.measured_at<s.until
   JOIN jobs.visibility_ask a ON a.run_id=b.id
   JOIN tracked t ON t.id=a.prompt
   -- Deleted answers no longer count.
   LEFT JOIN data.document d ON a.state='delivered' AND d.id=a.answer_run_id AND d.workspace_id=w AND d.kind='answer'
   GROUP BY b.id,s.zone),
 single AS (
   SELECT d.id,(d.body->>'observedAt')::bigint AS at,v.provider,
     (to_timestamp((d.body->>'observedAt')::bigint/1000.0) AT TIME ZONE s.zone)::date AS day
   FROM site s JOIN tracked t ON true
   JOIN data.document d ON d.workspace_id=w AND d.kind='answer' AND d.body->>'prompt'=t.id::text
     AND (d.body->>'observedAt')::bigint>=s.since AND (d.body->>'observedAt')::bigint<s.until
   LEFT JOIN data.visibility_run v ON v.id=d.id AND v.workspace_id=w
   WHERE NOT EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.answer_run_id=d.id))
 SELECT r.run,r.day,r.measured_at,r.expected,r.answers,r.providers FROM runs r WHERE cardinality(r.answers)>0
 UNION ALL
 SELECT NULL,x.day,max(x.at),NULL,array_agg(x.id ORDER BY x.at,x.id),array_agg(x.provider ORDER BY x.at,x.id)
 FROM single x GROUP BY x.day
$$;
REVOKE ALL ON FUNCTION data.visibility_measurements(uuid,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.visibility_measurements(uuid,date,date) TO cf_app;
