-- Readers of the counted answers (visibility_evidence.sql): the page of AI citations, long periods,
-- the share of voice and the export of answers. They count rows and never open a stored answer again.

-- Replaced by the reader below. It passed every answer of a period on by its id.
DROP FUNCTION data.visibility_measurements(uuid,date,date);

-- What every figure of a period needs: its limits and the equally long period before in the time zone
-- of the organization, the watched questions and the runs. A run that is not settled does not count yet.
-- With days the period ends today, in the same time zone.
CREATE FUNCTION data.visibility_reader(w uuid,first_day date,last_day date,days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE place text; since_ms bigint; until_ms bigint; before_ms bigint;
BEGIN
 IF (w=app.module_site('visibility',false)) IS NOT TRUE AND ('visibility'=ANY(app.measurement_features(w))) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT o.time_zone INTO STRICT place FROM app.workspace x JOIN app.organization o ON o.id=x.organization_id WHERE x.id=w;
 IF days IS NOT NULL THEN last_day:=(statement_timestamp() AT TIME ZONE place)::date; first_day:=last_day-days; END IF;
 IF (last_day-first_day BETWEEN 0 AND 540) IS NOT TRUE THEN RAISE invalid_parameter_value; END IF;
 since_ms:=floor(extract(epoch FROM first_day::timestamp AT TIME ZONE place)*1000);
 until_ms:=floor(extract(epoch FROM (last_day+1)::timestamp AT TIME ZONE place)*1000);
 before_ms:=floor(extract(epoch FROM (first_day-(last_day-first_day+1))::timestamp AT TIME ZONE place)*1000);
 RETURN jsonb_build_object('period',jsonb_build_object('from',first_day,'to',last_day),'zone',place,'since',since_ms,'until',until_ms,'before',before_ms,
   'questions',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',q.id,'text',q.body->'text','brand',q.body->'brand',
       'market',q.body->'market','language',q.body->'language') ORDER BY q.id),'[]')
     FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'),
   'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'at',b.measured_at,'settled',b.state='settled',
       'day',(to_timestamp(b.measured_at/1000.0) AT TIME ZONE place)::date) ORDER BY b.measured_at,b.id),'[]')
     FROM jobs.visibility_batch b WHERE b.workspace_id=w AND b.measured_at>=before_ms-86400000 AND b.measured_at<until_ms),
   'running',(SELECT jsonb_build_object('answers',count(*) FILTER (WHERE k.state='delivered'),'expected',count(*))
     FROM jobs.visibility_ask k WHERE k.run_id=(SELECT b.id FROM jobs.visibility_batch b
       WHERE b.workspace_id=w AND b.state<>'settled' ORDER BY b.measured_at DESC,b.id LIMIT 1) HAVING count(*)>0));
END $$;

-- Where an answer stands in the course of a period. A schedule or a run over the whole scope starts a
-- measurement. A single question or a repeated part belongs to the last measurement before it, but only
-- when that one asked the same question of the same assistant (place). Otherwise it stays out of the
-- course (kept=false). Before the first measurement of all the day counts (place empty). Answers of a
-- whole run have no row here.
CREATE FUNCTION data.visibility_added(w uuid,since_ms bigint,until_ms bigint)
RETURNS TABLE(answer uuid,place uuid,kept boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH watched AS MATERIALIZED (
   SELECT q.id,q.created_at FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'
     AND (coalesce(w=app.module_site('visibility',false),false) OR coalesce('visibility'=ANY(app.measurement_features(w)),false))),
 batch AS MATERIALIZED (
   SELECT b.id,b.source,b.measured_at FROM jobs.visibility_batch b WHERE b.workspace_id=w AND b.state='settled'
     AND b.measured_at<until_ms AND EXISTS(SELECT FROM watched)),
 -- A run by hand is whole when it asks everything the schedule asked last, without a schedule every question.
 whole AS MATERIALIZED (
   SELECT b.id,b.measured_at FROM batch b LEFT JOIN LATERAL (
     SELECT p.id FROM batch p WHERE b.source='manual' AND p.source='schedule' AND p.measured_at<b.measured_at
       AND EXISTS(SELECT FROM jobs.visibility_ask k JOIN watched q ON q.id=k.prompt WHERE k.run_id=p.id)
     ORDER BY p.measured_at DESC,p.id LIMIT 1) l ON true
   WHERE b.source='schedule' OR CASE WHEN l.id IS NOT NULL THEN NOT EXISTS(
       SELECT FROM jobs.visibility_ask k JOIN watched q ON q.id=k.prompt WHERE k.run_id=l.id
         AND NOT EXISTS(SELECT FROM jobs.visibility_ask o WHERE (o.run_id,o.prompt,o.provider)=(b.id,k.prompt,k.provider)))
     ELSE NOT EXISTS(SELECT FROM watched q WHERE q.created_at<=b.measured_at
         AND NOT EXISTS(SELECT FROM jobs.visibility_ask o WHERE o.run_id=b.id AND o.prompt=q.id)) END)
 SELECT x.answer,CASE WHEN x.inside THEN x.run END,x.run IS NULL OR x.inside FROM (
   SELECT a.answer,h.id AS run,h.measured_at>=since_ms AND EXISTS(SELECT FROM jobs.visibility_ask k
       WHERE (k.run_id,k.prompt,k.provider)=(h.id,a.prompt,a.provider)
         -- Behind these two providers every model is an assistant of its own.
         AND (a.provider NOT IN ('openrouter','local') OR lower(btrim(k.model))=lower(btrim(a.model)))) AS inside
   FROM data.visibility_answer a LEFT JOIN LATERAL (SELECT f.id,f.measured_at FROM whole f
     WHERE f.measured_at<=a.measured_at ORDER BY f.measured_at DESC,f.id LIMIT 1) h ON true
   WHERE a.workspace_id=w AND a.measured_at>=since_ms AND a.measured_at<until_ms AND a.prompt IN (SELECT q.id FROM watched q)
     AND (a.run IS NULL OR a.run NOT IN (SELECT f.id FROM whole f))) x
$$;

-- An approved agent reads the same rows, without the answers that may not leave Crawl Foundry.
-- Answers of a provider that is always allowed need no look at their purchase.
CREATE FUNCTION data.visibility_shared() RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=nullif(app.config('site'),'')::uuid; channel text:=nullif(app.config('credential'),'')::jsonb->>'kind';
BEGIN
 IF (channel IN ('api','mcp') AND 'visibility'=ANY(app.measurement_features(w))) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT a.answer FROM data.visibility_answer a WHERE a.workspace_id=w
   AND ((a.provider IS NOT NULL AND NOT billing.visibility_supplied(a.provider))
     OR billing.visibility_permitted(w,a.answer,channel));
END $$;
-- Named after the policies of the app: they come first and spare a session this look.
CREATE POLICY shared_answer ON data.visibility_answer FOR SELECT TO cf_app
 USING (workspace_id=nullif(app.config('site'),'')::uuid AND answer IN (SELECT data.visibility_shared()));
CREATE POLICY shared_citation ON data.visibility_citation FOR SELECT TO cf_app
 USING (workspace_id=nullif(app.config('site'),'')::uuid AND answer IN (SELECT data.visibility_shared()));
-- The brands of competitors belong to the module of the app and never leave through an agent.
CREATE POLICY shared_mention ON data.visibility_mention FOR SELECT TO cf_app
 USING (own AND workspace_id=nullif(app.config('site'),'')::uuid AND answer IN (SELECT data.visibility_shared()));

-- One row for every asked question, newest first: answers, and requests that brought none. The question
-- is the ordered text. It is empty when it cannot be proven any more, never a later text.
CREATE FUNCTION data.visibility_outcomes(w uuid,prompts uuid[],source text,upto bigint,most integer,skip integer)
RETURNS TABLE(id uuid,prompt uuid,question text,provider text,model text,origin text,at bigint,state text,reason text,
 mentioned boolean,total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH watched AS MATERIALIZED (
   SELECT q.id AS prompt,q.body FROM data.document q WHERE q.workspace_id=w AND w=app.module_site('visibility',false)
     AND q.kind='prompt' AND CASE WHEN prompts IS NULL THEN q.body->>'tracked'='true' ELSE q.id=ANY(prompts) END),
 found AS (
   SELECT a.answer AS id,a.prompt,a.question,a.provider,a.model,a.origin,a.measured_at AS at,'delivered' AS state,
     NULL::text AS reason,a.mentioned,a.answer AS place
   FROM data.visibility_answer a JOIN watched q ON q.prompt=a.prompt WHERE a.workspace_id=w
   UNION ALL
   SELECT k.answer_run_id,k.prompt,coalesce(t.question,CASE WHEN r.query_hash=data.visibility_query(w,q.body->>'text',
       q.body->>'market',q.body->>'language') THEN q.body->>'text' END),
     k.provider,k.model,data.visibility_answer_origin(k.provider),k.touched_at,k.state,k.reason,NULL,k.run_id
   FROM jobs.visibility_batch b JOIN jobs.visibility_ask k ON k.run_id=b.id JOIN watched q ON q.prompt=k.prompt
   LEFT JOIN data.visibility_run r ON r.id=k.answer_run_id AND r.workspace_id=w
   LEFT JOIN jobs.visibility_task t ON t.answer=k.answer_run_id
   WHERE b.workspace_id=w AND k.state IN ('sending','ordered','failed','unresolved')
   UNION ALL
   -- Single questions and the plans from before shared runs.
   SELECT r.id,r.prompt,CASE WHEN r.query_hash=data.visibility_query(w,q.body->>'text',q.body->>'market',
       q.body->>'language') THEN q.body->>'text' END,
     r.provider,r.model,data.visibility_answer_origin(r.provider),r.started_at,
     CASE WHEN r.failure='unresolved' THEN 'unresolved' ELSE 'failed' END,r.failure,NULL,r.id
   FROM data.visibility_run r JOIN watched q ON q.prompt=r.prompt
   WHERE r.workspace_id=w AND r.failure IS NOT NULL
     AND NOT EXISTS(SELECT FROM jobs.visibility_ask k WHERE k.answer_run_id=r.id)
     AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan)
     AND NOT EXISTS(SELECT FROM data.visibility_answer a WHERE a.workspace_id=w AND a.answer=r.id))
 SELECT f.id,f.prompt,f.question,f.provider,f.model,f.origin,f.at,f.state,f.reason,f.mentioned,count(*) OVER ()
 FROM found f WHERE f.at<=upto AND (source IS NULL OR f.provider=source)
 ORDER BY f.at DESC,f.place,f.prompt,f.provider LIMIT least(most,200) OFFSET skip
$$;

-- The answers of one website in a shared report, for each origin on its own.
CREATE FUNCTION data.report_answer_origins(w uuid,client uuid,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(gr) ORDER BY gr.answers DESC,gr.origin),'[]'::jsonb) FROM (
   SELECT va.origin,count(*) FILTER (WHERE va.mentioned IS NOT NULL) AS answers,
     count(*) FILTER (WHERE va.mentioned) AS mentioned,count(*) FILTER (WHERE va.cited) AS cited,
     count(*) FILTER (WHERE va.counted_at IS NULL) AS waiting,min(va.measured_at) AS first,max(va.measured_at) AS last
   FROM data.visibility_answer va JOIN data.document vq ON vq.workspace_id=va.workspace_id AND vq.id=va.prompt
     AND vq.kind='prompt' AND vq.body->>'tracked'='true'
   WHERE va.workspace_id=w AND va.measured_at>=lo AND va.measured_at<hi
     AND billing.visibility_permitted(w,va.answer,'report',client)
     AND NOT EXISTS(SELECT FROM jobs.visibility_batch vb WHERE vb.id=va.run AND vb.state<>'settled')
   GROUP BY va.origin) gr
$$;

-- The part about AI answers of app.report_edition_parts, moved here so that function stays short.
CREATE FUNCTION data.visibility_report(w uuid,client uuid,domain text,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH latest AS (
   SELECT DISTINCT ON (a.body->>'prompt',lower(a.body->>'model'))
     (a.body->>'observedAt')::bigint AS observed,a.body->>'response' AS response,
     a.body->'citations' AS citations,q.body->>'brand' AS brand
   FROM data.document a JOIN data.document q ON q.workspace_id=a.workspace_id AND q.kind='prompt'
     AND q.id::text=a.body->>'prompt'
   WHERE a.workspace_id=w AND a.kind='answer' AND billing.visibility_permitted(w,a.id,'report',client)
     AND (a.body->>'observedAt')::bigint>=lo AND (a.body->>'observedAt')::bigint<hi
   ORDER BY a.body->>'prompt',lower(a.body->>'model'),(a.body->>'observedAt')::bigint DESC,a.id)
 SELECT jsonb_build_object('total',(SELECT count(*) FROM latest),'domain',domain,'origins',data.report_answer_origins(w,client,lo,hi),
   'answers',coalesce(jsonb_agg(jsonb_build_object('observedAt',observed,'response',response,
     'citations',citations,'brand',brand) ORDER BY observed DESC),'[]'::jsonb))
 FROM (SELECT * FROM latest ORDER BY observed DESC LIMIT 200) z
$$;

REVOKE ALL ON FUNCTION data.report_answer_origins(uuid,uuid,bigint,bigint),data.visibility_report(uuid,uuid,text,bigint,bigint) FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION data.visibility_reader(uuid,date,date,integer),data.visibility_added(uuid,bigint,bigint),data.visibility_shared(),
 data.visibility_outcomes(uuid,uuid[],text,bigint,integer,integer) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.visibility_reader(uuid,date,date,integer),data.visibility_added(uuid,bigint,bigint),data.visibility_shared(),
 data.visibility_outcomes(uuid,uuid[],text,bigint,integer,integer) TO cf_app;

-- The shared report counts the same answers as the app, for each origin on its own.
DO $$
DECLARE f text:=replace(pg_get_functiondef('app.report_edition_parts(uuid)'::regprocedure),E'\r\n',E'\n');
 prior text:=replace($old$    WITH latest AS (
      SELECT DISTINCT ON (a.body->>'prompt',lower(a.body->>'model'))
        (a.body->>'observedAt')::bigint AS observed,a.body->>'response' AS response,
        a.body->'citations' AS citations,q.body->>'brand' AS brand
      FROM data.document a JOIN data.document q ON q.workspace_id=a.workspace_id AND q.kind='prompt'
        AND q.id::text=a.body->>'prompt'
      WHERE a.workspace_id=s.id AND a.kind='answer' AND billing.visibility_permitted(s.id,a.id,'report',s.customer_id)
        AND (a.body->>'observedAt')::bigint>=lo AND (a.body->>'observedAt')::bigint<hi
      ORDER BY a.body->>'prompt',lower(a.body->>'model'),(a.body->>'observedAt')::bigint DESC,a.id)
    SELECT jsonb_build_object('total',(SELECT count(*) FROM latest),'domain',s.domain,
      'answers',coalesce(jsonb_agg(jsonb_build_object('observedAt',observed,'response',response,
        'citations',citations,'brand',brand) ORDER BY observed DESC),'[]'::jsonb))
    FROM (SELECT * FROM latest ORDER BY observed DESC LIMIT 200) z)$old$,E'\r\n',E'\n');
BEGIN
 IF cardinality(string_to_array(f,prior))<>2 THEN RAISE EXCEPTION 'unexpected report reader'; END IF;
 EXECUTE replace(f,prior,'data.visibility_report(s.id,s.customer_id,s.domain,lo,hi))');
END $$;
