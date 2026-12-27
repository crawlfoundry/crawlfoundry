-- The relay reads the same public list as Cloud. No account data leaves this function.
CREATE FUNCTION app.relay_agent_models() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR coalesce(app.service_mode(),'') NOT IN ('cloud','connect-cloud')
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('catalog',c.value,'rules',app.agent_model_rules(),
    'eurPerUsd',p.settings->>'eurPerUsd')
   FROM app.agent_model_catalog c CROSS JOIN app.provider_setting p
   WHERE p.kind='openrouter' AND app.agent_provider_ready(p));
END $$;
REVOKE ALL ON FUNCTION app.relay_agent_models() FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.relay_agent_models() TO cf_app;

-- A local catalog belongs to the local account. Only the choice and rules apply to both.
CREATE FUNCTION app.agent_order_desk(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.agent_source()='connect' THEN
   app.agent_model_choice(team)||jsonb_build_object('catalog',NULL,'rules',app.agent_model_rules(),
     'connectGrant',(SELECT g.id FROM billing.connect_grant g
       WHERE billing.connect_ceiling(g,team) IS NOT NULL
          OR (g.side='local' AND billing.connect_link_live(g) AND EXISTS(
            SELECT FROM billing.connect_share s JOIN billing.connect_local l ON l.grant_id=s.grant_id
             WHERE s.grant_id=g.id AND s.organization_id=team AND l.status->>'state'='active'))
       -- Match jobs.agent_connect_grant first. Links alone allow discovery.
       ORDER BY billing.connect_ceiling(g,team) IS NULL,g.redeemed_at DESC,g.id LIMIT 1))
 ELSE app.agent_model_desk(team) END
$$;

-- Only current releases with a price can be sold under a new Cloud contract.
CREATE FUNCTION app.agent_sale_price(name text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m->'price' FROM app.agent_model_catalog c, LATERAL jsonb_array_elements(c.value->'models') m
 WHERE m->>'model'=name AND m#>>'{price,model}'=name AND m#>>'{price,release}'=m->>'release'
   AND (m#>>'{price,inputUsdPer1M}')::numeric>0 AND (m#>>'{price,outputUsdPer1M}')::numeric>0
   AND NOT c.value->'held' @> jsonb_build_array(jsonb_build_object('model',name))
$$;
REVOKE ALL ON FUNCTION app.agent_order_desk(uuid),app.agent_sale_price(text) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION app.agent_price_permitted(team uuid,price jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.agent_model_rules WHERE (price->>'model')=ANY(blocked))
   AND NOT EXISTS(SELECT FROM app.agent_model_selection WHERE organization_id=team AND (price->>'model')<>ALL(models))
   AND (price#>>'{route,storage}'='none' OR (NOT EXISTS(SELECT FROM app.agent_model_rules WHERE NOT allow_storage)
     AND EXISTS(SELECT FROM app.agent_model_selection WHERE organization_id=team AND (price->>'model')=ANY(stored))))
$$;

-- A refresh may put the agreed price on the previous list, even during a price hold.
CREATE FUNCTION app.agent_kept_price(team uuid,price jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.agent_price_permitted(team,price) AND EXISTS(SELECT FROM app.agent_model_catalog c WHERE
   (app.agent_sale_price(price->>'model')=price
    OR EXISTS(SELECT FROM jsonb_array_elements(c.value->'retired') r
      WHERE r->>'state'='superseded' AND r#>'{entry,price}'=price)
    OR EXISTS(SELECT FROM jsonb_array_elements(c.value->'earlier') e
      WHERE e->'price'=price AND (e->>'until')::bigint>extract(epoch FROM statement_timestamp())*1000)))
$$;
REVOKE ALL ON FUNCTION app.agent_price_permitted(uuid,jsonb),app.agent_kept_price(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;

-- Keep the exact approved proof in the same transaction as admission and enqueue.
CREATE OR REPLACE FUNCTION jobs.keep_run_price(run uuid,kept jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; approved jsonb;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND state='queued' FOR UPDATE;
 IF NOT FOUND OR kept IS NULL OR r.provider<>'crawlfoundry' OR r.model IS DISTINCT FROM kept#>>'{price,model}'
 THEN RETURN false; END IF;
 SELECT c.terms->'price' INTO approved FROM billing.agent_connect c WHERE c.wake_id=r.wake_id;
 IF FOUND THEN
   IF approved IS DISTINCT FROM kept OR NOT kept ? 'tariff'
     OR app.agent_price_permitted(r.organization_id,kept->'price') IS NOT TRUE
   THEN RETURN false; END IF;
 ELSE
   IF NOT app.agent_model_open(r.organization_id,r.model) THEN RETURN false; END IF;
   SELECT i.terms->'price' INTO approved FROM billing.agent_instruction i WHERE i.wake_id=r.wake_id;
   IF FOUND THEN
     IF approved IS DISTINCT FROM kept OR app.agent_sale_price(r.model) IS DISTINCT FROM kept->'price'
     THEN RETURN false; END IF;
   ELSE
     SELECT d.terms->'price' INTO approved FROM billing.agent_direct d WHERE d.wake_id=r.wake_id;
     IF FOUND AND approved IS DISTINCT FROM kept THEN RETURN false; END IF;
   END IF;
 END IF;
 INSERT INTO jobs.agent_run_price(run_id,proof) VALUES(run,kept) ON CONFLICT DO NOTHING;
 RETURN EXISTS(SELECT FROM jobs.agent_run_price p WHERE p.run_id=run AND p.proof=kept);
END $$;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- The relay computes the next ceiling at the same rate as settlement.
   ('billing.connect_agent_control(uuid,uuid,text,uuid,integer,boolean)',
    $a$RETURN billing.connect_agent_view(sale,n);$a$,
    $b$RETURN billing.connect_agent_view(sale,n)||coalesce((SELECT jsonb_build_object('eurPerUsd',a.eur_per_usd)
       FROM billing.connect_agent a WHERE a.sale_id=sale AND n IS NOT NULL),'{}'::jsonb);$b$),
   -- The external client names its local model. Never override an assignment or a withdrawal.
   ('jobs.proposer_binding(uuid,uuid,text,text)',
    $a$a.model_policy='fixed' OR jsonb_typeof(b.assignment)='object'$a$,
    $b$a.model_policy='fixed' OR jsonb_typeof(b.assignment)='object' OR
       (a.role='strategist' AND a.model_policy='auto' AND b.binding IS NULL AND model_name<>'external'
        AND model_name ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'
        AND NOT EXISTS(SELECT FROM app.agent_model_rules WHERE model_name=ANY(blocked))
        AND NOT EXISTS(SELECT FROM app.agent_model_catalog c, LATERAL (
          SELECT m AS entry FROM jsonb_array_elements(c.value->'models') m
          UNION ALL SELECT r->'entry' FROM jsonb_array_elements(c.value->'retired') r
        ) x WHERE x.entry->>'model'=model_name AND x.entry#>>'{storage,kind}' IS DISTINCT FROM 'none'))$b$),
   ('jobs.start_candidate(app.agent,uuid,bigint)',
    $a$a.model_policy='fixed' OR jsonb_typeof(b.body->'assignment')='object'$a$,
    $b$a.model_policy='fixed' OR jsonb_typeof(b.body->'assignment')='object'
          OR (a.role='strategist' AND a.model_policy='auto' AND NOT b.body ? 'external')$b$),
   ('app.agent_model_view(uuid)',
    $a$app.agent_model_desk(team)$a$,
    $b$app.agent_order_desk(team)$b$),
   ('jobs.agent_models(uuid,uuid)',
    $a$app.agent_model_desk(s.organization_id)$a$,
    $b$app.agent_order_desk(s.organization_id)$b$),
   ('jobs.open_wakes(integer)',
    $a$'briefVersion',b.version)$a$,
    $b$'briefVersion',b.version)||coalesce((SELECT CASE WHEN x.terms ? 'price'
       THEN jsonb_build_object('approved',x.terms->'price')
       ELSE jsonb_build_object('legacyModel',x.terms->>'model') END FROM (
         SELECT terms FROM billing.agent_connect WHERE wake_id=k.id
         UNION ALL SELECT terms FROM billing.agent_instruction WHERE wake_id=k.id) x),'{}'::jsonb)$b$),
   ('jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint)',
    $a$terms:=jsonb_build_object('grantId',g.id,'priceVersion',g.price_version);$a$,
    $b$terms:=jsonb_build_object('grantId',g.id,'priceVersion',g.price_version)
       ||CASE WHEN rates ? 'price' THEN jsonb_build_object('price',rates->'price') ELSE '{}'::jsonb END;$b$),
   ('jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint)',
    $a$terms:=terms||jsonb_build_object('inputUsdPer1M',rates->'inputUsdPer1M','outputUsdPer1M',rates->'outputUsdPer1M');$a$,
    $b$terms:=terms||jsonb_build_object('inputUsdPer1M',rates->'inputUsdPer1M','outputUsdPer1M',rates->'outputUsdPer1M')
       ||CASE WHEN rates ? 'price' THEN jsonb_build_object('price',rates->'price') ELSE '{}'::jsonb END;$b$),
   ('billing.approve_agent_seller(jsonb,text)',
    $a$FROM jsonb_object_keys(t))=15$a$,
    $b$FROM jsonb_object_keys(t))=CASE WHEN t ? 'release' THEN 16 ELSE 15 END$b$),
   ('billing.approve_agent_seller(jsonb,text)',
    $a$p.settings->'models' ? (t->>'model')$a$,
    $b$CASE WHEN t ? 'release' THEN app.agent_sale_price(t->>'model')->>'release'=t->>'release'
      ELSE p.settings->'models' ? (t->>'model') END$b$),
   ('jobs.instruction_scope(uuid,uuid,text)',
    $a$p.settings->'models' ? a.fixed_model$a$,
    $b$CASE WHEN c.terms ? 'release' THEN app.agent_sale_price(a.fixed_model)->>'release'=c.terms->>'release'
      OR EXISTS(SELECT FROM billing.agent_instruction i JOIN jobs.task_wake h ON h.id=i.wake_id
        JOIN jobs.agent_run_price rp ON rp.run_id=h.run_id
        WHERE i.seller_id=c.id AND h.state='taken' AND h.workspace_id=w AND h.package_id=task
          AND rp.proof=i.terms->'price' AND rp.proof#>>'{price,release}'=c.terms->>'release')
      ELSE p.settings->'models' ? a.fixed_model END$b$),
   ('data.order_instruction(uuid,uuid,uuid,jsonb)',
    $a$current_terms=approved-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M']$a$,
    $b$current_terms=approved-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M','price']
    AND (NOT approved ? 'price' OR (approved#>'{price,price}'=app.agent_sale_price(approved->>'model')
       AND approved#>>'{price,eurPerUsd}'=approved->>'eurPerUsd'
       AND app.agent_model_open((current_terms->>'organization')::uuid,approved->>'model')))$b$),
   ('data.order_instruction(uuid,uuid,uuid,jsonb)',
    $a$i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M']$a$,
    $b$i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M','price']$b$),
   ('data.order_instruction(uuid,uuid,uuid,jsonb)',
    $a$i.expires_at<=stamp OR$a$,
    $b$i.expires_at<=stamp OR i.terms->'price' IS DISTINCT FROM approved->'price' OR$b$),
   ('jobs.instruction_allowed(jobs.task_wake,text,integer,integer,integer,boolean)',
    $a$i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M']$a$,
    $b$(NOT i.terms ? 'price' OR (i.terms#>>'{price,eurPerUsd}'=i.terms->>'eurPerUsd' AND
      CASE WHEN k.state='taken' THEN EXISTS(SELECT FROM jobs.agent_run_price p
        WHERE p.run_id=k.run_id AND p.proof=i.terms->'price' AND app.agent_kept_price(k.organization_id,p.proof->'price'))
      ELSE i.terms#>'{price,price}'=app.agent_sale_price(model_name) AND app.agent_model_open(k.organization_id,model_name) END))
    AND i.terms-ARRAY['expiresAt','inputUsdPer1M','outputUsdPer1M','price']$b$),
   ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)',
    $a$OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_instruction WHERE wake_id=r.wake_id)$a$,
    $b$OR fx IS DISTINCT FROM (SELECT terms->>'eurPerUsd' FROM billing.agent_instruction WHERE wake_id=r.wake_id)
      OR EXISTS(SELECT FROM billing.agent_instruction i LEFT JOIN jobs.agent_run_price p ON p.run_id=r.id
        WHERE i.wake_id=r.wake_id AND i.terms ? 'price' AND (p.proof IS DISTINCT FROM i.terms->'price'
         OR app.agent_kept_price(r.organization_id,p.proof->'price') IS NOT TRUE))$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
