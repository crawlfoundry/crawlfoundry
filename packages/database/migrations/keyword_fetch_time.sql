-- A supplier can deliver last month's figures today. Keep their date for history.
ALTER TABLE data.discovery_metric ADD COLUMN fetched_at bigint;
-- Backfilling dates must not fill gaps in historical rankings.
ALTER TABLE data.keyword_reading DISABLE TRIGGER rank_capture_update;
UPDATE data.keyword_reading r SET fetched_at=greatest(r.observed_at,j.settled_at,j.sent_at)
 FROM jobs.keyword_order j WHERE j.workspace_id=r.workspace_id AND j.id=r.order_id
 AND r.kind='metrics' AND r.source='provider' AND r.fetched_at IS NULL
 AND coalesce(j.settled_at,j.sent_at) IS NOT NULL;
ALTER TABLE data.keyword_reading ENABLE TRIGGER rank_capture_update;

CREATE OR REPLACE VIEW data.keyword_matches WITH (security_invoker=true) AS
 SELECT k.workspace_id,k.id AS keyword_id,r.keyword_id AS original,r.kind,r.observed_at,r.source,r.order_id,r.value,r.depth,r.fetched_at
 FROM data.keyword k JOIN data.keyword sibling ON sibling.workspace_id=k.workspace_id
   AND sibling.normalized=k.normalized AND sibling.market=k.market AND sibling.language=k.language
   AND sibling.engine=k.engine AND sibling.location=k.location
 JOIN data.keyword_reading r ON r.workspace_id=sibling.workspace_id AND r.keyword_id=sibling.id
   AND (sibling.id=k.id OR (r.kind='metrics' AND r.source='provider'));

-- Keep the existing delivery, profile, grant and completeness checks.
DO $$
DECLARE edit record; source text;
BEGIN
 -- All edits of one function belong together, a half changed query does not parse.
 FOR edit IN SELECT name,array_agg(marker) AS markers,array_agg(replacement) AS replacements FROM (VALUES
   ('jobs.publish_keywords(jobs.keyword_order,jsonb,bigint)',
    $a$SET order_id=j.id,value=p.x->'value'$a$,
    $b$SET order_id=j.id,value=p.x->'value',fetched_at=at_ms$b$),
   ('jobs.publish_keywords(jobs.keyword_order,jsonb,bigint)',
    $a$keyword_id,kind,observed_at,source,order_id,value$a$,
    $b$keyword_id,kind,observed_at,fetched_at,source,order_id,value$b$),
   ('jobs.publish_keywords(jobs.keyword_order,jsonb,bigint)',
    $a$p.id,metric,p.at_time,'provider'$a$,
    $b$p.id,metric,p.at_time,CASE WHEN metric='metrics' THEN at_ms END,'provider'$b$),
   ('jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)',
    'm.source,m.order_id,m.depth','m.source,m.order_id,m.depth,m.fetched_at'),
   ('jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)',
    'd.order_id,d.depth','d.order_id,d.depth,NULL::bigint'),
   ('jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)',
    'max(r.observed_at) AS at','max(r.observed_at) AS at,max(r.fetched_at) AS fetched'),
   ('jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)',
    $a$'at',item.at)$a$,$b$'at',item.at,'fetchedAt',item.fetched)$b$),
   ('jobs.metric_keywords(uuid,text,bigint)',
    'max(r.observed_at)','max(coalesce(r.fetched_at,r.observed_at))')
 ) v(name,marker,replacement) GROUP BY name LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   FOR i IN 1..cardinality(edit.markers) LOOP
     IF cardinality(string_to_array(source,edit.markers[i]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
     source:=replace(source,edit.markers[i],edit.replacements[i]);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;
