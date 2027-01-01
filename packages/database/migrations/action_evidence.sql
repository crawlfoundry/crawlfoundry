-- Preserve the installed readers, including channel and transfer checks.
CREATE FUNCTION data.action_rank(w uuid,word uuid)
RETURNS TABLE(observed_at bigint,"position" smallint,landing text,depth smallint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH latest AS (
   SELECT l.* FROM data.rank_latest l WHERE l.workspace_id=w AND l.keyword_id=word
     AND (l.profile='' OR l.profile=data.rank_profile())
   ORDER BY l.observed_at DESC,l.profile DESC LIMIT 1
 )
 SELECT l.observed_at,l."position",data.data_page(current_row.landing),l.depth FROM latest l
 JOIN data.rank_point p ON p.workspace_id=w AND p.keyword_id=word AND p.profile=l.profile AND p.day=l.day
   AND p.observed_at=l.observed_at
 JOIN data.keyword_reading current_row ON current_row.workspace_id=w AND current_row.keyword_id=word
   AND current_row.profile=l.profile AND current_row.kind='serp' AND current_row.observed_at=l.observed_at
   AND ((current_row.order_id IS NULL AND current_row.source<>'provider' AND l.profile='')
     OR (l.profile<>'' AND current_row.order_id IS NOT NULL AND jobs.keyword_readable(w,current_row.order_id)))
 WHERE NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=word
   AND d.profile=l.profile AND d.observed_at>=l.observed_at AND d.state IN ('checking','open','shallow'))
 AND ((l."position" IS NULL AND (l.prev_day IS NULL OR l.depth>=l.prev_depth))
   OR (l.profile='' AND l.prev_day IS NULL)
   OR (l."position" IS NOT NULL AND l.prev_position IS NOT NULL AND l.prev_depth IS NOT NULL
     AND least(l.prev_depth,l.depth)>=greatest(l.prev_position,l."position") AND abs(l.prev_position-l."position")<=3
     AND l.day-l.prev_day<=31 AND EXISTS(SELECT FROM data.rank_point prior
       WHERE prior.workspace_id=w AND prior.keyword_id=word AND prior.profile=l.profile AND prior.day=l.prev_day
       AND prior.url=p.url AND EXISTS(SELECT FROM data.keyword_reading k
         WHERE k.workspace_id=w AND k.keyword_id=word AND k.profile=l.profile AND k.kind='serp'
           AND k.observed_at=prior.observed_at AND ((k.order_id IS NULL AND k.source<>'provider' AND k.profile='')
             OR (k.profile<>'' AND k.order_id IS NOT NULL AND jobs.keyword_readable(w,k.order_id)))))))
$$;
REVOKE ALL ON FUNCTION data.action_rank(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.action_complete(a data.audit,input jsonb,moment bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(a.coverage='complete' AND a.pages_checked<a.page_limit
   AND NOT data.subset_run(a.source,a.coverage,a.interrupted,input)
   AND a.checked_at BETWEEN moment-2592000000 AND moment,false)
$$;
REVOKE ALL ON FUNCTION data.action_complete(data.audit,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Keep the market reader separate. It includes the source and account filters of this installation.
DO $split$
DECLARE body text; a text:=$a$(SELECT 'market',data.data_fingerprint$a$;
 b text:=$b$(SELECT 'spam',data.data_fingerprint$b$; part text;
BEGIN
 body:=pg_get_functiondef('data.data_candidates(uuid,text,bigint)'::regprocedure);
 IF cardinality(string_to_array(body,a))<>2 OR cardinality(string_to_array(body,b))<>2
   THEN RAISE EXCEPTION 'Unexpected market reader'; END IF;
 part:=a||split_part(split_part(body,a,2),b,1);
 IF right(btrim(part,E' \n\r\t'),9)<>'UNION ALL'
   OR cardinality(string_to_array(part,'m.n<=5'))<>2
   OR cardinality(string_to_array(part,'m.signal,m.n LIMIT 20'))<>2
   OR cardinality(string_to_array(part,'m.checked,m.snapshot'))<>2
   THEN RAISE EXCEPTION 'Missing market boundary'; END IF;
 EXECUTE format($fn$CREATE FUNCTION data.action_market(w uuid,moment bigint)
 RETURNS TABLE(source text,fingerprint text,keyword_id uuid,document_id uuid,checked_at bigint,snapshot jsonb)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS %L$fn$,
 replace(replace(replace(left(btrim(part,E' \n\r\t'),-9),'m.n<=5','m.n<=100'),'m.signal,m.n LIMIT 20','m.signal,m.n LIMIT 400'),
   'm.checked,m.snapshot','m.checked,m.snapshot-''traffic'''));
 REVOKE ALL ON FUNCTION data.action_market(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;
 EXECUTE replace(body,part,'SELECT * FROM data.action_market(w,moment) UNION ALL ');
END $split$;
DO $patch$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('data.data_candidates(uuid,text,bigint)',
  $a$(SELECT x.observed_at,x.position,x.landing FROM data.keyword_reading x
    WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
    ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r$a$,
  $b$data.action_rank(w,k.id) r$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',
  $a$(SELECT x.observed_at,x.position,x.landing,x.depth FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r$a$,
  $b$(SELECT x.observed_at,x.position,x.landing,x.depth,x.profile FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND (x.profile='' OR x.profile=data.rank_profile())
     AND ((x.order_id IS NULL AND x.source<>'provider' AND x.profile='')
       OR (x.profile<>'' AND x.order_id IS NOT NULL AND jobs.keyword_readable(w,x.order_id)))
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',
  $a$r.depth>=(b.snapshot->>'position')::int$a$,
  $b$r.depth>=(b.snapshot->>'position')::int AND EXISTS(
     SELECT FROM data.keyword_reading prior WHERE prior.workspace_id=w AND prior.keyword_id=b.keyword_id
       AND prior.kind='serp' AND prior.profile=r.profile AND prior.observed_at=b.checked_at AND prior.depth<=r.depth
       AND ((prior.order_id IS NULL AND prior.profile='' AND prior.source<>'provider') OR
         (prior.profile=data.rank_profile() AND prior.order_id IS NOT NULL AND jobs.keyword_readable(w,prior.order_id))))$b$),
 ('data.finding_shared(uuid,text,uuid,uuid,bigint)',
  $a$r.profile='' AND r.observed_at=moment$a$,
  $b$(r.profile='' OR r.profile=data.rank_profile()) AND r.observed_at=moment$b$),
 ('data.data_candidates(uuid,text,bigint)','k.normalized,k.id LIMIT 10','k.normalized,k.id LIMIT 200'),
 ('data.data_candidates(uuid,text,bigint)',
  $a$AND x.body#>>'{report,type}'='gap'$a$,
  $b$AND x.body#>>'{report,type}'='gap' AND data.market_readable(x) AND EXISTS (SELECT FROM app.workspace a WHERE a.id=w
   AND upper(x.body#>>'{market,market}')=upper(a.market) AND x.body#>>'{market,language}'=a.language)$b$),
 ('data.data_candidates(uuid,text,bigint)',
  $a$(g->>'position')::int,g->>'phrase' LIMIT 10$a$,
  $b$(g->>'position')::int,g->>'phrase',d.id LIMIT 500$b$),
 ('data.data_candidates(uuid,text,bigint)',
  $a$e.key LIMIT 5)$a$,
  $b$e.key LIMIT 100)$b$),
 ('data.data_candidates(uuid,text,bigint)',
  $a$AND x.body#>>'{report,type}'='linkPages'$a$,
  $b$AND x.body#>>'{report,type}'='linkPages' AND data.market_readable(x)$b$),
 ('data.derive_data_work(uuid,text[])',
  $a$PERFORM data.lock_site(w);$a$,
  $b$IF coalesce(cardinality(refs),0) NOT BETWEEN 1 AND 200 OR array_position(refs,NULL) IS NOT NULL
       OR (SELECT count(DISTINCT value) FROM unnest(refs) value WHERE value ~ '^[0-9a-f]{64}$')<>cardinality(refs)
     THEN RAISE check_violation; END IF;
 PERFORM data.lock_site(w);$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',
  $a$AND x.body#>>'{report,type}'='gap'$a$,
  $b$AND x.body#>>'{report,type}'='gap' AND data.market_readable(x)$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',
  $a$AND x.body#>>'{report,type}'='linkPages'$a$,
  $b$AND x.body#>>'{report,type}'='linkPages' AND data.market_readable(x)$b$),
 ('data.store_content_scores(uuid,integer,jsonb)',
  $a$part:=data.subset_run(r.source,r.coverage,r.interrupted,j.input);$a$,
  $b$part:=r.pages_checked>=r.page_limit OR data.subset_run(r.source,r.coverage,r.interrupted,j.input);$b$),
 ('data.content_basis(uuid)',
  $a$data.subset_run(a.source,a.coverage,a.interrupted,j.input),$a$,
  $b$data.action_complete(a,j.input,billing.now_ms()) DESC,
  data.subset_run(a.source,'complete',a.interrupted,j.input),$b$),
 ('data.content_pages(uuid,uuid)',
  $a$'title',p.facts->'title'$a$,
  $b$'title',p.facts->'title','heading',p.facts->'heading'$b$)
 ) changes(routine,marker,replacement) LOOP
   body:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $patch$;

-- Partial crawls cannot discard the retained text of the last full run.
CREATE OR REPLACE FUNCTION data.subset_run(source text,coverage text,interrupted boolean,input jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coverage='partial' OR interrupted OR coalesce(input ?| ARRAY['packageId','urls'],false)
$$;

CREATE FUNCTION jobs.previous_response(op uuid,gen integer,paths text[])
RETURNS TABLE(path text,ms integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO STRICT j FROM jobs.operation x JOIN app.workspace s ON s.id=x.workspace_id
  AND s.organization_id=x.organization_id AND s.customer_id IS NOT DISTINCT FROM x.customer_id
 WHERE x.id=op AND x.generation=gen AND x.status='running' AND cardinality(paths)<=(x.input->>'pageLimit')::integer;
 RETURN QUERY
 SELECT DISTINCT ON (u.path) u.path,(p.facts#>>'{technical,response,ttfb}')::int
 FROM data.url_ref u JOIN data.audit_page p ON p.workspace_id=j.workspace_id AND p.url_id=u.id
 JOIN data.audit a ON a.workspace_id=j.workspace_id AND a.id=p.audit_id
 JOIN jobs.operation prev ON prev.workspace_id=j.workspace_id AND prev.id=a.operation_id AND prev.status='completed'
   AND prev.customer_id IS NOT DISTINCT FROM j.customer_id AND prev.organization_id=j.organization_id
 WHERE u.workspace_id=j.workspace_id AND u.host=0 AND u.path=ANY(paths) AND a.source='http'
   AND a.checked_at>billing.now_ms()-2592000000 AND p.facts#>>'{technical,response,ttfb}' IS NOT NULL
 ORDER BY u.path,a.checked_at DESC,a.revision DESC;
END $$;
REVOKE ALL ON FUNCTION jobs.previous_response(uuid,integer,text[]) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.previous_response(uuid,integer,text[]) TO cf_worker;

CREATE FUNCTION data.action_words(phrase text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.rank_fold(lower(normalize(phrase,NFKC) COLLATE pg_unicode_fast))
$$;

CREATE FUNCTION data.action_stem(word text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN length(word)>=5 THEN regexp_replace(word,'(en|[ens])$','') ELSE word END
$$;

CREATE FUNCTION data.action_unverified(rule text,version integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 -- Accessible heading names also affect word counts, fingerprints and error templates.
 SELECT NOT coalesce(version=16 OR (version=15 AND rule NOT IN (
   'heading_missing','heading_multiple','heading_duplicate','title_heading_same',
   'content_duplicate','content_short','content_thin','content_script_only','link_body_missing',
   'soft_404','rendered_content_delta','device_content_delta',
   'external_link_broken','response_slow','response_very_slow')),false)
$$;
REVOKE ALL ON FUNCTION data.action_unverified(text,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.action_unverified(text,integer) TO cf_app;

CREATE FUNCTION data.action_search(report jsonb,sections text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (report->>'partial'='false' OR report->>'totals'='direct')
   AND NOT coalesce((report->'limited') ?| sections,false)
   AND NOT coalesce((report->'unavailable') ?| sections,false)
$$;
REVOKE ALL ON FUNCTION data.action_words(text),data.action_stem(text),data.action_search(jsonb,text[])
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION data.action_subject(f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE f->>'source'
   WHEN 'spam' THEN 'review-links'
   WHEN 'gap' THEN 'gap:'||(SELECT string_agg(DISTINCT term, ' ' ORDER BY term) FROM (
     SELECT (CASE WHEN length(word)>=4 THEN regexp_replace(word,'s$','') ELSE word END) COLLATE "C" AS term
     FROM unnest(string_to_array(data.action_words(f->>'keyword'),' ')) word) words)
   WHEN 'comparison' THEN 'question:'||data.rank_fold(lower(f->>'question' COLLATE pg_unicode_fast))||
     coalesce(':'||coalesce(nullif(regexp_replace(f->>'url','^https?://[^/]+',''),''),'/'),'')
   ELSE CASE f->>'source' WHEN 'link' THEN 'restore' WHEN 'study' THEN f->>'strategy'
     WHEN 'answer_lab' THEN f->>'gap' ELSE 'improve' END||':'||
     coalesce(nullif(regexp_replace(f->>'url','^https?://[^/]+',''),''),'/') END
$$;

-- Evaluate the stored fact itself, independently of the size of the candidate window.
CREATE FUNCTION data.action_problem(w uuid,f jsonb,observed bigint,moment bigint)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text:=f->>'source'; site app.workspace;
BEGIN
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 IF observed>moment OR observed<moment-2592000000 THEN RETURN 'stale'; END IF;
 IF kind='spam' THEN
   IF (f->>'spam')::int<80 OR (f->>'links')::bigint<10 THEN RETURN 'small_sample'; END IF;
   RETURN NULL;
 END IF;
 IF kind='gap' THEN
   IF coalesce((f->>'volume')::bigint,0)=0 OR (f->>'position')::int>10 THEN RETURN 'small_sample'; END IF;
   IF NOT EXISTS(SELECT FROM data.competitor c WHERE c.workspace_id=w AND c.state='confirmed'
     AND c.host=ANY(data.market_names(f->>'rival'))) THEN RETURN 'platform'; END IF;
   RETURN NULL;
 END IF;
 IF split_part(f->>'url','/',3)<>ALL(data.market_names(site.domain)) THEN RETURN 'foreign'; END IF;
 IF kind='market' AND f->>'signal'='authority' AND coalesce((f->>'volume')::bigint,0)<100
   THEN RETURN 'wrong_action'; END IF;
 IF kind='link' AND (f->>'status')::int NOT IN (404,410) THEN RETURN 'unverified'; END IF;
 RETURN NULL;
END $$;

-- Everything a new reading can settle about the open tasks of one website. Pages, topics and
-- searches are read once for all tasks, a large website would repeat them for each of them.
CREATE FUNCTION data.action_reviews(w uuid,moment bigint) RETURNS TABLE(task uuid,reason text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH site AS MATERIALIZED (SELECT * FROM app.workspace WHERE id=w),
 todo AS MATERIALIZED (
   SELECT p.id,b.snapshot AS f,b.snapshot->>'source' AS kind,b.checked_at AS observed,
     coalesce(nullif(regexp_replace(b.snapshot->>'url','^https?://[^/]+',''),''),'/') AS page,
     data.action_words(b.snapshot->>'keyword') AS word,
     data.action_problem(w,b.snapshot,b.checked_at,moment) AS problem,
     data.action_subject(b.snapshot) AS subject,p.assignee,p.priority,p.created_at
   FROM data.work_package p JOIN data.data_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   WHERE p.workspace_id=w AND p.decision IS NULL AND p.received_audit_id IS NULL
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.package_id=p.id AND d.revoked_at IS NULL)
 ), runs AS MATERIALIZED (
   SELECT a.id,a.checked_at,a.revision,data.action_complete(a,j.input,moment) AS complete,
     data.subset_run(a.source,'complete',a.interrupted,j.input) AS subset FROM site s
   JOIN data.audit a ON a.workspace_id=w AND a.source IN ('http','rendered')
   JOIN jobs.operation j ON j.workspace_id=w AND j.id=a.operation_id AND j.organization_id=s.organization_id
     AND j.customer_id IS NOT DISTINCT FROM s.customer_id AND j.status='completed'
 ), newest AS MATERIALIZED (
   SELECT r.id,r.checked_at FROM runs r ORDER BY r.checked_at DESC,r.revision DESC LIMIT 1
 ), basis AS MATERIALIZED (
   SELECT r.id FROM runs r WHERE r.checked_at BETWEEN moment-2592000000 AND moment
   ORDER BY r.complete DESC,r.subset,r.checked_at DESC,r.revision DESC LIMIT 1
 ), pages AS MATERIALIZED (
   SELECT p.audit_id,u.path,p.status,x.title,x.heading,x.noindex,x.relations->'redirects' AS redirects,
     (p.facts->>'canonicals')::int<=1 AND coalesce(p.facts#>>'{technical,canonical}','none') IN ('none','self') AS eligible
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id AND u.host=0
   CROSS JOIN LATERAL jsonb_to_record(p.facts) AS x(title text,heading text,noindex text,relations jsonb)
   WHERE p.workspace_id=w AND (p.audit_id=(SELECT id FROM newest) OR p.audit_id=(SELECT id FROM basis))
     AND EXISTS(SELECT FROM todo WHERE kind<>'spam')
 ), wanted AS MATERIALIZED (
   SELECT x.id,x.kind,x.page,x.term,count(*) OVER (PARTITION BY x.id) AS size FROM (
     SELECT DISTINCT t.id,t.kind,t.page,data.action_stem(term) AS term FROM todo t CROSS JOIN LATERAL unnest(string_to_array(t.word,' ')) term
     WHERE t.kind IN ('gap','market') AND length(term)>=3
       AND term NOT IN ('und','mit','fuer','von','die','der','das','den','des','ein','eine','auf','the','for','and',
         'with','from','www','html','index','online','shop','service','seite','page','home','info','best','beste',
         'kaufen','buy','kostenlos','free')) x
 ), topics AS MATERIALIZED (
   SELECT row_number() OVER () AS n,x.topic,x.path FROM (
     SELECT k.words AS topic,NULL::text AS path FROM data.knowledge_entries(w,true,NULL) k
     WHERE k.state='confirmed' AND NOT k.gone AND k.area IN ('offer','products_prices','questions')
     UNION ALL
     SELECT concat_ws(' ',p.path,p.title,p.heading),p.path FROM pages p JOIN basis ON basis.id=p.audit_id
     WHERE p.status=200 AND p.eligible AND p.noindex='false') x
 ), tokens AS MATERIALIZED (
   SELECT t.n,t.path,word FROM topics t
   CROSS JOIN LATERAL unnest(string_to_array(data.action_words(t.topic),' ')) word WHERE EXISTS(SELECT FROM wanted)
 -- Pages share most of their words. Each one is reduced once.
 ), stems AS MATERIALIZED (
   SELECT x.word,x.term FROM (SELECT d.word,data.action_stem(d.word) AS term
     FROM (SELECT DISTINCT t.word FROM tokens t) d) x WHERE x.term IN (SELECT wanted.term FROM wanted)
 ), spoken AS MATERIALIZED (
   SELECT DISTINCT t.n,t.path,x.term FROM tokens t JOIN stems x ON x.word=t.word
 ), related AS MATERIALIZED (
   SELECT DISTINCT x.id FROM (SELECT d.id FROM wanted d JOIN spoken s ON s.term=d.term
     WHERE d.size>=2 AND (d.kind='gap' OR s.path=d.page)
     GROUP BY d.id,s.n,d.size HAVING count(*)=d.size) x
 ), stops AS MATERIALIZED (
   SELECT p.path AS page,p.path,p.status,p.noindex FROM pages p JOIN newest ON newest.id=p.audit_id
   UNION ALL
   SELECT hop->>'path',p.path,p.status,p.noindex FROM pages p JOIN newest ON newest.id=p.audit_id
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.redirects)='array' THEN p.redirects END) hop
 ), landed AS MATERIALIZED (
   SELECT DISTINCT ON (t.id) t.id,x.path<>t.page OR CASE WHEN t.kind='link' THEN x.status<>(t.f->>'status')::int
     ELSE x.status<>200 OR x.noindex IS NOT DISTINCT FROM 'true' END AS changed
   FROM todo t JOIN newest a ON a.checked_at>=t.observed AND data.expiry(a.checked_at)>moment
   JOIN stops x ON x.page=t.page
   ORDER BY t.id,(x.path=t.page) DESC,x.path
 ), searches AS MATERIALIZED (
   SELECT m.fetched_at,m.snapshot->'queryPages' AS pairs FROM site s JOIN data.measurement_source m ON m.workspace_id=w
     AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id
   WHERE m.feature='googleSearch' AND m.provider='gsc' AND m.fetched_at>=m.created_at
     AND m.fetched_at BETWEEN moment-86400000 AND moment AND m.failure IS NULL
     AND data.action_search(m.snapshot,ARRAY['queryPage']) AND data.search_binding(m) IS NOT NULL
 ), pairs AS MATERIALIZED (
   SELECT item->>'page' AS url,data.action_words(item->>'name') AS word,
     (item->>'impressions')::bigint AS impressions,(item->>'clicks')::bigint AS clicks,(item->>'position')::numeric AS pos
   FROM searches CROSS JOIN LATERAL jsonb_array_elements(searches.pairs) item
 ), found AS MATERIALIZED (
   SELECT t.id,count(x.url) AS n,max(x.impressions) AS impressions,max(x.clicks) AS clicks,max(x.pos) AS pos
   FROM todo t JOIN searches s ON s.fetched_at>=t.observed
   LEFT JOIN pairs x ON x.url=t.f->>'url' AND x.word=t.word
   WHERE t.kind IN ('market','ranking') GROUP BY t.id
 ), assessed AS (
   SELECT t.*,CASE WHEN t.problem='stale' THEN t.problem
     WHEN t.kind='gap' AND (t.f->>'keyword' ~* '\m(login|kontakt|contact|telefon|adresse|maps|öffnungszeiten|near me|in der nähe)\M'
       OR t.f->>'rival' ~* '(^|[.-])(branchenbuch|verzeichnis|directory|portal|plattform|platform)([.-]|$)'
       OR r.id IS NULL) THEN 'topic'
     WHEN t.problem IS NOT NULL OR t.kind IN ('spam','gap') THEN t.problem
     WHEN t.kind='market' AND r.id IS NULL AND EXISTS(SELECT FROM basis) THEN 'topic'
     WHEN l.changed THEN 'page_changed'
     WHEN t.kind NOT IN ('market','ranking') THEN NULL
     WHEN q.id IS NOT NULL THEN CASE
       WHEN q.n<>1 OR q.impressions<30 OR q.pos IS NULL OR q.pos NOT BETWEEN 4 AND 20 THEN 'small_sample'
       WHEN t.kind='market' AND q.pos<=10 AND q.clicks=0 THEN 'no_clicks' END
     WHEN t.f->>'signal'='feature' AND NOT EXISTS(SELECT FROM site s JOIN data.measurement_source m ON m.workspace_id=w
         AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id
         WHERE m.feature='googleSearch' AND m.provider='gsc') THEN 'search_unknown' END AS reason
   FROM todo t LEFT JOIN related r ON r.id=t.id LEFT JOIN landed l ON l.id=t.id LEFT JOIN found q ON q.id=t.id
 ), numbered AS (
   SELECT a.id,a.reason,row_number() OVER (PARTITION BY a.subject,a.reason IS NULL
     ORDER BY a.assignee IS NOT NULL DESC,a.priority='high' DESC,
       CASE WHEN a.kind='gap' THEN (a.f->>'volume')::bigint END DESC NULLS LAST,a.created_at,a.id) AS part
   FROM assessed a
 )
 SELECT x.id,CASE WHEN x.reason IS NULL AND x.part>1 THEN 'duplicate' ELSE x.reason END
 FROM numbered x ORDER BY x.id
$$;

-- Task readers stay in the actions area. Recheck the separate content grant.
CREATE FUNCTION data.action_content(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.lends(w,'content') AND (app.module_site('content',false)=w OR
   (app.channel() IN ('api','mcp') AND app.grant_reads(w,NULL,'content')
    AND jobs.schedule_module_enabled(app.config('org')::uuid,'content',w)))
$$;
REVOKE ALL ON FUNCTION data.action_content(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A gap snapshot always names the rival. Only a system brief can supply the own page.
CREATE FUNCTION data.action_target(w uuid,task uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (data.impact_pages(w,ARRAY[x->>'url']))[1] FROM data.work_brief v
 CROSS JOIN LATERAL jsonb_array_elements(v.body->'evidence') x
 WHERE v.workspace_id=w AND v.package_id=task AND v.version=1 AND v.actor='system'
   AND x->>'source'='content' AND x->>'ref'='targetPage' AND data.action_content(w) LIMIT 1
$$;
REVOKE ALL ON FUNCTION data.action_target(uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Existing work is grouped by the action and the destination, even for old fingerprints.
CREATE FUNCTION data.action_available(w uuid,f jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(
   SELECT FROM data.work_package p JOIN data.search_evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline
   JOIN data.measurement_source m ON m.workspace_id=w AND m.feature='googleSearch' AND e.binding=data.search_binding(m)
   WHERE p.workspace_id=w AND p.decision IS NULL AND f->>'source' IN ('ranking','market')
     AND e.snapshot->>'url'=f->>'url'
 ) AND NOT EXISTS(
   SELECT FROM data.work_package p JOIN data.data_evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline
   WHERE p.workspace_id=w AND data.action_subject(e.snapshot)=data.action_subject(f)
     AND (p.decision IS NULL OR (p.decision='declined' AND p.decided_by<>'source:recheck'
       AND (e.source<>'ranking' OR p.finding_key IS NULL OR p.finding_key=data.rank_key(w,e.keyword_id,f->>'url')))))
$$;

CREATE FUNCTION data.action_allowed(w uuid,f jsonb,observed bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.action_available(w,f) AND data.action_problem(w,f,observed,billing.now_ms()) IS NULL
$$;

CREATE FUNCTION data.retire_action(w uuid,task uuid,reason text,backfill boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; protected boolean; label text; moment bigint:=billing.now_ms();
BEGIN
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task AND decision IS NULL
   AND received_audit_id IS NULL FOR UPDATE;
 IF NOT FOUND OR reason IS NULL OR EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w
    AND d.package_id=task AND d.revoked_at IS NULL) THEN RETURN; END IF;
 protected:=p.assignee IS NOT NULL OR p.approved_by IS NOT NULL OR p.confirmed_brief IS NOT NULL OR p.priority<>'normal'
   OR EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task
     AND (b.actor<>'system' OR b.version>1 OR b.agent_id IS NOT NULL))
   OR EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=task
     AND t.actor<>'source:recheck' AND t.kind<>'created')
   OR EXISTS(SELECT FROM jobs.task_wake q WHERE q.workspace_id=w AND q.package_id=task)
   OR EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=task)
   OR EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task)
   OR EXISTS(SELECT FROM data.task_link l WHERE l.workspace_id=w AND l.package_id=task);
 IF backfill AND (protected OR p.assignment_changed_at IS NOT NULL) THEN RETURN; END IF;
 label:=CASE WHEN protected THEN 'Review changed evidence' ELSE 'No longer needed' END;
 IF EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=task
   AND t.actor='source:recheck' AND t.summary=label AND t.result=reason) THEN RETURN; END IF;
 IF data.write_step(w,task,'source:recheck','checked',label,reason,NULL,NULL,NULL,NULL,NULL,moment) IS NULL THEN RETURN; END IF;
 IF NOT protected THEN
   UPDATE data.work_package SET decision='declined',decided_by='source:recheck',decided_at=moment
   WHERE workspace_id=w AND id=task AND decision IS NULL AND assignee IS NULL;
 END IF;
END $$;

CREATE FUNCTION data.review_actions(w uuid,audit uuid DEFAULT NULL,backfill boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record;
BEGIN
 IF EXISTS(SELECT FROM data.work_package p JOIN data.data_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   WHERE p.workspace_id=w AND p.decision IS NULL AND p.received_audit_id IS NULL) THEN
   FOR r IN SELECT x.task,x.reason FROM data.action_reviews(w,billing.now_ms()) x WHERE x.reason IS NOT NULL
   LOOP PERFORM data.retire_action(w,r.task,r.reason,backfill); END LOOP;
 END IF;
 IF audit IS NOT NULL THEN
   FOR r IN SELECT p.id FROM data.work_package p JOIN data.evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline
    JOIN data.audit a ON a.workspace_id=w AND a.id=audit AND a.checked_at>e.checked_at
    JOIN app.workspace s ON s.id=w
    JOIN jobs.operation j ON j.workspace_id=w AND j.id=a.operation_id AND j.status='completed'
      AND j.organization_id=s.organization_id AND j.customer_id IS NOT DISTINCT FROM s.customer_id
    JOIN data.audit_page x ON x.workspace_id=w AND x.audit_id=a.id AND x.url_id=(e.snapshot->>'urlId')::uuid
    WHERE p.workspace_id=w AND p.decision IS NULL AND p.received_audit_id IS NULL
      AND e.snapshot->>'rule'='heading_duplicate' AND NOT ('heading_duplicate'=ANY(x.issues))
      AND a.source IN ('http','rendered') AND data.action_complete(a,j.input,billing.now_ms())
      AND x.status=200 AND x.facts->>'headings'='1'
      AND CASE WHEN EXISTS(SELECT FROM data.audit_page prior WHERE prior.workspace_id=w
          AND prior.audit_id=e.audit_id AND prior.url_id=x.url_id)
        THEN data.rule_settled(w,a,x,e.snapshot||jsonb_build_object('assetRun',e.audit_id))
        ELSE data.rule_settled_twelve(w,a,x,e.snapshot) END
   LOOP PERFORM data.retire_action(w,r.id,'page_changed',backfill); END LOOP;
 END IF;
END $$;

CREATE FUNCTION data.review_search(m data.measurement_source,backfill boolean) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=m.workspace_id; r record; moment bigint:=billing.now_ms();
BEGIN
 IF m.feature='googleSearch' AND m.provider='gsc' AND m.failure IS NULL AND m.fetched_at>=m.created_at
   AND m.fetched_at BETWEEN moment-86400000 AND moment
   AND data.action_search(m.snapshot,ARRAY['page','queryPage','previous']) THEN
   FOR r IN SELECT b.package_id FROM data.search_evidence b
     JOIN data.work_package p ON p.workspace_id=w AND p.id=b.package_id AND p.decision IS NULL
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN b.snapshot->>'query' IS NULL
       THEN m.snapshot#>'{groups,page}' ELSE m.snapshot->'queryPages' END) x
     WHERE b.workspace_id=w AND b.baseline AND b.binding=data.search_binding(m)
       AND b.checked_at<m.fetched_at AND b.snapshot->>'url'=coalesce(x->>'page',x->>'name')
       AND (b.snapshot->>'query' IS NULL OR b.snapshot->>'query'=x->>'name')
       AND m.snapshot#>>'{current,period,to}'>b.snapshot#>>'{period,to}'
       AND (x->>'impressions')::bigint>=30 AND (x#>>'{previous,impressions}')::bigint>=30
       AND ((x->>'clicks')::bigint>(x#>>'{previous,clicks}')::bigint OR
         ((x->>'clicks')::bigint=(x#>>'{previous,clicks}')::bigint AND
          (x->>'position')::numeric<=(x#>>'{previous,position}')::numeric))
   LOOP PERFORM data.retire_action(w,r.package_id,'new_report',backfill); END LOOP;
 END IF;
END $$;

CREATE FUNCTION data.review_measurement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=NEW.workspace_id; r record; a uuid; site app.workspace;
BEGIN
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 IF NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.decision IS NULL) THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='operation' THEN
   IF site.organization_id<>NEW.organization_id OR site.customer_id IS DISTINCT FROM NEW.customer_id THEN RETURN NULL; END IF;
   a:=NEW.result_id;
 ELSIF TG_TABLE_NAME='measurement_source' THEN
   IF site.organization_id<>NEW.organization_id OR site.customer_id IS DISTINCT FROM NEW.customer_id THEN RETURN NULL; END IF;
   PERFORM data.review_search(NEW,false);
 ELSIF TG_TABLE_NAME='document' THEN
   IF coalesce(NEW.body#>>'{report,type}','') NOT IN ('gap','linkPages') THEN RETURN NULL; END IF;
   IF NEW.body->>'delivery'='purchase' AND billing.market_permitted(w,NEW.id,'app') IS NOT TRUE THEN RETURN NULL; END IF;
   IF NEW.body->>'domain' IS NULL OR NEW.body->>'domain'<>ALL(data.market_names(site.domain)) OR data.domain_parked(w,NEW.id) THEN RETURN NULL; END IF;
   FOR r IN SELECT b.package_id,b.source,b.snapshot FROM data.data_evidence b
     JOIN data.work_package p ON p.workspace_id=w AND p.id=b.package_id AND p.decision IS NULL
     LEFT JOIN data.document old_doc ON old_doc.workspace_id=w AND old_doc.id=b.document_id
     WHERE b.workspace_id=w AND b.baseline AND b.checked_at<data.data_day(NEW.body) AND (
       (b.source='gap' AND NEW.body#>>'{report,type}'='gap' AND b.snapshot->>'rival'=NEW.body#>>'{report,rival}'
         AND old_doc.body->'market'=NEW.body->'market' AND NEW.body->>'partial'='false'
         AND NOT EXISTS(SELECT FROM jsonb_array_elements(NEW.body#>'{report,rows}') g
           WHERE lower(g->>'phrase')=lower(b.snapshot->>'keyword') AND (g->>'position')::int<=10))
       OR (b.source='link' AND NEW.body#>>'{report,type}'='linkPages'
         AND EXISTS(SELECT FROM jsonb_array_elements(NEW.body#>'{report,rows}') l
           WHERE l->>'url'=b.snapshot->>'url' AND ((l->>'status')::int<400 OR (l->>'links')::bigint=0))))
   LOOP PERFORM data.retire_action(w,r.package_id,'new_report'); END LOOP;
 END IF;
 PERFORM data.review_actions(w,a);
 RETURN NULL;
END $$;

-- Rank and domain merges update many rows, a large import thousands in one statement. First find
-- the few rows that back open tasks, then check access and proof for those only.
CREATE FUNCTION data.review_rank_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record;
BEGIN
 FOR r IN WITH touched AS MATERIALIZED (
   SELECT l.workspace_id,l.keyword_id,l.profile,l.day,l.observed_at,l."position",l.depth,l.prev_depth,
     p.id,b.checked_at,b.snapshot->>'url' AS url
   FROM changed_points l JOIN data.data_evidence b ON b.workspace_id=l.workspace_id AND b.keyword_id=l.keyword_id
     AND b.baseline AND b.checked_at<l.observed_at AND b.source='ranking'
   JOIN data.work_package p ON p.workspace_id=l.workspace_id AND p.id=b.package_id AND p.decision IS NULL
 ) SELECT DISTINCT l.workspace_id,l.id FROM touched l
   JOIN data.keyword_reading k ON k.workspace_id=l.workspace_id AND k.keyword_id=l.keyword_id
     AND k.kind='serp' AND k.observed_at=l.checked_at AND k.profile=l.profile
   JOIN data.rank_point point ON point.workspace_id=l.workspace_id AND point.keyword_id=l.keyword_id
     AND point.profile=l.profile AND point.day=l.day
   JOIN app.workspace s ON s.id=l.workspace_id
   WHERE (k.order_id IS NULL OR EXISTS(SELECT FROM jobs.keyword_order o WHERE o.workspace_id=s.id AND o.id=k.order_id
     AND o.customer_id=s.customer_id AND o.organization_id=s.organization_id))
     AND ((l."position" IS NOT NULL AND (l."position" NOT BETWEEN 4 AND 20 OR point.url<>l.url))
       OR (l."position" IS NULL AND l.depth>=greatest(20,l.prev_depth,k.depth)))
    AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=l.workspace_id AND d.keyword_id=l.keyword_id
      AND d.profile=l.profile AND d.observed_at>=l.observed_at AND d.state IN ('checking','open','shallow'))
 LOOP PERFORM data.retire_action(r.workspace_id,r.id,'rank_changed'); END LOOP;
 RETURN NULL;
END $$;
CREATE FUNCTION data.review_domain_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record;
BEGIN
 FOR r IN WITH todo AS MATERIALIZED (
   SELECT d.id AS profile_id,w.id AS site,p.id,b.checked_at,b.source,
     CASE b.source WHEN 'spam' THEN 'referrer' ELSE 'keyword' END AS kind,
     CASE b.source WHEN 'spam' THEN b.snapshot->>'domain'
       ELSE data.rank_fold(lower(b.snapshot->>'keyword' COLLATE pg_unicode_fast)) END AS key,
     lower(w.market)||'-'||w.language AS market_key
   FROM (SELECT DISTINCT profile_id FROM changed_entities) c JOIN data.domain_profile d ON d.id=c.profile_id
   JOIN app.workspace w ON w.customer_id=d.customer_id AND w.organization_id=d.organization_id
     AND d.domain=ANY(data.market_names(w.domain))
   JOIN data.work_package p ON p.workspace_id=w.id AND p.decision IS NULL
   JOIN data.data_evidence b ON b.workspace_id=w.id AND b.package_id=p.id AND b.baseline AND b.source IN ('spam','market')
 ), touched AS MATERIALIZED (
   SELECT t.site,t.id,e.profile_id,e.last_observation_id FROM todo t
   JOIN changed_entities e ON e.profile_id=t.profile_id AND e.kind=t.kind AND e.key=t.key
   WHERE (extract(epoch FROM coalesce(e.lost_day,e.last_seen)::date)*1000)::bigint>=t.checked_at
     AND CASE t.source WHEN 'spam' THEN e.state='lost' OR (e.value->>'links')::bigint<10 OR (e.value->>'spam')::int<80
       ELSE e.market_key=t.market_key AND (e.state='lost'
         OR (e.state='current' AND (e.value->>'position')::numeric NOT BETWEEN 4 AND 20)) END
 ) SELECT DISTINCT t.site,t.id FROM touched t
   JOIN data.domain_observation o ON o.profile_id=t.profile_id AND o.id=t.last_observation_id AND o.workspace_id=t.site
     AND o.erased_at IS NULL AND data.market_source(t.site,o)
 LOOP PERFORM data.retire_action(r.site,r.id,'source_changed'); END LOOP;
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION data.action_reviews(uuid,bigint),data.action_subject(jsonb),data.action_problem(uuid,jsonb,bigint,bigint),
 data.action_available(uuid,jsonb),data.action_allowed(uuid,jsonb,bigint),data.retire_action(uuid,uuid,text,boolean),
 data.review_actions(uuid,uuid,boolean),data.review_search(data.measurement_source,boolean),
 data.review_measurement(),data.review_rank_change(),data.review_domain_change() FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE TRIGGER action_audit AFTER UPDATE OF status ON jobs.operation FOR EACH ROW
 WHEN (NEW.status='completed' AND OLD.status<>'completed') EXECUTE FUNCTION data.review_measurement();
CREATE TRIGGER action_search AFTER UPDATE OF fetched_at ON data.measurement_source FOR EACH ROW
 WHEN (NEW.feature='googleSearch' AND NEW.fetched_at IS NOT NULL AND NEW.failure IS NULL
   AND NEW.fetched_at IS DISTINCT FROM OLD.fetched_at) EXECUTE FUNCTION data.review_measurement();
CREATE TRIGGER action_document AFTER INSERT ON data.document FOR EACH ROW
 WHEN (NEW.kind IN ('domainReport','linkReport')) EXECUTE FUNCTION data.review_measurement();
CREATE TRIGGER action_rank AFTER UPDATE ON data.rank_latest
 REFERENCING NEW TABLE AS changed_points FOR EACH STATEMENT EXECUTE FUNCTION data.review_rank_change();
CREATE TRIGGER action_domain AFTER UPDATE ON data.domain_entity
 REFERENCING NEW TABLE AS changed_entities FOR EACH STATEMENT EXECUTE FUNCTION data.review_domain_change();

-- Keep the competitor writer's own locks and channel checks. Its selection now names exact findings.
DO $gaps$
DECLARE body text:=pg_get_functiondef('data.keyword_gap_tasks(uuid,text,text[],text[])'::regprocedure);
 first text:='   WITH wanted AS'; last text:='   created:=created+1;'; part text;
BEGIN
 IF cardinality(string_to_array(body,first))<>2 OR cardinality(string_to_array(body,last))<>2
   THEN RAISE EXCEPTION 'Unexpected gap writer'; END IF;
 part:=first||split_part(split_part(body,first,2),last,1);
 EXECUTE replace(body,part,$new$
   SELECT x.* FROM data.data_candidates(w,(SELECT a.domain FROM app.workspace a WHERE a.id=w),moment) x
   JOIN data.document d ON d.workspace_id=w AND d.id=x.document_id
   WHERE x.source='gap' AND x.fingerprint=ANY(phrases) AND x.snapshot->>'rival'=ANY(rivals)
     AND d.body->>'domain'=ANY(names) AND lower(d.body#>>'{market,market}')||'-'||(d.body#>>'{market,language}')=$2
     AND NOT data.domain_parked(w,d.id) AND (d.body->>'delivery' IS DISTINCT FROM 'purchase' OR data.market_local(w,d.id))
     AND data.finding_shared(w,x.source,x.keyword_id,x.document_id,x.checked_at)
 LOOP
   EXIT WHEN room<=0;
   IF NOT data.action_allowed(w,c.snapshot,c.checked_at) OR EXISTS(
     SELECT FROM data.task_series(w,c.fingerprint,c.checked_at,moment) s WHERE s.state<>'over') THEN
     known:=known+1; CONTINUE;
   END IF;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),coalesce((SELECT s.next FROM data.task_series(w,c.fingerprint,c.checked_at,moment) s),
     c.fingerprint),moment) RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,document_id,snapshot)
   VALUES(w,task,'gap',true,c.checked_at,data.expiry(c.checked_at),'baseline',c.document_id,c.snapshot);
$new$);
END $gaps$;

DO $edit$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('data.brief_card(data.work_brief)',
   $a$FROM jsonb_array_elements(b.body->'evidence') WITH ORDINALITY e(x,n)$a$,
   $b$FROM jsonb_array_elements(b.body->'evidence') WITH ORDINALITY e(x,n)
      WHERE (x->>'source'<>'search_console' OR (app.grant_allows(b.workspace_id,'search_console','read')
        AND app.module_site('googleSearch',false)=b.workspace_id))
        AND (x->>'ref' IS DISTINCT FROM 'targetPage' OR data.action_content(b.workspace_id))$b$),
 ('data.save_search_work(uuid,uuid,jsonb,integer)',
   $a$INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,assignee)$a$,
   $b$IF EXISTS(SELECT FROM data.work_package x
     LEFT JOIN data.search_evidence b ON b.workspace_id=w AND b.package_id=x.id AND b.baseline AND b.binding=source_key
     LEFT JOIN data.data_evidence e ON e.workspace_id=w AND e.package_id=x.id AND e.baseline AND e.source IN ('market','ranking')
     WHERE x.workspace_id=w AND x.decision IS NULL AND coalesce(b.snapshot,e.snapshot)->>'url'=page)
     THEN RETURN 'conflict'; END IF;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,assignee)$b$),
 ('data.report_task_entries(uuid,text[],bigint,bigint,bigint,text[],text[])',
   $a$WHERE p.workspace_id=w AND p.created_at<hi$a$,
   $b$WHERE p.workspace_id=w AND p.created_at<hi AND (p.decision IS NOT NULL OR NOT EXISTS(
     SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id AND t.actor='source:recheck'))$b$),
 -- The same question from an earlier comparison is the same task while that one is open.
 ('data.comparison_task(uuid,uuid,uuid,text)',
   $a$RETURN (SELECT ref FROM data.comparison_candidates(w) WHERE$a$,
   $b$RETURN (SELECT coalesce((SELECT split_part(p.fingerprint,':',1) FROM data.work_package p
     JOIN data.data_evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline AND e.source='comparison'
     WHERE p.workspace_id=w AND p.decision IS NULL AND data.action_subject(e.snapshot)=data.action_subject(finding)
     ORDER BY p.created_at,p.id LIMIT 1),ref) FROM data.comparison_candidates(w) WHERE$b$),
 ('data.task_suggestions(uuid)',
   $a$WHERE app.module_site(data.data_feature(c.source),false)$a$,
   $b$WHERE data.action_available(w,c.snapshot) AND app.module_site(data.data_feature(c.source),false)$b$),
 ('data.derive_data_work(uuid,text[])',
   $a$CONTINUE WHEN c.fingerprint<>ALL(refs)$a$,
   $b$CONTINUE WHEN c.fingerprint<>ALL(refs) OR NOT data.action_allowed(w,c.snapshot,c.checked_at)$b$),
 ('data.task_series(uuid,text,bigint,bigint)',
   $a$WHEN p.decision='declined' OR EXISTS$a$,
   $b$WHEN p.decision='declined' AND p.decided_by='source:recheck' AND measured>p.decided_at AND measured<=at_ms
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.package_id=p.id AND d.revoked_at IS NULL)
     THEN 'over'
   WHEN p.decision='declined' OR EXISTS$b$),
 ('data.task_pages(uuid,uuid)',
   $a$SELECT 4,data.impact_pages(w,ARRAY(SELECT e.snapshot->>'url' FROM data.data_evidence e$a$,
   $b$SELECT 4,data.impact_pages(w,ARRAY(SELECT CASE WHEN e.source='gap' THEN data.action_target(w,task)
     ELSE e.snapshot->>'url' END FROM data.data_evidence e$b$),
 ('data.read_data_work(uuid,uuid)',
   $a$'before',data.data_proof(b)$a$,
   $b$'targetPage',CASE WHEN b.source='gap' AND data.data_proof(b)->>'state'='retained'
     THEN data.action_target(w,p.id) END,
   'review',CASE WHEN p.decided_by='source:recheck' THEN 'obsolete'
     WHEN p.decision IS NULL AND EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id
       AND t.actor='source:recheck' AND t.kind='checked') THEN 'changed' END,'before',data.data_proof(b)$b$)
 ) changes(routine,marker,replacement) LOOP
   body:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $edit$;

