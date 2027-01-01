-- Match the report directory without exposing report bodies to a connection.
CREATE FUNCTION data.search_report_titles(w uuid,q text,page_no integer DEFAULT NULL)
RETURNS TABLE(id uuid,name text,state text,total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.id,d.title,CASE WHEN d.body->>'draft'='true' THEN 'draft' ELSE 'ready' END,
   count(*) OVER ()::integer
 FROM data.document d
 WHERE d.workspace_id=w AND d.kind='report'
   AND char_length(q) BETWEEN 2 AND 100 AND app.channel() IN ('api','mcp')
   AND (page_no IS NULL OR page_no BETWEEN 1 AND 10000)
   AND app.config('credential')::jsonb @> '{"area":"reports","right":"read"}'
   AND app.permits(w,false) AND app.module_site('reports',false)=w
   AND app.grant_allows(w,'sites','read') AND app.grant_allows(w,'reports','read')
   AND app.reports_open(app.config('org')::uuid)
   AND NOT app.in_trash(w,'reports.report',d.id::text)
   AND strpos(lower(d.title COLLATE pg_unicode_fast),lower(q COLLATE pg_unicode_fast))>0
 ORDER BY app.search_start(d.title,q) DESC,length(d.title),lower(d.title COLLATE pg_unicode_fast),d.id
 LIMIT CASE WHEN page_no IS NULL THEN 4 ELSE 8 END
 OFFSET CASE WHEN page_no BETWEEN 1 AND 10000 THEN (page_no-1)*8 ELSE 0 END
$$;
REVOKE ALL ON FUNCTION data.search_report_titles(uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.search_report_titles(uuid,text,integer) TO cf_app;
