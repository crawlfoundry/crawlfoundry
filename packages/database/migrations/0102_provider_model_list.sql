CREATE TABLE app.provider_model_list (
 kind text PRIMARY KEY CONSTRAINT provider_model_list_kind_provider_setting_kind_fk REFERENCES app.provider_setting(kind) ON DELETE CASCADE,
 grant_id uuid NOT NULL,
 version integer NOT NULL,
 fetched_at bigint,
 attempted_at bigint NOT NULL,
 next_at bigint NOT NULL,
 problem text,
 models jsonb NOT NULL,
 CONSTRAINT provider_model_kind CHECK (kind in ('openai','gemini','anthropic','perplexity','openrouter')),
 CONSTRAINT provider_model_problem CHECK (problem in ('auth','invalid','unavailable')),
 CONSTRAINT provider_model_size CHECK (jsonb_typeof(models)='array' and jsonb_array_length(models)<=128 and octet_length(models::text)<=262144)
);
ALTER TABLE app.provider_model_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_model_list FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.provider_model_list TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.provider_model_list FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'app.provider_model_list','shared',NULL,NULL,NULL,'{}'::jsonb,'installation' FROM app.erasure_rule;

CREATE FUNCTION app.provider_models(k text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('models',l.models,'fetchedAt',l.fetched_at,'nextAt',l.next_at,'problem',l.problem)
   FROM app.provider_model_list l JOIN app.provider_setting p USING(kind,grant_id,version)
   WHERE l.kind=k);
END $$;

-- Reserve before sending. A crashed process leaves only a one-minute wait.
CREATE FUNCTION app.claim_provider_models(k text,access_id uuid,expected int,manual boolean) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR
   (CASE WHEN manual THEN app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
     ELSE app.config('credential') IS NOT NULL END)
 THEN RAISE insufficient_privilege; END IF;
 IF NOT manual AND EXISTS(SELECT FROM app.provider_model_list
   WHERE kind=k AND grant_id=access_id AND version=expected AND next_at>at_ms)
 THEN RETURN NULL; END IF;
 PERFORM FROM app.provider_setting WHERE kind=k AND grant_id=access_id AND version=expected FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO app.provider_model_list AS l(kind,grant_id,version,attempted_at,next_at,models)
 VALUES(k,access_id,expected,at_ms,at_ms+60000,'[]')
 ON CONFLICT(kind) DO UPDATE SET version=expected,attempted_at=at_ms,next_at=at_ms+60000
 WHERE l.grant_id=access_id AND (l.version<>expected OR
   (l.attempted_at<=at_ms-60000 AND (manual OR l.next_at<=at_ms)));
 IF FOUND THEN RETURN at_ms; END IF;
 RETURN NULL;
END $$;

-- Prices and endpoints may change without changing the model or data retention.
-- The first known terms are no change: older schedules keep their approval. The
-- last known ones survive a list without a price.
CREATE FUNCTION app.measurement_since(item jsonb,prior jsonb,at_ms bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT item||jsonb_strip_nulls(jsonb_build_object('known',coalesce(fresh,prior->'known'),
   'since',CASE WHEN fresh<>prior->'known' THEN to_jsonb(at_ms) ELSE prior->'since' END))
 FROM (SELECT CASE WHEN item ? 'tariff' THEN jsonb_strip_nulls(jsonb_build_object(
   'release',item#>'{tariff,price,release}','retention',item#>'{tariff,retention}')) END AS fresh) terms
$$;
REVOKE ALL ON FUNCTION app.measurement_since(jsonb,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- A save supplies its verified list in the same transaction. A later fetch
-- must still own the attempt and the exact installation access.
CREATE FUNCTION app.store_provider_models(k text,expected int,access_id uuid,attempt bigint,items jsonb,failure text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; prior app.provider_model_list;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 missing jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR
   ((attempt IS NULL OR app.config('credential') IS NOT NULL) AND
    (app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL))
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM app.provider_setting WHERE kind=k AND version=expected FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO prior FROM app.provider_model_list WHERE kind=k AND grant_id=p.grant_id FOR UPDATE;
 IF attempt IS NOT NULL AND (access_id IS DISTINCT FROM p.grant_id OR prior.version IS DISTINCT FROM expected
   OR prior.attempted_at IS DISTINCT FROM attempt OR prior.next_at IS DISTINCT FROM attempt+60000)
 THEN RETURN false; END IF;
 IF items IS NULL AND failure IS NULL THEN
   UPDATE app.provider_model_list SET version=expected WHERE kind=k AND grant_id=p.grant_id;
   RETURN true;
 END IF;
 IF failure IS NULL THEN
   -- A refresh of identical terms keeps the original approval valid.
   SELECT coalesce(jsonb_agg(app.measurement_since(
     CASE WHEN item ? 'unpriced' AND old ? 'tariff' THEN old-'misses' ELSE item END,old,at_ms) ORDER BY pos),'[]') INTO items
   FROM jsonb_array_elements(items) WITH ORDINALITY a(item,pos)
   LEFT JOIN jsonb_array_elements(prior.models) b(old) ON old->>'model'=item->>'model';
   -- Keep only selected absences. A successful reappearance clears the counter.
   SELECT coalesce(jsonb_agg(coalesce(previous,'{}'::jsonb)||jsonb_build_object('model',m,'createdAt',previous->'createdAt',
     'misses',least(2,coalesce((previous->>'misses')::int,0)+1))),'[]') INTO missing
   FROM jsonb_array_elements_text(p.settings->'models') s(m)
   LEFT JOIN jsonb_array_elements(prior.models) b(previous) ON previous->>'model'=m
   WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(items) i WHERE i->>'model'=m);
   items:=items||missing;
 END IF;
 INSERT INTO app.provider_model_list(kind,grant_id,version,fetched_at,attempted_at,next_at,problem,models)
 VALUES(k,p.grant_id,expected,CASE WHEN failure IS NULL THEN at_ms ELSE prior.fetched_at END,
   coalesce(attempt,at_ms),at_ms+CASE WHEN failure IS NULL THEN 604800000 ELSE 3600000 END,
   failure,CASE WHEN failure IS NULL THEN items ELSE coalesce(prior.models,'[]') END)
 ON CONFLICT(kind) DO UPDATE SET grant_id=excluded.grant_id,version=excluded.version,
   fetched_at=excluded.fetched_at,attempted_at=excluded.attempted_at,next_at=excluded.next_at,
   problem=excluded.problem,models=excluded.models;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.provider_models(text),app.claim_provider_models(text,uuid,int,boolean),
 app.store_provider_models(text,int,uuid,bigint,jsonb,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.provider_models(text),app.claim_provider_models(text,uuid,int,boolean),
 app.store_provider_models(text,int,uuid,bigint,jsonb,text) TO cf_app;

-- Keep model discovery private. Only the server needs the selected rates.
CREATE FUNCTION app.measurement_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(p || CASE WHEN rates IS NULL THEN '{}'::jsonb ELSE
   jsonb_build_object('tariffs',rates,'tariffAt',l.fetched_at) END ORDER BY p->>'kind'),'[]'::jsonb)
 FROM jsonb_array_elements(app.provider_runtime()) p
 LEFT JOIN app.provider_model_list l ON session_user='cf_app' AND l.kind=p->>'kind'
   AND l.grant_id=(p->>'grantId')::uuid AND l.version=(p->>'version')::integer
 LEFT JOIN LATERAL (
   SELECT jsonb_object_agg(m->>'model',jsonb_set(m->'tariff','{fetchedAt}',
     to_jsonb(least(l.fetched_at,(m->'tariff'->>'fetchedAt')::bigint)))) rates
   FROM jsonb_array_elements(l.models) m
   WHERE m ? 'tariff' AND (m->>'model'=p->'settings'->'models'->>0 OR
     (l.kind='openrouter' AND m->>'model' IN ('anthropic/claude-haiku-5.5','perplexity/sonar')))
 ) t ON true
$$;
REVOKE ALL ON FUNCTION app.measurement_runtime() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.measurement_runtime() TO cf_app,cf_worker;

-- Only public prices of models on this schedule. No account data or key.
CREATE FUNCTION jobs.stale_measurements(sid uuid,slot_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Concurrent deliveries of one date share the attempt, even if the lookup fails.
 IF session_user='cf_worker' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('measurement:'||sid||':'||slot_ms,0));
 END IF;
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid AND tool_kind='visibility'
   AND epoch=app.config('epoch')::uuid AND state='active'
   AND (session_user='cf_worker' AND next_run_at=slot_ms AND slot_ms<=at_ms OR
     session_user='cf_app' AND organization_id=app.config('org')::uuid AND workspace_id=app.config('site')::uuid);
 IF NOT FOUND OR jobs.schedule_module_enabled(s.organization_id,s.tool_kind) IS NOT TRUE
    OR jobs.automation_ends_at(s.rhythm)<=slot_ms
    OR EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=sid AND r.slot_at=slot_ms)
    OR NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=s.workspace_id AND w.organization_id=s.organization_id
      AND w.customer_id IS NOT DISTINCT FROM s.customer_id)
 THEN RETURN '[]'; END IF;
 IF session_user='cf_app' AND (app.config('action') IS DISTINCT FROM 'start'
   OR app.permits(s.workspace_id,true) IS NOT TRUE OR jobs.manages_schedules(s.workspace_id) IS NOT TRUE
   OR (app.channel()<>'app' AND (app.config('credential')::jsonb->>'right' IS DISTINCT FROM 'run'
     OR jobs.own_agent_schedule(s.id) IS NOT TRUE))) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('kind',l.kind,'model',m->>'model',
     'grant',l.grant_id,'version',l.version,'fetched',least(l.fetched_at,(m#>>'{tariff,fetchedAt}')::bigint))),'[]')
   FROM jsonb_array_elements(s.scope#>'{agreed,lines}') line
   JOIN app.provider_model_list l ON l.kind=CASE WHEN strpos(line->>'model','/')>0
     THEN 'openrouter' ELSE line->>'provider' END
   JOIN app.provider_setting p USING(kind,grant_id,version)
   CROSS JOIN LATERAL jsonb_array_elements(l.models) m
   WHERE m->>'model'=line->>'model' AND m ? 'tariff'
     AND least(l.fetched_at,(m#>>'{tariff,fetchedAt}')::bigint)<at_ms-1209600000);
END $$;

-- A public refresh updates only this model. Never extend the life of its neighbours.
CREATE FUNCTION jobs.renew_measurement(sid uuid,slot_ms bigint,prior jsonb,item jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF item->>'model' IS DISTINCT FROM prior->>'model' OR NOT (item ?& ARRAY['prices','tariff'])
   OR NOT EXISTS(SELECT FROM jsonb_array_elements(jobs.stale_measurements(sid,slot_ms)) x WHERE x=prior)
 THEN RETURN; END IF;
 UPDATE app.provider_model_list l SET fetched_at=at_ms,
   models=(SELECT jsonb_agg(CASE WHEN m->>'model'=prior->>'model' THEN
       app.measurement_since((m-'prices'-'fallback'-'tariff')||jsonb_build_object(
         'tariff',item->'tariff','prices',item->'prices')||CASE WHEN item ? 'fallback'
         THEN jsonb_build_object('fallback',item->'fallback') ELSE '{}'::jsonb END,m,at_ms)
     WHEN m ? 'tariff' THEN jsonb_set(m,'{tariff,fetchedAt}',
       to_jsonb(least(l.fetched_at,(m#>>'{tariff,fetchedAt}')::bigint)))
     ELSE m END ORDER BY pos)
     FROM jsonb_array_elements(l.models) WITH ORDINALITY a(m,pos))
 WHERE l.kind=prior->>'kind' AND l.grant_id=(prior->>'grant')::uuid AND l.version=(prior->>'version')::int
   AND EXISTS(SELECT FROM app.provider_setting p WHERE (p.kind,p.grant_id,p.version)=(l.kind,l.grant_id,l.version))
   AND EXISTS(SELECT FROM jsonb_array_elements(l.models) m WHERE m->>'model'=prior->>'model'
     AND least(l.fetched_at,(m#>>'{tariff,fetchedAt}')::bigint)=(prior->>'fetched')::bigint);
END $$;
REVOKE ALL ON FUNCTION jobs.stale_measurements(uuid,bigint),jobs.renew_measurement(uuid,bigint,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.stale_measurements(uuid,bigint),jobs.renew_measurement(uuid,bigint,jsonb,jsonb) TO cf_worker,cf_app;

-- Reprice before the existing run, period and total checks. Never change the consent.
CREATE FUNCTION jobs.measurement_terms(agreed jsonb,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE line jsonb; m jsonb; settings jsonb; fetched bigint; prices jsonb;
 source_kind text; selected text; factor numeric; maximum numeric; estimate numeric; lines jsonb:='[]';
BEGIN
 FOR line IN SELECT * FROM jsonb_array_elements(agreed->'lines') LOOP
   source_kind:=CASE WHEN strpos(line->>'model','/')>0 THEN 'openrouter' ELSE line->>'provider' END;
   IF source_kind IN ('openai','gemini','anthropic','openrouter') AND source_kind=line->>'provider'
     AND (source_kind IN ('openai','gemini') OR app.supply_source('answers') IS DISTINCT FROM 'connect') THEN
     SELECT p.settings->'models'->>0 INTO selected FROM app.provider_setting p WHERE p.kind=source_kind;
     IF selected IS NOT NULL AND selected<>line->>'model' THEN RETURN '{"changed":true}'; END IF;
   END IF;
   SELECT item,p.settings,l.fetched_at INTO m,settings,fetched
   FROM app.provider_model_list l JOIN app.provider_setting p USING(kind,grant_id,version)
   CROSS JOIN LATERAL jsonb_array_elements(l.models) item
   WHERE l.kind=source_kind
     AND item->>'model'=line->>'model' AND item ? 'tariff'
     -- Crawl Foundry then sells these answers at its own price.
     AND (l.kind IN ('openai','gemini') OR app.supply_source('answers') IS DISTINCT FROM 'connect');
   IF FOUND THEN
     prices:=CASE WHEN least(fetched,(m#>>'{tariff,fetchedAt}')::bigint)<at_ms-1209600000
       THEN m->'fallback' ELSE m->'prices' END;
     factor:=(settings->>'eurPerUsd')::numeric*(agreed->>'markup')::numeric*1000000;
     maximum:=ceil(factor*(prices->>CASE WHEN line->>'provider' IN ('perplexity','anthropic')
       AND strpos(line->>'model','/')>0 OR coalesce((settings->>'webSearch')::boolean,true)
       THEN 'search' ELSE 'plain' END)::numeric);
     estimate:=ceil(factor*(prices->>'typical')::numeric);
     IF maximum IS NULL OR estimate IS NULL THEN RETURN NULL; END IF;
     IF maximum>(line->>'maximumMicros')::bigint OR (m->>'since')::bigint>(agreed->>'agreedAt')::bigint
       THEN RETURN '{"changed":true}'; END IF;
     line:=line||jsonb_build_object('maximumMicros',maximum,'estimatedMicros',least(estimate,maximum));
   END IF;
   lines:=lines||jsonb_build_array(line);
 END LOOP;
 RETURN jsonb_set(agreed,'{lines}',lines);
END $$;
REVOKE ALL ON FUNCTION jobs.measurement_terms(jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Bind manual orders to their quote and schedules to their approved model.
ALTER TABLE jobs.visibility_ask ADD COLUMN agreed_profile text CHECK (agreed_profile ~ '^[0-9a-f]{64}$');
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.visibility_overview(uuid,text)',
    $a$'days',v.interval_days,'remaining',v.remaining,'nextAt',v.next_at$a$,
    $b$'days',v.interval_days,'remaining',v.remaining,'nextAt',v.next_at,
       'profile',v.profile,'model',v.model$b$),
   ('jobs.reject_automation_run(jobs.automation_schedule,uuid,bigint,text,text)',
    $a$IF why IN ('creator_permission','agent_access') THEN$a$,
    $b$IF why IN ('creator_permission','agent_access') OR (s.tool_kind='visibility' AND why='price_changed') THEN$b$),
   ('jobs.automation_visibility_result(jobs.automation_run)',
    $a$'reason',CASE WHEN x.delivered=0 THEN 'no_answers' END$a$,
    $b$'reason',CASE WHEN EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.reason='price_changed')
       THEN 'price_changed' WHEN x.delivered=0 THEN 'no_answers' END$b$),
   ('app.visibility_grant_valid(app.provider_setting,jsonb,bigint)',
    $a$AND expected=jsonb_build_object('grantId',p.grant_id,$a$,
    $b$AND (NOT (expected ? 'tariffAt') OR coalesce((SELECT l.fetched_at FROM app.provider_model_list l
        WHERE l.kind=p.kind AND l.grant_id=p.grant_id AND l.version=p.version
        AND EXISTS(SELECT FROM jsonb_array_elements(l.models) m WHERE m ? 'tariff' AND
          (m->>'model'=p.settings->'models'->>0 OR (p.kind='openrouter' AND
            m->>'model' IN ('anthropic/claude-haiku-5.5','perplexity/sonar'))))),0)
         =CASE WHEN expected->>'tariffAt' ~ '^[0-9]{1,16}$' THEN (expected->>'tariffAt')::bigint END)
      AND CASE WHEN jsonb_typeof(expected)='object' THEN expected-'tariffAt' END=jsonb_build_object('grantId',p.grant_id,$b$),
   ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',
    $a$IF agreed->>'payer'='wallet' AND NOT EXISTS$a$,
    $b$agreed:=jobs.measurement_terms(agreed,at_ms);
   IF agreed IS NULL THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','prices_unavailable');
   END IF;
   IF agreed ? 'changed' THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','price_changed');
   END IF;
   IF agreed->>'payer'='wallet' AND NOT EXISTS$b$),
   ('jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint,text)',
    $a$model,maximum_micros,state,reason,touched_at)$a$,
    $b$model,maximum_micros,agreed_profile,state,reason,touched_at)$b$),
   ('jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint,text)',
    $a$l->>'model',(l->>'maximumMicros')::bigint,$a$,
    $b$l->>'model',(l->>'maximumMicros')::bigint,l->>'profile',$b$),
   ('jobs.take_visibility_ask(text,uuid,jsonb)',
    $a$a.maximum_micros,o.item AS offer$a$,$b$a.maximum_micros,a.agreed_profile,a.model,o.item AS offer$b$),
   ('jobs.take_visibility_ask(text,uuid,jsonb)',
    $a$IF q.top<>q.maximum_micros THEN$a$,
    $b$-- A server still holding the previous list leaves this question for the next poll.
   CONTINUE WHEN q.offer ? 'tariffAt' AND NOT EXISTS(
     SELECT FROM app.provider_model_list l JOIN app.provider_setting p USING(kind,grant_id,version)
     WHERE l.kind=sup AND l.fetched_at=(q.offer->>'tariffAt')::bigint);
   IF q.provider IN ('openai','anthropic','gemini','perplexity','openrouter') AND
      (q.top>q.maximum_micros OR q.model IS DISTINCT FROM q.offer->>'model' OR
       (q.agreed_profile IS NOT NULL AND q.agreed_profile IS DISTINCT FROM
         CASE WHEN b.source='schedule' THEN coalesce(q.offer->>'scheduleProfile',q.offer->>'profile')
           ELSE q.offer->>'profile' END) OR
       -- Another release or data policy since the admission.
       (b.source='schedule' AND EXISTS(SELECT FROM app.provider_model_list l
         CROSS JOIN LATERAL jsonb_array_elements(l.models) m
         WHERE l.kind=sup AND m->>'model'=q.model AND (m->>'since')::bigint>b.measured_at))) THEN
     IF b.source='schedule' THEN
       UPDATE jobs.automation_schedule s SET state='paused',updated_at=now_ms
       FROM jobs.automation_run r WHERE r.id=b.automation_run_id AND r.schedule_id=s.id
         AND s.workspace_id=b.workspace_id AND s.organization_id=b.organization_id
         AND s.state='active' AND (s.scope#>>'{agreed,agreedAt}')::bigint<=b.measured_at;
       UPDATE jobs.visibility_ask SET state='not_asked',reason='price_changed',touched_at=now_ms
         WHERE run_id=b.id AND state='waiting';
       RETURN '"next"';
     END IF;
     UPDATE jobs.visibility_ask SET state='not_asked',reason='price_changed',touched_at=now_ms
       WHERE (run_id,prompt,provider)=(b.id,q.prompt,q.provider);
     CONTINUE;
   END IF;
   IF q.top<>q.maximum_micros THEN$b$),
   -- Commands on a website check their organization for every row that names it. FOR UPDATE
   -- refuses that check, so both waited in a circle (report_lock_order.sql). Changes of the
   -- organization, its websites and its members still wait for each other.
   ('app.change_connection(uuid,uuid,jsonb)',
    $a$PERFORM FROM app.organization WHERE id=team FOR UPDATE;$a$,
    $b$PERFORM FROM app.organization WHERE id=team FOR NO KEY UPDATE;$b$),
   ('app.connection_choice(text,uuid,jsonb)',
    $a$PERFORM FROM app.organization WHERE id=team FOR UPDATE;$a$,
    $b$PERFORM FROM app.organization WHERE id=team FOR NO KEY UPDATE;$b$),
   ('app.oauth_connect_request(text,uuid,jsonb,text,text,bigint)',
    $a$PERFORM FROM app.organization WHERE id=team FOR UPDATE;$a$,
    $b$PERFORM FROM app.organization WHERE id=team FOR NO KEY UPDATE;$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- A wallet purchase has no operator reservation to check at dispatch.
CREATE FUNCTION app.measurement_current(expected jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND app.config('credential') IS NULL AND EXISTS(
   SELECT FROM app.provider_setting p WHERE p.kind='openrouter'
   AND app.visibility_grant_valid(p,expected,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
$$;
REVOKE ALL ON FUNCTION app.measurement_current(jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.measurement_current(jsonb) TO cf_app;
