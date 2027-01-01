-- Respect stricter limits during the atomic upgrade.
DO $limits$
BEGIN
 IF (SELECT setting::bigint NOT BETWEEN 1 AND 30000 FROM pg_settings WHERE name='lock_timeout') THEN
   SET LOCAL lock_timeout = '30s';
 END IF;
 IF pg_size_bytes(current_setting('maintenance_work_mem')) > 134217728 THEN
   SET LOCAL maintenance_work_mem = '128MB';
 END IF;
 IF pg_size_bytes(current_setting('work_mem')) > 16777216 THEN
   SET LOCAL work_mem = '16MB';
 END IF;
END $limits$;

-- One Connect sale covers all its parts. Its exposure is already reserved
-- before the first send and survives a missing receipt, including older sales.
-- @online
CREATE INDEX connect_router_month ON billing.connect_sale(sent_at)
 WHERE supplier='openrouter' AND state<>'denied';
-- @online
CREATE INDEX connect_router_pending ON billing.connect_sale(sent_at)
 WHERE supplier='openrouter' AND state<>'denied' AND supplier_cents IS NULL;

-- @online
CREATE INDEX connect_router_lost ON billing.connect_part(sale_id) WHERE state='lost';
-- @online
CREATE INDEX operator_router_legacy_answers ON data.visibility_run(started_at)
 WHERE provider IN ('openrouter','anthropic','perplexity') AND finished_at IS NOT NULL
   AND (receipt->>'settlesWithResult') IS DISTINCT FROM 'true';
-- @online
CREATE INDEX operator_router_legacy_explorer ON data.visibility_exploration(created_at)
 WHERE maximum_cents>0 AND finished_at IS NOT NULL;

CREATE OR REPLACE FUNCTION app.provider_spent(k text,from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN k='dataforseo' THEN billing.installation_direct_spent(from_ms)
   ELSE (SELECT coalesce(sum(coalesce(u.cost_cents,u.maximum_cents)),0)::bigint FROM app.provider_usage u
     WHERE u.kind=k AND (u.created_at>=from_ms OR u.cost_cents IS NULL))
    + CASE WHEN k='openrouter' THEN (
      SELECT coalesce(sum(coalesce(s.supplier_cents,s.exposure)),0)::bigint FROM billing.connect_sale s
      WHERE s.supplier='openrouter' AND s.state<>'denied' AND (s.sent_at>=from_ms OR s.supplier_cents IS NULL)
    ) + (
      -- A partial delivery includes the missing part at its maximum in supplier_cents.
      SELECT coalesce(sum(ceil(p.maximum_usd*(s.offer->>'eurPerUsd')::numeric*100)),0)::bigint
      FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
      WHERE s.supplier='openrouter' AND s.state='completed' AND s.sent_at<from_ms AND p.state='lost'
    ) + (
      -- Wallet receipts from before the meter was enabled, including late receipts.
      SELECT coalesce(sum(coalesce(ceil(coalesce(v.actual_usd,v.external_usd)::numeric*
        v.eur_per_usd::numeric*100),v.maximum_cents)),0)::bigint
      FROM data.visibility_run v LEFT JOIN jobs.visibility_batch b ON b.id=v.plan
      WHERE v.provider IN ('openrouter','anthropic','perplexity') AND v.finished_at IS NOT NULL
        AND (v.maximum_cents>0 OR b.payer='wallet') AND (v.started_at>=from_ms OR v.failure='unresolved')
        AND (v.receipt->>'settlesWithResult') IS DISTINCT FROM 'true'
        AND NOT EXISTS(SELECT FROM app.provider_usage u WHERE u.id=v.id)
    ) + (
      SELECT coalesce(sum(coalesce(ceil((r->>'actualUsd')::numeric*(p->>'eurPerUsd')::numeric*100),
        (p->>'maximumCents')::integer)),0)::bigint
      FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.providers) p
      JOIN LATERAL jsonb_array_elements(e.results) r ON r->>'provider'=p->>'provider'
      WHERE e.maximum_cents>0 AND e.finished_at IS NOT NULL AND p->>'provider' IN ('openrouter','anthropic','perplexity')
        AND (e.created_at>=from_ms OR r->>'state'='unresolved')
        AND NOT EXISTS(SELECT FROM app.provider_usage u WHERE u.id=data.exploration_reference(e.id,p->>'provider'))
    ) ELSE 0 END END
$$;

-- @online
CREATE INDEX operator_router_refusals ON app.system_event(at) WHERE event='openrouter_limit';

-- Serialize with direct reservations. Standalone relays without an installation
-- account still enforce the mandatory Connect supply limit.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;$a$,
   $b$PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;
 IF p_supplier='openrouter' THEN
   PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
 END IF;$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$-- Any refusal from here on takes the sale and every counter back with it.$a$,
   $b$IF p_supplier='openrouter' THEN
   IF app.provider_spent('openrouter',app.month_start(billing.now_ms()))+supply>coalesce(
     (SELECT (p.settings->>'monthlyLimitCents')::bigint FROM app.provider_setting p WHERE p.kind='openrouter'),
     (SELECT cents FROM billing.connect_supply_limit WHERE epoch=app.config('epoch')::uuid),0) THEN
     INSERT INTO app.system_event(at,event) VALUES(billing.now_ms(),'openrouter_limit');
     RETURN '{"state":"refused","reason":"supply"}';
   END IF;
 END IF;
 -- Any refusal from here on takes the sale and every counter back with it.$b$),
  ('jobs.visibility_notices()',
   $a$FROM data.visibility_run v WHERE v.started_at>=at_ms-86400000 AND v.failure IN ('balance','access','provider_limit'));$a$,
   $b$FROM (
     SELECT provider,failure,finished_at FROM data.visibility_run
      WHERE started_at>=at_ms-86400000 AND failure IN ('balance','access','provider_limit')
     UNION ALL SELECT 'openrouter','provider_limit',at FROM app.system_event
      WHERE event='openrouter_limit' AND at>=at_ms-86400000
   ) v);$b$),
  ('app.reserve_provider_usage(text,uuid,integer)',
   $a$THEN RETURN 'limit'; END IF;
 IF k='dataforseo' AND app.connect_active()$a$,
   $b$THEN
   IF k='openrouter' THEN INSERT INTO app.system_event(at,event) VALUES(at_ms,'openrouter_limit'); END IF;
   RETURN 'limit';
 END IF;
 IF k='dataforseo' AND app.connect_active()$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
