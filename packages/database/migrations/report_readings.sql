-- One reader for the figures of a report. The create dialog, connections and scheduled
-- editions read the same stored rows with the same rules. Nothing is fetched or bought here.
-- channel says how the figures leave: app, api or mcp for a request, report for an edition.
CREATE FUNCTION data.report_order(w uuid,order_id uuid,channel text,client uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE channel WHEN 'app' THEN jobs.keyword_readable(w,order_id)
  WHEN 'report' THEN billing.keyword_permitted(w,order_id,'report',client)
  ELSE billing.keyword_permitted(w,order_id,channel) END
$$;
DROP FUNCTION app.report_edition_input(uuid);
DROP FUNCTION app.report_edition_parts(uuid);
DROP FUNCTION app.report_edition_style(uuid);
DROP FUNCTION data.visibility_report(uuid,uuid,text,bigint,bigint);
DROP FUNCTION data.report_answer_origins(uuid,uuid,bigint,bigint);
DROP FUNCTION data.report_rankings(uuid,uuid,bigint,bigint);
-- The newest reading of every tracked keyword in the period. An unconfirmed loss keeps the
-- position before it.
CREATE FUNCTION data.report_rankings(w uuid,recipient uuid,lo bigint,hi bigint,channel text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('tracked',count(*),'measured',count(coalesce(p.observed_at,q.observed_at)),
   'top',count(*) FILTER(WHERE coalesce(p.position,q.position)<=10),'unconfirmed',count(q.observed_at),
   'from',min(coalesce(p.observed_at,q.observed_at)),'to',max(coalesce(p.observed_at,q.observed_at)))
 FROM data.keyword k LEFT JOIN LATERAL (
   SELECT x.observed_at,x.position FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp'
     AND (x.source<>'provider' OR data.report_order(w,x.order_id,channel,recipient))
     AND x.observed_at>=lo AND x.observed_at<hi
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL (
   SELECT held.observed_at,held.before_position AS position FROM data.rank_doubt held
   WHERE held.workspace_id=w AND held.keyword_id=k.id AND held.observed_at>=lo AND held.observed_at<hi
     AND (held.state IN ('checking','open') OR (held.state IN ('refuted','confirmed') AND held.decided_at>=hi))
     AND data.report_order(w,held.order_id,channel,recipient)
   ORDER BY held.observed_at DESC LIMIT 1) q ON true
 WHERE k.workspace_id=w AND k.tracked
$$;

-- Both measurement sources with their last report and the stored periods that fit best. The figures
-- come from the days of all of them, the tables from one report.
CREATE FUNCTION data.report_slim(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (value-ARRAY['queryPages','daily','sitemaps','byPage','events','ai'])
  ||CASE WHEN value ? 'live' THEN '{"live":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN jsonb_typeof(value->'groups')='object' THEN jsonb_build_object('groups',(
     SELECT coalesce(jsonb_object_agg(g.key,g.value),'{}'::jsonb) FROM jsonb_each(value->'groups') g
     WHERE g.key IN ('query','page','channel','referrer'))) ELSE '{}'::jsonb END
  ||CASE WHEN jsonb_typeof(value->'breakdown')='object'
     THEN jsonb_build_object('breakdown',data.report_slim(value->'breakdown')) ELSE '{}'::jsonb END
$$;
CREATE FUNCTION data.report_sources(w uuid,first date,last date,channel text,enabled text[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(m.feature,jsonb_build_object('provider',m.provider,
   'restored',m.epoch<>app.config('epoch')::uuid,'createdAt',m.created_at,'fetchedAt',m.fetched_at,
   'receivedAt',m.received_at,'failure',m.failure,'snapshot',data.report_slim(m.snapshot),
   'stored',data.measured_series(m),
   'periods',coalesce((SELECT jsonb_agg(jsonb_build_object('fetchedAt',p.fetched_at,'failure',p.failure,
       'series',data.report_slim(p.series)) ORDER BY p.n) FROM (
     SELECT x.*,row_number() OVER (ORDER BY (x.series#>>'{current,period,from}'=first::text
         AND x.series#>>'{current,period,to}'=last::text) DESC,abs(x.span-(last-first+1)),x.span) AS n
     FROM data.dashboard_period x WHERE x.source=m.id AND x.selection='{}'::jsonb
       AND x.binding=data.period_binding(m) AND x.series IS NOT NULL AND x.fetched_at IS NOT NULL) p
     WHERE p.n<=2),'[]'::jsonb))),'{}'::jsonb)
 FROM data.measurement_source m JOIN app.workspace s ON s.id=m.workspace_id
  AND s.organization_id=m.organization_id AND s.customer_id=m.customer_id
 WHERE m.workspace_id=w AND m.feature=ANY(enabled) AND m.feature IN ('monitoring','googleSearch')
  AND (channel<>'report' OR m.epoch=app.config('epoch')::uuid)
$$;

-- The competitor of the report: the chosen one or the one changed last.
CREATE FUNCTION data.report_rival(w uuid,home text,lang text,client uuid,chosen uuid,lo bigint,hi bigint,channel text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH rival AS (SELECT x.body->>'domain' AS domain,x.body->>'market' AS market FROM data.document x
   WHERE x.workspace_id=w AND x.kind='competitor' AND (chosen IS NULL OR x.id=chosen)
   ORDER BY x.updated_at DESC,x.id LIMIT 1),
 sample AS (SELECT k.id,k.normalized FROM data.keyword k JOIN rival r ON r.market=k.market
   WHERE k.workspace_id=w AND k.language=lang AND k.device='desktop' AND k.location='' AND k.removal IS NULL
     AND EXISTS(SELECT FROM data.keyword_reading x WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp'
       AND (x.source<>'provider' OR data.report_order(w,x.order_id,channel,client))
       AND x.observed_at>=lo AND x.observed_at<hi)),
 shown AS (SELECT id FROM sample ORDER BY normalized,id LIMIT 200),
 ranks AS (SELECT p.observed_at,
     (SELECT (h->>'organic')::int FROM jsonb_array_elements(p.value->'results') WITH ORDINALITY y(h,n)
      WHERE h->>'organic' IS NOT NULL AND app.report_belongs(app.report_host(h->>'url'),home) ORDER BY n LIMIT 1) AS own,
     (SELECT (h->>'organic')::int FROM jsonb_array_elements(p.value->'results') WITH ORDINALITY y(h,n)
      WHERE h->>'organic' IS NOT NULL AND app.report_belongs(app.report_host(h->>'url'),r.domain) ORDER BY n LIMIT 1) AS other
   FROM shown k CROSS JOIN rival r CROSS JOIN LATERAL (
     SELECT x.observed_at,x.value FROM data.keyword_reading x WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp'
       AND (x.source<>'provider' OR data.report_order(w,x.order_id,channel,client))
       AND x.observed_at>=lo AND x.observed_at<hi
     ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p)
 SELECT jsonb_build_object('domain',r.domain,'market',r.market,'language',lang,'total',(SELECT count(*) FROM sample),
   'rows',(SELECT coalesce(jsonb_agg(jsonb_build_object('observedAt',observed_at,'own',own,'other',other)),'[]'::jsonb) FROM ranks))
 FROM rival r WHERE NOT app.report_belongs(r.domain,home) AND NOT app.report_belongs(home,r.domain)
$$;

-- The newest answer per question, model and origin. A text only travels while it is not counted yet.
CREATE FUNCTION data.report_answers(w uuid,client uuid,lo bigint,hi bigint,channel text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('prompts',(SELECT count(*) FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt'),
  'answers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',z.id,'prompt',z.prompt,'model',z.model,'provider',z.provider,'origin',z.origin,
     'observedAt',z.observed,'mentioned',z.mentioned,'cited',z.cited)
     ||CASE WHEN z.mentioned IS NULL OR z.cited IS NULL THEN jsonb_build_object('response',z.response,'citations',z.citations,
       'brand',z.brand) ELSE '{}'::jsonb END ORDER BY z.observed DESC,z.id),'[]'::jsonb) FROM (
   SELECT DISTINCT ON (a.body->>'prompt',lower(btrim(a.body->>'model')),coalesce(c.origin,'unknown')) a.id,a.body->>'prompt' AS prompt,
     a.body->>'model' AS model,coalesce(c.origin,'unknown') AS origin,(a.body->>'observedAt')::bigint AS observed,
     c.provider,c.mentioned,c.cited,a.body->>'response' AS response,a.body->'citations' AS citations,q.body->>'brand' AS brand
   FROM data.document a JOIN data.document q ON q.workspace_id=w AND q.kind='prompt' AND q.id::text=a.body->>'prompt'
   LEFT JOIN data.visibility_answer c ON c.workspace_id=w AND c.answer=a.id
   WHERE a.workspace_id=w AND a.kind='answer' AND (a.body->>'observedAt')::bigint>=lo AND (a.body->>'observedAt')::bigint<hi
     AND (channel='app' OR billing.visibility_permitted(w,a.id,channel,CASE channel WHEN 'report' THEN client END))
     AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=c.run AND b.state<>'settled')
   ORDER BY a.body->>'prompt',lower(btrim(a.body->>'model')),coalesce(c.origin,'unknown'),(a.body->>'observedAt')::bigint DESC,a.id) z))
$$;

-- Area measurements without result addresses. Bought ones carry no permission to leave the app. A
-- point without an answer was never measured, so it counts nowhere (data.local_readings).
CREATE FUNCTION data.report_areas(w uuid,home text,lo bigint,hi bigint,channel text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',d.body->>'phrase','place',d.body#>>'{market,location}',
   'observedAt',(d.body->>'observedAt')::bigint,'newest',d.pos=1,'ranks',(SELECT coalesce(jsonb_agg(p.rank),'[]'::jsonb)
    FROM data.local_readings('areaMeasurement',d.body,d.body->>'domain') p WHERE p.checked>=3))
   ORDER BY (d.body->>'observedAt')::bigint DESC,d.id),'[]'::jsonb)
 FROM (SELECT x.id,x.body,row_number() OVER (PARTITION BY data.area_scope(x.body)
     ORDER BY (x.body->>'observedAt')::bigint DESC,x.updated_at DESC,x.id) AS pos FROM data.document x WHERE x.workspace_id=w AND x.kind='areaMeasurement' AND x.body->>'domain'=home
   AND (x.body->>'observedAt')::bigint>=lo AND (x.body->>'observedAt')::bigint<hi
   AND (channel='app' OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND x.id=ANY(r.documents)))
   ORDER BY (x.body->>'observedAt')::bigint DESC,x.id LIMIT 100) d
$$;

-- The bought lists of linking domains and link totals a report of these days can show: those of the
-- period and the state before it. app.report_channel asks the same rows before a report leaves.
CREATE FUNCTION data.report_link_pages(w uuid,first text,last text) RETURNS SETOF data.domain_observation
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS (SELECT o.* FROM app.workspace s JOIN data.domain_profile p ON p.organization_id=s.organization_id
    AND p.customer_id=s.customer_id AND p.domain=ANY(data.market_names(s.domain))
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.workspace_id=w AND o.kind='linkReport'
    AND o.module IN ('referrers','linkTotals') AND o.rival IS NULL AND o.observed_day<=last
   WHERE s.id=w)
 SELECT o.* FROM held o
 WHERE o.observed_day>=coalesce((SELECT max(b.observed_day) FROM held b WHERE b.module=o.module AND b.observed_day<first
   AND b.erased_at IS NULL AND b.compacted_at IS NULL),first)
$$;
-- The same lists the backlinks page reads (data.domain_documents): the newest of the period and the
-- one it is compared with, the last before the period or else the first inside it. A report is
-- written for a client, so bought lists only enter it where the agreement covers that.
CREATE FUNCTION data.report_links(w uuid,client uuid,first text,last text,channel text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH pages AS (SELECT o.*,coalesce(o.delivery,o.document_id) AS lid,coalesce(o.page,1) AS sheet,
    (billing.market_permitted(w,o.document_id,'report',client) AND (channel='report' OR data.market_source(w,o))) IS TRUE AS free
   FROM data.report_link_pages(w,first,last) o WHERE o.erased_at IS NULL AND o.compacted_at IS NULL),
 lists AS (SELECT p.module,p.lid,max(p.observed_day) AS day,max(p.fetched_at) AS at,count(*)::integer AS parts,sum(p.rows)::bigint AS stored,
    max(p.total) AS total,bool_and(p.free) AS free,
    CASE WHEN bool_or(p.delivery IS NOT NULL) THEN count(*)=max(p.sheet)
      AND (NOT (array_agg(p.partial ORDER BY p.sheet DESC))[1] OR coalesce(sum(p.rows)>=max(p.total),false))
     ELSE NOT bool_or(p.partial) END AS whole
   FROM pages p GROUP BY p.module,p.lid),
 newest AS (SELECT DISTINCT ON (l.module) l.* FROM lists l WHERE l.free AND l.day>=first ORDER BY l.module,l.day DESC,l.at DESC,l.lid),
 earlier AS (SELECT DISTINCT ON (l.module) l.* FROM lists l JOIN newest n ON n.module=l.module AND l.day<n.day
   WHERE l.free ORDER BY l.module,l.day<first DESC,CASE WHEN l.day<first THEN l.day END DESC,l.day,l.at DESC,l.lid)
 SELECT jsonb_build_object('held',EXISTS(SELECT FROM lists l WHERE NOT l.free AND l.day>=first),
  'documents',(SELECT coalesce(jsonb_agg(jsonb_build_object('workspace_id',w,'id',d.id,'kind',d.kind,'body',d.body,'updated_at',d.updated_at,
     'list',l.lid,'page',p.sheet,'day',l.day,'parts',l.parts,'stored',l.stored,'total',l.total,'whole',l.whole) ORDER BY l.day DESC,l.module,p.sheet),'[]'::jsonb)
   FROM (SELECT * FROM newest UNION ALL SELECT * FROM earlier) l JOIN pages p ON p.module=l.module AND p.lid=l.lid AND p.sheet<=10
   JOIN data.document d ON d.workspace_id=w AND d.id=p.document_id AND d.kind=p.kind))
$$;

-- Finished tasks with the evidence before and after. A task from somebody else's audit stays out.
CREATE FUNCTION data.report_tasks(w uuid,enabled text[],at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(u.item ORDER BY u.created_at DESC,u.id),'[]'::jsonb) FROM (SELECT * FROM (
   SELECT p.id,p.created_at,jsonb_build_object('packageId',p.id,'kind','audit','decision',p.decision,'decidedAt',p.decided_at,
     'before',app.report_audit_proof(b,b,at_ms),'after',app.report_audit_proof(f,b,at_ms)) AS item
   FROM data.work_package p
   CROSS JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) bx(b)
   LEFT JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND NOT x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) fx(f) ON true
   WHERE p.workspace_id=w AND NOT data.withheld_work(w,p.id)
     AND NOT EXISTS(SELECT FROM data.transferred_audit t WHERE t.workspace_id=w AND t.audit_id=(b).audit_id)
   UNION ALL
   SELECT p.id,p.created_at,jsonb_build_object('packageId',p.id,'kind','search','decision',p.decision,'decidedAt',p.decided_at,
     'before',data.search_proof(b,b),'after',data.search_proof(f.observation,b))
   FROM data.work_package p JOIN data.search_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   LEFT JOIN LATERAL (SELECT x AS observation FROM data.search_evidence x WHERE x.workspace_id=w
     AND x.package_id=p.id AND NOT x.baseline ORDER BY x.checked_at DESC LIMIT 1) f ON true
   WHERE p.workspace_id=w AND p.assignee IS NOT NULL AND 'googleSearch'=ANY(enabled)
     AND b.binding=(SELECT data.search_binding(m) FROM data.measurement_source m JOIN app.workspace s ON s.id=m.workspace_id
       AND s.organization_id=m.organization_id AND s.customer_id=m.customer_id
       WHERE m.workspace_id=w AND m.feature='googleSearch')
  ) t ORDER BY created_at DESC,id LIMIT 100) u
$$;

CREATE FUNCTION data.report_readings(w uuid,first date,last date,rival uuid,channel text,enabled text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.workspace; lo bigint; hi bigint; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); until text;
BEGIN
 SELECT * INTO STRICT s FROM app.workspace WHERE id=w;
 lo:=(extract(epoch FROM first::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 hi:=(extract(epoch FROM (last+1)::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 -- A report up to yesterday also knows the links of today, an edition only what was there at the
 -- end of its period.
 until:=(CASE WHEN channel='report' OR hi<at_ms-86400000 THEN last ELSE greatest(last,(statement_timestamp() AT TIME ZONE 'UTC')::date) END)::text;
 RETURN jsonb_build_object('workspaceId',w,'domain',s.domain,'modules',to_jsonb(enabled),
  'sources',data.report_sources(w,first,last,channel,enabled),
  'audit',(SELECT jsonb_build_object('auditId',a.id,'checkedAt',a.checked_at,'pagesChecked',a.pages_checked,'findingCount',a.finding_count,
      'warningCount',a.warning_count,'coverage',a.coverage,'nextAction',a.next_action,'source',a.source,'origin',s.origin,
      'stats',(SELECT jsonb_object_agg(k,v) FROM jsonb_each(a.stats) x(k,v) WHERE k IN ('checked','errors','affected','levels','rules')))
      ||CASE WHEN j.public_https_approval_id IS NOT NULL THEN jsonb_build_object('publicHttps',true) ELSE '{}'::jsonb END
      ||CASE WHEN a.source='http' AND j.input ? 'render' THEN jsonb_build_object('renderFallback',true) ELSE '{}'::jsonb END
    FROM data.audit a LEFT JOIN jobs.operation j ON j.workspace_id=w AND j.id=a.operation_id
    WHERE a.workspace_id=w AND a.domain=s.domain AND a.source<>'sample' AND a.checked_at>=lo AND a.checked_at<hi
      AND NOT EXISTS(SELECT FROM data.transferred_audit t WHERE t.workspace_id=w AND t.audit_id=a.id)
    ORDER BY a.checked_at DESC,a.revision DESC LIMIT 1),
  'keywords',CASE WHEN 'keywords'=ANY(enabled) THEN data.report_rankings(w,s.customer_id,lo,hi,channel) END,
  'rival',CASE WHEN enabled @> ARRAY['competition','keywords']
    THEN data.report_rival(w,s.domain,s.language,s.customer_id,rival,lo,hi,channel) END,
  -- An imported list. A complete one wins over a partial one of the same day.
  'links',CASE WHEN 'backlinks'=ANY(enabled) THEN (SELECT x.body FROM data.document x WHERE x.workspace_id=w AND x.kind='links'
      AND x.body->>'domain'=s.domain AND x.body->>'date'<=until
    ORDER BY x.body->>'date' DESC,(x.body->>'partial')::boolean,x.updated_at DESC,x.id LIMIT 1) END,
  'linkLists',CASE WHEN 'backlinks'=ANY(enabled) THEN data.report_links(w,s.customer_id,first::text,until,channel) END,
  'visibility',CASE WHEN 'visibility'=ANY(enabled) THEN data.report_answers(w,s.customer_id,lo,hi,channel) END,
  'areas',CASE WHEN 'keywords'=ANY(enabled) THEN data.report_areas(w,s.domain,lo,hi,channel) ELSE '[]'::jsonb END,
  'impact',CASE WHEN 'googleSearch'=ANY(enabled) THEN data.report_impact(w,lo,hi) ELSE '[]'::jsonb END,
  'work',data.report_tasks(w,enabled,at_ms));
END $$;
REVOKE ALL ON FUNCTION data.report_order(uuid,uuid,text,uuid),data.report_rankings(uuid,uuid,bigint,bigint,text),
 data.report_slim(jsonb),data.report_sources(uuid,date,date,text,text[]),data.report_rival(uuid,text,text,uuid,uuid,bigint,bigint,text),
 data.report_answers(uuid,uuid,bigint,bigint,text),data.report_areas(uuid,text,bigint,bigint,text),
 data.report_link_pages(uuid,text,text),data.report_links(uuid,uuid,text,text,text),
 data.report_tasks(uuid,text[],bigint),data.report_readings(uuid,date,date,uuid,text,text[]) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A person or a connection that may read reports. Every other area answers for itself.
CREATE FUNCTION app.report_readings(w uuid,first date,last date,rival uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('reports',false) THEN RAISE insufficient_privilege; END IF;
 IF (last-first BETWEEN 0 AND 540) IS NOT TRUE THEN RAISE invalid_parameter_value; END IF;
 RETURN data.report_readings(w,first,last,rival,
  CASE app.config('credential')::jsonb->>'kind' WHEN 'session' THEN 'app' ELSE app.config('credential')::jsonb->>'kind' END,
  ARRAY(SELECT f FROM unnest(app.features()) f WHERE app.module_site(f,false)=w));
END $$;
REVOKE ALL ON FUNCTION app.report_readings(uuid,date,date,uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.report_readings(uuid,date,date,uuid) TO cf_app;

-- The edition the worker is issuing right now. Its transaction names it, SQL checks it again.
CREATE FUNCTION app.report_edition_target() RETURNS app.report_schedule
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r FROM app.report_edition e JOIN app.report_schedule r ON r.id=e.schedule_id
 WHERE session_user='cf_worker' AND app.ready() AND pg_input_is_valid(app.config('report_edition'),'uuid')
  AND e.delivery=app.config('report_edition')::uuid AND e.state='pending' AND app.report_schedule_valid(r)
$$;
CREATE FUNCTION app.report_modules(team uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(i.disabled_modules||o.disabled_modules))
 FROM app.installation i CROSS JOIN app.organization o WHERE o.id=team
$$;
CREATE FUNCTION app.report_edition_read(message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; d data.document; b app.report_brand; enabled text[];
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message FOR UPDATE;
 IF NOT FOUND OR e.state<>'pending' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id FOR SHARE;
 IF NOT app.report_schedule_valid(r) THEN
   UPDATE app.report_edition SET state='skipped',finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE delivery=message;
   RETURN NULL;
 END IF;
 PERFORM set_config('cf.report_edition',message::text,true);
 SELECT * INTO STRICT d FROM data.document WHERE workspace_id=r.workspace_id AND id=r.document_id AND kind='report';
 SELECT * INTO b FROM app.report_brand x WHERE x.organization_id=r.organization_id
   AND (x.workspace_id=r.workspace_id OR x.workspace_id IS NULL) ORDER BY x.workspace_id IS NULL LIMIT 1;
 enabled:=app.report_modules(r.organization_id);
 RETURN jsonb_build_object('cadence',r.cadence,'title',d.title,
  'period',jsonb_build_object('from',e.period_from::text,'to',e.period_to::text),
  'template',(d.body-ARRAY['period','brand'])||jsonb_build_object('sections',(SELECT coalesce(jsonb_agg(
     jsonb_strip_nulls(jsonb_build_object('chapter',x->'chapter','part',x->'part','heading',x->'heading')) ORDER BY i),'[]'::jsonb)
     FROM jsonb_array_elements(d.body->'sections') WITH ORDINALITY t(x,i))),
  'brand',b.settings,
  'readings',data.report_readings(r.workspace_id,e.period_from,e.period_to,NULL,'report',enabled));
END $$;
REVOKE ALL ON FUNCTION app.report_edition_target(),app.report_modules(uuid),app.report_edition_read(uuid) FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION app.report_edition_read(uuid) TO cf_worker;

-- The ranking details of an edition come from the same queries as the rankings pages. The worker
-- sees them only while it issues a valid edition, only for that website, and bought positions only
-- when every purchase behind them may leave in a report to this customer.
CREATE FUNCTION app.report_site(feature text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.workspace_id FROM app.report_edition_target() r
 WHERE r.id IS NOT NULL AND feature=ANY(app.report_modules(r.organization_id))
$$;
CREATE FUNCTION app.report_profile() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(o.organization_id,o.customer_id,app.config('epoch')::uuid,
   o.scope_key,o.channel)::text,'UTF8')),'hex')
 FROM (SELECT j.organization_id,j.customer_id,j.scope_key,j.plan#>>'{quote,channel}' AS channel,max(j.settled_at) AS settled,
    bool_and(billing.keyword_permitted(j.workspace_id,j.id,'report',r.customer_id)) AS allowed
   FROM app.report_edition_target() r JOIN jobs.keyword_order j ON j.workspace_id=r.workspace_id
     AND j.organization_id=r.organization_id AND j.customer_id=r.customer_id AND j.epoch=r.epoch
   WHERE j.plan#>>'{quote,kind}' IN ('serp','tracking') AND (j.state IN ('completed','partial','unresolved')
     OR EXISTS(SELECT FROM app.system_event v WHERE v.event='keyword_redelivered' AND v.target=j.id))
   GROUP BY 1,2,3,4 ORDER BY 5 DESC NULLS LAST LIMIT 1) o
 WHERE o.allowed
$$;
REVOKE ALL ON FUNCTION app.report_site(text),app.report_profile() FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION app.report_site(text),app.report_profile() TO cf_worker;
DO $$ DECLARE t text; own text; BEGIN
 FOR t,own IN SELECT * FROM (VALUES ('keyword',''),('competitor',''),('rank_point','profile'),('rank_latest','profile'),
   ('rank_hit','profile'),('rank_feature_hit','profile'),('rank_step','profile'),('rank_shift','view'),('rank_doubt','profile')) v LOOP
  EXECUTE format('GRANT SELECT ON data.%I TO cf_worker',t);
  EXECUTE format('CREATE POLICY report_edition ON data.%I FOR SELECT TO cf_worker USING (workspace_id=(SELECT app.report_site(''keywords''))%s)',
   t,CASE WHEN own='' THEN '' ELSE format(' AND (%1$I='''' OR %1$I=(SELECT app.report_profile()))',own) END);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.rank_ctr(integer),data.rank_page(text),data.rank_host(text),data.rank_is_own(text,text),
 data.rank_status(integer,integer,integer,integer,boolean),data.rank_measuring(uuid) TO cf_worker;
