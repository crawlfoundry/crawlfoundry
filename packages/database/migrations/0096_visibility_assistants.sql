ALTER TABLE app.workspace ADD COLUMN visibility_assistants jsonb;

-- spot: where the first name of the brand stands in the text, for the order among the brands of an
-- answer. stated: the place that a person read in the assistant. Both are empty until the server has
-- counted the answer by rule 3, and spot stays empty for a brand that is only linked.
ALTER TABLE data.visibility_mention ADD COLUMN spot integer CHECK (spot>=0),
 ADD COLUMN stated smallint CHECK (stated>0);

DO $$ DECLARE r record; source text; BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('INSERT INTO data.visibility_mention(workspace_id,answer,domain,own,named,cited)',
   'INSERT INTO data.visibility_mention(workspace_id,answer,domain,own,named,cited,spot,stated)'),
  ('SELECT w,doc,b.domain,b.own,b.named,b.cited','SELECT w,doc,b.domain,b.own,b.named,b.cited,b.spot,b.stated'),
  ('b(domain text,own boolean,named boolean,cited boolean)',
   'b(domain text,own boolean,named boolean,cited boolean,spot integer,stated smallint)')
  ) v(old_text,new_text) LOOP
   source:=pg_get_functiondef('data.record_answer_counts(uuid,integer,jsonb)'::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of record_answer_counts'; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

CREATE FUNCTION data.visibility_defaults(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT visibility_assistants FROM app.workspace WHERE id=w AND w=app.module_site('visibility',false)
$$;

CREATE FUNCTION data.save_visibility_defaults(w uuid,selected jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.workspace SET visibility_assistants=nullif(selected,'[]'::jsonb)
 WHERE id=w AND w=app.module_site('visibility',true);
 RETURN FOUND;
END $$;

-- What became of a confirmed order for many questions: replay for the one who gave it, conflict for
-- anybody else, NULL while it is new. The server looks here before it reads any price.
CREATE FUNCTION jobs.visibility_batch_known(w uuid,req uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (b.workspace_id,b.actor)=(w,app.config('actor')) THEN 'replay' ELSE 'conflict' END
 FROM jobs.visibility_batch b WHERE b.organization_id=app.config('org')::uuid AND b.request=req
   AND w=app.module_site('visibility',true)
$$;

-- A program with the rights to write and to buy may store new questions in the call that buys their
-- first answers. Everything else about watched questions stays as it was.
DO $$ DECLARE source text:=pg_get_functiondef('data.guard_question()'::regprocedure);
 old_text text:=$a$IF (c->>'area'='ai_visibility' AND c->>'right' IN ('write','delete') AND app.grant_allows(q.workspace_id,'ai_visibility',c->>'right')) IS NOT TRUE THEN$a$;
BEGIN
 IF cardinality(string_to_array(source,old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of guard_question'; END IF;
 EXECUTE replace(source,old_text,$b$IF (c->>'area'='ai_visibility' AND (c->>'right' IN ('write','delete') OR (TG_OP='INSERT' AND c->>'right'='buy'
     AND app.grant_allows(q.workspace_id,'ai_visibility','write'))) AND app.grant_allows(q.workspace_id,'ai_visibility',c->>'right')) IS NOT TRUE THEN$b$);
END $$;

-- The measurements of a website: every run of the schedule, and a run by hand when it asks everything
-- the schedule asked last, without a schedule every question. Taken out of data.visibility_added.
CREATE FUNCTION data.visibility_whole(w uuid,until_ms bigint) RETURNS TABLE(id uuid,measured_at bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH watched AS MATERIALIZED (
   SELECT q.id,q.created_at FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'),
 batch AS MATERIALIZED (
   SELECT b.id,b.source,b.measured_at FROM jobs.visibility_batch b WHERE b.workspace_id=w AND b.state='settled'
     AND b.measured_at<until_ms AND EXISTS(SELECT FROM watched))
 SELECT b.id,b.measured_at FROM batch b LEFT JOIN LATERAL (
   SELECT p.id FROM batch p WHERE b.source='manual' AND p.source='schedule' AND p.measured_at<b.measured_at
     AND EXISTS(SELECT FROM jobs.visibility_ask k JOIN watched q ON q.id=k.prompt WHERE k.run_id=p.id)
   ORDER BY p.measured_at DESC,p.id LIMIT 1) l ON true
 WHERE b.source='schedule' OR CASE WHEN l.id IS NOT NULL THEN NOT EXISTS(
     SELECT FROM jobs.visibility_ask k JOIN watched q ON q.id=k.prompt WHERE k.run_id=l.id
       AND NOT EXISTS(SELECT FROM jobs.visibility_ask o WHERE (o.run_id,o.prompt,o.provider)=(b.id,k.prompt,k.provider)))
   ELSE NOT EXISTS(SELECT FROM watched q WHERE q.created_at<=b.measured_at
       AND NOT EXISTS(SELECT FROM jobs.visibility_ask o WHERE o.run_id=b.id AND o.prompt=q.id)) END
$$;
CREATE OR REPLACE FUNCTION data.visibility_added(w uuid,since_ms bigint,until_ms bigint)
RETURNS TABLE(answer uuid,place uuid,kept boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH watched AS MATERIALIZED (
   SELECT q.id FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt' AND q.body->>'tracked'='true'
     AND (coalesce(w=app.module_site('visibility',false),false) OR coalesce('visibility'=ANY(app.measurement_features(w)),false))),
 whole AS MATERIALIZED (SELECT f.id,f.measured_at FROM data.visibility_whole(w,until_ms) f WHERE EXISTS(SELECT FROM watched))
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

-- What the finished runs of a period asked, whether it was answered or not. place is the measurement.
-- It is empty before the first one, where every day counts on its own. A later run that asked only a
-- part completes a measurement and adds no request to it. For a program an answer that has to stay in
-- the app is no gap, data.visibility_withheld names it.
CREATE FUNCTION data.visibility_requests(w uuid,since_ms bigint,until_ms bigint)
RETURNS TABLE(prompt uuid,provider text,model text,origin text,place uuid,measured_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH whole AS MATERIALIZED (SELECT f.id,f.measured_at FROM data.visibility_whole(w,until_ms) f),
 open AS MATERIALIZED (SELECT o.answer FROM data.visibility_open() o(answer))
 SELECT k.prompt,k.provider,k.model,data.visibility_answer_origin(k.provider),f.id,b.measured_at
 FROM jobs.visibility_batch b JOIN jobs.visibility_ask k ON k.run_id=b.id
 JOIN data.document q ON q.workspace_id=w AND q.id=k.prompt AND q.kind='prompt' AND q.body->>'tracked'='true'
 LEFT JOIN whole f ON f.id=b.id
 WHERE b.workspace_id=w AND w=app.module_site('visibility',false) AND b.state='settled'
   AND b.measured_at>=since_ms AND b.measured_at<until_ms
   AND (f.id IS NOT NULL OR NOT EXISTS(SELECT FROM whole e WHERE e.measured_at<=b.measured_at))
   AND (app.channel()='app' OR k.state<>'delivered' OR k.answer_run_id IN (SELECT o.answer FROM open o))
$$;

REVOKE ALL ON FUNCTION data.visibility_defaults(uuid),data.save_visibility_defaults(uuid,jsonb),
 jobs.visibility_batch_known(uuid,uuid),data.visibility_whole(uuid,bigint),
 data.visibility_requests(uuid,bigint,bigint) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.visibility_defaults(uuid),data.save_visibility_defaults(uuid,jsonb),
 jobs.visibility_batch_known(uuid,uuid),data.visibility_requests(uuid,bigint,bigint) TO cf_app;

-- The newest request of any run for each question and assistant, also of the run on its way. Its state
-- says whether an answer is still to come and the reason why none did. For a program an answer that
-- has to stay in the app has no row here either.
CREATE FUNCTION data.visibility_latest_requests(w uuid,since_ms bigint,until_ms bigint)
RETURNS TABLE(prompt uuid,provider text,model text,origin text,state text,reason text,answer uuid,measured_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.prompt,x.provider,x.model,data.visibility_answer_origin(x.provider),x.state,x.reason,
   CASE WHEN x.state='delivered' THEN x.answer_run_id END,x.measured_at
 FROM (SELECT DISTINCT ON (k.prompt,k.provider,CASE WHEN k.provider IN ('openrouter','local') THEN lower(btrim(k.model)) END)
     k.prompt,k.provider,k.model,k.state,k.reason,k.answer_run_id,b.measured_at
   FROM jobs.visibility_batch b JOIN jobs.visibility_ask k ON k.run_id=b.id
   WHERE b.workspace_id=w AND w=app.module_site('visibility',false) AND b.measured_at>=since_ms AND b.measured_at<until_ms
   ORDER BY k.prompt,k.provider,CASE WHEN k.provider IN ('openrouter','local') THEN lower(btrim(k.model)) END,b.measured_at DESC,b.id) x
 WHERE app.channel()='app' OR x.state<>'delivered' OR x.answer_run_id IN (SELECT o.answer FROM data.visibility_open() o(answer))
$$;

-- An app question the supplier refused. 40200 and 40210 say that its account is empty, 40203 that the
-- cost limit set there is reached. A bare 402 can be either. After a refused call the questions keep
-- waiting as before, but the cause is named meanwhile and reaches the operator.
CREATE OR REPLACE FUNCTION jobs.reject_visibility_task(ref uuid,refusal integer,http integer,whole boolean,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE why text:=CASE WHEN refusal IN (40200,40210) THEN 'balance' WHEN refusal=40203 THEN 'provider_limit'
   WHEN NOT whole THEN NULL WHEN http=402 THEN 'provider_limit' WHEN http=429 THEN 'busy' ELSE 'access' END;
BEGIN
 UPDATE jobs.visibility_task SET state='rejected',code=refusal WHERE answer=ref AND state='open' AND provider_id IS NULL;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 UPDATE data.visibility_run r SET finished_at=at_ms,failure=CASE WHEN whole THEN 'unavailable' ELSE coalesce(why,'unavailable') END,
   charged_cents=0,receipt=jsonb_build_object('provider',r.provider,'httpStatus',http,'code',refusal)
     ||CASE WHEN whole THEN '{"dispatchRefused":true}'::jsonb ELSE '{}'::jsonb END
   WHERE r.id=ref AND r.finished_at IS NULL;
 IF whole THEN
   UPDATE jobs.visibility_ask SET reason=why WHERE answer_run_id=ref;
   UPDATE data.visibility_run SET failure=why WHERE id=ref;
 END IF;
END $$;
-- A refused call hands over the code of the supplier beside the HTTP status that belongs to it.
DO $$ DECLARE source text:=pg_get_functiondef('jobs.visibility_app_step(uuid,uuid,text,jsonb)'::regprocedure);
 old_text text:='jobs.reject_visibility_task(item.answer,http,http,true,now_ms)';
BEGIN
 IF cardinality(string_to_array(source,old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of visibility_app_step'; END IF;
 EXECUTE replace(source,old_text,$b$jobs.reject_visibility_task(item.answer,coalesce((payload->>'code')::integer,http),http,true,now_ms)$b$);
END $$;

REVOKE ALL ON FUNCTION data.visibility_latest_requests(uuid,bigint,bigint) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.visibility_latest_requests(uuid,bigint,bigint) TO cf_app;
