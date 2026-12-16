-- Period summaries are private to the live website and provider binding.
-- A dashboard receives an opaque key and times, never supplier identifiers.
ALTER TABLE data.dashboard_period FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.dashboard_period TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION data.period_binding(s data.measurement_source) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(s.workspace_id,s.customer_id,s.epoch,s.id,s.provider,
    s.fingerprint,s.snapshot#>>'{current,period,to}')::text,'UTF8')),'hex')
 WHERE s.provider IN ('tracking','umami','gsc','ga4','cloudflare','matomo','plausible') AND s.snapshot#>>'{current,period,to}' IS NOT NULL
$$;

CREATE FUNCTION data.clear_periods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.period_binding(OLD) IS DISTINCT FROM data.period_binding(NEW)
   THEN DELETE FROM data.dashboard_period WHERE source=OLD.id;
 ELSIF NEW.fetched_at IS DISTINCT FROM OLD.fetched_at OR
     (NEW.provider='gsc' AND NEW.snapshot IS DISTINCT FROM OLD.snapshot) THEN
   DELETE FROM data.dashboard_period WHERE source=OLD.id AND selection<>'{}'::jsonb;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_periods BEFORE UPDATE OF id,epoch,customer_id,snapshot,fetched_at,provider,fingerprint ON data.measurement_source
 FOR EACH ROW EXECUTE FUNCTION data.clear_periods();

CREATE FUNCTION data.period_management(s data.measurement_source) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.preferences(s.workspace_id)->>'canManage'='true' AND
  (s.provider NOT IN ('gsc','ga4') OR app.google_source(s.workspace_id,s.provider,s.id) IS NOT NULL),false)
$$;

CREATE OR REPLACE FUNCTION data.site_indicators(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_object_agg(CASE WHEN s.feature='monitoring' THEN 'traffic' ELSE 'search' END,
   jsonb_build_object('current',s.snapshot->'current','previous',s.snapshot->'previous',
     'fetchedAt',s.fetched_at,'stale',s.failure IS NOT NULL OR s.epoch<>app.config('epoch')::uuid)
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

-- Bind drill-downs to one row of the authenticated snapshot. A URL or search
-- term supplied by a client can never enter a provider filter.
CREATE FUNCTION data.period_match(s data.measurement_source, subject jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text:=subject->>'group'; idx integer; item jsonb;
BEGIN
 IF subject='{}'::jsonb THEN RETURN '{}'::jsonb; END IF;
 IF s.provider<>'gsc' OR s.feature<>'googleSearch' OR subject->>'snapshotAt' IS DISTINCT FROM s.fetched_at::text
    OR kind IS NULL OR kind NOT IN ('query','page','queryPage') OR coalesce(subject->>'index','')!~'^[0-9]{1,4}$'
   THEN RETURN NULL; END IF;
 idx:=(subject->>'index')::integer;
 IF subject IS DISTINCT FROM jsonb_build_object('snapshotAt',s.fetched_at,'group',kind,'index',idx) THEN RETURN NULL; END IF;
 item:=CASE WHEN kind='queryPage' THEN s.snapshot->'queryPages'->idx ELSE s.snapshot->'groups'->kind->idx END;
 IF item->>'name' IS NULL OR (kind='queryPage' AND item->>'page' IS NULL) THEN RETURN NULL; END IF;
 IF kind='queryPage' THEN RETURN jsonb_build_object('query',item->>'name','page',item->>'page'); END IF;
 RETURN jsonb_build_object(kind,item->>'name');
END $$;

CREATE FUNCTION data.read_period(w uuid,f text,expected text,n integer,subject jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'feature',f,'span',n,'key',expected,'selection',nullif(subject,'{}'::jsonb),
  'fetchedAt',p.fetched_at,'series',p.series,'issue',p.failure,
  'stale',coalesce(p.fetched_at<s.fetched_at OR p.fetched_at<=extract(epoch FROM statement_timestamp())*1000-86400000,false))
 FROM data.measurement_source s JOIN app.workspace a ON a.id=w
 LEFT JOIN data.dashboard_period p ON p.source=s.id AND p.span=n AND p.selection=subject AND p.binding=expected
 WHERE s.workspace_id=w AND s.feature=f AND s.organization_id=app.config('org')::uuid AND s.customer_id=a.customer_id
   AND s.epoch=app.config('epoch')::uuid AND w=app.module_site(f,false) AND data.period_binding(s)=expected
   AND data.period_match(s,subject) IS NOT NULL
$$;

CREATE FUNCTION data.period_authority(s data.measurement_source) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(app.config('stamp'),app.module_stamp(s.organization_id),
  app.session_digest(),s.fetched_at,s.snapshot->>'measuredThrough')::text,'UTF8')),'hex')
$$;

CREATE FUNCTION data.claim_period(w uuid,f text,expected text,n integer,subject jsonb) RETURNS jsonb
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
     AND p.fetched_at>=s.fetched_at AND p.fetched_at>at_ms-86400000 AND p.failure IS NULL) THEN RETURN '"cached"'::jsonb; END IF;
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

-- Revalidate before each outbound request, including after a long provider response.
CREATE FUNCTION data.continue_period(w uuid,f text,expected text,n integer,subject jsonb,token uuid,stamp text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
  SELECT FROM data.measurement_source s
  JOIN app.workspace a ON s.workspace_id=a.id AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
  JOIN data.dashboard_period p ON s.id=p.source AND p.binding=expected AND p.span=n AND p.selection=subject
  WHERE s.workspace_id=w AND w=app.module_site(f,false) AND s.feature=f AND s.organization_id=app.config('org')::uuid
   AND s.epoch=app.config('epoch')::uuid AND data.period_binding(s)=expected AND data.period_management(s)
   AND stamp=data.period_authority(s) AND data.period_match(s,subject) IS NOT NULL AND p.lease=token AND p.attempted_at>extract(epoch FROM statement_timestamp())*1000-90000
 )
$$;

CREATE FUNCTION data.publish_period(w uuid,f text,expected text,n integer,subject jsonb,token uuid,stamp text,value jsonb,issue text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; at_ms bigint;
BEGIN
 PERFORM data.lock_source(w,f);
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.workspace_id=w AND m.feature=f AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id AND data.period_binding(m)=expected
 FOR UPDATE OF m;
 IF NOT FOUND OR data.period_match(s,subject) IS NULL OR stamp IS DISTINCT FROM data.period_authority(s) OR NOT data.period_management(s)
   THEN RETURN false; END IF;
 IF (issue IS NULL)=(value IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
  OR (value IS NOT NULL AND (value->>'kind' IS DISTINCT FROM s.snapshot->>'kind'
   OR value#>>'{current,period,to}' IS DISTINCT FROM s.snapshot#>>'{current,period,to}'))
  THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.dashboard_period SET lease=NULL,failure=issue,series=coalesce(value,series),
    fetched_at=CASE WHEN value IS NOT NULL THEN at_ms ELSE fetched_at END
   WHERE source=s.id AND binding=expected AND span=n AND selection=subject AND lease=token AND attempted_at>at_ms-90000;
 IF NOT FOUND THEN RETURN false; END IF;
 IF subject='{}'::jsonb THEN PERFORM app.changed(w); END IF;
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.read_period(uuid,text,text,integer,jsonb),data.claim_period(uuid,text,text,integer,jsonb),
 data.continue_period(uuid,text,text,integer,jsonb,uuid,text),data.publish_period(uuid,text,text,integer,jsonb,uuid,text,jsonb,text) TO cf_app;

-- Keep a source refresh and a period measurement mutually exclusive.
CREATE OR REPLACE FUNCTION data.claim_source(w uuid,f text,source_id uuid,automatic boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_source(w,f);
 UPDATE data.measurement_source SET lease=gen_random_uuid(),attempted_at=at_ms
 WHERE workspace_id=w AND feature=f AND id=source_id
   AND organization_id=app.config('org')::uuid AND epoch=app.config('epoch')::uuid
   AND NOT EXISTS(SELECT FROM data.dashboard_period p WHERE p.source=source_id AND p.lease IS NOT NULL AND p.attempted_at>at_ms-90000)
   AND (attempted_at IS NULL OR (lease IS NULL AND NOT automatic AND received_at>attempted_at AND snapshot#>>'{current,values,views}'='0') OR (attempted_at<=(at_ms-CASE WHEN automatic THEN CASE WHEN f='monitoring' THEN 300000 ELSE 3600000 END ELSE 30000 END)
     AND (lease IS NULL OR attempted_at<=at_ms-90000)))
 RETURNING jsonb_build_object('lease',lease,'provider',provider,'target',target,'sealed',sealed) INTO result;
 RETURN result;
END $$;
