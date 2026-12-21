-- One AI purchase can contain several questions and models. Serialize the
-- check with its send intent, including when a new worker takes over.
CREATE OR REPLACE FUNCTION data.discovery_intent(task uuid,held_lease uuid,at_step integer,at_part integer,maximum numeric)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; models integer; prompts integer; model jsonb; line jsonb;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task
 WHERE id=task AND lease=held_lease AND state='running' FOR UPDATE;
 IF NOT FOUND OR t.lease_until<=floor(extract(epoch FROM clock_timestamp())*1000) THEN RETURN 'lost'; END IF;
 IF (t.kind='fanout' AND t.plan->>'meter'='ai' AND t.plan->>'channel'='selfhost'
   AND app.service_mode()='selfhost' AND t.accepted_at IS NOT NULL AND t.accepted_at<t.expires_at
   AND jsonb_typeof(t.plan->'models')='array' AND jsonb_typeof(t.plan->'prompts')='array'
   AND jsonb_typeof(t.plan->'lines')='array') IS NOT TRUE THEN RETURN 'revoked'; END IF;
 IF EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND (s.step=at_step OR s.state='sent'))
   THEN RETURN 'sent'; END IF;
 models:=jsonb_array_length(t.plan->'models');
 prompts:=jsonb_array_length(t.plan->'prompts');
 IF (models>0 AND at_step>=0 AND at_step<models*prompts AND at_part=0 AND maximum>0)
    IS NOT TRUE THEN RETURN 'revoked'; END IF;
 -- The quote has one line per model. The runner visits all models of
 -- each prompt in that order. The original task total bounds all steps.
 model:=t.plan->'models'->(at_step%models);
 line:=t.plan->'lines'->(at_step%models);
 IF (model->>'tariff' IS NOT NULL AND model->'maximumCents'=to_jsonb(maximum*100)
   AND line->>'id'=(model->>'provider')||':'||(model->>'model')
   AND line->>'currency'='EUR' AND line->'quantity'=to_jsonb(prompts)
   AND (line->>'unitPrice')::numeric=maximum
   AND t.maximum_cents=prompts*(SELECT sum((m->>'maximumCents')::numeric)
     FROM jsonb_array_elements(t.plan->'models') m)
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
     WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable))
   IS NOT TRUE THEN RETURN 'revoked'; END IF;
 RETURN data.discovery_record_intent(task,held_lease,at_step,at_part,maximum);
END $$;
