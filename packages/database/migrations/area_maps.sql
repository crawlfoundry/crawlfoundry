-- Google Maps in the local grid. A Maps schedule uses the consent, run, batches and
-- receipts of the organic grid. It differs in its product, its price, the approved
-- section of the map and the form of its results. A search for a business is a run
-- with one point. It publishes no document and only proposes listings.

-- One place the customer follows. The ID names a series, so the row is only hidden when
-- the place is removed and comes back with the same ID. Name and identifiers may change.
CREATE TABLE data.local_business (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 cid text CHECK (cid ~ '^[1-9][0-9]{0,19}$'),
 place_id text CHECK (place_id ~ '^[A-Za-z0-9_-]{10,255}$'),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
 address text CHECK (length(address) BETWEEN 1 AND 160),
 lat double precision CHECK (lat BETWEEN -90 AND 90),
 lon double precision CHECK (lon>=-180 AND lon<180),
 version integer NOT NULL DEFAULT 1 CHECK (version>0),
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 removed_at bigint,
 CHECK (cid IS NOT NULL OR place_id IS NOT NULL),
 CHECK ((lat IS NULL)=(lon IS NULL))
);
CREATE UNIQUE INDEX local_business_cid ON data.local_business(workspace_id,cid) WHERE cid IS NOT NULL;
CREATE UNIQUE INDEX local_business_place ON data.local_business(workspace_id,place_id) WHERE place_id IS NOT NULL;
ALTER TABLE data.local_business ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.local_business FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.local_business TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.local_business FROM PUBLIC,cf_app,cf_worker;

-- The run keeps its kind. A schedule can be changed or deleted later.
ALTER TABLE jobs.area_run
 ADD COLUMN surface text NOT NULL DEFAULT 'organic' CHECK (surface IN ('organic','maps')),
 -- The listings of a search, {checked,rank,places}. A grid stores documents instead.
 ADD COLUMN found jsonb CHECK (jsonb_typeof(found)='object');
-- Per device, set with approved_points. NULL for organic results and a search.
ALTER TABLE jobs.area_schedule ADD COLUMN approved_zoom jsonb;

ALTER TABLE jobs.area_schedule DROP CONSTRAINT area_schedule_shape,
 ADD CONSTRAINT area_schedule_shape CHECK (
   jsonb_typeof(config)='object'
   AND octet_length(config::text)<=32768
   AND config->>'engine'='google'
   AND config->>'market' IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT')
   AND config->>'language' IN ('de','en')
   AND jsonb_array_length(config->'keywords') BETWEEN 1 AND 20
   AND jsonb_array_length(config->'devices') BETWEEN 1 AND 2
   AND (config->>'depth')::int IN (10,20,30,100)
   AND CASE WHEN NOT config ? 'surface' THEN NOT config ? 'business'
     ELSE config->>'surface'='maps' AND (config->>'depth')::int=20 END
   AND CASE WHEN config->>'grid'='point' THEN
       config->>'surface'='maps' AND NOT config ? 'business'
       AND (config#>>'{place,code}')::int>0 AND jsonb_typeof(config#>'{place,name}')='string'
       AND jsonb_array_length(config->'keywords')=1 AND config->'devices'='["mobile"]'::jsonb
       AND maximum_runs=1 AND points_count=1 AND units_per_run=1
     ELSE (config->>'surface' IS NULL OR jsonb_typeof(config#>'{business,id}')='string')
       AND jsonb_typeof(config->'location')='string'
       AND length(btrim(config->>'location')) BETWEEN 2 AND 64
       AND (config#>>'{center,lat}')::float8 BETWEEN -80 AND 80
       AND (config#>>'{center,lon}')::float8>=-180 AND (config#>>'{center,lon}')::float8<180
       AND (config->>'radiusM')::int BETWEEN 500 AND 100000
       AND config->>'grid' IN ('ring9','3x3','5x5','7x7','9x9','11x11','13x13','15x15')
       AND points_count BETWEEN 9 AND 225
       AND units_per_run BETWEEN 9 AND 9000 END
 );

-- The price of one point. Maps costs the same for up to 100 listings (mapsUnitUsd).
CREATE FUNCTION jobs.area_unit_usd(config jsonb,card jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN config->>'surface'='maps' THEN 0.0006
   ELSE (card->>('serp'||(config->>'depth')))::numeric END
$$;

-- What makes two searches the same. The name of the town depends on the language of the page.
CREATE FUNCTION jobs.search_key(config jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_array(lower(normalize(config#>>'{keywords,0}',NFC)),config#>'{place,code}',config->'market',config->'language')::text
$$;

-- An installation that buys through Crawl Foundry gets only what is offered there.
CREATE FUNCTION jobs.area_sold(wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT app.connect_active() OR EXISTS(SELECT FROM billing.connect_local l
   JOIN billing.connect_grant g ON g.id=l.grant_id AND g.side='local' AND g.term=2 AND g.revoked_at IS NULL
   WHERE billing.connect_offered(l.status,wanted))
$$;
CREATE FUNCTION jobs.area_product_open(w uuid,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND w=app.module_site('keywords',false) AND jobs.area_sold(wanted),false)
$$;

-- Which listing of a result is the followed place: the one with its CID. Only without
-- such a listing the Place ID counts. The same order as findBusiness.
CREATE FUNCTION jobs.maps_rank(places jsonb,business jsonb,field text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(i)::int FROM jsonb_array_elements(places) WITH ORDINALITY t(p,i) WHERE p->>field=business->>field
$$;
CREATE FUNCTION jobs.maps_answer(p jsonb,business jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ((p->>'checked')::int BETWEEN 0 AND 20 AND jsonb_array_length(p->'places')<=(p->>'checked')::int
   AND p ? 'rank' AND (p->>'rank' IS NULL OR (p->>'rank')::int BETWEEN 1 AND (p->>'checked')::int)
   AND CASE WHEN business IS NULL THEN p->>'rank' IS NULL
     WHEN x.cid IS NOT NULL THEN (p->>'rank')::int=x.cid
     -- The list may end before the listing that carries the CID.
     ELSE (p->>'rank')::int IS NOT DISTINCT FROM x.place
       OR (p->>'rank')::int>jsonb_array_length(p->'places') END) IS TRUE
 FROM (SELECT jobs.maps_rank(p->'places',business,'cid') AS cid,
   jobs.maps_rank(p->'places',business,'placeId') AS place) x
$$;

-- The document of a finished group must be exactly what was approved and collected.
CREATE FUNCTION jobs.maps_document(c jobs.area_schedule,r jobs.area_run,body jsonb,group_index integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (body->>'kind'='mapsMeasurement'
   AND body-ARRAY['kind','domain','business','phrase','market','observedAt','source','sourceVersion',
     'center','radiusM','grid','depth','zoom','places','points']='{}'::jsonb
   AND body->>'domain'=(SELECT domain FROM app.workspace WHERE id=r.workspace_id)
   AND body->'business'=c.config->'business' AND body->'center'=c.config->'center'
   AND body->'radiusM'=c.config->'radiusM' AND body->'grid'=c.config->'grid' AND body->'depth'=c.config->'depth'
   AND body->>'source'='Local Tracking' AND body->>'sourceVersion'='1' AND (body->>'observedAt')::bigint=r.accepted_at
   AND body->'phrase'=c.config->'keywords'->(group_index/x.devices)
   AND body->'zoom'=c.approved_zoom->(c.config->'devices'->>(group_index%x.devices))
   AND body->'market'=jsonb_build_object('engine','google','location',c.config->'location',
     'market',c.config->'market','language',c.config->'language','device',c.config->'devices'->(group_index%x.devices))
   AND jsonb_array_length(body->'points')=c.points_count AND octet_length(body::text)<=1100000
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(body->'points') WITH ORDINALITY t(p,i)
     CROSS JOIN LATERAL (SELECT t.p->'result' AS seen,r.answers->(t.i::int-1) AS kept) y
     WHERE t.p-'result' IS DISTINCT FROM c.approved_points->(t.i::int-1)
       OR CASE WHEN y.kept='null'::jsonb THEN y.seen='null'::jsonb
         ELSE y.seen-'places'=y.kept-'places'
           AND jsonb_array_length(y.seen->'places')<=jsonb_array_length(y.kept->'places')
           AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(y.seen->'places') WITH ORDINALITY s(at,n)
             WHERE body->'places'->s.at::int IS DISTINCT FROM y.kept->'places'->(s.n::int-1)) END IS NOT TRUE)) IS TRUE
 FROM (SELECT jsonb_array_length(c.config->'devices') AS devices) x
$$;

CREATE FUNCTION jobs.organic_document(c jobs.area_schedule,r jobs.area_run,body jsonb,group_index integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (body->>'kind'='areaMeasurement' AND body->>'domain'=(SELECT domain FROM app.workspace WHERE id=r.workspace_id)
      AND body->'center'=c.config->'center' AND body->'radiusM'=c.config->'radiusM'
      AND body->'depth'=c.config->'depth' AND body->>'source'='Local Tracking' AND body->>'sourceVersion'='1'
      AND body->'rivals'='[]'::jsonb AND (body->>'observedAt')::bigint=r.accepted_at
      AND body->'phrase'=c.config->'keywords'->(group_index/x.devices)
      AND body->'market'=jsonb_build_object('engine','google','location',c.config->'location',
          'market',c.config->'market','language',c.config->'language','device',c.config->'devices'->(group_index%x.devices))
      AND jsonb_array_length(body->'points')=c.points_count AND octet_length(body::text)<=1100000
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(body->'points') WITH ORDINALITY t(p,i)
        WHERE t.p-'urls' IS DISTINCT FROM c.approved_points->(t.i::int-1)
           OR t.p->'urls' IS DISTINCT FROM coalesce(r.answers->(t.i::int-1)->'urls','null'::jsonb))
      ) IS TRUE
 FROM (SELECT jsonb_array_length(c.config->'devices') AS devices) x
$$;

DO $change$
DECLARE step record; source text; sources jsonb:='{}';
BEGIN
 FOR step IN SELECT * FROM (VALUES
  -- Saving a schedule. The place and the town are checked here, both stay valid while it runs.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$WHEN 'ring9' THEN 9$old$,$new$WHEN 'ring9' THEN 9 WHEN 'point' THEN 1$new$),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$   IF cmd ? 'id' THEN
     SELECT * INTO c FROM jobs.area_schedule$old$,$new$   IF cmd#>>'{config,grid}'='point' THEN
     IF NOT EXISTS(SELECT FROM data.market_place p WHERE p.code=(cmd#>>'{config,place,code}')::int
       AND p.country=cmd#>>'{config,market}' AND p.results AND p.retired_at IS NULL) THEN RETURN 'null'::jsonb; END IF;
   ELSIF cmd#>>'{config,surface}'='maps' THEN
     -- The stored place decides, never the identifiers the caller names.
     cmd:=jsonb_set(cmd,'{config,business}',(SELECT jsonb_build_object('id',l.id,'cid',l.cid,'placeId',l.place_id,'name',l.name)
       FROM data.local_business l WHERE l.workspace_id=w AND l.id=(cmd#>>'{config,business,id}')::uuid AND l.removed_at IS NULL));
     IF cmd IS NULL THEN RETURN 'null'::jsonb; END IF;
   END IF;
   IF cmd ? 'id' THEN
     SELECT * INTO c FROM jobs.area_schedule$new$),
  -- A search is no schedule of the list. An abandoned draft makes room for the next one.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$     IF (SELECT count(*) FROM jobs.area_schedule WHERE workspace_id=w AND organization_id=team AND customer_id=client AND epoch=ep AND state<>'ended')>=100 THEN$old$,
   $new$     IF cmd#>>'{config,grid}'='point' THEN
       DELETE FROM jobs.area_schedule WHERE workspace_id=w AND config->>'grid'='point' AND state='draft' AND admitted=0 AND actor=who;
     ELSIF (SELECT count(*) FROM jobs.area_schedule WHERE workspace_id=w AND organization_id=team AND customer_id=client AND epoch=ep AND state<>'ended' AND config->>'grid'<>'point')>=100 THEN$new$),
  -- The same search is never bought again while the first one is under way.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$     IF c.state<>'draft' THEN RETURN 'null'::jsonb; END IF;$old$,$new$     IF c.state<>'draft' THEN RETURN 'null'::jsonb; END IF;
     IF c.config->>'grid'='point' THEN
       IF EXISTS(SELECT FROM jobs.area_schedule x WHERE x.workspace_id=w AND x.organization_id=team AND x.customer_id=client
         AND x.epoch=ep AND x.id<>c.id AND x.config->>'grid'='point' AND jobs.search_key(x.config)=jobs.search_key(c.config)
         AND (x.state='active' OR EXISTS(SELECT FROM jobs.area_run r WHERE r.schedule_id=x.id AND r.state='running')))
       THEN RETURN '"conflict"'::jsonb; END IF;
     END IF;$new$),
  ('jobs.apply_area_schedule(uuid,jsonb,jsonb)',$old$approved_points=pricing->'points',$old$,
   $new$approved_points=pricing->'points',approved_zoom=nullif(pricing->'zoom','null'::jsonb),$new$),
  ('jobs.area_schedules(uuid,integer)',$old$AND c.workspace_id=w$old$,$new$AND c.workspace_id=w AND c.config->>'grid'<>'point'$new$),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',$old$WHERE ar.workspace_id = w$old$,$new$WHERE ar.config->>'grid'<>'point' AND ar.workspace_id = w$new$),

  -- Admission and price.
  ('jobs.area_usd(jobs.area_schedule)',$old$(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric$old$,$new$jobs.area_unit_usd(c.config,c.approved_rates)$new$),
  ('jobs.area_denial(jobs.area_schedule,jsonb,bigint)',$old$(card->>('serp'||(c.config->>'depth')))::numeric$old$,$new$jobs.area_unit_usd(c.config,card)$new$),
  ('jobs.area_denial(jobs.area_schedule,jsonb,bigint)',$old$ THEN RETURN 'selection'; END IF;$old$,
   $new$ THEN RETURN 'selection'; END IF;
 IF c.config->>'surface'='maps' AND (CASE WHEN c.config->>'grid'='point'
     THEN c.approved_points#>'{0,place}'=c.config#>'{place,code}'
     ELSE (SELECT bool_and((c.approved_zoom->>d)::int BETWEEN 3 AND 21) FROM jsonb_array_elements_text(c.config->'devices') d) END) IS NOT TRUE
   THEN RETURN 'selection'; END IF;$new$),
  ('jobs.area_closed(jobs.area_schedule)',$old$SELECT c.channel='cloud' AND billing.purchase_lock('cloud','dataforseo','area',$old$,
   $new$SELECT c.config->>'surface'='maps' AND c.channel='selfhost' AND NOT jobs.area_sold('areaMaps')
   OR c.channel='cloud' AND billing.purchase_lock('cloud','dataforseo',CASE WHEN c.config->>'surface'='maps' THEN 'areaMaps' ELSE 'area' END,$new$),
  ('jobs.area_admit(jobs.area_schedule,bigint)',$old$slot_at,accepted_at,maximum_cents,holds,next_check)$old$,$new$slot_at,accepted_at,maximum_cents,holds,next_check,surface)$new$),
  ('jobs.area_admit(jobs.area_schedule,bigint)',$old$c.next_at,at_ms,amount,reservations,at_ms) RETURNING$old$,
   $new$c.next_at,at_ms,amount,reservations,at_ms,coalesce(c.config->>'surface','organic')) RETURNING$new$),

  -- The product of the run at every purchase. Without a rule of its own it would be sold as the organic grid.
  ('billing.area_needs(uuid,uuid)',$old$'area'::text$old$,$new$CASE WHEN r.surface='maps' THEN 'areaMaps' ELSE 'area' END$new$),
  ('billing.record_connect_order()',$old$kind:='area'; wanted:='area';$old$,$new$kind:='area'; wanted:=CASE WHEN NEW.surface='maps' THEN 'areaMaps' ELSE 'area' END;$new$),

  -- A search is bought by hand, only a grid follows a schedule.
  ('billing.spending_usage(uuid,bigint,bigint)',$old$SELECT r.*,s.actor,i.usd AS paid$old$,$new$SELECT r.*,s.actor,s.config->>'grid'<>'point' AS planned,i.usd AS paid$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$SELECT r.id,'area',r.workspace_id,r.customer_id,r.actor,true,$old$,$new$SELECT r.id,'area',r.workspace_id,r.customer_id,r.actor,r.planned,$new$),

  -- The run.
  ('jobs.area_clear(jobs.area_schedule,jobs.area_run,bigint)',$old$(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric$old$,$new$jobs.area_unit_usd(c.config,c.approved_rates)$new$),
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',$old$'unitUsd',c.approved_rates->>('serp'||(c.config->>'depth')))$old$,
   $new$'unitUsd',jobs.area_unit_usd(c.config,c.approved_rates)::text,'zoom',c.approved_zoom)$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$unit:=(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric;$old$,$new$unit:=jobs.area_unit_usd(c.config,c.approved_rates);$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$BETWEEN 0 AND
           (c.approved_rates->>('serp'||(c.config->>'depth')))::numeric)$old$,$new$BETWEEN 0 AND unit)$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$WHERE (p='null'::jsonb OR
     (jsonb_array_length(p->'urls') BETWEEN$old$,$new$WHERE (p='null'::jsonb OR CASE WHEN r.surface='maps' THEN jobs.maps_answer(p,c.config->'business') ELSE
     (jsonb_array_length(p->'urls') BETWEEN$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$'))) IS NOT TRUE)$old$,
   $new$u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$')) END) IS NOT TRUE)$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$   IF (body->>'kind'='areaMeasurement' AND body->>'domain'=(SELECT domain FROM app.workspace WHERE id=w)
      AND body->'center'=c.config->'center' AND body->'radiusM'=c.config->'radiusM'
      AND body->'depth'=c.config->'depth' AND body->>'source'='Local Tracking' AND body->>'sourceVersion'='1'
      AND body->'rivals'='[]'::jsonb AND (body->>'observedAt')::bigint=r.accepted_at
      AND body->'phrase'=c.config->'keywords'->(group_index/device_count)
      AND body->'market'=jsonb_build_object('engine','google','location',c.config->'location',
          'market',c.config->'market','language',c.config->'language','device',c.config->'devices'->(group_index%device_count))
      AND jsonb_array_length(body->'points')=c.points_count AND octet_length(body::text)<=1100000
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(body->'points') WITH ORDINALITY t(p,i)
        WHERE t.p-'urls' IS DISTINCT FROM c.approved_points->(t.i::int-1)
           OR t.p->'urls' IS DISTINCT FROM coalesce(r.answers->(t.i::int-1)->'urls','null'::jsonb))
      ) IS NOT TRUE THEN RETURN false; END IF;
$old$,
   $new$   IF c.config->>'grid'='point' THEN r.found:=nullif(r.answers->0,'null'::jsonb); ELSE
   IF (CASE WHEN r.surface='maps' THEN jobs.maps_document(c,r,body,group_index)
     ELSE jobs.organic_document(c,r,body,group_index) END) IS NOT TRUE THEN RETURN false; END IF;
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$VALUES(w,doc,'areaMeasurement',$old$,$new$VALUES(w,doc,body->>'kind',$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$   device_count:=jsonb_array_length(c.config->'devices');
$old$,$new$$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$group_index int; device_count int;$old$,$new$group_index int;$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$   r.documents:=array_append(r.documents,doc);$old$,$new$   r.documents:=array_append(r.documents,doc);
   END IF;$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$documents=r.documents,missing=$old$,$new$documents=r.documents,found=r.found,missing=$new$),
  -- An empty Maps result is delivered as well.
  ('jobs.area_delivered(jobs.area_run)',$old$SELECT EXISTS($old$,$new$SELECT r.found IS NOT NULL OR EXISTS($new$),
  ('jobs.area_delivered(jobs.area_run)',$old$jsonb_typeof(p->'urls')='array'$old$,$new$jsonb_typeof(p->'urls')='array' OR jsonb_typeof(p->'result')='object'$new$),
  ('jobs.area_delivered_usd(jobs.area_run,integer)',$old$b.first_unit<cardinality(r.documents)*points$old$,
   $new$b.first_unit<cardinality(r.documents)*points+(r.found IS NOT NULL)::int$new$),
  -- Loading single missing points again stays organic.
  ('jobs.lock_area_redelivery(uuid,uuid,uuid,jsonb,uuid)',$old$   AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=rid)$old$,
   $new$   AND r.surface='organic' AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=rid)$new$),

  -- Documents.
  ('data.document_module(text)',$old$WHEN 'areaMeasurement' THEN 'keywords'$old$,$new$WHEN 'areaMeasurement' THEN 'keywords' WHEN 'mapsMeasurement' THEN 'keywords'$new$),
  ('data.market_export(uuid,jsonb)',$old$d.kind='areaMeasurement'$old$,$new$d.kind IN ('areaMeasurement','mapsMeasurement')$new$),
  -- No report chapter shows Maps rankings, so they hold none back.
  ('app.report_channel(uuid,jsonb,text,uuid)',$old$FROM jobs.area_run a WHERE a.workspace_id=w$old$,$new$FROM jobs.area_run a WHERE a.surface='organic' AND a.workspace_id=w$new$),

  -- A transfer. Followed places block it like documents, removed ones stay behind.
  ('app.transfer_blocks(app.workspace,uuid,text)',$old$OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)$old$,
   $new$OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.local_business WHERE workspace_id=s.id AND removed_at IS NULL)$new$),
  ('app.transfer_blocks(app.workspace,uuid,text)',$old$OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)$old$,
   $new$OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=s.id AND r.state='running' AND r.epoch=app.config('epoch')::uuid)$new$),
  ('app.site_transfer_change(uuid,text,integer,jsonb,text)',$old$   DELETE FROM app.google_request WHERE workspace_id=w;$old$,
   $new$   DELETE FROM app.google_request WHERE workspace_id=w;
   DELETE FROM data.local_business WHERE workspace_id=w;$new$)
 ) changes(target,old,new) LOOP
   source:=coalesce(sources->>step.target,replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n'));
   IF cardinality(string_to_array(source,step.old))<>2 THEN RAISE EXCEPTION 'Unexpected % at %',step.target,left(step.old,60); END IF;
   sources:=sources||jsonb_build_object(step.target,replace(source,step.old,step.new));
 END LOOP;
 -- Every function changes once with all of its steps. One step alone is no valid function.
 FOR source IN SELECT value FROM jsonb_each_text(sources) LOOP EXECUTE source; END LOOP;
END $change$;

-- One series per followed place, whatever its name or identifiers were at the time.
CREATE FUNCTION data.maps_scope(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT value-ARRAY['observedAt','points','places','business']||jsonb_build_object('business',value#>'{business,id}')
$$;

-- Only a confirmed purchase publishes rankings, and nobody changes them afterwards.
CREATE FUNCTION data.maps_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' OR session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER maps_measurement BEFORE INSERT OR UPDATE ON data.document
 FOR EACH ROW WHEN (NEW.kind='mapsMeasurement') EXECUTE FUNCTION data.maps_guard();

-- The last run of a schedule, or why none was accepted. The supplier's price is only
-- shown for the operator's own account. A purchase through Crawl Foundry has its euro price.
CREATE FUNCTION jobs.area_report(c jobs.area_schedule) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('scheduleId',c.id,
   'state',CASE WHEN r.id IS NOT NULL THEN r.state WHEN c.state='blocked' THEN 'refused' ELSE 'waiting' END,
   'reason',c.reason,'at',coalesce(r.accepted_at,CASE WHEN c.state='blocked' THEN c.updated_at END),
   'chargedCents',CASE WHEN r.state='running' THEN NULL WHEN o.id IS NOT NULL THEN o.charged ELSE r.cost_cents END)
   ||CASE WHEN c.channel='selfhost' AND o.id IS NULL THEN jsonb_build_object('chargedUsd',
     CASE WHEN r.state NOT IN ('running','unresolved') THEN trim_scale(r.usd)::text END) ELSE '{}'::jsonb END
 FROM (SELECT) one LEFT JOIN LATERAL (SELECT x.* FROM jobs.area_run x WHERE x.schedule_id=c.id
   ORDER BY x.accepted_at DESC,x.id LIMIT 1) r ON true LEFT JOIN billing.connect_order o ON o.id=r.id
$$;
CREATE FUNCTION jobs.area_last_run(w uuid,sid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.area_report(c) FROM jobs.area_schedule c JOIN app.workspace a ON a.id=w
 WHERE session_user='cf_app' AND w=app.module_site('keywords',false) AND c.id=sid AND c.workspace_id=w
   AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id
   AND c.organization_id=app.config('org')::uuid AND c.epoch=app.config('epoch')::uuid
   AND app.preferences(w)->>'canManage'='true'
$$;

CREATE FUNCTION data.business_tracked(b data.local_business) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.area_schedule c JOIN app.workspace a ON a.id=c.workspace_id WHERE a.id=b.workspace_id
   AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id AND c.epoch=app.config('epoch')::uuid
   AND c.config#>>'{business,id}'=b.id::text AND (c.state NOT IN ('ended','complete')
     OR EXISTS(SELECT FROM jobs.area_run r WHERE r.schedule_id=c.id AND r.state='running')))
$$;
-- The followed places for every reader. Searches cost money, so only managers see them.
CREATE FUNCTION data.local_businesses(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',a.id,
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'version',b.version,'cid',b.cid,'placeId',b.place_id,
     'name',b.name,'address',b.address,'position',CASE WHEN b.lat IS NOT NULL THEN jsonb_build_object('lat',b.lat,'lon',b.lon) END,
     'tracked',data.business_tracked(b),'updatedAt',b.updated_at) ORDER BY b.created_at,b.id)
     FROM data.local_business b WHERE b.workspace_id=w AND b.removed_at IS NULL),'[]'::jsonb),
   'searches',coalesce((SELECT jsonb_agg(jsonb_build_object('run',jobs.area_report(s.c),'phrase',(s.c).config#>'{keywords,0}',
       'place',(s.c).config#>'{place,name}','placeCode',(s.c).config#>'{place,code}',
       'market',(s.c).config->'market','language',(s.c).config->'language','createdAt',(s.c).created_at,
       'places',coalesce((SELECT r.found->'places' FROM jobs.area_run r WHERE r.schedule_id=(s.c).id LIMIT 1),'[]'::jsonb))
     ORDER BY (s.c).created_at DESC,(s.c).id)
     FROM (SELECT c FROM jobs.area_schedule c WHERE c.workspace_id=w AND c.config->>'grid'='point' AND c.state NOT IN ('draft','ended')
       AND c.organization_id=a.organization_id AND c.customer_id=a.customer_id AND c.epoch=app.config('epoch')::uuid
       AND app.preferences(w)->>'canManage'='true' ORDER BY c.created_at DESC,c.id LIMIT 5) s),'[]'::jsonb))
 FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND w=app.module_site('keywords',false)
$$;
-- Adds, renews or hides a place. A stored CID wins over a stored Place ID, and the
-- Place ID then stays with the other row. Two rows are never merged.
CREATE FUNCTION data.change_local_business(w uuid,cmd jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b data.local_business; at_ms bigint; new_cid text:=cmd->>'cid'; new_place text:=cmd->>'placeId';
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM app.lock_module(w,'keywords');
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF cmd->>'action'='remove' THEN
   SELECT * INTO b FROM data.local_business WHERE id=(cmd->>'id')::uuid AND workspace_id=w AND removed_at IS NULL;
   IF NOT FOUND THEN RETURN 'not_found'; END IF;
   IF b.version<>(cmd->>'version')::int OR data.business_tracked(b) THEN RETURN 'conflict'; END IF;
   UPDATE data.local_business SET removed_at=at_ms,updated_at=at_ms,version=version+1 WHERE id=b.id;
   PERFORM app.changed(w);
   RETURN NULL;
 END IF;
 IF cmd->>'action' IS DISTINCT FROM 'save' OR coalesce(new_cid,new_place) IS NULL THEN RETURN 'conflict'; END IF;
 SELECT * INTO b FROM data.local_business WHERE workspace_id=w AND cid=new_cid;
 IF NOT FOUND THEN
   SELECT * INTO b FROM data.local_business WHERE workspace_id=w AND place_id=new_place AND (cid IS NULL OR new_cid IS NULL);
 END IF;
 IF EXISTS(SELECT FROM data.local_business WHERE workspace_id=w AND place_id=new_place AND id IS DISTINCT FROM b.id) THEN
   new_place:=NULL;
 END IF;
 IF (b.id IS NULL OR b.removed_at IS NOT NULL)
   AND (SELECT count(*) FROM data.local_business WHERE workspace_id=w AND removed_at IS NULL)>=100 THEN RETURN 'limit_reached'; END IF;
 IF b.id IS NULL THEN
   INSERT INTO data.local_business(workspace_id,cid,place_id,name,address,lat,lon,created_at,updated_at)
   VALUES(w,new_cid,new_place,cmd->>'name',cmd->>'address',(cmd#>>'{position,lat}')::float8,(cmd#>>'{position,lon}')::float8,at_ms,at_ms);
 ELSE
   UPDATE data.local_business SET cid=coalesce(cid,new_cid),place_id=coalesce(new_place,place_id),name=cmd->>'name',
     address=coalesce(cmd->>'address',address),lat=coalesce((cmd#>>'{position,lat}')::float8,lat),
     lon=coalesce((cmd#>>'{position,lon}')::float8,lon),removed_at=NULL,updated_at=at_ms,version=version+1 WHERE id=b.id;
 END IF;
 PERFORM app.changed(w);
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION jobs.organic_document(jobs.area_schedule,jobs.area_run,jsonb,integer),jobs.area_unit_usd(jsonb,jsonb),jobs.search_key(jsonb),jobs.area_sold(text),jobs.area_product_open(uuid,text),
 jobs.maps_rank(jsonb,jsonb,text),jobs.maps_answer(jsonb,jsonb),
 jobs.maps_document(jobs.area_schedule,jobs.area_run,jsonb,integer),data.maps_scope(jsonb),data.maps_guard(),
 jobs.area_report(jobs.area_schedule),jobs.area_last_run(uuid,uuid),data.business_tracked(data.local_business),
 data.local_businesses(uuid),data.change_local_business(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.area_product_open(uuid,text),data.maps_scope(jsonb),jobs.area_last_run(uuid,uuid),
 data.local_businesses(uuid),data.change_local_business(uuid,jsonb) TO cf_app;
