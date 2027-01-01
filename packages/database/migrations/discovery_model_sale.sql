-- A discovery model uses the answers source, independent of the SEO account.
CREATE FUNCTION data.discovery_ai_terms(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.supply_source('answers')='connect' THEN '{"channel":"connect"}'::jsonb
 ELSE (SELECT jsonb_build_object('channel',app.service_mode(),'version',p.version,
    'priceVersion',CASE WHEN app.service_mode()='cloud' THEN w.price_version ELSE p.version END,
    'accountHash',billing.model_account(),'eurPerUsd',p.settings->>'eurPerUsd')
  FROM app.provider_setting p LEFT JOIN billing.wallet w ON w.organization_id=team
  WHERE p.kind='openrouter' AND p.sealed IS NOT NULL AND p.settings->>'eurPerUsd' IS NOT NULL
    AND (app.service_mode()='selfhost' OR (app.service_mode()='cloud' AND w.price_version IS NOT NULL
      AND billing.book_open(team) AND billing.purchase_block('cloud','openrouter','agent',billing.model_account()) IS NULL
      AND EXISTS(SELECT FROM billing.purchase_channel c JOIN app.installation i ON i.epoch=c.epoch
        WHERE c.channel='cloud' AND c.supplier='openrouter' AND c.open)
      AND billing.agreement_covers('cloud','openrouter',billing.model_account(),'agent','wallet')))) END
$$;

CREATE FUNCTION data.discovery_ai_offer(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.discovery_ai_terms(s.organization_id) FROM app.workspace s
 WHERE session_user='cf_app' AND s.id=w AND w=app.module_site('keywords',false)
   AND s.organization_id=app.config('org')::uuid
$$;
REVOKE ALL ON FUNCTION data.discovery_ai_terms(uuid),data.discovery_ai_offer(uuid) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION data.discovery_ai_offer(uuid) TO cf_app;

-- Share the rolling 24-hour allowance with other unusable Cloud texts.
CREATE FUNCTION billing.cloud_text_room(team uuid,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM jobs.company_brief x WHERE x.organization_id=team
   AND x.charged_cents=0 AND x.created_at>at_ms-86400000)
 + (SELECT count(*) FROM data.discovery_task t JOIN data.discovery_send s ON s.task_id=t.id
   WHERE t.organization_id=team AND t.kind='fanout' AND t.plan->>'channel'='cloud'
     AND s.sent_at>at_ms-86400000 AND (s.state='sent' OR (s.operator_only AND s.cost_eur>0)))
 + (SELECT count(*) FROM billing.discovery_archive t JOIN billing.discovery_archive_line s ON s.task_id=t.id
   WHERE t.organization_id=team AND t.kind='fanout' AND t.finished_at>at_ms-86400000
     AND s.operator_only AND s.cost_eur>0) < billing.unusable_text_limit()
$$;
REVOKE ALL ON FUNCTION billing.cloud_text_room(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.discovery_ai_allowed(t data.discovery_task,dispatch boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE channel text:=t.plan->>'channel'; binding jsonb:=t.plan->'binding';
BEGIN
 IF (t.kind='fanout' AND t.plan->>'meter'='ai' AND t.run_id IS NOT NULL
    AND t.plan->'priceVersion'=binding->'priceVersion'
    AND jsonb_array_length(t.plan->'models') BETWEEN 1 AND 10
    AND jsonb_array_length(t.plan->'prompts') BETWEEN 1 AND 60
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(t.plan->'models') m
      WHERE m->>'provider' IS DISTINCT FROM 'openrouter' OR m->>'tariff' IS NULL
        OR ((m->>'maximumCents')::integer>0) IS NOT TRUE)
    AND EXISTS(SELECT FROM data.discovery_run r WHERE r.workspace_id=t.workspace_id AND r.id=t.run_id
      AND r.organization_id=t.organization_id AND NOT r.removed
      AND r.market=t.plan->>'market' AND r.language=t.plan->>'language')) IS NOT TRUE THEN RETURN false; END IF;
 IF dispatch THEN
   PERFORM FROM app.membership m WHERE m.user_id=t.actor AND m.organization_id=t.organization_id
     AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit')) FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;
 IF dispatch AND (t.plan->>'epoch'=(SELECT epoch::text FROM app.installation)
   AND NOT jobs.buyer_signed_off(t.actor,t.plan->>'buyer',t.accepted_at)
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a WHERE a.org=t.organization_id
     AND a.customer=t.customer_id AND a.writable AND a.stamp=t.plan->>'stamp')) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.supply_source'));
 IF channel='connect' THEN
   RETURN app.supply_source('answers')='connect' AND jsonb_array_length(t.plan->'models')=1
     AND t.plan#>'{models,0,model}'=binding->'model' AND t.plan#>'{models,0,tariff}'=binding->'priceHash';
 END IF;
 IF channel='cloud' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.cloud.text.'||t.organization_id::text));
   IF NOT billing.cloud_text_room(t.organization_id,billing.now_ms()) THEN RETURN false; END IF;
 END IF;
 IF channel='cloud' AND billing.purchase_lock('cloud','openrouter','agent',binding->>'accountHash') IS NOT NULL
   THEN RETURN false; END IF;
 PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
 IF (binding=data.discovery_ai_terms(t.organization_id) AND channel=binding->>'channel') IS NOT TRUE
   THEN RETURN false; END IF;
 RETURN channel='selfhost' OR (channel='cloud' AND (NOT dispatch OR EXISTS(
   SELECT FROM billing.ledger_event r WHERE r.organization_id=t.organization_id AND r.kind='reserve'
     AND r.source='discovery' AND r.source_id=t.id AND r.cents=t.maximum_cents AND r.beneficiary=t.actor
     AND r.price_version=(binding->>'priceVersion')::int
     AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id))));
END $$;
REVOKE ALL ON FUNCTION data.discovery_ai_allowed(data.discovery_task,boolean) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
    $a$IF (SELECT count(*) FROM jobs.company_brief x WHERE x.organization_id=team AND x.charged_cents=0
     AND x.created_at>now_ms-86400000)>=billing.unusable_text_limit()$a$,
    $b$IF NOT billing.cloud_text_room(team,now_ms)$b$),
  ('data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb)',
    $a$separate:=late AND (t.state='cancelled' OR t.held_cents=0 OR t.held_until<=now_ms);$a$,
    $b$separate:=(late AND (t.state='cancelled' OR t.held_cents=0 OR t.held_until<=now_ms))
     OR (t.kind='fanout' AND t.plan->>'channel'='cloud' AND coalesce(cost,0)>0 AND NOT EXISTS(
       SELECT FROM data.discovery_fanout f WHERE f.order_id=t.id AND f.workspace_id=t.workspace_id
         AND f.run_id=t.run_id AND f.state<>'failed'
         AND f.prompt=t.plan->'prompts'->(at_step/jsonb_array_length(t.plan->'models'))->>'text'
         AND f.model=t.plan->'models'->(at_step%jsonb_array_length(t.plan->'models'))->>'model'));$b$),
  ('data.close_discovery(uuid,text,integer,text,jsonb,bigint)',
    $a$sum(cost_eur) FILTER (WHERE state='answered')$a$,
    $b$sum(cost_eur) FILTER (WHERE state='answered' AND NOT operator_only)$b$),
  ('data.cancel_discovery(uuid,uuid)',
    $a$sum(cost_eur) FILTER (WHERE state='answered')$a$,
    $b$sum(cost_eur) FILTER (WHERE state='answered' AND NOT operator_only)$b$),
  ('data.discovery_wallet(jsonb)',
    $a$plan->>'meter' IN ('dataforseo','seranking')$a$,
    $b$(plan->>'meter' IN ('dataforseo','seranking') OR
      (plan->>'meter'='ai' AND plan#>>'{models,0,provider}'='openrouter'))$b$),
  ('billing.discovery_needs(uuid,uuid)',
    $a$-- next order of this source$a$,
    $b$UNION ALL SELECT 'openrouter','agent',coalesce(t.plan#>>'{binding,accountHash}',''),false
 FROM data.discovery_task t WHERE t.id=p_order AND t.organization_id=p_team AND t.kind='fanout'
   AND data.discovery_wallet(t.plan)
 -- next order of this source$b$),
  ('data.discovery_lock(data.discovery_task,text)',
    $a$FOREACH part IN ARRAY$a$,
    $b$IF t.kind='fanout' THEN RETURN billing.purchase_lock('cloud','openrouter','agent',account); END IF;
 FOREACH part IN ARRAY$b$),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)',
    $a$IF t.kind='supplier_metrics' AND t.plan->>'channel' IN ('cloud','connect') THEN$a$,
    $b$IF t.kind='fanout' THEN
   IF t.actor IS DISTINCT FROM who OR data.discovery_ai_allowed(t,false) IS NOT TRUE THEN RETURN 'channel'; END IF;
   PERFORM app.lock_purchase(w);
 ELSIF t.plan->>'meter'='ai' THEN RETURN 'channel'; END IF;
 IF t.kind='supplier_metrics' AND t.plan->>'channel' IN ('cloud','connect') THEN$b$),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)',
    $a$SET state='queued',idempotency=idem$a$,
    $b$SET state='queued',plan=CASE WHEN t.kind='fanout' THEN t.plan||jsonb_build_object(
      'buyer',app.session_digest(),'stamp',app.config('stamp'),'epoch',app.config('epoch')) ELSE t.plan END,idempotency=idem$b$),
  ('data.discovery_intent(uuid,uuid,integer,integer,numeric)',
    $a$session_user<>'cf_worker'$a$, 'NOT data.discovery_ai_process()'),
  ('data.discovery_intent(uuid,uuid,integer,integer,numeric)',
    $a$t.plan->>'channel'='selfhost'
   AND app.service_mode()='selfhost'$a$,
    $b$data.discovery_ai_allowed(t,true) AND jobs.buyer_may_spend(t.workspace_id,t.organization_id,t.customer_id,t.actor,t.maximum_cents)$b$),
  ('data.discovery_intent(uuid,uuid,integer,integer,numeric)',
    $a$t.maximum_cents=prompts*(SELECT sum((m->>'maximumCents')::numeric)
     FROM jsonb_array_elements(t.plan->'models') m)$a$,
    $b$t.maximum_cents=data.discovery_cents(t.plan,prompts*(SELECT sum((m->>'maximumCents')::numeric)
     FROM jsonb_array_elements(t.plan->'models') m)/100)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION data.discovery_intent(uuid,uuid,integer,integer,numeric) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.discovery_intent(uuid,uuid,integer,integer,numeric) TO cf_app;
