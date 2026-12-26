-- Bing next to Google (docs/public/bing.md): all rows of a period at once and the course by week.

-- The rows of bing_rows (bing_webmaster.sql) for its callers below, which bound their size.
CREATE FUNCTION data.bing_list(w uuid,what text,weeks integer,search text,skip integer,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS (SELECT r.week FROM data.bing_row r WHERE data.may_read_bing(w) AND r.workspace_id=w AND r.kind=what GROUP BY r.week),
 span AS (SELECT max(h.week) AS last,min(h.week) AS oldest,max(h.week)-weeks*7 AS edge FROM held h),
 summed AS (SELECT r.name,coalesce(sum(r.clicks) FILTER (WHERE r.week>s.edge),0) AS clicks,
   coalesce(sum(r.impressions) FILTER (WHERE r.week>s.edge),0) AS impressions,
   sum(r.position::float8*r.impressions) FILTER (WHERE r.week>s.edge AND r.position IS NOT NULL)
    /nullif(sum(r.impressions) FILTER (WHERE r.week>s.edge AND r.position IS NOT NULL),0) AS position,
   coalesce(sum(r.clicks) FILTER (WHERE r.week<=s.edge),0) AS clicks_before,
   coalesce(sum(r.impressions) FILTER (WHERE r.week<=s.edge),0) AS impressions_before
  FROM data.bing_row r CROSS JOIN span s WHERE r.workspace_id=w AND r.kind=what AND r.week>s.last-weeks*14
   AND (search IS NULL OR strpos(lower((r.name) COLLATE pg_catalog.pg_unicode_fast),lower((search) COLLATE pg_catalog.pg_unicode_fast))>0) GROUP BY r.name),
 shown AS (SELECT * FROM summed WHERE clicks>0 OR impressions>0)
 SELECT CASE WHEN data.may_read_bing(w) THEN jsonb_build_object('total',(SELECT count(*) FROM shown),
  'from',(SELECT min(h.week) FROM held h CROSS JOIN span s WHERE h.week>s.edge),'to',(SELECT s.last+6 FROM span s),
  -- Only a span Bing covered in full can be compared.
  'compared',coalesce((SELECT s.oldest<=s.last-weeks*14+7 FROM span s),false),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object('name',i.name,'clicks',i.clicks,'impressions',i.impressions,
    'position',round(i.position::numeric,1),'clicksBefore',i.clicks_before,'impressionsBefore',i.impressions_before)
    ORDER BY i.clicks DESC,i.impressions DESC,i.name)
   FROM (SELECT * FROM shown ORDER BY clicks DESC,impressions DESC,name OFFSET skip LIMIT size) i),'[]'::jsonb)) END $$;
CREATE OR REPLACE FUNCTION data.bing_rows(w uuid,what text,weeks integer,search text,skip integer,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.bing_list(w,what,weeks,search,skip,least(size,501)) $$;
-- As many rows as one report of Search Console holds (GoogleReport), the heaviest first.
CREATE FUNCTION data.bing_beside(w uuid,what text,weeks integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.bing_list(w,what,weeks,NULL,0,5000) $$;
-- The newest weeks Bing delivered, the oldest first: one row by its name, or everything (NULL).
-- A week without the row counts zero.
CREATE FUNCTION data.bing_course(w uuid,what text,row_name text,weeks integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS (SELECT r.week FROM data.bing_row r WHERE data.may_read_bing(w) AND r.workspace_id=w AND r.kind=what GROUP BY r.week),
 course AS (SELECT h.week,coalesce(sum(r.clicks),0) AS clicks,coalesce(sum(r.impressions),0) AS impressions,
   sum(r.position::float8*r.impressions) FILTER (WHERE r.position IS NOT NULL)
    /nullif(sum(r.impressions) FILTER (WHERE r.position IS NOT NULL),0) AS position
  FROM held h LEFT JOIN data.bing_row r ON r.workspace_id=w AND r.kind=what AND r.week=h.week AND (row_name IS NULL OR r.name=row_name)
  WHERE h.week>(SELECT max(x.week) FROM held x)-weeks*7 GROUP BY h.week)
 SELECT CASE WHEN data.may_read_bing(w) THEN coalesce((SELECT jsonb_agg(jsonb_build_object('week',c.week,'clicks',c.clicks,
   'impressions',c.impressions,'position',round(c.position::numeric,1)) ORDER BY c.week) FROM course c),'[]'::jsonb) END $$;
REVOKE ALL ON FUNCTION data.bing_list(uuid,text,integer,text,integer,integer),data.bing_beside(uuid,text,integer),
 data.bing_course(uuid,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.bing_beside(uuid,text,integer),data.bing_course(uuid,text,text,integer) TO cf_app;
