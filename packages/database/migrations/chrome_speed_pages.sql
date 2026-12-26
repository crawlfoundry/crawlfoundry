-- Every page of the own website with loading times of Chrome users in one answer
-- (chrome_speed.sql): the newest week, and the main value of the last weeks as its course.
CREATE FUNCTION data.read_chrome_pages(w uuid,kind text,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.permits(w,false) AND app.person_or_grant(w) THEN coalesce((
  SELECT jsonb_agg(jsonb_build_object('path',s.path,'checkedAt',s.checked_at,'reason',s.reason,'newest',n.week,'course',coalesce(c.weeks,'[]'::jsonb)) ORDER BY s.path)
  FROM data.chrome_speed s JOIN app.workspace a ON a.id=s.workspace_id AND a.domain=s.host
  LEFT JOIN LATERAL (SELECT jsonb_build_object('from',k.first_day,'to',k.last_day,'metrics',k.metrics) AS week
    FROM data.chrome_speed_week k WHERE k.speed=s.id ORDER BY k.last_day DESC LIMIT 1) n ON true
  LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('to',k.last_day,'lcp',k.metrics#>'{lcp,0}') ORDER BY k.last_day) AS weeks
    FROM (SELECT * FROM data.chrome_speed_week x WHERE x.speed=s.id ORDER BY x.last_day DESC LIMIT least(size,53)) k) c ON true
  WHERE s.workspace_id=w AND s.path IS NOT NULL AND s.device=kind),'[]'::jsonb) END $$;
REVOKE ALL ON FUNCTION data.read_chrome_pages(uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.read_chrome_pages(uuid,text,integer) TO cf_app;
