-- A retained snapshot still has a binding for retrying the new connection.
-- Until it succeeds, no historical call can use the previous account's data.
-- Only the manager of the bound website gets setup diagnostics. Never include a
-- source ID, provider login, account label, property or external target here.
CREATE OR REPLACE FUNCTION data.site_indicators(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_object_agg(CASE WHEN s.feature='monitoring' THEN 'traffic' ELSE 'search' END,
   jsonb_build_object('current',s.snapshot->'current','previous',s.snapshot->'previous',
     'fetchedAt',s.fetched_at,'stale',s.failure IS NOT NULL OR s.epoch<>app.config('epoch')::uuid
       OR coalesce(s.created_at>s.fetched_at,false))
   || CASE WHEN s.feature='monitoring' AND s.snapshot ? 'measuredThrough'
        THEN jsonb_build_object('measuredThrough',s.snapshot->'measuredThrough') ELSE '{}'::jsonb END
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
          FROM data.dashboard_period p WHERE p.source=s.id AND p.selection='{}'::jsonb AND p.binding=data.period_binding(s) AND p.fetched_at IS NOT NULL),'[]')) || CASE WHEN s.created_at>s.fetched_at THEN jsonb_build_object('previousAccount',true) ELSE '{}'::jsonb END)
      ELSE '{}'::jsonb END)
 FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id
 WHERE s.workspace_id=w AND w=app.module_site(s.feature,false) AND s.feature IN ('monitoring','googleSearch')
  AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
$$;

-- Old day-based windows share keys with calendar months. An old report may
-- never authorise a detail request or prevent a refresh of the right window.
CREATE FUNCTION data.period_calendar(p data.dashboard_period, cutoff text) RETURNS boolean
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.series#>>'{current,period,to}'=cutoff AND (p.series#>>'{current,period,from}')::date=
   CASE WHEN p.span IN (7,28) THEN cutoff::date+1-p.span
        ELSE ((cutoff::date+1)-make_interval(months=>CASE p.span WHEN 365 THEN 12 ELSE p.span/30 END))::date END
$$;

-- The client identifies a row in a particular authorised report, never a
-- query string or a URL. Callers hold the same source lock as for publication.
CREATE OR REPLACE FUNCTION data.period_match(s data.measurement_source, subject jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text:=subject->>'group'; idx integer; item jsonb; report jsonb; ref jsonb;
BEGIN
 IF s.fetched_at IS NULL OR s.created_at>s.fetched_at THEN RETURN NULL; END IF;
 IF subject='{}'::jsonb THEN RETURN '{}'::jsonb; END IF;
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

-- A replacement invalidates only the detail rows derived from that report.
CREATE FUNCTION data.clear_period_details() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.dashboard_period WHERE source=OLD.source AND span=OLD.span
   AND selection->'saved'=jsonb_build_object('span',OLD.span,'at',OLD.fetched_at);
 RETURN NEW;
END $$;
CREATE TRIGGER clear_period_details AFTER UPDATE OF fetched_at ON data.dashboard_period
 FOR EACH ROW WHEN (OLD.selection='{}'::jsonb AND OLD.fetched_at IS NOT NULL AND OLD.fetched_at IS DISTINCT FROM NEW.fetched_at)
 EXECUTE FUNCTION data.clear_period_details();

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
 IF NOT data.period_management(s) THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND p.span=n AND p.selection=subject AND p.binding=expected
     AND p.fetched_at>=s.fetched_at AND p.fetched_at>at_ms-86400000 AND p.failure IS NULL
     AND data.period_calendar(p, s.snapshot#>>'{current,period,to}')) THEN RETURN '"cached"'::jsonb; END IF;
 IF (s.lease IS NOT NULL AND s.attempted_at>at_ms-90000)
    OR EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=s.id AND
     ((p.lease IS NOT NULL AND p.attempted_at>at_ms-90000) OR (p.span=n AND p.selection=subject AND p.attempted_at>at_ms-30000)))
   THEN RETURN '"quota"'::jsonb; END IF;
 INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,lease) VALUES(s.id,n,subject,expected,at_ms,token)
   ON CONFLICT(source,span,selection) DO UPDATE SET lease=token,attempted_at=at_ms;
 RETURN jsonb_build_object('lease',token,'id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed,
    'stamp',data.period_authority(s),'through',s.snapshot#>>'{current,period,to}',
    'match',data.period_match(s,subject),'measuredAt',coalesce((s.snapshot->>'measuredThrough')::bigint,s.fetched_at));
END $$;
