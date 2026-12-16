-- Public tracker requests are scoped to one current, enabled, managed website.
-- No ownership proof can be inferred from a browser event.
CREATE FUNCTION data.accepts_visit(source_id uuid,host text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND app.config('credential') IS NULL AND EXISTS(
 SELECT FROM data.measurement_source s
 JOIN app.workspace w ON s.workspace_id=w.id AND w.customer_id=s.customer_id AND w.organization_id=s.organization_id
 JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 WHERE i.enabled AND s.id=source_id AND s.epoch=i.epoch AND s.provider='tracking' AND w.domain=host AND s.target=s.id::text
   AND NOT 'monitoring'=ANY(i.disabled_modules||o.disabled_modules))
$$;

CREATE FUNCTION data.collect_visit(source_id uuid,host text,page text,events jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); today integer:=floor(at_ms/86400000); room integer:=48;
BEGIN
 IF data.accepts_visit(source_id,host) IS NOT TRUE OR octet_length(page)>500 OR page !~ '^/[^?#]*$'
    OR jsonb_typeof(events)<>'array' OR jsonb_array_length(events) NOT BETWEEN 1 AND 48 OR octet_length(events::text)>8192
 THEN RETURN false; END IF;
 PERFORM FROM data.measurement_source WHERE id=source_id FOR UPDATE;
 IF NOT FOUND OR NOT data.accepts_visit(source_id,host) THEN RETURN false; END IF;
 IF events @> '[{"event":"view"}]' THEN
  UPDATE data.measurement_source SET received_at=at_ms WHERE id=source_id AND (received_at IS NULL OR received_at<at_ms-60000);
  IF FOUND THEN DELETE FROM data.page_behavior WHERE source=source_id AND day<today-31; END IF;
 ELSE
  IF NOT EXISTS(SELECT FROM data.measurement_source WHERE id=source_id AND received_at IS NOT NULL) THEN RETURN false; END IF;
 END IF;
 -- Only count cardinality when the batch introduces a previously unseen key.
 IF EXISTS(SELECT FROM jsonb_to_recordset(events) e(event text,target text) WHERE NOT EXISTS(
  SELECT FROM data.page_behavior b WHERE b.source=source_id AND b.day=today AND b.path=page AND b.event=e.event AND b.target=e.target
 )) THEN
  SELECT greatest(0,50000-count(*)) INTO room FROM data.page_behavior WHERE source=source_id AND day=today;
 END IF;
 WITH batch AS (
  SELECT e.event,e.target,sum(e.count)::int AS count FROM jsonb_to_recordset(events) e(event text,target text,count integer)
  WHERE e.count BETWEEN 1 AND 25 AND octet_length(e.target)<=500 GROUP BY e.event,e.target
 ), existing AS (
  UPDATE data.page_behavior b SET count=b.count+e.count FROM batch e
  WHERE b.source=source_id AND b.day=today AND b.path=page AND b.event=e.event AND b.target=e.target
  RETURNING b.event,b.target
 )
 INSERT INTO data.page_behavior(source,day,path,event,target,count)
 SELECT source_id,today,page,e.event,e.target,e.count FROM batch e
 WHERE NOT EXISTS(SELECT FROM existing x WHERE x.event=e.event AND x.target=e.target)
 ORDER BY e.event,e.target LIMIT room;
 RETURN true;
END $$;

CREATE FUNCTION data.behavior_stats(w uuid,source_id uuid,page text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH permitted AS (
   SELECT id FROM data.measurement_source
   WHERE w=app.module_site('monitoring',false) AND workspace_id=w AND id=source_id AND provider='tracking'
    AND organization_id=app.config('org')::uuid AND epoch=app.config('epoch')::uuid
 ), recent AS (
   SELECT path,event,target,count FROM data.page_behavior b JOIN permitted s ON s.id=b.source
   WHERE b.day>=floor(extract(epoch FROM statement_timestamp())/86400)-29
 ), pages AS (
   SELECT path,sum(count) AS views FROM recent WHERE event='view' GROUP BY path ORDER BY views DESC,path LIMIT 100
 ), activity AS (
   SELECT event,target,sum(count) AS total FROM recent WHERE page IS NULL OR path=page GROUP BY event,target
 ), ranked AS (
   SELECT event,target,total,row_number() OVER(PARTITION BY event ORDER BY total DESC,target) n FROM activity
 )
 SELECT jsonb_build_object('pages',ARRAY(SELECT path FROM pages),
   'events',ARRAY(SELECT jsonb_build_object('event',event,'target',target,'count',total) FROM ranked WHERE n<=50 ORDER BY event,n))
 FROM permitted
$$;
GRANT EXECUTE ON FUNCTION data.accepts_visit(uuid,text),data.collect_visit(uuid,text,text,jsonb),data.behavior_stats(uuid,uuid,text) TO cf_app;
