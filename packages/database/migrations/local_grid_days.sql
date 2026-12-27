-- One spelling of a search term, as contracts/keyword-filters.ts normalizes it. After NFKC these are
-- all the characters JavaScript takes for white space.
CREATE FUNCTION data.search_term(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT lower(btrim(regexp_replace(normalize(value,NFKC),'[\t-\r \u1680\u2028\u2029\ufeff]+',' ','g')) COLLATE pg_catalog.pg_unicode_fast)
$$;
REVOKE ALL ON FUNCTION data.search_term(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.search_term(text) TO cf_app;

-- The figures of every stored grid. A year of a customer with many places is thousands of grids, too
-- many to open for one chart. They follow from the document alone, which stays the only source.
CREATE TABLE data.local_figure(
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL,
 surface text NOT NULL CONSTRAINT local_figure_surface CHECK (surface IN ('organic','maps')),
 -- The UTC day of the reading.
 day date NOT NULL,
 observed_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 term text NOT NULL,
 market text NOT NULL,
 location text,
 device text,
 business text,
 -- Fingerprints: the place with market, device and listing, and the grid with its points and depth.
 place text NOT NULL,
 grid text NOT NULL,
 planned integer NOT NULL,
 measured integer NOT NULL,
 found integer NOT NULL,
 ranks bigint NOT NULL,
 -- Points within the depth, and the points whose list was long enough to tell.
 hits3 integer NOT NULL,
 deep3 integer NOT NULL,
 hits10 integer NOT NULL,
 deep10 integer NOT NULL,
 PRIMARY KEY(workspace_id,document_id),
 FOREIGN KEY(workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX local_figure_days ON data.local_figure(workspace_id,surface,day);
ALTER TABLE data.local_figure ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.local_figure FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.local_figure TO cf_migrate USING (true) WITH CHECK (true);
-- The rules of data.document for these two kinds, asked once instead of for every row.
CREATE POLICY read_figure ON data.local_figure FOR SELECT TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',false)) AND ((SELECT app.channel())='app'
   OR data.document_shared(workspace_id,document_id,CASE surface WHEN 'maps' THEN 'mapsMeasurement' ELSE 'areaMeasurement' END)));
GRANT SELECT ON data.local_figure TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.local_figure','cascade',NULL,NULL,NULL,'{}'::jsonb,'with data.document' FROM app.erasure_rule;

CREATE FUNCTION data.local_figure_of(d data.document) RETURNS SETOF data.local_figure
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.workspace_id,d.id,CASE WHEN d.kind='mapsMeasurement' THEN 'maps' ELSE 'organic' END,
  (to_timestamp(b."observedAt"/1000.0) AT TIME ZONE 'UTC')::date,b."observedAt",d.updated_at,data.search_term(b.phrase),
  b.market->>'market',b.market->>'location',b.market->>'device',b.business->>'id',
  md5(jsonb_build_array(b.market,b.business->'id')::text),
  md5(jsonb_build_array(b.center,b."radiusM",b.depth,b.zoom)::text||g.coordinates),
  g.planned,g.measured,g.found,g.ranks,g.hits3,g.deep3,g.hits10,g.deep10
 FROM jsonb_to_record(d.body) b(phrase text,"observedAt" bigint,domain text,market jsonb,business jsonb,center jsonb,
   "radiusM" jsonb,depth jsonb,zoom jsonb)
 CROSS JOIN LATERAL (SELECT count(*) AS planned,count(p.checked) AS measured,count(p.rank) AS found,coalesce(sum(p.rank),0) AS ranks,
   count(*) FILTER (WHERE p.rank<=3 AND (p.whole OR p.checked>=3)) AS hits3,
   count(*) FILTER (WHERE p.checked IS NOT NULL AND (p.whole OR p.checked>=3)) AS deep3,
   count(*) FILTER (WHERE p.rank<=10 AND (p.whole OR p.checked>=10)) AS hits10,
   count(*) FILTER (WHERE p.checked IS NOT NULL AND (p.whole OR p.checked>=10)) AS deep10,
   coalesce(string_agg(p.lat||' '||p.lon,',' ORDER BY p.lat COLLATE "C",p.lon COLLATE "C"),'') AS coordinates
  FROM data.local_readings(d.kind,d.body,b.domain) p) g
 WHERE d.kind IN ('areaMeasurement','mapsMeasurement')
$$;
CREATE FUNCTION data.keep_local_figure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.local_figure WHERE workspace_id=NEW.workspace_id AND document_id=NEW.id;
 INSERT INTO data.local_figure SELECT * FROM data.local_figure_of(NEW);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.local_figure_of(data.document),data.keep_local_figure() FROM PUBLIC;
CREATE TRIGGER local_figure_kept AFTER INSERT OR UPDATE OF body,kind ON data.document FOR EACH ROW
 WHEN (NEW.kind IN ('areaMeasurement','mapsMeasurement')) EXECUTE FUNCTION data.keep_local_figure();
INSERT INTO data.local_figure SELECT f.* FROM data.document d CROSS JOIN LATERAL data.local_figure_of(d) f
 WHERE d.kind IN ('areaMeasurement','mapsMeasurement');

-- A finished keyword/device is a document, an unfinished one has settled batches
-- in answers and the current batch in polled. A null poll has no answer yet.
CREATE FUNCTION jobs.area_progress(c jobs.area_schedule,r jobs.area_run) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH stored AS (
   SELECT (u.n::int-1)*c.points_count+p.i::int-1 AS unit,p.checked,p.rank
   FROM unnest(r.documents) WITH ORDINALITY u(id,n)
   JOIN data.document d ON d.workspace_id=c.workspace_id AND d.id=u.id
   CROSS JOIN LATERAL data.local_readings(d.kind,d.body,d.body->>'domain') WITH ORDINALITY p(lat,lon,whole,checked,rank,i)
 ), batch AS (
   SELECT r.position_index-jsonb_array_length(r.answers)+n::int-1 AS unit,v
   FROM jsonb_array_elements(r.answers) WITH ORDINALITY a(v,n)
   UNION ALL
   SELECT r.position_index+n::int-1,v->'point'
   FROM jsonb_array_elements(r.polled) WITH ORDINALITY a(v,n) WHERE v<>'null'::jsonb
 ), received AS (
   SELECT * FROM stored UNION ALL
   SELECT b.unit,p.checked,p.rank FROM batch b JOIN app.workspace w ON w.id=c.workspace_id
   CROSS JOIN LATERAL data.local_readings(
     CASE WHEN r.surface='maps' THEN 'mapsMeasurement' ELSE 'areaMeasurement' END,
     jsonb_build_object('points',jsonb_build_array(CASE WHEN r.surface='maps'
       THEN jsonb_build_object('result',b.v) ELSE b.v END)),w.domain) p
 )
 SELECT jsonb_agg(jsonb_build_object('keyword',i/c.points_count/devices,'device',i/c.points_count%devices,
   'index',i%c.points_count,'checked',a.checked,'rank',a.rank,
   'state',CASE WHEN a.unit IS NULL AND i>=coalesce(r.position_index,0) THEN 'pending'
     WHEN a.checked IS NULL THEN 'gap' WHEN a.rank IS NULL THEN 'outside' ELSE 'found' END) ORDER BY i)
 FROM generate_series(0,c.units_per_run-1) i
 CROSS JOIN jsonb_array_length(c.config->'devices') devices LEFT JOIN received a ON a.unit=i
$$;
REVOKE ALL ON FUNCTION jobs.area_progress(jobs.area_schedule,jobs.area_run) FROM PUBLIC;

-- A date of the schedule that has come counts as accepted, because its run follows within moments.
-- Without this the grid would offer the same measurement for sale a second time.
CREATE OR REPLACE FUNCTION jobs.area_now(w uuid,doc uuid,sid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH home AS (SELECT coalesce(sid,(SELECT coalesce(c.source,c.id) FROM jobs.area_schedule c JOIN jobs.area_run r ON r.schedule_id=c.id
     WHERE c.workspace_id=w AND (app.channel()='app' OR data.area_run_shared(r)) AND c.config->>'grid'<>'point' AND r.documents @> ARRAY[doc] LIMIT 1)) AS id),
   grid AS MATERIALIZED (SELECT h.id,CASE WHEN g.item#>>'{config,grid}'<>'point' THEN g.item END AS item
     FROM home h CROSS JOIN LATERAL (SELECT jobs.area_schedule_row(w,h.id) AS item) g WHERE session_user='cf_app'),
   last AS (SELECT c,x.r,(x.r).id IS NULL AND c.state='active' OR (x.r).state='running' AS open
     FROM grid g JOIN jobs.area_schedule c ON c.id=g.id OR c.source=g.id CROSS JOIN LATERAL (SELECT c.source IS NULL
       AND c.state='active' AND c.next_at<=floor(extract(epoch FROM clock_timestamp())*1000) AS due) slot
     LEFT JOIN LATERAL (SELECT r FROM jobs.area_run r WHERE r.schedule_id=c.id AND (slot.due IS NOT TRUE OR r.state='running')
       ORDER BY r.accepted_at DESC,r.id LIMIT 1) x ON true
     WHERE g.item IS NOT NULL AND c.workspace_id=w AND c.config->>'grid'<>'point'
       AND c.organization_id=app.config('org')::uuid AND c.epoch=app.config('epoch')::uuid
       AND c.customer_id=(SELECT customer_id FROM app.workspace WHERE id=w)
       AND CASE WHEN c.source IS NULL THEN slot.due OR (x.r).state='running'
       ELSE c.state IN ('active','blocked') OR (x.r).id IS NOT NULL END
     ORDER BY 3 DESC,coalesce((x.r).accepted_at,c.updated_at) DESC,c.id LIMIT 1)
 SELECT jsonb_build_object('workspaceId',w,'grid',g.item,'run',(SELECT CASE WHEN l.open AND (l.r).id IS NULL
       THEN jsonb_build_object('scheduleId',(l.c).id,'state','waiting','reason',NULL,'at',NULL,'chargedCents',NULL)
       ELSE jobs.area_report(l.c) END||jsonb_build_object(
     'keywords',(l.c).config->'keywords','devices',(l.c).config->'devices','once',(l.c).source IS NOT NULL,'open',l.open,'units',(l.c).units_per_run,'done',jobs.area_checked(l.r,(l.c).units_per_run),
     'points',CASE WHEN NOT l.open THEN '[]'::jsonb
       WHEN (l.r).id IS NULL OR app.channel()='app' OR data.area_run_shared(l.r) THEN jobs.area_progress(l.c,l.r) END,
     'startsAt',CASE WHEN l.open AND (l.r).id IS NULL THEN (l.c).next_at END,'finishedAt',(l.r).settled_at,
     'quotedPerRunCents',CASE WHEN billing.connect_grant_used((l.c).provider_grant) THEN (l.r).maximum_cents ELSE (l.c).quoted_per_run_cents END,
     'quotedExternalUsd',CASE WHEN NOT billing.connect_grant_used((l.c).provider_grant) THEN (l.c).quoted_external_usd END,
     'measurements',(SELECT coalesce(jsonb_agg(d.id ORDER BY u.n),'[]') FROM unnest((l.r).documents) WITH ORDINALITY u(id,n)
       JOIN data.document d ON d.workspace_id=w AND d.id=u.id)) FROM last l)) FROM grid g
$$;

-- Clicks per day of the locally measured terms are one more saved period of Search Console, with the
-- selection {"group":"local"}. Its terms come from the stored measurements, never from a client.
CREATE OR REPLACE FUNCTION data.period_match(s data.measurement_source, subject jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text:=subject->>'group'; idx integer; item jsonb; report jsonb; ref jsonb;
BEGIN
 IF s.fetched_at IS NULL OR s.created_at>s.fetched_at THEN RETURN NULL; END IF;
 IF subject='{}'::jsonb THEN RETURN '{}'::jsonb; END IF;
 IF subject='{"group":"local"}'::jsonb THEN
   RETURN CASE WHEN s.provider='gsc' AND s.feature='googleSearch' THEN '{}'::jsonb END;
 END IF;
 IF s.provider<>'gsc' OR s.feature<>'googleSearch' OR subject->>'snapshotAt' IS DISTINCT FROM s.fetched_at::text
    OR kind IS NULL OR kind NOT IN ('query','page','queryPage') OR coalesce(subject->>'index','')!~'^[0-9]{1,4}$'
   THEN RETURN NULL; END IF;
 idx:=(subject->>'index')::integer;
 ref:=jsonb_build_object('snapshotAt',s.fetched_at,'group',kind,'index',idx);
 IF subject=ref THEN
   report:=s.snapshot;
 ELSIF subject=ref||jsonb_build_object('saved',subject->'saved') THEN
   SELECT p.series->'breakdown' INTO report FROM data.dashboard_period p
    WHERE p.source=s.id AND p.binding=data.period_binding(s) AND p.selection='{}'::jsonb
      AND p.fetched_at IS NOT NULL AND p.series->>'kind'='search'
      AND data.period_calendar(p,s.snapshot#>>'{current,period,to}')
      AND subject->'saved'=jsonb_build_object('span',p.span,'at',p.fetched_at);
 END IF;
 item:=CASE WHEN kind='queryPage' THEN report->'queryPages'->idx ELSE report->'groups'->kind->idx END;
 IF item->>'name' IS NULL OR (kind='queryPage' AND item->>'page' IS NULL) THEN RETURN NULL; END IF;
 IF kind='queryPage' THEN RETURN jsonb_build_object('query',item->>'name','page',item->>'page'); END IF;
 RETURN jsonb_build_object(kind,item->>'name');
END $$;

-- Final days stay true when a newer report arrives. Another account, property, customer or
-- installation still clears them with everything else.
CREATE OR REPLACE FUNCTION data.clear_periods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rebound boolean:=data.period_binding(OLD) IS DISTINCT FROM data.period_binding(NEW);
 same boolean:=(OLD.workspace_id,OLD.customer_id,OLD.epoch,OLD.id,OLD.provider,OLD.fingerprint)
   IS NOT DISTINCT FROM (NEW.workspace_id,NEW.customer_id,NEW.epoch,NEW.id,NEW.provider,NEW.fingerprint);
BEGIN
 IF rebound OR NEW.fetched_at IS DISTINCT FROM OLD.fetched_at OR
     (NEW.provider='gsc' AND NEW.snapshot IS DISTINCT FROM OLD.snapshot) THEN
   DELETE FROM data.dashboard_period WHERE source=OLD.id AND (rebound OR selection<>'{}'::jsonb)
     AND NOT (same AND selection='{"group":"local"}'::jsonb);
 END IF;
 RETURN NEW;
END $$;

-- At most 100 terms, the newest measured first. A finished answer counts until the next report of
-- the source or until a term it did not ask for.
CREATE FUNCTION data.claim_local_clicks(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; token uuid:=gen_random_uuid(); at_ms bigint; terms text[]; expected text;
 subject CONSTANT jsonb:='{"group":"local"}';
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 IF w IS DISTINCT FROM app.module_site('keywords',false) THEN RAISE insufficient_privilege; END IF;
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.workspace_id=w AND m.feature='googleSearch' AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id
 FOR UPDATE OF m;
 expected:=data.period_binding(s);
 IF NOT FOUND OR expected IS NULL OR data.period_match(s,subject) IS NULL THEN RETURN NULL; END IF;
 IF data.period_management(s) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT array_agg(x.word) INTO terms FROM (
   SELECT f.term AS word FROM data.local_figure f WHERE f.workspace_id=w AND f.surface='organic' AND f.observed_at>at_ms-31536000000
   GROUP BY 1 ORDER BY max(f.observed_at) DESC,1 LIMIT 100) x;
 IF terms IS NULL OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND p.span=365 AND p.selection=subject
     AND p.fetched_at>=s.fetched_at AND p.failure IS NULL AND p.series->'asked' @> to_jsonb(terms)) THEN RETURN '"cached"'::jsonb; END IF;
 IF (s.lease IS NOT NULL AND s.attempted_at>at_ms-90000)
    OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND
     ((p.lease IS NOT NULL AND p.attempted_at>at_ms-90000) OR (p.selection=subject AND p.attempted_at>at_ms-30000)))
   THEN RETURN '"quota"'::jsonb; END IF;
 INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,lease) VALUES(s.id,365,subject,expected,at_ms,token)
   ON CONFLICT(source,span,selection) DO UPDATE SET lease=token,attempted_at=at_ms,binding=expected;
 RETURN jsonb_build_object('lease',token,'id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed,
   'stamp',data.period_authority(s),'key',expected,'through',s.snapshot#>>'{current,period,to}','terms',terms);
END $$;

-- Search Console counts the whole website, never a town. The country is named only when its own daily
-- figures account for the entire property on every day with impressions.
CREATE FUNCTION data.local_clicks(w uuid,words text[],land text,first_day date,last_day date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH source AS MATERIALIZED (
   SELECT s AS item,p.series,p.fetched_at,p.failure,p.attempted_at,
     greatest(first_day,(p.series->>'from')::date) AS first,least(last_day,(p.series->>'to')::date) AS last
   FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id
   LEFT JOIN data.dashboard_period p ON p.source=s.id AND p.span=365 AND p.selection='{"group":"local"}'::jsonb
   WHERE s.workspace_id=w AND w=app.module_site('keywords',false) AND data.lends_search(w)
     AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
     AND s.feature='googleSearch' AND s.provider='gsc' AND data.measured_ready(s)
     AND last_day-first_day BETWEEN 0 AND 365
 ), loaded AS (
   SELECT x.word,s.series->'terms'->x.word AS days FROM source s CROSS JOIN unnest(words) x(word) WHERE s.series->'terms' ? x.word
 ), counted AS (
   SELECT (s.series->>'from')::date+(v->>0)::integer AS day,sum((v->>1)::bigint) AS clicks,sum((v->>2)::bigint) AS impressions
   FROM source s CROSS JOIN loaded l CROSS JOIN LATERAL jsonb_array_elements(l.days) v GROUP BY 1
 ), days AS MATERIALIZED (
   SELECT g::date AS day,coalesce(c.clicks,0) AS clicks,coalesce(c.impressions,0) AS impressions
   FROM source s CROSS JOIN LATERAL generate_series(s.first::timestamp,s.last::timestamp,'1 day') g
   LEFT JOIN counted c ON c.day=g::date WHERE EXISTS(SELECT FROM loaded)
 ), reports AS (
   SELECT (s.item).snapshot->'current' AS series,(s.item).snapshot#>'{daily,country}' AS countries FROM source s WHERE land IS NOT NULL
   UNION ALL SELECT p.series->'current',p.series#>'{breakdown,daily,country}'
   FROM source s CROSS JOIN LATERAL data.measured_periods(s.item) p WHERE land IS NOT NULL
 ), proven AS (
   SELECT DISTINCT (d->>'date')::date AS day FROM reports r CROSS JOIN LATERAL jsonb_array_elements(r.series->'days') d
   CROSS JOIN LATERAL jsonb_array_elements(r.countries->'parts') part
   CROSS JOIN LATERAL (SELECT (d->>'date')::date-(r.countries->>'from')::date AS i) x
   WHERE upper(part->>'name')=land AND x.i>=0
     AND part->'impressions'->x.i=d->'impressions' AND part->'clicks'->x.i=d->'clicks'
 )
 SELECT jsonb_build_object('loaded',(SELECT count(*) FROM loaded),'loadedAt',s.fetched_at,'issue',s.failure,
   'scope',CASE WHEN EXISTS(SELECT FROM days d WHERE d.impressions>0) AND NOT EXISTS(SELECT FROM days d
     WHERE d.impressions>0 AND d.day NOT IN (SELECT day FROM proven)) THEN 'country' ELSE 'all' END,
   'canLoad',data.period_management(s.item) AND last_day>((s.item).snapshot#>>'{current,period,to}')::date-365 AND CASE
     WHEN s.failure IS NOT NULL THEN s.attempted_at<extract(epoch FROM statement_timestamp())*1000-900000
     WHEN s.fetched_at IS NULL OR s.fetched_at<(s.item).fetched_at THEN true
     ELSE jsonb_array_length(s.series->'asked')<100 AND NOT s.series->'asked' @> to_jsonb(words) END,
   'days',(SELECT coalesce(jsonb_agg(jsonb_build_object('day',day,'clicks',clicks,'impressions',impressions) ORDER BY day),'[]') FROM days))
 FROM source s
$$;
REVOKE ALL ON FUNCTION data.claim_local_clicks(uuid),data.local_clicks(uuid,text[],text,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.claim_local_clicks(uuid),data.local_clicks(uuid,text[],text,date,date) TO cf_app;
