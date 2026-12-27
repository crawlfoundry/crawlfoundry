ALTER TABLE billing.connect_part
 ADD COLUMN input_tokens integer CHECK (input_tokens BETWEEN 0 AND 71582788),
 ADD COLUMN output_tokens integer CHECK (output_tokens BETWEEN 0 AND 71582788);

-- Store the counters with the first answer. Closing never parses provider data.
CREATE FUNCTION billing.connect_agent_part_close(sale uuid,part integer,cost numeric,supplier_receipts jsonb,
 data text,tokens_in integer,tokens_out integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR tokens_in IS NULL OR tokens_out IS NULL
   OR NOT EXISTS(SELECT FROM billing.connect_sale WHERE id=sale AND product='agent')
 THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.connect_part_close(sale,part,'answered',cost,supplier_receipts,data) THEN RETURN false; END IF;
 UPDATE billing.connect_part SET input_tokens=tokens_in,output_tokens=tokens_out WHERE sale_id=sale AND n=part;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION billing.connect_agent_part_close(uuid,integer,numeric,jsonb,text,integer,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_agent_part_close(uuid,integer,numeric,jsonb,text,integer,integer) TO cf_app;

-- Rotate failed settlements without extending the delivery window.
CREATE OR REPLACE FUNCTION billing.connect_sales_due() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH due AS (
   SELECT x.id FROM billing.connect_sale x, LATERAL (
     SELECT count(*) AS n,count(*) FILTER(WHERE p.state='sent') AS pending FROM billing.connect_part p WHERE p.sale_id=x.id) p
   WHERE session_user='cf_app' AND app.ready() AND x.state='sent' AND x.product IS NOT NULL AND p.pending=0
     AND x.touched_at<=billing.now_ms()-CASE WHEN p.n=0 THEN 3600000 ELSE 604800000 END
   ORDER BY coalesce(x.next_review_at,x.touched_at),x.id LIMIT 50 FOR UPDATE OF x SKIP LOCKED
 ), reviewed AS (
   UPDATE billing.connect_sale x SET next_review_at=billing.now_ms() FROM due
   WHERE x.id=due.id AND x.state='sent' RETURNING x AS sale
 )
 SELECT coalesce(jsonb_agg(billing.connect_sale_view(s.sale)),'[]') FROM reviewed s
$$;

-- Check the least recently attempted runs first, even if a link never responds.
ALTER TABLE billing.agent_connect_run ADD COLUMN checked_at bigint;
CREATE OR REPLACE FUNCTION jobs.held_connect_runs(lim integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE batch jsonb;
BEGIN
 PERFORM data.worker_only();
 WITH due AS (
   SELECT x.run_id FROM billing.agent_connect_run x JOIN jobs.agent_run r ON r.id=x.run_id
   WHERE x.receipt IS NULL AND r.settled_at IS NULL AND r.failure='acceptance_unknown'
   ORDER BY coalesce(x.checked_at,x.opened_at),x.run_id LIMIT least(greatest(coalesce(lim,20),1),50)
   FOR UPDATE OF x SKIP LOCKED
 ), checked AS (
   UPDATE billing.agent_connect_run x SET checked_at=billing.now_ms() FROM due
   WHERE x.run_id=due.run_id AND x.receipt IS NULL RETURNING x.run_id,x.grant_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('runId',run_id,'grantId',grant_id)),'[]') INTO batch FROM checked;
 RETURN batch;
END $$;

-- A lasting link sells one run. Its numbered parts share the same wallet reservation.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('billing.purchase_block(text,text,text,text)',
   $a$IF p_channel='connect' AND p_product='text' AND NOT EXISTS($a$,
   $b$IF p_channel='connect' AND p_product='agent' AND NOT billing.connect_agents_released() THEN RETURN 'closed'; END IF;
 IF p_channel='connect' AND p_product IN ('text','agent') AND NOT EXISTS($b$),
  ('billing.purchase_block(text,text,text,text)',
   $a$AND 'text'=ANY(a.products)$a$,$b$AND p_product=ANY(a.products)$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$IF NOT billing.connect_link_live(g) THEN$a$,
   $b$IF p_product IN ('text','agent') AND (p_supplier='openrouter' AND p_offer->>'supplier'=p_supplier
      AND (p_product='text' OR (price BETWEEN 1 AND 500 AND p_offer->>'agentHash'~'^[0-9a-f]{64}$'))
      AND (p_offer->>'priceVersion')::int>1 AND (p_offer->>'maximumCents')::int=price
      AND price=ceil((p_offer->>'externalUsd')::numeric*(p_offer->>'eurPerUsd')::numeric*(100+billing.channel_markup('connect')))
      AND supply=ceil((p_offer->>'externalUsd')::numeric*(p_offer->>'eurPerUsd')::numeric*100)) IS NOT TRUE
   THEN RETURN '{"state":"refused","reason":"price"}'; END IF;
 IF NOT billing.connect_link_live(g) THEN$b$),
  -- The sale row is locked. Only the next turn after a collected answer may leave.
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$IF s.product='text' AND$a$,
   $b$IF s.product='agent' AND (s.supplier='openrouter' AND p_path='agent/turn' AND cardinality(own_tags)=0
     AND billing.now_ms()<s.sent_at+900000 AND part BETWEEN 1 AND 30
     AND part=1+(SELECT count(*) FROM billing.connect_part x WHERE x.sale_id=s.id)
     AND NOT EXISTS(SELECT FROM billing.connect_part x WHERE x.sale_id=s.id AND (x.state<>'answered' OR x.served_at IS NULL)))
     IS NOT TRUE THEN RETURN '{"state":"refused"}'; END IF;
 IF s.product='text' AND$b$),
  ('billing.connect_sale_ready(uuid)',
   $a$AND billing.ranking_sale_live(s)$a$,
   $b$AND (s.product<>'agent' OR (billing.now_ms()<s.sent_at+900000 AND billing.connect_losses_ok(g.id,billing.now_ms())))
   AND billing.ranking_sale_live(s)$b$),
  ('billing.connect_part_read(uuid,uuid,text,uuid,integer)',
   $a$s.product<>'text' OR p.served_at IS NULL$a$,
   $b$s.product NOT IN ('text','agent') OR p.served_at IS NULL$b$),
  ('billing.connect_sale_close(uuid,text,integer,integer,numeric,boolean,jsonb)',
   $a$CASE WHEN s.product='text' THEN p.served_at IS NOT NULL$a$,
   $b$CASE WHEN s.product IN ('text','agent') THEN p.served_at IS NOT NULL$b$),
  -- Keep only the totals when the answers are erased. A repeated close returns the same proof.
  ('billing.connect_sale_close(uuid,text,integer,integer,numeric,boolean,jsonb)',
   $a$IF NOT billing.purchase_settle(payer,'connect',sale,charge,at_ms)$a$,
   $b$IF s.product IN ('text','agent') THEN
   IF charge IS DISTINCT FROM least(s.maximum,ceil(due*(s.offer->>'eurPerUsd')::numeric*(100+billing.channel_markup('connect'))))
     THEN RETURN NULL; END IF;
 END IF;
 IF s.product='agent' THEN
   SELECT proof||jsonb_build_object('agent',jsonb_build_object(
     'saleId',s.id,'grantId',s.grant_id,'operation',s.operation_id,'fingerprint',s.fingerprint,
     'settledAt',at_ms,'chargedCents',charge,'state',outcome,'costUsd',NULL,'rounds',parts,
     'inputTokens',coalesce(sum(p.input_tokens),0),
     'outputTokens',coalesce(sum(p.output_tokens),0)))
     INTO proof FROM billing.connect_part p WHERE p.sale_id=s.id AND p.served_at IS NOT NULL;
 END IF;
 IF NOT billing.purchase_settle(payer,'connect',sale,charge,at_ms)$b$),
  ('billing.connect_sale_view(billing.connect_sale)',
   $a$||CASE WHEN p.maximum_credits IS NULL$a$,
   $b$||CASE WHEN s.product='agent' THEN jsonb_build_object('requestHash',p.request_hash) ELSE '{}'::jsonb END
      ||CASE WHEN p.maximum_credits IS NULL$b$),
  ('billing.connect_sale_view(billing.connect_sale)',
   $a$WHERE p.sale_id=s.id)) WHERE s.id IS NOT NULL$a$,
   $b$WHERE p.sale_id=s.id)) || CASE WHEN s.product='agent'
      THEN jsonb_build_object('agentAccount',s.account_hash)
        ||CASE WHEN s.receipt ? 'agent' THEN jsonb_build_object('agent',s.receipt->'agent') ELSE '{}'::jsonb END
      ELSE '{}'::jsonb END WHERE s.id IS NOT NULL$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- A signed offer does not override an explicit choice of the installation.
CREATE FUNCTION billing.agent_link_live(g billing.connect_grant,l billing.connect_local) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='selfhost' AND g.side='local' AND g.id=l.grant_id AND billing.connect_link_live(g)
   AND billing.connect_agents_released() AND l.status->>'state'='active'
   AND (l.status#>>'{tariff,validUntil}')::bigint>extract(epoch FROM statement_timestamp())*1000
   AND (l.status#>>'{tariff,priceVersion}')::int>1 AND billing.connect_offered(l.status,'agent')
   AND l.status->'products' @> '[{"product":"agent","supplier":"openrouter","blocked":false}]',false)
$$;

CREATE OR REPLACE FUNCTION app.agent_source() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN mode='cloud' THEN 'cloud' WHEN mode IN ('selfhost','connect-local') THEN
   coalesce((SELECT kind FROM app.agent_source_setting),CASE WHEN mode='connect-local' OR (
     NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='openrouter' AND sealed IS NOT NULL)
     AND EXISTS(SELECT FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
       WHERE billing.agent_link_live(g,l))) THEN 'connect' ELSE 'own_key' END) END
 FROM (SELECT app.service_mode() AS mode) m
$$;

CREATE OR REPLACE FUNCTION app.connect_selectable() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='connect-local' OR (app.service_mode()='selfhost' AND (billing.test_profile()
   OR EXISTS(SELECT FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
     WHERE billing.agent_link_live(g,l)))),false)
$$;

-- An isolated process has no access to the provider key. Its heartbeat reports that fact.
CREATE FUNCTION jobs.agent_link_beat(id uuid,slot_count integer,running integer,opened boolean,stopping boolean,link uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 IF app.agent_source()='connect' THEN
   opened:=EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='local' AND g.id=link AND billing.connect_valid(g));
 END IF;
 PERFORM jobs.agent_beat(id,slot_count,running,opened,stopping);
END $$;

CREATE OR REPLACE FUNCTION jobs.agent_connect_grant(w uuid) RETURNS billing.connect_grant
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen billing.connect_grant;
BEGIN
 SELECT g.* INTO chosen FROM app.workspace s JOIN billing.connect_grant g ON g.side='local'
 LEFT JOIN billing.connect_local l ON l.grant_id=g.id
 WHERE s.id=w AND billing.connect_agents_released() AND app.ready() AND app.agents_enabled(s.organization_id)
   AND jobs.platform_environment(s.organization_id)
   AND CASE WHEN g.term=2 THEN billing.agent_link_live(g,l) AND EXISTS(
     SELECT FROM billing.connect_share h WHERE h.grant_id=g.id AND h.organization_id=s.organization_id)
    ELSE billing.connect_ceiling(g,s.organization_id) IS NOT NULL END
 ORDER BY g.term DESC,g.redeemed_at DESC,g.id LIMIT 1;
 IF chosen.term=2 THEN
   chosen.price_version:=(SELECT (l.status#>>'{tariff,priceVersion}')::integer FROM billing.connect_local l WHERE l.grant_id=chosen.id);
 END IF;
 RETURN chosen;
END $$;

CREATE FUNCTION billing.agent_room(g billing.connect_grant,team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.term=2 THEN (SELECT greatest(0,least(billing.connect_left(team,at_ms),
    coalesce((l.status->>'availableCents')::bigint,0)-coalesce((SELECT sum(coalesce(o.charged,o.maximum))
      FROM billing.connect_order o WHERE o.grant_id=g.id AND o.accepted_at>=l.status_at),0)))
   FROM billing.connect_local l WHERE l.grant_id=g.id)
 ELSE billing.connect_remaining(g,team,at_ms) END
$$;

REVOKE ALL ON FUNCTION billing.agent_link_live(billing.connect_grant,billing.connect_local),
 billing.agent_room(billing.connect_grant,uuid,bigint),jobs.agent_link_beat(uuid,integer,integer,boolean,boolean,uuid)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.agent_link_beat(uuid,integer,integer,boolean,boolean,uuid) TO cf_worker;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='cf_agent') THEN
   GRANT EXECUTE ON FUNCTION jobs.agent_link_beat(uuid,integer,integer,boolean,boolean,uuid) TO cf_agent;
 END IF;
END $$;

-- Admission, enqueue and local limits stay in the existing transaction.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.agent_readiness(uuid)',
   $a$WHEN NOT app.connect_selectable() THEN 'not_bound'$a$,
   $b$WHEN NOT app.connect_selectable() THEN 'not_bound'
       WHEN EXISTS(SELECT FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
         JOIN billing.connect_share h ON h.grant_id=g.id AND h.organization_id=team
         WHERE billing.agent_link_live(g,l)) THEN NULL
       WHEN EXISTS(SELECT FROM billing.connect_grant g JOIN billing.connect_share h ON h.grant_id=g.id
         WHERE h.organization_id=team AND g.side='local' AND g.term=2 AND g.revoked_at IS NULL)
         THEN 'not_released'$b$),
  ('app.agent_order_desk(uuid)',
   $a$ORDER BY billing.connect_ceiling(g,team) IS NULL$a$,
   $b$ORDER BY CASE WHEN g.term=2 THEN NOT EXISTS(
         SELECT FROM billing.connect_local l JOIN billing.connect_share h ON h.grant_id=l.grant_id
         WHERE l.grant_id=g.id AND h.organization_id=team AND billing.agent_link_live(g,l))
       ELSE billing.connect_ceiling(g,team) IS NULL END,g.term DESC$b$),
  ('data.agent_connect_offer(uuid)',
   $a$billing.connect_remaining(g,app.config('org')::uuid,at_ms)$a$,
   $b$billing.agent_room(g,app.config('org')::uuid,at_ms)$b$),
  ('jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint)',
   $a$billing.connect_remaining(g,a.organization_id,now_ms)$a$,
   $b$billing.agent_room(g,a.organization_id,now_ms)$b$),
  ('data.agent_connect_offer(uuid)',
   $a$IF g.id IS NULL THEN$a$,
   $b$IF g.id IS NULL OR (g.term=2 AND NOT EXISTS(SELECT FROM app.agent_service
     WHERE stopped_at IS NULL AND key_ready AND seen_at>at_ms-90000)) THEN$b$),
  ('jobs.agent_connect_terms(uuid,uuid,jsonb)',
   $a$AND g.id=(terms->>'grantId')::uuid$a$,
   $b$AND (g.term=1 OR (terms#>>'{price,price,model}'=terms->>'model'
       AND terms#>>'{price,hash}'~'^[0-9a-f]{64}$' AND terms#>>'{price,tariff}'~'^[0-9a-f]{64}$'
       AND app.agent_price_permitted(s.organization_id,terms#>'{price,price}')
       AND EXISTS(SELECT FROM billing.connect_local l WHERE l.grant_id=g.id
        AND (l.status#>>'{tariff,eurPerUsd}')::numeric*100=
          (terms#>>'{price,eurPerUsd}')::numeric*(100+billing.channel_markup('connect')))))
     AND g.id=(terms->>'grantId')::uuid$b$),
  ('jobs.agent_connect_allowed(jobs.task_wake,text,integer,integer,integer,boolean)',
   $a$AND jobs.agent_connect_terms(k.workspace_id,k.package_id,c.terms)$a$,
   $b$AND cap BETWEEN 1 AND 500 AND EXISTS(SELECT FROM app.workspace s
     JOIN LATERAL app.authority(substr(k.by_actor,6),s.id) x ON x.org=s.organization_id AND x.site=s.id
     WHERE s.id=k.workspace_id AND s.organization_id=k.organization_id AND x.writable
       AND app.agent_costs(s.organization_id,substr(k.by_actor,6)))
   AND (k.state<>'taken' OR NOT EXISTS(SELECT FROM billing.connect_grant g
     WHERE g.id=(c.terms->>'grantId')::uuid AND g.term=2 AND NOT EXISTS(
       SELECT FROM jobs.agent_run_price rp JOIN billing.connect_order o ON o.id=rp.run_id
       WHERE rp.run_id=k.run_id AND rp.proof=c.terms->'price' AND o.grant_id=g.id AND o.state='open'
         AND o.source='agent' AND o.organization_id=k.organization_id AND o.maximum=cap)))
   AND jobs.agent_connect_terms(k.workspace_id,k.package_id,c.terms)$b$),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',
   $a$PERFORM FROM billing.connect_grant WHERE id=(jobs.agent_connect_grant(w)).id FOR UPDATE;$a$,
   $b$PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
     PERFORM FROM billing.connect_grant WHERE id=(jobs.agent_connect_grant(w)).id FOR UPDATE;$b$),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',
   $a$billing.connect_remaining(jobs.agent_connect_grant(w),a.organization_id,at_ms)$a$,
   $b$billing.agent_room(jobs.agent_connect_grant(w),a.organization_id,at_ms)$b$),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',
   $a$NULL; -- The relay reserves the maximum. A second local posting would double it.$a$,
   $b$IF EXISTS(SELECT FROM billing.agent_connect c JOIN billing.connect_grant g ON g.id=(c.terms->>'grantId')::uuid
           WHERE c.wake_id=k.id AND g.term=2) THEN
         IF billing.connect_order_open(run,a.organization_id,'agent','agent',cap,at_ms) IS DISTINCT FROM 'ok'
           THEN RAISE SQLSTATE 'CF001'; END IF;
         IF NOT EXISTS(SELECT FROM billing.connect_order o JOIN billing.agent_connect c ON c.wake_id=k.id
             WHERE o.id=run AND o.organization_id=a.organization_id AND o.grant_id=(c.terms->>'grantId')::uuid
              AND o.source='agent' AND o.state='open') THEN RAISE SQLSTATE 'CF001'; END IF;
       END IF;$b$),
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)',
   $a$FROM billing.agent_connect_run x WHERE x.run_id=r.id) THEN RAISE check_violation; END IF;$a$,
   $b$FROM billing.agent_connect_run x WHERE x.run_id=r.id) THEN RAISE check_violation; END IF;
     IF EXISTS(SELECT FROM billing.connect_order o WHERE o.id=r.id AND o.source='agent' AND o.organization_id=r.organization_id) THEN
       PERFORM billing.connect_order_close(r.id,
         CASE WHEN x.receipt->>'state'<>'denied' THEN (x.receipt->>'saleId')::uuid END,coalesce(x.charged,0),
         CASE x.receipt->>'state' WHEN 'completed' THEN 'complete' WHEN 'unresolved' THEN 'unresolved' ELSE 'failed' END,at_ms)
       FROM billing.connect_order o LEFT JOIN billing.agent_connect_run x ON x.run_id=o.id AND x.grant_id=o.grant_id
       WHERE o.id=r.id AND o.organization_id=r.organization_id AND o.source='agent';
     END IF;$b$),
  -- A missing receipt never authorizes a local charge.
  ('jobs.recover_agent_runs(bigint)',
   $a$FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.failure IS DISTINCT FROM 'acceptance_unknown'$a$,
   $b$DECLARE held record;
 BEGIN
   FOR held IN SELECT x.id,o.grant_id,g.epoch FROM jobs.agent_run x JOIN billing.connect_order o
       ON o.id=x.id AND o.organization_id=x.organization_id AND o.source='agent' AND o.state='open'
     JOIN billing.connect_grant g ON g.id=o.grant_id
     WHERE x.failure='acceptance_unknown' AND x.settled_at IS NULL AND billing.connect_abandoned(o,g)
     ORDER BY x.created_at,x.id LIMIT 20 FOR UPDATE OF x SKIP LOCKED LOOP
     IF jobs.recover_connect_run(held.id,jsonb_build_object('state','unresolved','operation',held.id,
       'grantId',held.grant_id,'chargedCents',0,'restored',held.epoch<>app.config('epoch')::uuid))
     THEN n:=n+1; END IF;
   END LOOP;
 END;
 FOR r IN SELECT x.* FROM jobs.agent_run x WHERE x.failure IS DISTINCT FROM 'acceptance_unknown'$b$),
  ('jobs.keep_connect_receipt(jobs.agent_run,jsonb)',
   $a$IF x.receipt IS NOT NULL THEN RETURN x.charged=amount; END IF;$a$,
   $b$IF x.receipt IS NOT NULL THEN RETURN x.receipt=proof; END IF;
 IF EXISTS(SELECT FROM billing.connect_grant g WHERE g.id=x.grant_id AND g.term=2)
   AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=r.id AND o.grant_id=x.grant_id
     AND o.organization_id=r.organization_id AND o.source='agent' AND o.maximum=r.maximum_cents AND o.state='open')
 THEN RETURN false; END IF;$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
