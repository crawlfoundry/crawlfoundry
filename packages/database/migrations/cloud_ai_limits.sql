-- Keep the funding status at admission even after a later top-up. Amounts
-- and missing receipts always come from the original reservations.
CREATE UNIQUE INDEX openrouter_trial_usage ON app.system_event(target)
 WHERE event='openrouter_trial';

CREATE FUNCTION billing.trial_ai_spent(at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH period AS (SELECT app.month_start(at_ms) AS first_ms)
 SELECT coalesce(sum(cost),0)::bigint FROM (
   SELECT coalesce(u.cost_cents,u.maximum_cents) AS cost
   FROM app.provider_usage u JOIN app.system_event e ON e.target=u.id AND e.event='openrouter_trial',period
   WHERE u.kind='openrouter' AND (u.created_at>=first_ms OR u.cost_cents IS NULL)
   UNION ALL
   SELECT coalesce(s.supplier_cents,s.exposure)
   FROM billing.connect_sale s JOIN app.system_event e ON e.target=s.id AND e.event='openrouter_trial',period
   WHERE s.supplier='openrouter' AND s.state<>'denied' AND (s.sent_at>=first_ms OR s.supplier_cents IS NULL)
   UNION ALL
   SELECT ceil(p.maximum_usd*(s.offer->>'eurPerUsd')::numeric*100)
   FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
   JOIN app.system_event e ON e.target=s.id AND e.event='openrouter_trial',period
   WHERE s.supplier='openrouter' AND s.state='completed' AND s.sent_at<first_ms AND p.state='lost'
 ) charges
$$;

-- The caller holds the shared OpenRouter account lock through commit.
CREATE FUNCTION billing.reserve_trial_ai(team uuid,ref uuid,wanted integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE trial_percent constant integer:=10; cap bigint;
BEGIN
 IF team IS NULL THEN RETURN false; END IF;
 IF billing.qualified_paid_cents(team,at_ms)>0 OR EXISTS(
   SELECT FROM app.system_event WHERE target=ref AND event='openrouter_trial') THEN RETURN true; END IF;
 cap:=coalesce((SELECT (settings->>'monthlyLimitCents')::bigint FROM app.provider_setting WHERE kind='openrouter'),
   (SELECT cents FROM billing.connect_supply_limit WHERE epoch=app.config('epoch')::uuid),0);
 IF (wanted>0 AND billing.trial_ai_spent(at_ms)+wanted<=cap*trial_percent/100) IS NOT TRUE THEN RETURN false; END IF;
 INSERT INTO app.system_event(at,event,target) VALUES(at_ms,'openrouter_trial',ref);
 RETURN true;
END $$;

-- Pending calls can still become losses. Keep the existing count check as
-- well as the cash ceiling, including late receipts after research cleanup.
CREATE FUNCTION billing.cloud_text_fits(team uuid,at_ms bigint,wanted integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH losses(cents) AS (
   SELECT coalesce(u.cost_cents,u.maximum_cents,b.maximum_cents)
   FROM jobs.company_brief b LEFT JOIN app.provider_usage u ON u.id=b.id
   WHERE b.organization_id=team AND b.price_version IS NOT NULL AND coalesce(b.charged_cents,0)=0
     AND (b.settled_at IS NULL OR b.settled_at>at_ms-86400000 OR b.created_at>at_ms-86400000)
   UNION ALL
   -- A website can have paid groups followed by one unusable group.
   SELECT CASE WHEN u.cost_cents IS NULL THEN u.maximum_cents
     ELSE ceil(((a.paid->>'usd')::numeric-kept.usd)*(a.plan->>'rate')::numeric*100) END
   FROM jobs.company_brief b JOIN app.provider_usage u ON u.id=b.id
   JOIN jobs.knowledge_analysis a ON a.id=b.id AND a.organization_id=b.organization_id
   CROSS JOIN LATERAL (SELECT coalesce(sum(r::numeric),0) AS usd FROM jsonb_array_elements_text(a.receipts) r) kept
   WHERE b.organization_id=team AND b.source='analysis' AND b.price_version IS NOT NULL
     AND b.charged_cents>0 AND b.settled_at>at_ms-86400000
     AND (u.cost_cents IS NULL OR (a.paid->>'usd')::numeric>kept.usd)
   UNION ALL
   SELECT ceil(coalesce(s.cost_eur,s.maximum_eur)*100)
   FROM data.discovery_task t JOIN data.discovery_send s ON s.task_id=t.id
   WHERE t.organization_id=team AND t.kind='fanout' AND t.plan->>'channel'='cloud'
     AND (s.state='sent' OR (s.operator_only AND s.cost_eur>0))
     AND greatest(s.sent_at,s.answered_at)>at_ms-86400000
   UNION ALL
   SELECT ceil(coalesce(s.cost_eur,s.maximum_eur)*100)
   FROM billing.discovery_archive t JOIN billing.discovery_archive_line s ON s.task_id=t.id
   WHERE t.organization_id=team AND t.kind='fanout' AND t.finished_at>at_ms-86400000
     AND (s.sender_hash IS NOT NULL OR (s.operator_only AND s.cost_eur>0))
   UNION ALL
   SELECT ceil(coalesce(p.cost_usd,p.maximum_usd)*(s.offer->>'eurPerUsd')::numeric*100)
   FROM billing.connect_grant g JOIN billing.connect_sale s ON s.grant_id=g.id
   JOIN billing.connect_part p ON p.sale_id=s.id
   WHERE g.organization_id=team AND s.product='text' AND s.supplier='openrouter'
     AND (p.state IN ('sent','lost','failed') OR (p.state='answered' AND p.served_at IS NULL))
     AND greatest(p.sent_at,s.settled_at)>at_ms-86400000
 )
 SELECT wanted>0 AND count(*)<billing.unusable_text_limit() AND count(*)=count(cents)
   AND coalesce(sum(cents),0)+wanted<=100 FROM losses
$$;
REVOKE ALL ON FUNCTION billing.trial_ai_spent(bigint),billing.reserve_trial_ai(uuid,uuid,integer,bigint),
 billing.cloud_text_fits(uuid,bigint,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The meter runs before a discovery send intent. Include its hold even
-- if the process stops there. Only live, server-owned order IDs qualify.
CREATE FUNCTION billing.ai_order_payer(ref uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT w.organization_id FROM data.visibility_run v JOIN app.workspace w ON w.id=v.workspace_id
 WHERE v.id=ref AND v.finished_at IS NULL
 UNION ALL
 SELECT e.organization_id FROM data.visibility_exploration e
 WHERE e.finished_at IS NULL AND EXISTS(SELECT FROM jsonb_array_elements(e.providers) p
   WHERE data.exploration_reference(e.id,p->>'provider')=ref)
 UNION ALL
 SELECT t.organization_id FROM data.discovery_task t
 WHERE t.kind='fanout' AND t.state='running' AND t.plan->>'channel'='cloud'
   AND EXISTS(SELECT FROM generate_series(0,jsonb_array_length(t.plan->'prompts')*
     jsonb_array_length(t.plan->'models')-1) i WHERE data.discovery_meter(t.id,i)=ref)
$$;
REVOKE ALL ON FUNCTION billing.ai_order_payer(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.reserve_provider_usage(text,uuid,integer)',
   $a$IF app.provider_spent(k,app.month_start(at_ms))+maximum>$a$,
   $b$IF k='openrouter' AND app.service_mode()='cloud' THEN at_ms:=billing.now_ms(); END IF;
 IF app.provider_spent(k,app.month_start(at_ms))+maximum>$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$IF NOT billing.cloud_text_room(team,now_ms) THEN RETURN 'busy'; END IF;$a$,
   $b$PERFORM pg_advisory_xact_lock(hashtext('cf.cloud.text.'||team::text));
   now_ms:=billing.now_ms();
   IF NOT billing.cloud_text_room(team,now_ms) THEN RETURN 'busy'; END IF;
   IF billing.cloud_text_fits(team,now_ms,supplier_cents) IS NOT TRUE THEN RETURN 'ai_day'; END IF;$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$IF app.reserve_provider_usage('openrouter',ref,supplier_cents,binding)<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;$a$,
   $b$CASE app.reserve_provider_usage('openrouter',ref,supplier_cents,binding)
       WHEN 'ok' THEN NULL;
       WHEN 'limit' THEN
         IF version IS NOT NULL THEN answer:='ai_month'; END IF;
         RAISE SQLSTATE 'CF001';
       ELSE RAISE SQLSTATE 'CF001';
     END CASE;
     IF version IS NOT NULL AND NOT billing.reserve_trial_ai(team,ref,supplier_cents,billing.now_ms()) THEN
       answer:='ai_month'; RAISE SQLSTATE 'CF001';
     END IF;$b$),
  ('app.reserve_provider_usage(text,uuid,integer,jsonb)',
   $a$decision:=app.reserve_provider_usage(k,ref,maximum);$a$,
   $b$IF k='openrouter' AND app.service_mode()='cloud' THEN
   DECLARE team uuid:=billing.ai_order_payer(ref);
   BEGIN
     decision:=app.reserve_provider_usage(k,ref,maximum);
     IF decision='ok' AND team IS NOT NULL AND NOT billing.reserve_trial_ai(team,ref,maximum,billing.now_ms())
       THEN RAISE SQLSTATE 'CF001'; END IF;
   EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   END;
 ELSE
   decision:=app.reserve_provider_usage(k,ref,maximum);
 END IF;$b$),
  ('data.discovery_ai_allowed(data.discovery_task,boolean)',
   $a$PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;$a$,
   $b$IF channel='cloud' AND dispatch THEN
   PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
 ELSE
   PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
 END IF;$b$),
  ('data.discovery_intent(uuid,uuid,integer,integer,numeric)',
   $a$RETURN data.discovery_record_intent(task,held_lease,at_step,at_part,maximum);$a$,
   $b$IF t.plan->>'channel'='cloud' THEN
   DECLARE ref uuid:=data.discovery_meter(task,at_step); at_ms bigint:=billing.now_ms();
     wanted integer:=(maximum*100)::integer;
   BEGIN
     PERFORM FROM app.provider_usage u WHERE u.id=ref AND u.kind='openrouter'
       AND u.maximum_cents=wanted AND u.cost_cents IS NULL FOR UPDATE;
     IF NOT FOUND THEN RETURN 'revoked'; END IF;
     IF billing.cloud_text_fits(t.organization_id,at_ms,wanted) IS NOT TRUE
       OR NOT billing.reserve_trial_ai(t.organization_id,ref,wanted,at_ms) THEN RETURN 'limit'; END IF;
   END;
 END IF;
 RETURN data.discovery_record_intent(task,held_lease,at_step,at_part,maximum);$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$IF billing.purchase_reserve(g.organization_id,'connect',s.id,$a$,
   $b$IF p_supplier='openrouter' AND NOT billing.reserve_trial_ai(g.organization_id,s.id,supply,at_ms)
    THEN RAISE EXCEPTION 'supply' USING ERRCODE='CF402'; END IF;
  IF billing.purchase_reserve(g.organization_id,'connect',s.id,$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$IF NOT billing.connect_losses_ok(gid,billing.now_ms(),s.product)$a$,
   $b$IF s.product='text' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.cloud.text.'||g.organization_id::text));
   IF billing.cloud_text_fits(g.organization_id,billing.now_ms(),
     ceil(usd*(s.offer->>'eurPerUsd')::numeric*100)::integer) IS NOT TRUE THEN RETURN '{"state":"refused"}'; END IF;
 END IF;
 IF NOT billing.connect_losses_ok(gid,billing.now_ms(),s.product)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
