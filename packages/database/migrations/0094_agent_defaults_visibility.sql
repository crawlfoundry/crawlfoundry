ALTER TABLE app.agent_model_rules ADD COLUMN by_role jsonb;

CREATE OR REPLACE FUNCTION app.agent_model_rules() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('revision',r.revision,'blocked',to_jsonb(r.blocked),'maximumRunCents',r.maximum_run_cents,
    'allowStorage',r.allow_storage)||CASE WHEN r.by_role IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('byRole',r.by_role) END
   FROM app.agent_model_rules r),'{"revision":0,"blocked":[],"maximumRunCents":null,"allowStorage":true}'::jsonb)
$$;

CREATE OR REPLACE FUNCTION app.set_agent_model_rules(names text[],ceiling integer,storing boolean,expected integer,choices jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF app.agent_model_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 IF choices='null'::jsonb THEN
   RETURN app.set_agent_model_rules(names,ceiling,storing,expected);
 END IF;
 IF jsonb_typeof(choices) IS DISTINCT FROM 'object' OR EXISTS(
   SELECT FROM jsonb_each(choices) e WHERE e.key NOT IN ('strategist','watcher','maker','reviewer')
     OR jsonb_typeof(e.value)<>'string' OR e.value#>>'{}' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'
 ) THEN RETURN '{"status":"invalid"}'; END IF;
 result:=app.set_agent_model_rules(names,ceiling,storing,expected);
 IF result->>'status'='changed' THEN
   UPDATE app.agent_model_rules SET by_role=nullif(choices,'{}'::jsonb) WHERE id AND revision=expected+1;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION app.set_agent_model_rules(text[],integer,boolean,integer,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.set_agent_model_rules(text[],integer,boolean,integer,jsonb) TO cf_app;

CREATE OR REPLACE FUNCTION jobs.agent_model_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.model_service();
 RETURN jsonb_build_object('catalog',(SELECT value FROM app.agent_model_catalog),
   'probes',coalesce((SELECT jsonb_agg(value) FROM app.agent_model_probe),'[]'::jsonb),
   'used',coalesce((SELECT jsonb_agg(DISTINCT n) FROM (
      SELECT fixed_model AS n FROM app.agent WHERE state<>'removed' AND fixed_provider='crawlfoundry' AND fixed_connection IS NULL
      UNION SELECT value FROM app.agent_model_rules, LATERAL jsonb_each_text(by_role)
      UNION SELECT unnest(models) FROM app.agent_model_selection) x),'[]'::jsonb));
END $$;

ALTER TABLE data.visibility_run DROP CONSTRAINT visibility_run_bound;
ALTER TABLE data.visibility_run ADD CONSTRAINT visibility_run_bound CHECK (
  (request IS NULL)<>(plan IS NULL)
  AND provider IN ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode',
    'chatgpt_app','gemini_app','local')
  AND (provider NOT IN ('chatgpt_app','gemini_app') OR plan IS NOT NULL)
  AND length(model) BETWEEN 1 AND 100
  AND authority ~ '^[0-9a-f]{64}$'
  AND profile ~ '^[0-9a-f]{64}$'
  AND maximum_cents BETWEEN 0 AND 1000000
  AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND maximum_cents)
  AND (price_version IS NULL OR price_version>0)
  AND (failure IS NULL OR (finished_at IS NOT NULL AND failure IN ('unavailable','invalid','interrupted','revoked','unresolved','empty','balance','access','provider_limit','busy')))
);

CREATE OR REPLACE FUNCTION data.finish_active_visibility(run_id uuid, configured text, result jsonb, issue text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r data.visibility_run; at_ms bigint; payload jsonb; team uuid;
 capture_cents integer; final_issue text:=issue; confirmed_unbilled boolean;
BEGIN
 IF issue IS NOT NULL AND issue NOT IN ('invalid','unavailable','interrupted','revoked','balance','access','provider_limit','busy') THEN RAISE insufficient_privilege; END IF;
 IF issue IS NULL AND result IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL) THEN RETURN false; END IF;
 IF NOT data.continue_visibility(run_id,configured) THEN final_issue:='revoked'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT organization_id INTO STRICT team FROM app.workspace WHERE id=r.workspace_id;
 IF final_issue IS NULL THEN
   PERFORM data.publish_visibility_answer(r,result,at_ms,at_ms);
   IF r.maximum_cents=0 THEN capture_cents:=0;
   ELSE capture_cents:=least(r.maximum_cents,greatest(0,coalesce((result->>'chargedCents')::integer,r.maximum_cents))); END IF;
   PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,capture_cents,r.sent_at IS NOT NULL,at_ms);
   UPDATE data.visibility_run SET finished_at=at_ms,failure=NULL,
     charged_cents=capture_cents,actual_usd=result->>'actualUsd',receipt=result->'receipt'
     WHERE id=r.id AND finished_at IS NULL;
 ELSE
   confirmed_unbilled:=coalesce((result->>'confirmedUnbilled')::boolean,false);
   IF r.provider='local' OR r.sent_at IS NULL OR confirmed_unbilled THEN
     PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,0,r.sent_at IS NOT NULL AND r.maximum_cents=0,at_ms);
     UPDATE data.visibility_run SET finished_at=at_ms,failure=final_issue,
       charged_cents=0,actual_usd='0',receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   ELSIF final_issue='revoked' AND issue IS NULL THEN
     -- Supplier already delivered a billed response before consent revocation; settle metered cost without publishing.
     capture_cents:=least(r.maximum_cents,greatest(0,coalesce((result->>'chargedCents')::integer,r.maximum_cents)));
     PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,capture_cents,true,at_ms);
     UPDATE data.visibility_run SET finished_at=at_ms,failure='revoked',
       charged_cents=capture_cents,actual_usd=result->>'actualUsd',receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   ELSE
     UPDATE data.visibility_run SET finished_at=at_ms,failure='unresolved',
       charged_cents=NULL,receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   END IF;
 END IF;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN final_issue IS DISTINCT FROM 'revoked';
END $function$;

CREATE OR REPLACE FUNCTION jobs.record_visibility_answer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.visibility_ask; b jobs.visibility_batch; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 http text:=NEW.receipt->>'httpStatus'; refused text:=CASE WHEN jobs.visibility_app(NEW.provider) AND NEW.receipt->'dispatchRefused'='true'::jsonb THEN 'conflict'
   ELSE NEW.receipt->>'limit' END; cost bigint; billed boolean; next_state text; why text;
BEGIN
 SELECT * INTO a FROM jobs.visibility_ask x WHERE x.answer_run_id=NEW.id AND x.run_id=NEW.plan
   AND x.state IN ('sending','ordered','unresolved') FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT b FROM jobs.visibility_batch WHERE id=a.run_id;
 billed:=NEW.failure IS NULL OR (NEW.failure IN ('revoked','unavailable','empty') AND NEW.actual_usd IS NOT NULL AND NEW.actual_usd::numeric>0);
 -- Without a reported amount the maximum counts, as in the operator's own meter.
 -- A receipt more than 24 hours after sending is free, also while the run is not settled yet.
 cost:=CASE WHEN NEW.failure='unresolved' THEN NULL WHEN NOT billed OR NEW.provider='local' OR (NEW.failure IS NOT NULL AND b.payer='wallet') THEN 0
   WHEN a.state='unresolved' AND NEW.sent_at<=now_ms-86400000 THEN 0
   WHEN NEW.actual_usd IS NULL OR NEW.eur_per_usd IS NULL THEN a.maximum_micros
   ELSE least(a.maximum_micros::numeric,ceil(NEW.actual_usd::numeric*NEW.eur_per_usd::numeric*b.markup*1000000))::bigint END;
 why:=CASE WHEN NEW.failure IS NULL THEN NULL WHEN refused IS NOT NULL THEN 'provider_limit'
   WHEN NEW.failure IN ('balance','access','provider_limit','busy') THEN NEW.failure WHEN http='429' THEN 'busy'
   WHEN http IN ('401','402','403') THEN 'access' WHEN http IN ('400','404','422') THEN 'request' ELSE NEW.failure END;
 next_state:=CASE
   WHEN NEW.failure IS NULL THEN 'delivered'
   WHEN NEW.failure='unresolved' THEN 'unresolved'
   WHEN billed THEN 'failed'
   -- The operator's own limit for this account is used up. Asking again would not help today.
   WHEN refused IS NOT NULL AND refused<>'conflict' THEN 'not_asked'
   WHEN b.state<>'running' OR why='request' OR NEW.failure IN ('balance','access','provider_limit') THEN 'failed'
   WHEN refused='conflict' OR a.attempts<3 THEN 'waiting' ELSE 'failed' END;
 UPDATE jobs.visibility_ask SET state=next_state,reason=why,touched_at=now_ms,
   -- Two reservations at the same moment are no attempt at the supplier.
   attempts=CASE WHEN refused='conflict' THEN greatest(0,attempts-1) ELSE attempts END,
   actual_micros=CASE WHEN next_state IN ('delivered','failed') THEN cost END
   WHERE (run_id,prompt,provider)=(a.run_id,a.prompt,a.provider);
 -- An outage pauses only this account. A late receipt says nothing about the account today.
 IF a.state='sending' AND refused IS NULL THEN
   IF NEW.failure IS NULL THEN
     UPDATE jobs.supplier_lane SET strikes=0,paused_until=NULL WHERE supplier=a.supplier AND (strikes>0 OR paused_until IS NOT NULL);
   ELSIF why IN ('busy','access','balance','provider_limit') OR NEW.failure IN ('unavailable','unresolved') THEN
     UPDATE jobs.supplier_lane l SET strikes=least(1000,l.strikes+1),paused_until=CASE
       WHEN why IN ('access','balance','provider_limit') THEN now_ms+900000
       WHEN why='busy' THEN greatest(coalesce(l.paused_until,0),now_ms+least(900000,30000*power(2,least(l.strikes,5))::integer))
       -- Single failures happen. Three in a row are an outage.
       WHEN l.strikes>=2 THEN greatest(coalesce(l.paused_until,0),now_ms+least(900000,30000*power(2,least(l.strikes-2,5))::integer))
       ELSE l.paused_until END
     WHERE l.supplier=a.supplier;
   END IF;
 END IF;
 RETURN NULL;
END $$;

-- Answers a provider refused in the last day for a reason only the operator can fix (docs/adr/0013-errors.md).
-- One entry in the activity per organization, provider, reason and UTC day. The worker asks once an hour and
-- its mail key holds the mail to one per provider, reason and day.
CREATE FUNCTION jobs.visibility_notices() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('operator_notice:visibility'));
 INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,before,after)
 SELECT x.organization_id,x.finished_at,'operatorIssue',x.actor,x.workspace_id::text,x.target,NULL,'visibility' FROM (
   SELECT DISTINCT ON (w.organization_id,v.provider,v.failure,v.finished_at/86400000) w.organization_id,v.workspace_id,v.actor,
     v.finished_at,v.provider||':'||v.failure AS target
   FROM data.visibility_run v JOIN app.workspace w ON w.id=v.workspace_id
   WHERE v.started_at>=at_ms-86400000 AND v.failure IN ('balance','access','provider_limit')
   ORDER BY w.organization_id,v.provider,v.failure,v.finished_at/86400000,v.finished_at) x
 WHERE NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=x.organization_id
   AND e.action='operatorIssue' AND e.target=x.target AND e.at/86400000=x.finished_at/86400000);
 RETURN (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('provider',v.provider,'reason',v.failure,
     'day',to_char(to_timestamp(v.finished_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
     'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id))),'[]'::jsonb)
   FROM data.visibility_run v WHERE v.started_at>=at_ms-86400000 AND v.failure IN ('balance','access','provider_limit'));
END $$;
REVOKE ALL ON FUNCTION jobs.visibility_notices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.visibility_notices() TO cf_worker;
