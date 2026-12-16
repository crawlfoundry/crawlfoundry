-- Each optional permission belongs to a newly issued reader. Source ids are
-- pinned, never cascaded to a replacement connection or exposed to the client.
ALTER TABLE app.measurement_reader FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.measurement_reader TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION app.readable_measurements(w uuid)
RETURNS TABLE(feature text,source uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.name,s.id
 FROM (VALUES ('googleSearch'),('monitoring'),('visibility'),('content')) f(name)
 CROSS JOIN app.identity() a CROSS JOIN app.installation i
 JOIN app.workspace site ON site.id=w AND site.organization_id=app.config('org')::uuid
 JOIN app.organization o ON o.id=site.organization_id
 JOIN app.membership m ON m.organization_id=o.id AND m.user_id=a.actor AND m.active
 LEFT JOIN data.measurement_source s ON s.workspace_id=w AND s.feature=f.name
   AND s.organization_id=o.id AND s.customer_id=site.customer_id AND s.epoch=i.epoch
 LEFT JOIN app.measurement_reader r ON a.binding='grant:'||r.grant_id::text AND r.feature=f.name
 WHERE session_user='cf_app' AND app.permits(w,false) AND f.name=ANY(app.features())
   AND NOT f.name=ANY(i.disabled_modules||o.disabled_modules)
   AND (a.granted_site IS NULL OR (a.granted_site=w AND a.granted_org=o.id AND m.role='owner'
        AND r.grant_id IS NOT NULL AND r.source IS NOT DISTINCT FROM s.id))
   AND (f.name IN ('visibility','content') OR
     (s.created_at<=s.fetched_at AND data.period_binding(s) IS NOT NULL
      AND coalesce(s.failure,'') NOT IN ('access','mismatch','setup')
      AND (a.granted_site IS NULL OR data.daily_authority(a.actor,s,s.id) IS NOT NULL)))
$$;

CREATE FUNCTION app.measurement_features(w uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT feature FROM app.readable_measurements(w))
$$;

CREATE FUNCTION app.issue_measurement_reader(subject text,w uuid,channel text,label text,endpoint text,
 fingerprint text,request_key uuid,confirmed_domain text,market boolean,approvals jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued jsonb; chosen record; source_id uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR jsonb_typeof(approvals) IS DISTINCT FROM 'object' OR approvals='{}'::jsonb
    OR approvals-ARRAY['googleSearch','monitoring','visibility','content']<>'{}'::jsonb
 THEN RAISE insufficient_privilege; END IF;
 issued:=CASE WHEN market THEN app.issue_market_reader(subject,w,channel,label,endpoint,fingerprint,request_key,confirmed_domain)
              ELSE app.issue_reader(subject,w,channel,label,endpoint,fingerprint,request_key) END;
 IF NOT issued ? 'id' THEN RETURN issued; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND domain=confirmed_domain)
 THEN RAISE insufficient_privilege; END IF;
 FOR chosen IN SELECT * FROM jsonb_each(approvals) LOOP
   SELECT v.source INTO source_id FROM app.readable_measurements(w) v
   LEFT JOIN data.measurement_source s ON s.id=v.source
   WHERE v.feature=chosen.key AND CASE WHEN v.source IS NULL THEN chosen.value='true'::jsonb
     ELSE to_jsonb(data.period_binding(s))=chosen.value AND data.period_management(s) END;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.measurement_reader(grant_id,feature,source)
    VALUES((issued->>'id')::uuid,chosen.key,source_id);
 END LOOP;
 RETURN issued;
END $$;

CREATE FUNCTION app.reader_permissions(w uuid)
RETURNS TABLE(id uuid,kind text,client text,resource text,expires bigint,market boolean,measurements text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.*,(SELECT array_agg(m.feature ORDER BY m.feature) FROM app.measurement_reader m WHERE m.grant_id=g.id)
 FROM app.reader_scopes(w) g ORDER BY g.expires DESC,g.id
$$;

-- Only numeric totals and dated values may leave this boundary. In particular
-- ignore all query/page selections, sources, referrers and live visitor rows.
CREATE FUNCTION data.reader_metrics(f text,item jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN f='googleSearch' THEN jsonb_build_object(
   'clicks',item->'clicks','impressions',item->'impressions','position',item->'position')
 ELSE jsonb_build_object('visitors',item->'visitors','visits',item->'visits',
   'views',item->'views','bounce',item->'bounce','duration',item->'duration') END
$$;

CREATE FUNCTION data.reader_series(w uuid,f text,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; p data.dashboard_period; report jsonb; fetched bigint; current_row jsonb;
BEGIN
 IF (f IN ('googleSearch','monitoring') AND n IN (7,30,60,90,180,365,480)) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT m.* INTO s FROM app.readable_measurements(w) v JOIN data.measurement_source m ON m.id=v.source
 WHERE v.feature=f;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT d.* INTO p FROM data.dashboard_period d WHERE d.source=s.id AND d.span=n
   AND d.selection='{}'::jsonb AND d.binding=data.period_binding(s) AND d.fetched_at IS NOT NULL
   AND data.period_calendar(d,s.snapshot#>>'{current,period,to}');
 report:=coalesce(p.series,s.snapshot);
 fetched:=coalesce(p.fetched_at,s.fetched_at);
 current_row:=report->'current';
 RETURN jsonb_build_object('fetchedAt',fetched,'saved',p.fetched_at IS NOT NULL,
   'stale',s.failure IS NOT NULL OR p.failure IS NOT NULL OR fetched<s.fetched_at
      OR fetched<=extract(epoch FROM statement_timestamp())*1000-86400000,
   'partial',coalesce(report->'partial',report#>'{breakdown,partial}','false'::jsonb),
   'series',jsonb_build_object('kind',report->'kind','previous',NULL,
     'current',jsonb_build_object('period',jsonb_build_object(
       'from',current_row#>'{period,from}','to',current_row#>'{period,to}'),
       'values',data.reader_metrics(f,current_row->'values'),
       'days',(SELECT coalesce(jsonb_agg(data.reader_metrics(f,d)||jsonb_build_object('date',d->'date')
           ORDER BY idx),'[]'::jsonb)
         FROM jsonb_array_elements(current_row->'days') WITH ORDINALITY t(d,idx) WHERE idx<=550))
      || CASE WHEN current_row ? 'availableFrom'
         THEN jsonb_build_object('availableFrom',current_row->'availableFrom') ELSE '{}'::jsonb END)
     || CASE WHEN f='monitoring' AND report ? 'measuredThrough'
         THEN jsonb_build_object('measuredThrough',report->'measuredThrough') ELSE '{}'::jsonb END);
END $$;

-- Count saved records only. No prompts, answers, links, unpublished copy,
-- model names or page identifiers are accessible through this function.
CREATE FUNCTION data.reader_activity(w uuid,f text,starts bigint,ends bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (f IN ('content','visibility') AND f=ANY(app.measurement_features(w))
    AND starts>0 AND ends>=starts AND ends-starts<=490*86400000::bigint
    AND ends<=extract(epoch FROM statement_timestamp())*1000+60000) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF f='content' THEN
   RETURN (SELECT jsonb_build_object('reviews',count(*),'pages',count(DISTINCT body->>'url'),
     'lastUpdatedAt',max(updated_at)) FROM data.document
     WHERE workspace_id=w AND kind='review' AND updated_at BETWEEN starts AND ends);
 END IF;
 RETURN (SELECT jsonb_build_object('answers',count(*),'questions',count(DISTINCT d.body->>'prompt'),
   'lastObservedAt',max((d.body->>'observedAt')::bigint),
   'citingWebsite',count(*) FILTER(WHERE EXISTS(
      SELECT FROM jsonb_array_elements_text(d.body->'citations') link
      WHERE lower(split_part(link,'/',3))=site.domain OR lower(split_part(link,'/',3)) LIKE '%.'||site.domain)))
   FROM data.document d JOIN app.workspace site ON site.id=d.workspace_id
   WHERE d.workspace_id=w AND d.kind='answer' AND (d.body->>'observedAt')::bigint BETWEEN starts AND ends);
END $$;

GRANT EXECUTE ON FUNCTION app.issue_measurement_reader(text,uuid,text,text,text,text,uuid,text,boolean,jsonb),
 app.reader_permissions(uuid),app.measurement_features(uuid),data.reader_series(uuid,text,integer),
 data.reader_activity(uuid,text,bigint,bigint) TO cf_app;
