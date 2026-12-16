-- Limits aligned with the previous product (owner decision 2026-12-16).
-- Cost consent, price previews, tenant limits and technical safeguards stay unchanged.

-- Work packages: at most 200 OPEN packages per website across audit, Search
-- Console and data work. Applied and declined packages no longer count. The
-- limit of 33 observations per package stays: every recheck needs a newer
-- audit or report, and each observation retains a frozen snapshot.
CREATE OR REPLACE FUNCTION data.create_package(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial jsonb; ref text; task uuid; taken bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
 IF data.accessible_audit(w,a) IS NOT TRUE THEN RETURN 'not_found'; END IF;
 ref:=encode(sha256(convert_to(jsonb_build_array(a,u,k)::text,'UTF8')),'hex');
 SELECT id INTO task FROM data.work_package WHERE workspace_id=w AND fingerprint=ref;
 IF FOUND THEN RETURN task::text; END IF;
 SELECT r.checked_at INTO taken FROM data.audit r JOIN jobs.operation j ON j.id=r.operation_id AND j.status='completed'
  WHERE r.workspace_id=w AND r.id=a;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF data.expiry(taken)<=now_ms OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a)
 THEN RETURN 'detail_expired'; END IF;
 IF NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND url_id=u AND k=ANY(issues))
 THEN RETURN 'not_found'; END IF;
 initial:=data.observation(w,a,u,k);
 IF NOT data.baseline_supported(initial) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL)>=200 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
  VALUES(w,app.config('actor'),ref,now_ms) RETURNING id INTO task;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,selection_digest)
  VALUES(w,task,a,taken,data.expiry(taken),true,'baseline',initial,
     CASE WHEN initial->>'source'='export' AND initial->>'coverage'='partial'
       THEN data.export_selection(w,a) END);
 PERFORM app.changed(w);
 RETURN task::text;
END $$;

CREATE OR REPLACE FUNCTION data.save_search_work(w uuid, task uuid, choice jsonb, expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s data.measurement_source; site app.workspace; original data.search_evidence; current_task data.work_package;
 source_key text; measured bigint; moment bigint; span_days integer; selection jsonb; subject jsonb;
 report jsonb; breakdown jsonb; rows_json jsonb; item jsonb; prior jsonb; values_now jsonb;
 start_day date; end_day date; criterion text; page text; term text; group_name text; frozen jsonb; ref text;
BEGIN
 PERFORM app.lock_module(w,'googleSearch');
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 SELECT * INTO s FROM data.measurement_source WHERE workspace_id=w AND organization_id=site.organization_id
   AND customer_id=site.customer_id AND feature='googleSearch' FOR SHARE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 source_key:=data.search_binding(s);
 IF source_key IS NULL THEN RETURN 'not_found'; END IF;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF s.failure IS NOT NULL OR s.fetched_at>moment OR s.fetched_at<=moment-86400000 THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   selection:=choice->'selection';
   span_days:=(choice->>'span')::integer;
   subject:=data.period_match(s,selection);
   IF subject->>'page' IS NULL OR data.period_binding(s) IS DISTINCT FROM choice->>'key' OR expected IS NOT NULL
      OR (selection ? 'saved' AND selection#>'{saved,span}' IS DISTINCT FROM choice->'span') THEN RETURN 'conflict'; END IF;
   page:=subject->>'page'; term:=subject->>'query';
 ELSE
   SELECT * INTO original FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
     AND e.baseline AND e.binding=source_key;
   IF NOT FOUND THEN RETURN 'not_found'; END IF;
   IF original.snapshot IS NULL OR original.expires_at<=moment THEN RETURN 'detail_expired'; END IF;
   SELECT * INTO STRICT current_task FROM data.work_package WHERE workspace_id=w AND id=task;
   IF current_task.decision IS DISTINCT FROM 'applied' OR site.revision IS DISTINCT FROM expected OR choice IS NOT NULL
      THEN RETURN 'conflict'; END IF;
   span_days:=(original.snapshot->>'span')::integer;
   criterion:=original.snapshot->>'criterion';
   page:=original.snapshot->>'url'; term:=original.snapshot->>'query';
 END IF;
 IF span_days IS NULL OR span_days NOT IN (7,28,30,60,90,180,365,480) OR
    NOT (starts_with(page,'https://'||site.domain||'/') OR starts_with(page,'http://'||site.domain||'/'))
    OR (site.origin IS NOT NULL AND NOT starts_with(page,site.origin||'/'))
    OR page ~ '[?#@[:space:][:cntrl:]]' OR position(chr(92) in page)>0
    OR (CASE WHEN starts_with(s.target,'sc-domain:') THEN
       right('.'||site.domain,length(substr(s.target,11))+1)<>'.'||substr(s.target,11)
       ELSE NOT starts_with(page,s.target) END)
    THEN RETURN 'conflict'; END IF;
 group_name:=CASE WHEN term IS NULL THEN 'page' ELSE 'queryPage' END;
 end_day:=(s.snapshot#>>'{current,period,to}')::date;
 start_day:=CASE WHEN span_days IN (7,28) THEN end_day+1-span_days
   ELSE ((end_day+1)-make_interval(months=>CASE span_days WHEN 365 THEN 12 ELSE span_days/30 END))::date END;
 IF (task IS NULL AND NOT selection ? 'saved') OR (task IS NOT NULL AND
     s.snapshot#>>'{current,period,from}'=start_day::text) THEN
   report:=s.snapshot; breakdown:=report; measured:=s.fetched_at;
 ELSE
   SELECT p.series,p.series->'breakdown',p.fetched_at INTO report,breakdown,measured
   FROM data.dashboard_period p WHERE p.source=s.id AND p.binding=data.period_binding(s) AND p.span=span_days
     AND p.selection='{}'::jsonb AND p.failure IS NULL AND p.fetched_at BETWEEN s.fetched_at AND moment
     AND data.period_calendar(p,end_day::text)
     AND (task IS NOT NULL OR choice#>'{selection,saved,at}'=to_jsonb(p.fetched_at));
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 END IF;
 IF report->>'kind' IS DISTINCT FROM 'search' OR breakdown IS NULL OR
    report#>'{current,period}' IS DISTINCT FROM jsonb_build_object('from',start_day,'to',end_day) OR
    report->'current' ? 'availableFrom' OR end_day>=(to_timestamp(measured/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
    OR breakdown->'unavailable' ? group_name OR breakdown->'limited' ? group_name
    OR (breakdown->>'partial'='true' AND breakdown->>'totals' IS DISTINCT FROM 'direct')
   THEN RETURN 'conflict'; END IF;
 rows_json:=CASE WHEN term IS NULL THEN breakdown#>'{groups,page}' ELSE breakdown->'queryPages' END;
 -- A query-only list cannot prove where the query landed. Missing or duplicate
 -- rows are not observations, including when a page drops out of the top list.
 SELECT CASE WHEN count(*)=1 THEN jsonb_agg(r)->0 END INTO item FROM jsonb_array_elements(rows_json) r
 WHERE r->>'name'=coalesce(term,page) AND (term IS NULL OR r->>'page'=page);
 values_now:=data.search_values(item);
 IF values_now IS NULL THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   IF choice->'period' IS DISTINCT FROM report#>'{current,period}' OR breakdown->'unavailable' ? 'previous'
      OR report->'previous' ? 'availableFrom' OR report#>'{previous,period}' IS DISTINCT FROM
       jsonb_build_object('from',start_day-(end_day-start_day+1),'to',start_day-1)
      OR data.search_values(item->'previous') IS NULL THEN RETURN 'conflict'; END IF;
   prior:=jsonb_build_object('period',report#>'{previous,period}','values',data.search_values(item->'previous'));
   IF (item->>'clicks')::bigint < (item#>>'{previous,clicks}')::bigint THEN criterion:='clicks';
   ELSIF (item->>'position')::numeric > (item#>>'{previous,position}')::numeric THEN criterion:='position';
   ELSE RETURN 'conflict'; END IF;
 ELSE
   IF measured<=current_task.decided_at OR measured<=original.checked_at
     OR start_day<=(to_timestamp(current_task.decided_at/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
     OR start_day<=(original.snapshot#>>'{period,to}')::date
     OR end_day-start_day<>(original.snapshot#>>'{period,to}')::date-(original.snapshot#>>'{period,from}')::date
     OR values_now->>criterion IS NULL OR EXISTS(
       SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
         AND (e.checked_at>=measured OR (e.snapshot#>>'{period,to}')::date>=end_day))
     THEN RETURN 'conflict'; END IF;
   IF (SELECT count(*) FROM data.search_evidence WHERE workspace_id=w AND package_id=task)>=33
     THEN RETURN 'limit_reached'; END IF;
 END IF;
 frozen:=jsonb_build_object('url',page,'query',term,'criterion',criterion,'span',span_days,
   'period',report#>'{current,period}','values',values_now,'previous',prior);
 IF task IS NULL THEN
   ref:=encode(sha256(convert_to(jsonb_build_array('gsc',source_key,page,term,span_days,start_day,end_day)::text,'UTF8')),'hex');
   SELECT id INTO task FROM data.work_package WHERE workspace_id=w AND fingerprint=ref;
   IF FOUND THEN RETURN task::text; END IF;
   IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL)>=200 THEN RETURN 'limit_reached'; END IF;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,assignee)
    SELECT w,app.config('actor'),ref,moment,id FROM data.work_members(w) WHERE mine RETURNING id INTO STRICT task;
 END IF;
 INSERT INTO data.search_evidence(workspace_id,package_id,baseline,checked_at,expires_at,binding,snapshot)
 VALUES(w,task,original.id IS NULL,measured,data.expiry(measured),source_key,frozen);
 PERFORM app.changed(w);
 RETURN task::text;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range
  THEN RETURN 'conflict';
END $$;

CREATE OR REPLACE FUNCTION data.derive_data_work(w uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; moment bigint; made integer:=0; room integer; c record; task uuid;
 words boolean; links boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   THEN RAISE insufficient_privilege; END IF;
 PERFORM data.lock_site(w);
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 words:=app.module_site('keywords',true) IS NOT DISTINCT FROM w;
 links:=app.module_site('backlinks',true) IS NOT DISTINCT FROM w;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 room:=200-(SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL);
 FOR c IN SELECT * FROM data.data_candidates(w,site.domain,moment) LOOP
   EXIT WHEN room<=0;
   CONTINUE WHEN (c.source='link' AND NOT links) OR (c.source<>'link' AND NOT words)
     OR EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint);
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),c.fingerprint,moment) RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,c.source,true,c.checked_at,data.expiry(c.checked_at),'baseline',c.keyword_id,c.document_id,c.snapshot);
   made:=made+1; room:=room-1;
 END LOOP;
 IF made>0 THEN PERFORM app.changed(w); END IF;
 RETURN made;
END $$;

-- Lists show every open package first and fill the rest with recent decisions.
CREATE OR REPLACE FUNCTION data.read_data_work(w uuid, task uuid)
RETURNS TABLE(package_id uuid, source text, item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.id,v.source,v.item FROM (SELECT p.id,b.source,p.created_at,jsonb_build_object('createdAt',p.created_at,'decision',p.decision,'decidedAt',p.decided_at,
   'before',data.data_proof(b),'after',data.data_proof(f.e)) AS item
 FROM data.work_package p
 JOIN data.data_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
 LEFT JOIN LATERAL (SELECT e FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=p.id
   AND NOT e.baseline ORDER BY e.checked_at DESC LIMIT 1) f ON true
 WHERE p.workspace_id=w AND (task IS NULL OR p.id=task)
   AND app.module_site(data.data_feature(b.source),false)=w
   AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
 ORDER BY p.decision IS NULL DESC,p.created_at DESC,p.id LIMIT 300) v
 ORDER BY v.created_at DESC,v.id
$$;

-- Measurement markets of the previous product. Interface and measurement
-- languages stay German and English. The page limit check follows audit_scale.sql.
CREATE OR REPLACE FUNCTION app.save_preferences(w uuid,expected int,label text,market_code text,language_code text,cap int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 IF (label IS NOT NULL AND (label<>btrim(label) OR label ~ '[[:cntrl:]]' OR length(label) NOT BETWEEN 1 AND 100))
    OR market_code NOT IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT') OR language_code NOT IN ('de','en') OR cap NOT BETWEEN 1 AND 5000
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET display_name=label,market=market_code,language=language_code,page_limit=cap,
     preferences_revision=preferences_revision+1,revision=revision+1
    WHERE id=w AND preferences_revision=expected;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION data.guard_area_measurement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 value jsonb:=NEW.body;
 lat float8:=(value#>>'{center,lat}')::float8;
 lon float8:=(value#>>'{center,lon}')::float8;
 radius int:=(value->>'radiusM')::int;
 depth int:=(value->>'depth')::int;
 pts jsonb:=value->'points';
BEGIN
 IF TG_OP='UPDATE' OR app.module_site('keywords',true) IS DISTINCT FROM NEW.workspace_id
    OR NOT EXISTS(SELECT FROM app.workspace WHERE id=NEW.workspace_id AND domain=value->>'domain')
    OR (value->>'kind'=NEW.kind AND octet_length(value::text)<=1100000
      AND jsonb_typeof(value->'observedAt')='number'
      AND (value->>'observedAt')::bigint BETWEEN 631152000000 AND floor(extract(epoch FROM clock_timestamp())*1000)
      AND jsonb_typeof(value->'source')='string' AND length(btrim(value->>'source')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'sourceVersion')='string' AND length(btrim(value->>'sourceVersion')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'phrase')='string' AND length(btrim(value->>'phrase')) BETWEEN 1 AND 180
      AND value#>>'{market,engine}'='google' AND value#>>'{market,device}' IN ('desktop','mobile')
      AND value#>>'{market,market}' IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT')
      AND value#>>'{market,language}' IN ('de','en')
      AND jsonb_typeof(value#>'{market,location}')='string' AND length(btrim(value#>>'{market,location}')) BETWEEN 1 AND 64
      AND jsonb_typeof(value->'depth')='number' AND depth BETWEEN 1 AND 100
      AND jsonb_typeof(value->'radiusM')='number' AND radius BETWEEN 1 AND 100000
      AND jsonb_typeof(value#>'{center,lat}')='number' AND lat BETWEEN -90 AND 90
      AND jsonb_typeof(value#>'{center,lon}')='number' AND lon>=-180 AND lon<180
      AND (abs(lat)<90 OR lon=0)
      AND jsonb_array_length(value->'rivals')<=4 AND jsonb_array_length(pts) BETWEEN 1 AND 225
    ) IS DISTINCT FROM true
 THEN RAISE insufficient_privilege; END IF;

 IF EXISTS(SELECT FROM data.document d WHERE d.workspace_id=NEW.workspace_id AND d.kind=NEW.kind
     AND d.body->'observedAt'=value->'observedAt' AND data.area_scope(d.body)=data.area_scope(value))
    OR EXISTS(
      WITH domains AS (
        SELECT host,idx FROM jsonb_array_elements_text(jsonb_build_array(value->'domain') || (value->'rivals'))
        WITH ORDINALITY AS domain(host,idx)
      )
      SELECT FROM domains a WHERE a.host IS NULL OR length(a.host)>253
        OR a.host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$'
        OR a.host ~ '\.(local|localhost|internal|onion)$'
        OR EXISTS(SELECT FROM domains b WHERE b.idx<>a.idx
          AND (a.host=b.host OR right(a.host,length(b.host)+1)='.'||b.host)))
    OR EXISTS(SELECT FROM jsonb_array_elements(pts) p GROUP BY p->'lat',p->'lon' HAVING count(*)>1)
    OR EXISTS(
      SELECT FROM jsonb_array_elements(pts) p
      CROSS JOIN LATERAL (VALUES ((p->>'lat')::float8,(p->>'lon')::float8)) c(x,y)
      WHERE (jsonb_typeof(p->'lat')='number' AND x BETWEEN -90 AND 90
        AND jsonb_typeof(p->'lon')='number' AND y>=-180 AND y<180 AND (abs(x)<90 OR y=0)
        AND sin(radians(x-lat)/2)^2 + cos(radians(lat))*cos(radians(x))*sin(radians(y-lon)/2)^2
          <=sin(radius/(2*6371008.8))^2
        AND CASE WHEN p->'urls'='null'::jsonb THEN true ELSE
          jsonb_array_length(p->'urls') BETWEEN 1 AND depth AND NOT EXISTS(
            SELECT FROM jsonb_array_elements_text(p->'urls') u
            GROUP BY u HAVING count(*)>1 OR u IS NULL OR length(u)>1024 OR u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$'
          ) END
      ) IS DISTINCT FROM true)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
EXCEPTION WHEN data_exception THEN RAISE insufficient_privilege;
END $$;

-- Ranking history: full result lists stay for 400 days and at most 365
-- measurements per keyword. Older measurements keep their compact position.
CREATE TABLE data.keyword_position (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 profile text NOT NULL DEFAULT '',
 observed_at bigint NOT NULL,
 source text NOT NULL,
 depth integer NOT NULL,
 position integer,
 absolute integer,
 landing text,
 archived_at bigint NOT NULL,
 CONSTRAINT keyword_position_pk PRIMARY KEY (workspace_id,keyword_id,observed_at,profile),
 CONSTRAINT keyword_position_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT keyword_position_bound CHECK (source IN ('file','manual','provider')
   AND (profile='' OR (source='provider' AND profile ~ '^[0-9a-f]{64}$'))
   AND depth BETWEEN 1 AND 100 AND "position" BETWEEN 1 AND depth AND absolute BETWEEN "position" AND 250
   AND archived_at>=observed_at)
);
ALTER TABLE data.keyword_position ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_position FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword_position TO cf_migrate USING (true) WITH CHECK(true);

CREATE OR REPLACE FUNCTION data.prune_readings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE oldest bigint;
BEGIN
 IF NEW.source='provider' THEN
   SELECT jobs.keyword_profile(j) INTO STRICT NEW.profile FROM jobs.keyword_order j
     WHERE j.id=NEW.order_id AND j.workspace_id=NEW.workspace_id;
 END IF;
 SELECT observed_at INTO oldest FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
  AND keyword_id=NEW.keyword_id AND kind=NEW.kind AND profile=NEW.profile ORDER BY observed_at DESC
  OFFSET CASE WHEN NEW.kind='metrics' THEN 23 ELSE 364 END LIMIT 1;
 IF FOUND AND NEW.observed_at<=oldest THEN RAISE insufficient_privilege; END IF;
 IF NEW.kind='metrics' THEN
   DELETE FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
     AND keyword_id=NEW.keyword_id AND kind='metrics' AND profile=NEW.profile AND observed_at=oldest;
   RETURN NEW;
 END IF;
 WITH gone AS (
   DELETE FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
     AND keyword_id=NEW.keyword_id AND kind='serp' AND profile=NEW.profile
     AND (observed_at=oldest OR observed_at<NEW.observed_at-34560000000)
   RETURNING workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,landing
 )
 INSERT INTO data.keyword_position(workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,landing,archived_at)
 SELECT workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,nullif(landing,''),
   greatest(observed_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
 FROM gone ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
