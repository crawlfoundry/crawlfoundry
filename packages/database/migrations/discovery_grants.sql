-- Discovery Labs purchases belong to the self-hosted installation profile.
-- Older plans lack the grant and cannot initiate new paid requests.
CREATE FUNCTION data.discovery_profile(expected jsonb,domain_rows integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user IN ('cf_app','cf_worker') AND app.ready() AND app.service_mode()='selfhost'
   AND EXISTS(SELECT FROM app.provider_setting p
     WHERE p.kind='dataforseo' AND p.sealed IS NOT NULL AND p.settings->'keywords'='true'::jsonb
       AND p.valid_until>floor(extract(epoch FROM statement_timestamp())*1000)
       AND expected=jsonb_build_object('grantId',p.grant_id,'version',p.version,
         'priceVersion',p.price_version,'validUntil',p.valid_until,'eurPerUsd',p.settings->>'eurPerUsd')
       AND (domain_rows=0 OR domain_rows BETWEEN 1 AND (p.settings->>'domainRows')::int))
$$;
REVOKE ALL ON FUNCTION data.discovery_profile(jsonb,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_profile(jsonb,integer) TO cf_app;

-- Check the existing operator hold without making a second reservation.
-- The original daily budget must still cover this dispatch.
CREATE FUNCTION data.discovery_funded(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(t.kind IN ('metrics','related','competitor') AND t.plan->>'meter'='dataforseo'
   AND t.plan->>'channel'='selfhost' AND t.plan->>'epoch'=app.config('epoch')
   AND t.plan->'priceVersion'=t.plan#>'{binding,priceVersion}'
   AND t.plan->'eurPerUsd'=t.plan#>'{binding,eurPerUsd}'
   AND data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer ELSE 0 END)
   AND jsonb_array_length(t.plan->'requests')=jsonb_array_length(t.plan->'maximumUsd')
   AND t.maximum_cents=ceil((SELECT sum(x::numeric) FROM jsonb_array_elements_text(t.plan->'maximumUsd') x)
     *(t.plan->>'eurPerUsd')::numeric*100)
   AND EXISTS(SELECT FROM app.provider_usage u WHERE u.id=t.id AND u.kind='dataforseo'
     AND u.maximum_cents=t.maximum_cents AND u.cost_cents IS NULL
     AND u.created_at/86400000=floor(extract(epoch FROM statement_timestamp())/86400))
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
     WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable),false)
$$;
REVOKE ALL ON FUNCTION data.discovery_funded(data.discovery_task) FROM PUBLIC,cf_app,cf_worker;

-- Keep the existing idempotency, quota locking, holds and operator limits.
-- A stale quote rolls back those writes while a replay stays a replay.
ALTER FUNCTION data.admit_discovery(uuid,uuid,uuid,integer,integer) RENAME TO admit_discovery_budget;
REVOKE ALL ON FUNCTION data.admit_discovery_budget(uuid,uuid,uuid,integer,integer) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION data.admit_discovery(w uuid,task uuid,idem uuid,confirm_max integer,price_version integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE decision text; t data.discovery_task;
BEGIN
 decision:=data.admit_discovery_budget(w,task,idem,confirm_max,price_version);
 IF decision='ok' THEN
   SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task;
   IF t.kind<>'fanout' AND NOT data.discovery_funded(t) THEN RAISE SQLSTATE 'CF021'; END IF;
 END IF;
 RETURN decision;
EXCEPTION WHEN SQLSTATE 'CF021' THEN RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION data.admit_discovery(uuid,uuid,uuid,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.admit_discovery(uuid,uuid,uuid,integer,integer) TO cf_app;

-- Only the AI path may use the original unbound intent signature.
ALTER FUNCTION data.discovery_intent(uuid,uuid,integer,integer,numeric) RENAME TO discovery_record_intent;
REVOKE ALL ON FUNCTION data.discovery_record_intent(uuid,uuid,integer,integer,numeric) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION data.discovery_intent(task uuid,held_lease uuid,at_step integer,at_part integer,maximum numeric)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM data.discovery_task t WHERE t.id=task AND t.lease=held_lease AND t.kind='fanout'
    AND t.plan->>'meter'='ai') THEN RETURN 'revoked'; END IF;
 RETURN data.discovery_record_intent(task,held_lease,at_step,at_part,maximum);
END $$;
REVOKE ALL ON FUNCTION data.discovery_intent(uuid,uuid,integer,integer,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_intent(uuid,uuid,integer,integer,numeric) TO cf_worker;

-- The read capability never records an intent. One original task owns all
-- steps. A missing receipt suspends that task only, including after takeover.
CREATE FUNCTION data.discovery_labs(task uuid,held_lease uuid,at_step integer,expected jsonb,request jsonb,
 maximum_usd numeric,dispatch boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; maximum numeric;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' FOR UPDATE;
 IF NOT FOUND OR t.lease_until<=floor(extract(epoch FROM clock_timestamp())*1000) THEN RETURN 'lost'; END IF;
 IF dispatch AND EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND (s.step=at_step OR s.state='sent'))
   THEN RETURN 'sent'; END IF;
 PERFORM FROM app.provider_setting p JOIN app.provider_usage u ON u.kind=p.kind
 WHERE p.kind='dataforseo' AND u.id=task FOR SHARE OF p,u;
 IF NOT FOUND OR NOT data.discovery_funded(t) OR (at_step>=0 AND maximum_usd>0 AND
   (expected->>'validUntil')::bigint>floor(extract(epoch FROM clock_timestamp())*1000) AND
   t.plan->'binding'=expected AND t.plan->'requests'->at_step=request
   AND (t.plan->'maximumUsd'->>at_step)::numeric=maximum_usd
   AND CASE t.kind
     WHEN 'competitor' THEN at_step=0 AND request->>'product' IN ('domainSnapshot','gap')
     WHEN 'metrics' THEN request->>'product'='metrics'
     WHEN 'related' THEN request->>'product' IN ('relatedKeywords','keywordSuggestions','keywordIdeas')
     ELSE false END) IS NOT TRUE THEN RETURN 'revoked'; END IF;
 IF dispatch IS NOT TRUE THEN RETURN 'ok'; END IF;
 maximum:=ceil(maximum_usd*(t.plan->>'eurPerUsd')::numeric*10000000000)/10000000000;
 RETURN data.discovery_record_intent(task,held_lease,at_step,0,maximum);
END $$;
REVOKE ALL ON FUNCTION data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean) TO cf_worker;
