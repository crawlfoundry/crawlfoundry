-- Only the manager of the bound website gets setup diagnostics. Never include a
-- source ID, provider login, account label, property or external target here.
CREATE OR REPLACE FUNCTION data.site_indicators(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_object_agg(CASE WHEN s.feature='monitoring' THEN 'traffic' ELSE 'search' END,
   jsonb_build_object('current',s.snapshot->'current','previous',s.snapshot->'previous',
     'fetchedAt',s.fetched_at,'stale',s.failure IS NOT NULL OR s.epoch<>app.config('epoch')::uuid
       OR coalesce(s.created_at>s.fetched_at,false))
   || CASE WHEN app.preferences(s.workspace_id)->>'canManage'='true'
      THEN jsonb_build_object('management',jsonb_build_object(
        'provider',s.provider,'restored',s.epoch<>app.config('epoch')::uuid,
        'permitted',s.epoch=app.config('epoch')::uuid AND data.period_management(s),
        'failure',s.failure,'receivedAt',CASE WHEN s.provider='tracking' THEN s.received_at END))
      ELSE '{}'::jsonb END
   || CASE WHEN s.feature='googleSearch' AND s.snapshot ? 'partial' THEN jsonb_build_object('partial',s.snapshot->'partial')
       ELSE '{}'::jsonb END
   || CASE WHEN s.epoch=app.config('epoch')::uuid AND data.period_binding(s) IS NOT NULL
      THEN jsonb_build_object('history',jsonb_build_object('key',data.period_binding(s),
        'canRefresh',data.period_management(s),
        'saved',coalesce((SELECT jsonb_agg(jsonb_build_object('span',p.span,'at',p.fetched_at) ORDER BY p.span)
          FROM data.dashboard_period p WHERE p.source=s.id AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s) AND p.fetched_at IS NOT NULL),'[]')))
      ELSE '{}'::jsonb END)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE s.workspace_id=w AND w=app.module_site(s.feature,false) AND s.feature IN ('monitoring','googleSearch')
  AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
$$;

CREATE OR REPLACE FUNCTION data.collect_visit(source_id uuid,host text,page text,events jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_site uuid; announce boolean;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); today integer:=floor(at_ms/86400000); room integer:=48;
BEGIN
 IF data.accepts_visit(source_id,host) IS NOT TRUE OR octet_length(page)>500 OR page !~ '^/[^?#]*$'
    OR jsonb_typeof(events)<>'array' OR jsonb_array_length(events) NOT BETWEEN 1 AND 48 OR octet_length(events::text)>8192
 THEN RETURN false; END IF;
 -- Only a first view needs the workspace lock. Take it before the source,
 -- as setup and disconnect do. Concurrent first views recheck under lock.
 IF events @> '[{"event":"view"}]' THEN
  SELECT w.id INTO first_site FROM app.workspace w JOIN data.measurement_source s
   -- A concurrent customer assignment may have been committed while we waited.
   -- Check the customer in accepts_visit after both locks, not in this join.
   ON w.id=s.workspace_id AND w.organization_id=s.organization_id
   WHERE s.id=source_id AND s.received_at IS NULL FOR UPDATE OF w;
 END IF;
 SELECT received_at IS NULL AND workspace_id=first_site INTO announce
 FROM data.measurement_source WHERE id=source_id FOR UPDATE;
 IF NOT FOUND OR NOT data.accepts_visit(source_id,host) THEN RETURN false; END IF;
 IF events @> '[{"event":"view"}]' THEN
  UPDATE data.measurement_source SET received_at=at_ms WHERE id=source_id AND (received_at IS NULL OR received_at<at_ms-60000);
  IF FOUND THEN
   DELETE FROM data.page_behavior WHERE source=source_id AND day<today-31;
   IF announce THEN
    UPDATE app.workspace SET revision=revision+1 WHERE id=first_site;
    PERFORM pg_notify('cf_changes','');
   END IF;
  END IF;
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

-- Replacing the source creates a new binding. A report that predates this
-- binding stays readable, but it is not current until publication succeeds.
CREATE OR REPLACE FUNCTION data.reconnect_google(w uuid,f text,original uuid,replacement uuid,kind text,remote text,description text,login text,request_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seen text; original_hash text;
BEGIN
 seen:=data.connection_request(w,f,request_hash);
 IF seen='removed' THEN RETURN NULL; ELSIF seen IS NOT NULL THEN RETURN seen::uuid; END IF;
 IF app.google_module(kind) IS DISTINCT FROM f THEN RAISE insufficient_privilege; END IF;
 SELECT s.fingerprint INTO original_hash FROM data.measurement_source s
 WHERE s.workspace_id=w AND s.organization_id=app.config('org')::uuid AND s.id=original AND s.provider=kind
   AND s.feature=f AND s.target=remote FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 DELETE FROM data.google_binding WHERE source=original;
 UPDATE data.measurement_source SET id=replacement,epoch=app.config('epoch')::uuid,
    label=description,sealed=login,fingerprint=request_hash,lease=NULL,attempted_at=NULL,failure=NULL,
    created_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=original;
 INSERT INTO app.erasure(digest,erased_at) VALUES(original_hash,floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
 PERFORM app.changed(w);
 RETURN replacement;
END $$;
