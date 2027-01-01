-- One attempt per installation, including failed downloads. Never advance fetched_at here.
CREATE FUNCTION jobs.agent_model_price_check() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint; previous bigint; fetched bigint;
BEGIN
 PERFORM app.model_service();
 SELECT price_check_at,fetched_at INTO previous,fetched FROM app.agent_model_catalog WHERE id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 stamp:=greatest(billing.now_ms(),fetched+1);
 IF previous>stamp-600000 THEN RETURN jsonb_build_object('claimed',false,'at',previous); END IF;
 UPDATE app.agent_model_catalog SET price_check_at=stamp WHERE id;
 RETURN jsonb_build_object('claimed',true,'at',stamp);
END $$;
REVOKE ALL ON FUNCTION jobs.agent_model_price_check() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.agent_model_price_check() TO cf_worker,cf_app;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='cf_agent') THEN
   GRANT EXECUTE ON FUNCTION jobs.agent_model_price_check() TO cf_agent;
 END IF;
END $$;

ALTER TABLE jobs.agent_start DROP CONSTRAINT agent_start_reason, ADD
 CONSTRAINT agent_start_reason CHECK (start_reason IN ('model_price','no_agent','no_match','model_missing','model_blocked','too_expensive','device_never','device_silent','device_signed_out','device_outdated','device_blocked','device_preview','device_error','device_unsuited','paused','agent_budget','nothing_to_do','review','deferred','task_removed','preview_outdated','preview_expired','repository_changed','off','changed','stopped','budget_exhausted','time_limit','module_disabled','start_forbidden','costs_forbidden','archived','operator_not_owner','storage_changed','no_model','connect_balance','wallet_balance','site_cap','organization_limit','spending','approver','installation_disabled','installation_paused','key_missing','key_untested','provider_access','provider_balance','provider_limit','key_limit','operator_only','wallet_in_use','rate_missing','limit_missing','settings_invalid','model_price_changed','service_never','service_silent','service_key','computer_disabled','not_bound','not_paired','pairing_expired','payer','acceptance_unknown','catalog_missing','provider_busy','model_unavailable','service_busy','waiting','device_loading','device_limit','own_computer','cloud_unreleased','connect_unreleased','relay_unavailable','agent_reserved','busy','refused','unavailable'));
ALTER TABLE jobs.knowledge_analysis DROP CONSTRAINT knowledge_analysis_reason_check,
 ADD CONSTRAINT knowledge_analysis_reason_check CHECK(reason IN
 ('model_price','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted'));

DO $$
DECLARE body text; marker text:=$a$'not_exposed'::text$a$;
BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT body FROM pg_constraint
 WHERE conrelid='data.discovery_task'::regclass AND conname='discovery_task_bound';
 IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected discovery check'; END IF;
 EXECUTE format('ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound,
   ADD CONSTRAINT discovery_task_bound %s',replace(body,marker,marker||$a$, 'model_price'::text$a$));
END $$;

-- Retain all source and destination checks when extending the result.
DO $$
DECLARE body text; marker text:=$a$'little'::text$a$;
BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT body FROM pg_constraint
 WHERE conrelid='jobs.company_brief'::regclass AND conname='company_brief_bound';
 IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected brief check'; END IF;
 EXECUTE format('ALTER TABLE jobs.company_brief DROP CONSTRAINT company_brief_bound,
   ADD CONSTRAINT company_brief_bound %s',replace(body,marker,marker||$a$, 'model_price'::text$a$));
END $$;

CREATE FUNCTION jobs.save_connect_price_refusal(ref uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF jobs.save_connect_text(ref,NULL) IS DISTINCT FROM 'failed' THEN RETURN NULL; END IF;
 UPDATE jobs.company_brief b SET result='model_price' WHERE b.id=ref AND b.result='failed'
   AND b.settled_at IS NULL AND EXISTS(SELECT FROM billing.connect_order o
    WHERE o.id=b.id AND o.organization_id=b.organization_id AND o.source='text' AND o.state='open');
 RETURN 'failed';
END $$;
REVOKE ALL ON FUNCTION jobs.save_connect_price_refusal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.save_connect_price_refusal(uuid) TO cf_app,cf_worker;

-- A repeated fetch must see the same refusal, even after a relay restart.
ALTER TABLE billing.connect_part ADD COLUMN price_changed boolean NOT NULL DEFAULT false
 CHECK (NOT price_changed OR (state='failed' AND cost_usd=0));
ALTER TABLE billing.connect_agent_call ADD COLUMN price_changed boolean NOT NULL DEFAULT false
 CHECK (NOT price_changed OR state='failed');

CREATE FUNCTION billing.connect_price_refusal(sale uuid,part integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR NOT EXISTS(
   SELECT FROM billing.connect_sale s WHERE s.id=sale AND s.supplier='openrouter' AND s.product IN ('text','agent')
 ) THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.connect_part_close(sale,part,'failed',0,'[]'::jsonb,NULL) THEN RETURN false; END IF;
 UPDATE billing.connect_part SET price_changed=true WHERE sale_id=sale AND n=part AND state='failed' AND cost_usd=0;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.connect_price_refusal(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.connect_price_refusal(uuid,integer) TO cf_app;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.finish_discovery(uuid,uuid,text,integer,text,jsonb)',
    $a$'provider','limit','not_exposed'$a$,
    $b$'provider','limit','not_exposed','model_price'$b$),
   ('jobs.agent_run_reason(jobs.agent_run)',
    $a$'provider_busy','model_unavailable'$a$,
    $b$'provider_busy','model_unavailable','model_price'$b$),
   ('jobs.settle_company_brief(uuid,text,integer,integer,numeric)',
    $a$result=coalesce(result,outcome),charged_cents=charge$a$,
    $b$result=CASE WHEN coalesce(result,outcome)='model_price' AND (charge IS DISTINCT FROM 0
      OR supplier_cents IS DISTINCT FROM 0) THEN 'failed' ELSE coalesce(result,outcome) END,charged_cents=charge$b$),
   ('jobs.operator_entries(bigint,boolean,uuid)',
    $a$coalesce(b.result,'running'),NULL,b.maximum_cents$a$,
    $b$CASE WHEN b.result='model_price' THEN 'failed' ELSE coalesce(b.result,'running') END,
    CASE WHEN b.result='model_price' THEN b.result END,b.maximum_cents$b$),
   ('jobs.operator_entries(bigint,boolean,uuid)',
    $a$'no_access','invalid_response','unknown_receipt'$a$,
    $b$'no_access','model_price','invalid_response','unknown_receipt'$b$),
   ('billing.connect_part_read(uuid,uuid,text,uuid,integer)',
    $a$'tags',p.tags,'answer',p.answer$a$,
    $b$'tags',p.tags,'answer',p.answer,'priceChanged',p.price_changed$b$),
   ('billing.connect_agent_end(uuid,uuid,integer,jsonb)',
    $a$SET state=CASE WHEN result->>'state'='failed'$a$,
    $b$SET price_changed=(result->>'state'='failed' AND result->>'reason'='model_price') IS TRUE,
     state=CASE WHEN result->>'state'='failed'$b$),
   ('billing.connect_agent_view(uuid,integer)',
    $a$'reply',c.reply)$a$,
    $b$'reply',c.reply)||CASE WHEN c.price_changed THEN '{"reason":"model_price"}'::jsonb ELSE '{}'::jsonb END$b$),
   ('jobs.answer_lab_finish(jsonb,jsonb,jsonb)',
    $a$IF NOT unknown_cost AND j.state='running'$a$,
    $b$IF outcome->>'reason' IS DISTINCT FROM 'model_price' AND NOT unknown_cost AND j.state='running'$b$),
   ('jobs.answer_lab_finish(jsonb,jsonb,jsonb)',
    $a$AND reason IS NOT NULL ORDER BY part LIMIT 1$a$,
    $b$AND reason IS NOT NULL ORDER BY (reason='model_price') DESC,part LIMIT 1$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
