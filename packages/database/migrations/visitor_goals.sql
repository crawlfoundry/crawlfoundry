-- Goals of a website: which events of its visitor source count, what they are called, and how
-- they developed. The source itself is only read. Without a choice here the events count that
-- are marked in the source.
CREATE TABLE data.visitor_goal(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 event text NOT NULL CONSTRAINT visitor_goal_event CHECK (length(event) BETWEEN 1 AND 100 AND event !~ '[[:cntrl:]]'),
 -- NULL: as marked in the source.
 counts boolean,
 -- NULL: the name of the event.
 label text CONSTRAINT visitor_goal_label CHECK (length(label) BETWEEN 1 AND 60 AND label !~ '[[:cntrl:]]' AND label=btrim(label)),
 changed_at bigint NOT NULL CHECK (changed_at>0),
 PRIMARY KEY(workspace_id,event),
 CONSTRAINT visitor_goal_chosen CHECK (counts IS NOT NULL OR label IS NOT NULL)
);
-- The course of visits and goals beside one saved period. It stays out of the period itself,
-- which every page of the app loads. No reading: the source refused it, the visits are there.
CREATE TABLE data.visitor_course(
 source uuid NOT NULL,
 span integer NOT NULL,
 selection jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT visitor_course_whole CHECK (selection='{}'::jsonb),
 definition text NOT NULL CONSTRAINT visitor_course_definition CHECK (definition ~ '^[0-9a-f]{64}$'),
 read_at bigint NOT NULL CHECK (read_at>0),
 reading jsonb CONSTRAINT visitor_course_reading CHECK (jsonb_typeof(reading)='object' AND octet_length(reading::text)<=524288),
 PRIMARY KEY(source,span,selection),
 FOREIGN KEY(source,span,selection) REFERENCES data.dashboard_period(source,span,selection) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['visitor_goal','visitor_course'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.visitor_goal','erase','workspace_id=$1',''),
 (2,'data.visitor_course','cascade',NULL,'with data.dashboard_period')) v(n,relation,mode,site,note);

-- The own choice and a stamp of it. Another name for an event changes no number.
CREATE FUNCTION data.goal_choice(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'definition',encode(sha256(convert_to(coalesce(string_agg(g.event||E'\n'||g.counts::text,E'\n' ORDER BY g.event COLLATE "C"),''),'UTF8')),'hex'),
  'counts',coalesce(jsonb_object_agg(g.event,g.counts),'{}'::jsonb))
 FROM data.visitor_goal g WHERE g.workspace_id=w AND g.counts IS NOT NULL
$$;
-- A saved period of this source also answers for the goals as they are chosen now. A course
-- the source refused is asked again after a quarter of an hour.
CREATE FUNCTION data.course_fits(p data.dashboard_period,s data.measurement_source,now_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.provider<>'ga4' OR p.selection<>'{}'::jsonb OR EXISTS(SELECT FROM data.visitor_course c
  WHERE c.source=p.source AND c.span=p.span AND c.read_at=p.fetched_at
   AND c.definition=data.goal_choice(s.workspace_id)->>'definition' AND (c.reading IS NOT NULL OR c.read_at>now_ms-900000))
$$;
CREATE FUNCTION data.keep_course(source_id uuid,n integer,course jsonb,at_ms bigint) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.visitor_course c WHERE c.source=source_id AND c.span=n;
 INSERT INTO data.visitor_course(source,span,definition,read_at,reading)
 SELECT source_id,n,course->>'definition',at_ms,nullif(course->'reading','null'::jsonb) WHERE course IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION data.claim_period(w uuid,f text,expected text,n integer,subject jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; token uuid:=gen_random_uuid(); at_ms bigint;
BEGIN
 PERFORM data.lock_source(w,f);
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.workspace_id=w AND m.feature=f AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id AND data.period_binding(m)=expected
 FOR UPDATE OF m;
 IF NOT FOUND OR data.period_match(s,subject) IS NULL THEN RETURN NULL; END IF;
 IF data.period_management(s) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND p.span=n AND p.selection=subject AND p.binding=expected
     AND p.fetched_at>=s.fetched_at AND p.fetched_at>at_ms-86400000 AND p.failure IS NULL
     AND data.period_calendar(p, s.snapshot#>>'{current,period,to}') AND data.course_fits(p,s,at_ms)) THEN RETURN '"cached"'::jsonb; END IF;
 IF (s.lease IS NOT NULL AND s.attempted_at>at_ms-90000)
    OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND
     ((p.lease IS NOT NULL AND p.attempted_at>at_ms-90000) OR (p.span=n AND p.selection=subject AND p.attempted_at>at_ms-30000
       AND NOT (p.failure IS NULL AND p.fetched_at IS NOT NULL AND data.course_fits(p,s,at_ms) IS NOT TRUE))))
   THEN RETURN '"quota"'::jsonb; END IF;
 INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,lease) VALUES(s.id,n,subject,expected,at_ms,token)
   ON CONFLICT(source,span,selection) DO UPDATE SET lease=token,attempted_at=at_ms;
 RETURN jsonb_build_object('lease',token,'id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed,
    'stamp',data.period_authority(s),'through',s.snapshot#>>'{current,period,to}',
    'match',data.period_match(s,subject),'measuredAt',coalesce((s.snapshot->>'measuredThrough')::bigint,s.fetched_at),
    'goals',CASE WHEN s.provider='ga4' THEN data.goal_choice(w) END);
END $$;
CREATE OR REPLACE FUNCTION data.publish_period(w uuid,f text,expected text,n integer,subject jsonb,token uuid,stamp text,value jsonb,issue text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; at_ms bigint;
BEGIN
 PERFORM data.lock_source(w,f);
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.workspace_id=w AND m.feature=f AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id AND data.period_binding(m)=expected
 FOR UPDATE OF m;
 IF NOT FOUND OR data.period_match(s,subject) IS NULL OR stamp IS DISTINCT FROM data.period_authority(s) OR data.period_management(s) IS NOT TRUE
   THEN RETURN false; END IF;
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
  OR (value IS NOT NULL AND (value->>'kind' IS DISTINCT FROM s.snapshot->>'kind'
   OR value#>>'{current,period,to}' IS DISTINCT FROM s.snapshot#>>'{current,period,to}'))
  THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.dashboard_period SET lease=NULL,failure=issue,series=coalesce(value-'course',series),
    fetched_at=CASE WHEN value IS NOT NULL THEN at_ms ELSE fetched_at END
   WHERE source=s.id AND binding=expected AND span=n AND selection=subject AND lease=token AND attempted_at>at_ms-90000;
 IF NOT FOUND THEN RETURN false; END IF;
 IF value IS NOT NULL AND subject='{}'::jsonb THEN PERFORM data.keep_course(s.id,n,value->'course',at_ms); END IF;
 IF subject='{}'::jsonb THEN PERFORM app.changed(w); END IF;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION data.take_daily_period(source_id uuid,grant_id uuid,days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; d data.daily_report; token uuid:=gen_random_uuid(); at_ms bigint;
BEGIN
 IF data.lock_daily(source_id) IS NOT TRUE THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO s FROM data.measurement_source x WHERE x.id=source_id;
 SELECT * INTO d FROM data.daily_report x WHERE x.source=source_id;
 IF data.daily_period_open(s,d,grant_id,at_ms) IS NOT TRUE OR (s.lease IS NOT NULL AND s.attempted_at>at_ms-90000)
   OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND ((p.lease IS NOT NULL AND p.attempted_at>at_ms-90000)
     OR (p.span=days AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s) AND p.failure IS NULL AND p.fetched_at>=s.fetched_at
      AND data.course_fits(p,s,at_ms))))
   THEN RETURN NULL; END IF;
 INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,lease)
 VALUES(s.id,days,'{}'::jsonb,data.period_binding(s),at_ms,token)
 ON CONFLICT(source,span,selection) DO UPDATE SET lease=excluded.lease,attempted_at=excluded.attempted_at,binding=excluded.binding,
   fetched_at=CASE WHEN data.dashboard_period.binding=excluded.binding THEN data.dashboard_period.fetched_at END,
   series=CASE WHEN data.dashboard_period.binding=excluded.binding THEN data.dashboard_period.series END,failure=NULL;
 RETURN jsonb_build_object('lease',token,'through',s.snapshot#>>'{current,period,to}',
   'measuredAt',coalesce((s.snapshot->>'measuredThrough')::bigint,s.fetched_at),
   'goals',CASE WHEN s.provider='ga4' THEN data.goal_choice(s.workspace_id) END);
END $$;
CREATE OR REPLACE FUNCTION data.finish_daily_period(source_id uuid,grant_id uuid,token uuid,value jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; at_ms bigint; n integer;
BEGIN
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
  THEN RAISE insufficient_privilege; END IF;
 IF data.lock_daily(source_id) IS NOT TRUE OR data.continue_daily_period(source_id,grant_id,token) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO s FROM data.measurement_source x WHERE x.id=source_id;
 IF value IS NOT NULL AND (value->>'kind' IS DISTINCT FROM s.snapshot->>'kind'
   OR value#>>'{current,period,to}' IS DISTINCT FROM s.snapshot#>>'{current,period,to}') THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.dashboard_period p SET lease=NULL,failure=issue,series=coalesce(value-'course',p.series),
   fetched_at=CASE WHEN value IS NOT NULL THEN at_ms ELSE p.fetched_at END WHERE p.source=s.id AND p.lease=token RETURNING p.span INTO n;
 IF value IS NOT NULL AND n IS NOT NULL THEN PERFORM data.keep_course(s.id,n,value->'course',at_ms); END IF;
 UPDATE app.workspace a SET revision=a.revision+1 WHERE a.id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- What the page with the goals and programs read: the course of one length and the own choice.
CREATE FUNCTION data.goal_report(w uuid,n integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('source',data.measured_head(s),'key',data.period_binding(s),
  'canManage',coalesce(data.period_management(s),false),
  'choice',data.goal_choice(w),
  'labels',(SELECT coalesce(jsonb_object_agg(g.event,g.label),'{}'::jsonb) FROM data.visitor_goal g
    WHERE g.workspace_id=w AND g.label IS NOT NULL),
  'issue',(SELECT p.failure FROM data.dashboard_period p WHERE p.source=s.id AND p.span=n AND p.selection='{}'::jsonb
    AND p.binding=data.period_binding(s)),
  'period',m.series#>'{current,period}','readAt',m.fetched_at,'definition',c.definition,'reading',c.reading)
 FROM data.measured_source(w,'monitoring') s
 LEFT JOIN LATERAL (SELECT p.* FROM data.measured_periods(s) p WHERE p.span=n) m ON true
 LEFT JOIN data.visitor_course c ON c.source=m.source AND c.span=m.span AND c.read_at=m.fetched_at
 WHERE s.id IS NOT NULL
$$;
-- Adds to the own choice. Each entry names its event and what changes of it. false: too many.
CREATE FUNCTION data.save_goals(w uuid,entries jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); e jsonb; kept data.visitor_goal;
BEGIN
 PERFORM data.lock_source(w,'monitoring');
 IF data.right_among('write') IS NOT TRUE OR app.may_manage(w) IS NOT TRUE OR jsonb_typeof(entries) IS DISTINCT FROM 'array'
   THEN RAISE insufficient_privilege; END IF;
 FOR e IN SELECT jsonb_array_elements(entries) LOOP
   DELETE FROM data.visitor_goal x WHERE x.workspace_id=w AND x.event=e->>'event' RETURNING x.* INTO kept;
   IF e ? 'counts' THEN kept.counts:=(e->>'counts')::boolean; END IF;
   IF e ? 'label' THEN kept.label:=e->>'label'; END IF;
   IF kept.counts IS NOT NULL OR kept.label IS NOT NULL THEN
     INSERT INTO data.visitor_goal(workspace_id,event,counts,label,changed_at) VALUES(w,e->>'event',kept.counts,kept.label,at_ms);
   END IF;
 END LOOP;
 PERFORM app.changed(w);
 RETURN (SELECT count(*)<=300 AND count(*) FILTER (WHERE g.counts)<=50 FROM data.visitor_goal g WHERE g.workspace_id=w);
END $$;
REVOKE ALL ON FUNCTION data.goal_choice(uuid),data.course_fits(data.dashboard_period,data.measurement_source,bigint),
 data.keep_course(uuid,integer,jsonb,bigint),data.goal_report(uuid,integer),data.save_goals(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.goal_report(uuid,integer),data.save_goals(uuid,jsonb) TO cf_app;
