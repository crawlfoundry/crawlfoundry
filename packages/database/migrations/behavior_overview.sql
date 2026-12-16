-- One bounded top list for the selected property. The event totals still cover
-- all paths. A missing event cannot be treated as a measured zero.
CREATE OR REPLACE FUNCTION data.behavior_stats(w uuid,source_id uuid,page text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH permitted AS MATERIALIZED (
   SELECT src.id,floor(extract(epoch FROM statement_timestamp())/86400)::integer AS today
   FROM data.measurement_source src JOIN app.workspace a ON a.id=src.workspace_id
   WHERE w=app.module_site('monitoring',false) AND a.id=w AND src.id=source_id AND src.provider='tracking'
    AND src.feature='monitoring' AND src.target=src.id::text AND src.customer_id=a.customer_id
    AND src.organization_id=app.config('org')::uuid AND src.epoch=app.config('epoch')::uuid
 ), recent AS MATERIALIZED (
   SELECT path,event,target,count FROM data.page_behavior b JOIN permitted s ON s.id=b.source
   WHERE b.day BETWEEN s.today-29 AND s.today
     AND (page IS NULL OR b.event='view' OR b.path=page)
 ), top_paths AS (
   SELECT path,sum(count) AS views FROM recent WHERE event='view'
   GROUP BY path ORDER BY views DESC,path LIMIT 101
 ), pages AS (
   SELECT * FROM top_paths ORDER BY views DESC,path LIMIT 100
 ), per_page AS (
   SELECT p.path,p.views,
     sum(r.count) FILTER(WHERE r.event='75') AS "scroll75",
     sum(r.count) FILTER(WHERE r.event='cell') AS clicks,
     sum(r.count) FILTER(WHERE r.event='dead') AS dead,
     sum(r.count) FILTER(WHERE r.event='rage') AS rage
   FROM pages p JOIN recent r USING(path) GROUP BY p.path,p.views
 ), activity AS (
   SELECT event,target,sum(count) AS total FROM recent WHERE page IS NULL OR path=page GROUP BY event,target
 ), ranked AS (
   SELECT event,target,total,row_number() OVER(PARTITION BY event ORDER BY total DESC,target) n FROM activity
 )
 SELECT jsonb_build_object('pages',ARRAY(SELECT path FROM pages ORDER BY views DESC,path),
   'events',ARRAY(SELECT jsonb_build_object('event',event,'target',target,'count',total) FROM ranked WHERE n<=50 ORDER BY event,n))
   || CASE WHEN page IS NULL THEN jsonb_build_object(
      'period',jsonb_build_object('from',DATE '1970-01-01'+(today-29),'to',DATE '1970-01-01'+today),
      'partial',(SELECT count(*)>100 FROM top_paths),
      'summaries',ARRAY(SELECT to_jsonb(p) FROM per_page p ORDER BY views DESC,path))
    ELSE '{}'::jsonb END
 FROM permitted
$$;
