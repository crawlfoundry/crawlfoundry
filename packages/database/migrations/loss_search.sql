-- Search Console around a loss. The rows of every query and page only exist once somebody loaded
-- them all, the reports exist since the first read. What the rows leave open, the reports answer.
CREATE FUNCTION data.search_reports(w uuid)
RETURNS TABLE(id bigint,groups jsonb,period_from date,period_to date,previous_from date,previous_to date,fetched_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT row_number() OVER (ORDER BY r.fetched_at DESC,r.span),r.groups,(r.report#>>'{current,period,from}')::date,
  (r.report#>>'{current,period,to}')::date,(r.report#>>'{previous,period,from}')::date,(r.report#>>'{previous,period,to}')::date,r.fetched_at
 FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
 CROSS JOIN LATERAL (SELECT 0 AS span,s.snapshot AS report,s.snapshot->'groups' AS groups,s.fetched_at WHERE data.measured_ready(s)
  UNION ALL SELECT p.span,p.series,p.series#>'{breakdown,groups}',p.fetched_at FROM data.measured_periods(s) p) r
 WHERE s.workspace_id=w AND data.lends_search(w) AND s.feature='googleSearch' AND s.provider='gsc'
  AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
  AND r.report#>>'{current,period,from}' IS NOT NULL AND r.report#>>'{previous,period,from}' IS NOT NULL
$$;

-- The same answer as data.search_around for many queries or pages at once, from the reports.
CREATE FUNCTION data.search_reported(w uuid,p_dimension text,keys text[],days date[]) RETURNS TABLE(n bigint,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH report AS MATERIALIZED (SELECT * FROM data.search_reports(w)),
 ask AS MATERIALIZED (SELECT q.n,q.key,r.id FROM unnest(keys,days) WITH ORDINALITY q(key,day,n)
  CROSS JOIN LATERAL (SELECT x.id FROM report x WHERE q.day>x.previous_from AND q.day<=x.period_to
   ORDER BY abs(x.period_from-q.day),x.id LIMIT 1) r),
 hit AS MATERIALIZED (SELECT r.id,h.item,h.item->>'name' AS name FROM report r
  CROSS JOIN LATERAL jsonb_array_elements(r.groups->p_dimension) h(item)
  WHERE p_dimension IN ('query','page') AND r.id IN (SELECT id FROM ask) AND jsonb_typeof(h.item->'previous')='object')
 SELECT DISTINCT ON (a.n) a.n,jsonb_build_object('from',r.period_from,'to',r.period_to,'previousFrom',r.previous_from,'previousTo',r.previous_to,
  'clicks',jsonb_build_object('before',h.item#>'{previous,clicks}','after',h.item->'clicks'),
  'impressions',jsonb_build_object('before',h.item#>'{previous,impressions}','after',h.item->'impressions'),
  'position',jsonb_build_object('before',h.item#>'{previous,position}','after',h.item->'position'))
 FROM ask a JOIN report r ON r.id=a.id JOIN hit h ON h.id=a.id
  AND CASE p_dimension WHEN 'page' THEN data.rank_page(h.name)=data.rank_page(a.key) ELSE h.name=a.key END
 ORDER BY a.n,(h.item->>'impressions')::bigint DESC
$$;

-- Why there are no figures of a query or page around a day. A missing row is no missing connection.
CREATE FUNCTION data.search_gap(w uuid,p_day date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.lends_search(w) IS NOT TRUE THEN 'searchClosed'
  WHEN NOT EXISTS(SELECT FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
   WHERE s.workspace_id=w AND s.feature='googleSearch' AND s.provider='gsc'
    AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id) THEN 'searchNotConnected'
  WHEN EXISTS(SELECT FROM data.search_row_set r WHERE r.workspace_id=w AND r.state='active' AND p_day>r.previous_from AND p_day<=r.period_to)
   OR EXISTS(SELECT FROM data.search_reports(w) r WHERE p_day>r.previous_from AND p_day<=r.period_to) THEN 'noSearchRow'
  ELSE 'noSearchData' END
$$;
REVOKE ALL ON FUNCTION data.search_reports(uuid),data.search_reported(uuid,text,text[],date[]),data.search_gap(uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.search_reported(uuid,text,text[],date[]),data.search_gap(uuid,date) TO cf_app;
