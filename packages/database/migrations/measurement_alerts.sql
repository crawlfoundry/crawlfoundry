-- What the limits of the AI, local and ranking measurements compare: one finished run against the
-- measurement before it. Only the worker reads this. The rules and messages belong to the schedules.
CREATE FUNCTION jobs.visibility_alert_facts(rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; now_run uuid; then_run uuid; then_at bigint; home text; compete boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM jobs.automation_run WHERE id=rid AND status='completed';
 SELECT b.id INTO now_run FROM jobs.visibility_batch b WHERE b.automation_run_id=r.id AND b.workspace_id=r.workspace_id;
 SELECT b.id,e.slot_at INTO then_run,then_at FROM jobs.automation_run e
   JOIN jobs.visibility_batch b ON b.automation_run_id=e.id AND b.workspace_id=e.workspace_id
   WHERE e.schedule_id=r.schedule_id AND e.workspace_id=r.workspace_id AND e.organization_id=r.organization_id
     AND e.slot_at<r.slot_at AND EXISTS(SELECT FROM data.visibility_answer a WHERE a.workspace_id=r.workspace_id AND a.run=b.id)
   ORDER BY e.slot_at DESC LIMIT 1;
 IF now_run IS NULL OR then_run IS NULL THEN RETURN NULL; END IF;
 SELECT regexp_replace(w.domain,'^www[.]',''),NOT 'competition'=ANY(i.disabled_modules||o.disabled_modules) INTO STRICT home,compete
   FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i WHERE w.id=r.workspace_id;
 RETURN (WITH a AS MATERIALIZED (
     -- An assistant stays the same with a newer model, as in visibility-summary.ts.
     SELECT a.answer,a.prompt,a.question,CASE WHEN a.provider IS NULL OR a.provider IN ('openrouter','local')
         THEN lower(btrim(a.model)) ELSE a.provider END AS who,a.provider,a.model,a.mentioned,a.cited,a.run=now_run AS recent,
       a.counted_at IS NULL OR (c.workspace_id IS NOT NULL AND (c.reached IS NULL OR a.answer>c.reached)) AS waits
     FROM data.visibility_answer a LEFT JOIN data.visibility_recount c ON c.workspace_id=a.workspace_id
     WHERE a.workspace_id=r.workspace_id AND a.run IN (now_run,then_run)),
   pair AS MATERIALIZED (SELECT a.prompt,a.question,a.who,min(a.provider) AS provider,min(a.model) AS model,
       count(*) FILTER (WHERE a.recent) AS answers,count(*) FILTER (WHERE a.recent AND a.mentioned) AS mentioned,
       count(*) FILTER (WHERE a.recent AND a.cited) AS cited,count(*) FILTER (WHERE NOT a.recent) AS answers_before,
       count(*) FILTER (WHERE NOT a.recent AND a.mentioned) AS mentioned_before,
       count(*) FILTER (WHERE NOT a.recent AND a.cited) AS cited_before
     FROM a WHERE a.mentioned IS NOT NULL GROUP BY a.prompt,a.question,a.who),
   -- Pages of the own website in the answers to what both runs asked.
   page AS (SELECT c.page,count(DISTINCT a.answer) FILTER (WHERE a.recent) AS now,count(DISTINCT a.answer) FILTER (WHERE NOT a.recent) AS before
     FROM a JOIN pair p ON p.prompt=a.prompt AND p.question=a.question AND p.who=a.who AND p.answers>0 AND p.answers_before>0
     JOIN data.visibility_citation c ON c.workspace_id=r.workspace_id AND c.answer=a.answer AND c.kind='cited'
       AND (c.host=home OR right(c.host,length(home)+1)='.'||home) GROUP BY c.page)
   SELECT jsonb_build_object('at',then_at,'domain',home,'waiting',(SELECT count(*) FROM a WHERE a.waits),
     'pairs',(SELECT coalesce(jsonb_agg(p),'[]') FROM pair p),
     'voices',(SELECT coalesce(jsonb_agg(v),'[]') FROM (SELECT a.prompt,a.question,a.who,m.domain,
         count(*) FILTER (WHERE a.recent) AS mentioned,count(*) FILTER (WHERE NOT a.recent) AS before
       FROM a JOIN data.visibility_mention m ON m.workspace_id=r.workspace_id AND m.answer=a.answer
       WHERE compete AND m.named AND NOT m.own GROUP BY a.prompt,a.question,a.who,m.domain) v),
     'questions',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'text',d.body->'text','brand',d.body->'brand')),'[]')
       FROM data.document d WHERE d.workspace_id=r.workspace_id AND d.kind='prompt' AND d.id IN (SELECT p.prompt FROM pair p)),
     'spelling',(SELECT jsonb_build_object('names',b.names,'excludes',b.excludes) FROM data.visibility_brand b WHERE b.workspace_id=r.workspace_id),
     'rivals',(SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT DISTINCT ON (d.body->>'domain') d.id,d.body->>'domain' AS domain,d.body->>'brand' AS brand
       FROM data.document d WHERE compete AND d.workspace_id=r.workspace_id AND d.kind='competitor'
       ORDER BY d.body->>'domain',(d.body->>'brand') IS NULL,d.id) x),
     'lost',(SELECT count(*) FROM page WHERE now=0),
     'pages',(SELECT coalesce(jsonb_agg(x.page),'[]') FROM (SELECT page FROM page WHERE now=0 ORDER BY before DESC,page LIMIT 3) x)));
END $$;

-- One row per point of a stored grid. checked is NULL at a point without an answer. whole: Google Maps
-- delivers its complete list, so an answer of any length proves an absence.
CREATE FUNCTION data.local_readings(kind text,body jsonb,host text)
RETURNS TABLE(lat text,lon text,whole boolean,checked integer,rank integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p->>'lat',p->>'lon',kind='mapsMeasurement',
   CASE WHEN kind='mapsMeasurement' THEN (p#>>'{result,checked}')::integer
     ELSE jsonb_array_length(nullif(p->'urls','null'::jsonb)) END,
   CASE WHEN kind='mapsMeasurement' THEN (p#>>'{result,rank}')::integer ELSE (
     SELECT min(n)::integer FROM jsonb_array_elements_text(nullif(p->'urls','null'::jsonb)) WITH ORDINALITY AS r(url,n)
     WHERE split_part(url,'/',3)=host OR right(split_part(url,'/',3),length(host)+1)='.'||host) END
 FROM jsonb_array_elements(body->'points') p
$$;

-- Every keyword and device of a grid run against the measurement of the same series before it.
CREATE FUNCTION jobs.area_alert_facts(rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE id=rid AND state<>'running';
 RETURN (SELECT jsonb_agg(jsonb_build_object('phrase',d.body->'phrase','device',d.body#>'{market,device}','at',b.at,
     'found',f.found,'top3',f.top3) ORDER BY u.n)
   FROM unnest(r.documents) WITH ORDINALITY u(id,n) JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=u.id
   JOIN LATERAL (SELECT x.body,(x.body->>'observedAt')::bigint AS at FROM data.document x
     WHERE x.workspace_id=d.workspace_id AND x.kind=d.kind AND (x.body->>'observedAt')::bigint<(d.body->>'observedAt')::bigint
       AND CASE WHEN d.kind='mapsMeasurement' THEN data.maps_scope(x.body)=data.maps_scope(d.body)
         ELSE data.area_scope(x.body)=data.area_scope(d.body) END
     ORDER BY 2 DESC,x.updated_at DESC,x.id LIMIT 1) b ON true
   -- A shorter list never makes a loss.
   CROSS JOIN LATERAL (SELECT
       jsonb_build_object('eligible',count(*) FILTER (WHERE s.same),'now',count(*) FILTER (WHERE s.same AND s.now IS NOT NULL),
         'before',count(*) FILTER (WHERE s.same AND s.before IS NOT NULL)) AS found,
       jsonb_build_object('eligible',count(*) FILTER (WHERE s.deep),'now',count(*) FILTER (WHERE s.deep AND s.now<=3),
         'before',count(*) FILTER (WHERE s.deep AND s.before<=3)) AS top3
     FROM (SELECT p.rank AS now,o.rank AS before,
         p.checked IS NOT NULL AND o.checked IS NOT NULL AND (p.whole OR p.checked=o.checked) AS same,
         p.checked IS NOT NULL AND o.checked IS NOT NULL AND (p.whole OR least(p.checked,o.checked)>=3) AS deep
       FROM data.local_readings(d.kind,d.body,d.body->>'domain') p
       JOIN data.local_readings(d.kind,b.body,b.body->>'domain') o USING (lat,lon)) s) f);
END $$;

-- Keywords with a chosen page whose own result now is another page and was the chosen one before.
CREATE FUNCTION jobs.target_alert_facts(rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH moved AS (SELECT k.id,k.phrase,m.landing AS now,k.target_page AS target,b.observed_at AS at
     FROM jobs.automation_run r JOIN jobs.keyword_order o ON o.automation_schedule_id=r.schedule_id AND o.scheduled_at=r.slot_at
       AND o.workspace_id=r.workspace_id AND o.organization_id=r.organization_id
     JOIN data.keyword_reading m ON m.order_id=o.id AND m.workspace_id=o.workspace_id AND m.kind='serp' AND m."position" IS NOT NULL
     JOIN data.keyword k ON k.workspace_id=m.workspace_id AND k.id=m.keyword_id
       AND data.rank_page(k.target_page)<>data.rank_page(m.landing)
     JOIN LATERAL (SELECT x.landing,x.observed_at FROM data.keyword_reading x WHERE x.workspace_id=m.workspace_id
       AND x.keyword_id=m.keyword_id AND x.kind='serp' AND x.profile=m.profile AND x.observed_at<m.observed_at
       AND x."position" IS NOT NULL ORDER BY x.observed_at DESC LIMIT 1) b ON data.rank_page(b.landing)=data.rank_page(k.target_page)
     WHERE r.id=rid AND r.status='completed')
   SELECT jsonb_build_object('at',max(at),'count',count(*),'keywords',(SELECT jsonb_agg(x ORDER BY x.phrase) FROM (
     SELECT phrase,target,now FROM moved ORDER BY phrase,id LIMIT 3) x)) FROM moved HAVING count(*)>0);
END $$;
REVOKE ALL ON FUNCTION jobs.visibility_alert_facts(uuid),jobs.area_alert_facts(uuid),jobs.target_alert_facts(uuid),
 data.local_readings(text,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.visibility_alert_facts(uuid),jobs.area_alert_facts(uuid),jobs.target_alert_facts(uuid) TO cf_worker;
GRANT EXECUTE ON FUNCTION data.local_readings(text,jsonb,text) TO cf_app;
