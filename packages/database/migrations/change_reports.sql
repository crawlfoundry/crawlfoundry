-- From a change to the click: which pages of live changes were reported (index_ping.sql) and what
-- Google said about them since (index_monitor.sql). Nothing here sends or asks anything.

-- paths: ["/rosen"]. NULL: this website is not visible. A reading is the newest of the watch and of
-- the single checks. `checkable`: the connected property covers the address.
CREATE FUNCTION data.reported_pages(w uuid,paths jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH g AS (SELECT s.id,s.target,a.domain FROM data.measurement_source s CROSS JOIN LATERAL data.index_reader(w,s.id) r
   JOIN app.workspace a ON a.id=s.workspace_id WHERE s.workspace_id=w AND s.id=r.id)
 SELECT CASE WHEN app.site_open(w,false) AND app.person_or_grant(w) THEN jsonb_build_object(
  'mayReport',coalesce(CASE WHEN app.channel()='app' THEN data.could_run(w) ELSE app.grant_allows(w,'audit','run') END,false),
  'proven',EXISTS(SELECT FROM data.index_ping p WHERE p.workspace_id=w AND p.host IS NOT NULL),
  'google',(SELECT jsonb_build_object('source',g.id,'origin',data.index_base(g.domain,g.target),'mayCheck',data.inspection_authority(w,g.id) IS NOT NULL,
    'used',data.index_spent(data.index_property(g.target),data.index_clock(NULL)),'limit',2000) FROM g),
  'pages',coalesce((SELECT jsonb_agg(jsonb_build_object('path',u.path,'report',r.report,'google',c.reading,
    'checkable',coalesce(u.path !~ '[?#[:space:]]' AND octet_length(u.path)<=600 AND data.index_covers(g.domain,g.target,u.path),false)))
   FROM jsonb_array_elements_text(paths) u(path) LEFT JOIN g ON true
   LEFT JOIN LATERAL (SELECT jsonb_build_object('at',b.sent_at,'state',b.state,'reason',b.reason) AS report
     FROM data.index_ping_address a JOIN data.index_ping_batch b ON b.id=a.batch WHERE a.workspace_id=w AND a.path=u.path) r ON true
   LEFT JOIN LATERAL (SELECT jsonb_build_object('state',x.state,'checkedAt',x.checked_at,'crawledAt',x.crawled_at) AS reading FROM (
      SELECT p.state::integer,p.checked_at,p.crawled_at FROM data.index_page p JOIN data.index_monitor m ON m.id=p.monitor
      WHERE m.workspace_id=w AND m.source=g.id AND p.path=u.path AND p.checked_at IS NOT NULL
      UNION ALL SELECT (h.current->>'state')::integer,h.checked_at,(h.current->>'crawledAt')::bigint FROM data.inspection_history h
      WHERE h.source=g.id AND h.url=data.index_base(g.domain,g.target)||u.path AND h.current ? 'state') x
     ORDER BY x.checked_at DESC LIMIT 1) c ON true),'[]'::jsonb)) END $$;

-- items: [{path, state, crawledAt, canonical, observation}]. Watched pages take the reading as before.
-- An address outside the watch keeps it among the single checks, so it is still there tomorrow.
CREATE OR REPLACE FUNCTION data.save_index_check(w uuid,source_id uuid,stamp text,items jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m data.index_monitor; known jsonb; at_ms bigint; base text;
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 IF stamp IS NULL OR data.inspection_authority(w,source_id) IS DISTINCT FROM stamp THEN RETURN false; END IF;
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 25 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE workspace_id=w AND source=source_id FOR UPDATE;
 at_ms:=data.index_clock(NULL);
 SELECT jsonb_agg(i.value||jsonb_build_object('id',p.id)) INTO known FROM jsonb_array_elements(items) i
  JOIN data.index_page p ON p.monitor=m.id AND p.path=i.value->>'path';
 IF known IS NOT NULL THEN PERFORM data.write_index_readings(m,known,at_ms); END IF;
 SELECT data.index_base(a.domain,s.target) INTO STRICT base FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
  WHERE s.id=source_id AND s.workspace_id=w;
 INSERT INTO data.inspection_history AS h(source,url,current,checked_at,attempted_at)
 SELECT source_id,base||(i.value->>'path'),(i.value->'observation')||jsonb_build_object('state',(i.value->>'state')::integer),at_ms,at_ms
 FROM jsonb_array_elements(items) i WHERE jsonb_typeof(i.value->'observation')='object'
  AND octet_length(base||(i.value->>'path'))<=1100 AND i.value->>'path' !~ '[?#@[:space:]]'
  AND NOT EXISTS(SELECT FROM data.index_page p WHERE p.monitor=m.id AND p.path=i.value->>'path')
 ON CONFLICT(source,url) DO UPDATE SET previous=h.current,previous_at=h.checked_at,current=excluded.current,
  checked_at=at_ms,attempted_at=at_ms,failure=NULL WHERE h.attempted_at<at_ms;
 -- As many as before (inspection_write.sql).
 DELETE FROM data.inspection_history WHERE source=source_id AND url IN(
  SELECT r.url FROM data.inspection_history r WHERE r.source=source_id ORDER BY r.checked_at DESC,r.url OFFSET 200);
 PERFORM app.changed(w);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.reported_pages(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.reported_pages(uuid,jsonb) TO cf_app;
