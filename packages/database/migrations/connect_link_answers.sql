-- AI answers from the balance at Crawl Foundry. Answers of Google follow the source of the SEO data, answers of
-- the models the source of the area "answers". The operator still pays, so budgets, runs and receipts stay those
-- of an own account. One run is one order for each supplier and every question one part of it. Crawl Foundry
-- therefore rounds once per order, and a repeated part never buys again.
ALTER TABLE app.provider_usage DROP CONSTRAINT provider_usage_bound;
ALTER TABLE app.provider_usage ADD CONSTRAINT provider_usage_bound CHECK (
   kind IN ('dataforseo','openai','gemini','anthropic','perplexity','openrouter','connect')
   AND maximum_cents BETWEEN 0 AND 100000000 AND (cost_cents IS NULL OR cost_cents BETWEEN 0 AND 100000000)
   AND (cost_cents IS NULL)=(settled_at IS NULL)
 );
-- What was agreed with Crawl Foundry. A repeated request must name exactly the same.
CREATE TABLE billing.connect_visibility (
 order_id uuid PRIMARY KEY REFERENCES billing.connect_order(id),
 -- The run in jobs.visibility_batch. Empty for a single question.
 batch_id uuid,
 seller text NOT NULL CHECK (seller IN ('dataforseo','openrouter')),
 usd numeric NOT NULL CHECK (usd>0),
 price_version integer NOT NULL CHECK (price_version>0)
);
-- Which part of an order one answer is. Stored before anything is sent.
CREATE TABLE billing.connect_answer (
 ref uuid PRIMARY KEY REFERENCES app.provider_usage(id),
 order_id uuid NOT NULL REFERENCES billing.connect_visibility(order_id),
 part integer NOT NULL CHECK (part BETWEEN 1 AND 2000),
 UNIQUE (order_id,part)
);
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['billing.connect_visibility','billing.connect_answer'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',name);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
-- Crawl Foundry carries out five requests of one installation at the same time.
INSERT INTO jobs.supplier_lane(supplier,parallel) VALUES('connect',5);

-- ---- What is offered -------------------------------------------------------
CREATE FUNCTION billing.connect_seller(provider text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN provider IN ('google_ai_overview','google_ai_mode') THEN 'dataforseo'
  WHEN provider IN ('openrouter','anthropic','perplexity') THEN 'openrouter' END
$$;
-- True only for an answer that was bought through the link at the supplier of exactly this provider.
CREATE FUNCTION billing.connect_answer_from(answer uuid,provider text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_answer a JOIN billing.connect_visibility v ON v.order_id=a.order_id
  WHERE a.ref=connect_answer_from.answer AND v.seller=billing.connect_seller(connect_answer_from.provider))
$$;
-- Chosen by the operator, for sale now and free to keep.
CREATE FUNCTION billing.connect_answers_sold(s jsonb,seller text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='selfhost' AND app.supply_source(CASE seller WHEN 'dataforseo' THEN 'data' ELSE 'answers' END)='connect'
  AND billing.connect_offered(s,'visibility') AND EXISTS(SELECT FROM jsonb_array_elements(s->'products') p
   WHERE p->>'product'='visibility' AND p->>'supplier'=seller AND p->'blocked'='false'::jsonb),false)
$$;
CREATE FUNCTION billing.connect_answer_terms(g billing.connect_grant,l billing.connect_local) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('grantId',g.id,'version',l.status#>'{tariff,priceVersion}','priceVersion',l.status#>'{tariff,priceVersion}',
  'validUntil',l.status#>'{tariff,validUntil}')
$$;
-- For the web server only. "own": answers of the models use the keys of the installation.
CREATE FUNCTION billing.connect_answers() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user='cf_app' AND app.ready() THEN jsonb_build_object(
  'own',app.service_mode()<>'selfhost' OR app.supply_source('answers')<>'connect',
  'link',(SELECT jsonb_build_object('binding',billing.connect_answer_terms(g,l),'eurPerUsd',l.status#>>'{tariff,eurPerUsd}',
     'google',billing.connect_answers_sold(l.status,'dataforseo'),'models',billing.connect_answers_sold(l.status,'openrouter'),
     'installation',g.installation,'epoch',app.config('epoch'),'sealed',x.sealed)
   FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
    JOIN billing.connect_credential c ON c.grant_id=g.id JOIN billing.connect_secret x ON x.key_hash=c.key_hash
   WHERE g.side='local' AND g.term=2 AND g.revoked_at IS NULL AND jsonb_typeof(l.status->'tariff')='object'
    AND (billing.connect_answers_sold(l.status,'dataforseo') OR billing.connect_answers_sold(l.status,'openrouter'))
   ORDER BY c.generation DESC LIMIT 1)) END
$$;
CREATE FUNCTION billing.connect_answer_valid(seller text,expected jsonb,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
  WHERE g.side='local' AND billing.connect_link_live(g) AND l.status->>'state'='active' AND billing.connect_answers_sold(l.status,seller)
   AND (l.status#>>'{tariff,validUntil}')::bigint>at_ms AND expected=billing.connect_answer_terms(g,l))
$$;

-- ---- Purchase --------------------------------------------------------------
-- Every answer is reserved here before it is sent. "limit": the limits of the link are used up. "stale": the price
-- or the state of the link changed, a new offer follows. The reference is the answer or one line of the Explorer.
CREATE FUNCTION billing.connect_answer_open(ref uuid,seller text,cap integer,expected jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); a billing.connect_answer; v billing.connect_visibility; o billing.connect_order; u app.provider_usage;
 found_run record; b jobs.visibility_batch; team uuid; oid uuid; tariff numeric; room bigint; cents bigint; n integer;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF (ref IS NOT NULL AND cap BETWEEN 1 AND 100000000 AND seller IN ('dataforseo','openrouter')) IS NOT TRUE THEN RETURN '{"state":"conflict"}'; END IF;
 -- The lock that serializes every purchase of this link.
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 SELECT * INTO a FROM billing.connect_answer x WHERE x.ref=connect_answer_open.ref;
 IF FOUND THEN
  SELECT * INTO v FROM billing.connect_visibility WHERE order_id=a.order_id;
  SELECT * INTO u FROM app.provider_usage WHERE id=a.ref;
  IF u.cost_cents IS NOT NULL OR (u.maximum_cents,u.visibility_binding,v.seller) IS DISTINCT FROM (cap,expected,connect_answer_open.seller)
   THEN RETURN '{"state":"conflict"}'; END IF;
 ELSE
  IF NOT billing.connect_answer_valid(seller,expected,at_ms) THEN RETURN '{"state":"stale"}'; END IF;
  SELECT r.provider,r.plan,w.organization_id INTO found_run FROM data.visibility_run r JOIN app.workspace w ON w.id=r.workspace_id
   WHERE r.id=connect_answer_open.ref AND r.sent_at IS NOT NULL AND r.finished_at IS NULL;
  IF NOT FOUND THEN
   SELECT p->>'provider' AS provider,NULL::uuid AS plan,x.organization_id INTO found_run FROM data.visibility_exploration x
     CROSS JOIN LATERAL jsonb_array_elements(x.providers) p
    WHERE x.sent_at IS NOT NULL AND x.finished_at IS NULL AND x.created_at>at_ms-3600000
     AND data.exploration_reference(x.id,p->>'provider')=connect_answer_open.ref LIMIT 1;
  END IF;
  IF NOT FOUND OR billing.connect_seller(found_run.provider) IS DISTINCT FROM seller THEN RETURN '{"state":"conflict"}'; END IF;
  team:=found_run.organization_id;
  SELECT * INTO b FROM jobs.visibility_batch WHERE id=found_run.plan;
  oid:=CASE WHEN b.id IS NULL THEN connect_answer_open.ref ELSE
   data.exploration_reference(b.id,concat_ws('/','connect',seller,expected->>'grantId',expected->>'priceVersion')) END;
  SELECT * INTO v FROM billing.connect_visibility WHERE order_id=oid;
  IF NOT FOUND THEN
   cents:=cap;
   -- What this supplier can cost at most in the rest of the run, never more than the confirmed limit.
   IF b.id IS NOT NULL THEN
    SELECT least(b.maximum_cents,greatest(cap,ceil(sum(q.maximum_micros)/10000.0))) INTO cents FROM jobs.visibility_ask q
     WHERE q.run_id=b.id AND q.state IN ('waiting','sending') AND billing.connect_seller(q.provider)=seller;
   END IF;
   room:=billing.connect_left(team,at_ms);
   cents:=least(cents,room);
   IF (cents>=cap) IS NOT TRUE THEN RETURN '{"state":"limit"}'; END IF;
   IF billing.connect_order_open(oid,team,'visibility','visibility',cents::integer,at_ms)<>'ok' THEN RETURN '{"state":"limit"}'; END IF;
   SELECT (l.status#>>'{tariff,eurPerUsd}')::numeric INTO STRICT tariff FROM billing.connect_local l WHERE l.grant_id=(expected->>'grantId')::uuid;
   -- The largest amount in dollars that still rounds up to these cents.
   INSERT INTO billing.connect_visibility VALUES(oid,b.id,seller,trim_scale(div(cents::numeric*10000000000000000,tariff)*0.000000000000000001),
    (expected->>'priceVersion')::integer) RETURNING * INTO v;
  END IF;
  SELECT * INTO STRICT o FROM billing.connect_order WHERE id=oid;
  SELECT coalesce(max(x.part),0)+1 INTO n FROM billing.connect_answer x WHERE x.order_id=oid;
  IF o.state<>'open' OR n>2000 THEN RETURN '{"state":"limit"}'; END IF;
  INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at,visibility_binding) VALUES(connect_answer_open.ref,'connect',cap,at_ms,expected);
  INSERT INTO billing.connect_answer VALUES(connect_answer_open.ref,oid,n) RETURNING * INTO a;
 END IF;
 RETURN (SELECT jsonb_build_object('state','ok','operation',v.order_id,'part',a.part,'usd',v.usd::text,'maximumCents',x.maximum,
   'priceVersion',v.price_version) FROM billing.connect_order x WHERE x.id=v.order_id);
END $$;
-- Finds the part again whose result is unknown. Reading it never buys.
CREATE FUNCTION billing.connect_answer_find(ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('operation',a.order_id,'part',a.part) FROM billing.connect_answer a JOIN app.provider_usage u ON u.id=a.ref
 WHERE session_user='cf_app' AND app.ready() AND a.ref=connect_answer_find.ref AND u.cost_cents IS NULL
$$;

-- The preview compares with what the organization may still buy through the link.
ALTER FUNCTION app.visibility_capacity(text,integer,jsonb) RENAME TO visibility_capacity_own;
CREATE FUNCTION app.visibility_capacity(k text,maximum integer,expected jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN k<>'connect' THEN app.visibility_capacity_own(k,maximum,expected) ELSE (SELECT session_user='cf_app' AND app.ready() AND maximum>0
   AND billing.connect_left(app.config('org')::uuid,t.at_ms)>=maximum
   AND (billing.connect_answer_valid('dataforseo',expected,t.at_ms) OR billing.connect_answer_valid('openrouter',expected,t.at_ms))
  FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms) t) END
$$;
ALTER FUNCTION app.visibility_current(text,uuid,integer,jsonb) RENAME TO visibility_current_own;
CREATE FUNCTION app.visibility_current(k text,ref uuid,maximum integer,expected jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN k<>'connect' THEN app.visibility_current_own(k,ref,maximum,expected) ELSE session_user='cf_app' AND app.ready() AND EXISTS(
   SELECT FROM app.provider_usage u JOIN billing.connect_answer a ON a.ref=u.id JOIN billing.connect_visibility v ON v.order_id=a.order_id
   WHERE u.id=visibility_current.ref AND u.kind='connect' AND u.maximum_cents=maximum AND u.cost_cents IS NULL AND u.visibility_binding=expected
     AND billing.connect_answer_valid(v.seller,expected,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)) END
$$;

-- These purchases never touched the own account, so there is nothing to take off.
CREATE OR REPLACE FUNCTION billing.installation_direct_spent(from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.spent_before_connect(from_ms)-coalesce((SELECT sum(coalesce(charged,maximum)) FROM billing.connect_order
  WHERE source<>'visibility' AND (accepted_at>=from_ms OR state IN ('open','unresolved'))),0))::bigint
$$;

-- ---- One order, one rounding -----------------------------------------------
-- Costs of a run in micros. Every order at Crawl Foundry is rounded up to a cent on its own, also here. The run
-- then never costs more than confirmed and shows what the balance paid.
CREATE FUNCTION jobs.visibility_batch_micros(run uuid,pending boolean) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(CASE WHEN x.seller IS NULL THEN x.micros ELSE ceil(x.micros/10000.0)*10000 END),0)::bigint FROM (
  SELECT q.seller,coalesce(sum(CASE WHEN a.state IN ('sending','unresolved') THEN CASE WHEN pending THEN a.maximum_micros END ELSE a.actual_micros END),0) AS micros
  FROM jobs.visibility_ask a CROSS JOIN LATERAL (SELECT CASE WHEN a.supplier='connect' THEN billing.connect_seller(a.provider) END AS seller) q
   LEFT JOIN billing.connect_answer p ON p.ref=a.answer_run_id AND q.seller IS NOT NULL
  WHERE a.run_id=run GROUP BY q.seller,p.order_id) x
$$;
CREATE OR REPLACE FUNCTION jobs.visibility_batch_used(run uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT jobs.visibility_batch_micros(run,true) $$;
-- One more cent at most when a run buys from both suppliers.
CREATE FUNCTION billing.connect_rounding(agreed jsonb) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (agreed->>'payer'='operator' AND app.service_mode()='selfhost' AND app.supply_source('data')='connect' AND app.supply_source('answers')='connect'
  AND (SELECT count(DISTINCT billing.connect_seller(l->>'provider')) FROM jsonb_array_elements(agreed->'lines') l)=2)::integer
$$;

-- ---- Settlement ------------------------------------------------------------
-- An order stays open while its run goes on or an answer without a receipt can still be fetched.
CREATE FUNCTION billing.connect_answers_open(oid uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_visibility v JOIN jobs.visibility_batch b ON b.id=v.batch_id
   WHERE v.order_id=oid AND (b.state='running' OR b.rest_cents IS NOT NULL))
  OR EXISTS(SELECT FROM billing.connect_answer a JOIN app.provider_usage u ON u.id=a.ref
   WHERE a.order_id=oid AND u.cost_cents IS NULL AND u.created_at>billing.now_ms()-108000000)
$$;

REVOKE ALL ON FUNCTION billing.connect_seller(text),billing.connect_answer_from(uuid,text),billing.connect_answers_sold(jsonb,text),billing.connect_answer_terms(billing.connect_grant,billing.connect_local),
 billing.connect_answers(),billing.connect_answer_valid(text,jsonb,bigint),billing.connect_answer_open(uuid,text,integer,jsonb),billing.connect_answer_find(uuid),
 app.visibility_capacity_own(text,integer,jsonb),app.visibility_capacity(text,integer,jsonb),app.visibility_current_own(text,uuid,integer,jsonb),
 app.visibility_current(text,uuid,integer,jsonb),jobs.visibility_batch_micros(uuid,boolean),billing.connect_rounding(jsonb),billing.connect_answers_open(uuid)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.visibility_capacity(text,integer,jsonb),app.visibility_current(text,uuid,integer,jsonb),billing.connect_answers() TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_answer_open(uuid,text,integer,jsonb),billing.connect_answer_find(uuid) TO cf_app;

-- ---- Existing functions ----------------------------------------------------
-- Each marker must match the installed definition as often as named.
DO $change$
DECLARE target text; times integer; prior text; replacement text; source text;
BEGIN
 FOR target,times,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_orders_due()',1,$old$   ELSE false END$old$,$new$   WHEN 'visibility' THEN billing.connect_answers_open(o.id)
   ELSE false END$new$),
  -- A usage of the link counts only for its own answer and only for the supplier that was asked.
  ('data.settle_visibility_operator(uuid,text,jsonb,boolean)',1,'(kind=supplier OR (',
   $new$(kind=supplier OR (kind='connect' AND billing.connect_answer_from(ref,source)) OR ($new$),
  ('data.check_visibility_empty(uuid,text,jsonb,text,text,text)',1,$old$u.kind='dataforseo'$old$,
   $new$(u.kind='dataforseo' OR (u.kind='connect' AND billing.connect_answer_from(ref,source)))$new$),
  -- The costs of single plans stay visible after the change of the source.
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',1,$old$OR (u.kind='openrouter' AND v.provider IN ('anthropic','perplexity'))$old$,
   $new$OR (u.kind='connect' AND billing.connect_answer_from(u.id,v.provider)) OR (u.kind='openrouter' AND v.provider IN ('anthropic','perplexity'))$new$),
  ('jobs.settle_visibility_batch()',2,'SELECT coalesce(sum(actual_micros),0) INTO spent FROM jobs.visibility_ask WHERE run_id=b.id;',
   'spent:=jobs.visibility_batch_micros(b.id,false);'),
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer)',1,'(cents BETWEEN least(whole,need) AND whole)',
   '(cents BETWEEN least(whole,need) AND whole+billing.connect_rounding(agreed))'),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,'rest_cents,ceil(whole_micros*n/10000.0)::bigint)',
   'rest_cents,ceil(whole_micros*n/10000.0)::bigint+billing.connect_rounding(agreed))'),
  ('jobs.next_visibility_receipt()',1,$old$a.provider IN ('google_ai_overview','google_ai_mode')$old$,
   $new$(a.supplier='connect' OR a.provider IN ('google_ai_overview','google_ai_mode'))$new$),
  -- Connected without an own key for the models: their answers come from Crawl Foundry at once.
  ('billing.connect_local_status(uuid,jsonb)',1,$old$   INSERT INTO app.supply_setting VALUES('data','connect',1,g.approver,at_ms);
  END IF;$old$,$new$   INSERT INTO app.supply_setting VALUES('data','connect',1,g.approver,at_ms);
  END IF;
  IF NOT EXISTS(SELECT FROM app.supply_setting WHERE area='answers')
    AND NOT EXISTS(SELECT FROM app.provider_setting WHERE kind IN ('openrouter','anthropic','perplexity')) THEN
   INSERT INTO app.supply_setting VALUES('answers','connect',1,g.approver,at_ms);
  END IF;$new$),
  ('billing.connect_local_view()',1,$old$'sources',jsonb_build_object('data',$old$,$new$'sources',jsonb_build_object(
    'answers',jsonb_build_object('source',app.supply_source('answers'),'revision',coalesce((SELECT revision FROM app.supply_setting WHERE area='answers'),0),
     'stored',EXISTS(SELECT FROM app.provider_setting WHERE kind IN ('openrouter','anthropic','perplexity'))),
    'data',$new$)
 ) steps(target,times,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>times+1 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
