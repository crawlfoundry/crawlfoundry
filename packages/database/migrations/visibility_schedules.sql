-- One AI schedule per website inside jobs.automation_schedule. One run is jobs.visibility_batch: one purchase
-- and one row in the order list, started by the schedule or by a person. jobs.visibility_ask is its work list.
-- An answer stays a data.visibility_run. Its column plan holds the id of the run that ordered it.

-- Until now a schedule of this kind could be stored but never started (not_supported). It has no agreed price.
DELETE FROM jobs.automation_schedule WHERE tool_kind='visibility';
CREATE UNIQUE INDEX automation_schedule_visibility ON jobs.automation_schedule(workspace_id) WHERE tool_kind='visibility';

-- Micros are millionths of a euro with the markup of the channel. Only the whole run is rounded to cents.
CREATE TABLE jobs.visibility_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('schedule','manual')),
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  -- Empty after the schedule was deleted. Nothing more is sent then, the run is only settled.
  automation_run_id uuid UNIQUE REFERENCES jobs.automation_run(id) ON DELETE SET NULL,
  actor text NOT NULL,
  request uuid NOT NULL,
  -- operator: the installation pays the supplier itself. wallet: the balance of the organization pays.
  payer text NOT NULL CHECK (payer IN ('operator','wallet')),
  price_version integer NOT NULL CHECK (price_version>0),
  markup numeric(6,3) NOT NULL CHECK (markup BETWEEN 1 AND 100),
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','settled')),
  maximum_cents integer NOT NULL CHECK (maximum_cents>=0),
  budget_micros bigint NOT NULL CHECK (budget_micros BETWEEN 0 AND maximum_cents::bigint*10000),
  cost_cents integer CHECK (cost_cents BETWEEN 0 AND maximum_cents),
  -- Held after the settlement for answers without a receipt, at most 24 hours after the oldest was sent.
  rest_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  rest_cents integer CHECK (rest_cents>0),
  rest_until bigint,
  -- One point in time for all answers of the run, even if some arrive after midnight.
  measured_at bigint NOT NULL,
  served_at bigint NOT NULL DEFAULT 0,
  finished_at bigint,
  UNIQUE (organization_id,request),
  CHECK ((state='settled')=(finished_at IS NOT NULL) AND (state='settled')=(cost_cents IS NOT NULL)),
  CHECK ((rest_cents IS NULL)=(rest_until IS NULL) AND (rest_cents IS NULL OR state='settled'))
);
CREATE INDEX visibility_batch_running ON jobs.visibility_batch(served_at,id) WHERE state='running';
CREATE INDEX visibility_batch_rest ON jobs.visibility_batch(rest_until) WHERE rest_cents IS NOT NULL;
CREATE INDEX visibility_batch_site ON jobs.visibility_batch(workspace_id,measured_at DESC);

CREATE TABLE jobs.visibility_ask (
  run_id uuid NOT NULL REFERENCES jobs.visibility_batch(id) ON DELETE CASCADE,
  prompt uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN
    ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','local')),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  -- The account that carried out the request. Several providers can share the limit of OpenRouter.
  supplier text,
  state text NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting','sending','delivered','failed','unresolved','not_asked')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  maximum_micros bigint NOT NULL CHECK (maximum_micros>=0),
  actual_micros bigint CHECK (actual_micros BETWEEN 0 AND maximum_micros),
  -- The last data.visibility_run, also the id of the answer document.
  answer_run_id uuid REFERENCES data.visibility_run(id) ON DELETE SET NULL,
  reason text CHECK (length(reason) BETWEEN 1 AND 40),
  touched_at bigint NOT NULL,
  -- Never bought twice: a run asks one question at one provider once.
  PRIMARY KEY (run_id,prompt,provider),
  CHECK (state NOT IN ('sending','unresolved') OR supplier IS NOT NULL),
  CHECK ((state IN ('delivered','failed'))=(actual_micros IS NOT NULL))
);
CREATE INDEX visibility_ask_open ON jobs.visibility_ask(run_id,state) WHERE state IN ('waiting','sending','unresolved');
CREATE INDEX visibility_ask_sending ON jobs.visibility_ask(supplier) WHERE state='sending';
CREATE INDEX visibility_ask_run ON jobs.visibility_ask(answer_run_id,run_id) WHERE answer_run_id IS NOT NULL;

-- Requests at the same time and the pause after an outage, for each supplier account of the installation.
CREATE TABLE jobs.supplier_lane (
  supplier text PRIMARY KEY,
  parallel smallint NOT NULL CHECK (parallel BETWEEN 1 AND 200),
  paused_until bigint,
  strikes smallint NOT NULL DEFAULT 0 CHECK (strikes BETWEEN 0 AND 1000)
);
INSERT INTO jobs.supplier_lane(supplier,parallel) VALUES
  ('openai',16),('gemini',12),('openrouter',24),('anthropic',8),('perplexity',8),('dataforseo',16),('local',1);

-- Cost limits of the whole run. ref is the run or, for the rest after the settlement, its rest_id.
CREATE TABLE billing.visibility_batch_hold (
  batch_id uuid NOT NULL REFERENCES jobs.visibility_batch(id) ON DELETE CASCADE,
  ref uuid NOT NULL,
  budget uuid NOT NULL REFERENCES billing.budget(id),
  "window" text NOT NULL,
  amount integer NOT NULL CHECK (amount>=0),
  settled boolean NOT NULL DEFAULT false,
  captured integer CHECK (captured BETWEEN 0 AND amount),
  settled_at bigint,
  PRIMARY KEY (ref,budget),
  CHECK (settled=(captured IS NOT NULL) AND settled=(settled_at IS NOT NULL))
);
CREATE INDEX visibility_batch_hold_spent ON billing.visibility_batch_hold(budget,settled_at) WHERE settled;
CREATE INDEX visibility_batch_hold_batch ON billing.visibility_batch_hold(batch_id);

DO $$
DECLARE t regclass;
BEGIN
 FOREACH t IN ARRAY ARRAY['jobs.visibility_batch','jobs.visibility_ask','jobs.supplier_lane','billing.visibility_batch_hold']::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',t);
 END LOOP;
END $$;

-- ---------- Money of a run ----------
CREATE FUNCTION billing.hold_visibility_batch(b jobs.visibility_batch,ref uuid,cents integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE l billing.budget; bucket text;
BEGIN
 IF cents IS NULL OR cents<0 THEN RAISE check_violation; END IF;
 IF cents=0 THEN RETURN 'ok'; END IF;
 IF b.payer='wallet' AND NOT billing.wallet_reserve(b.organization_id,'visibility',ref,b.actor,cents,cents,b.price_version,at_ms)
   THEN RAISE SQLSTATE 'CF002'; END IF;
 FOR l IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(b.workspace_id,b.organization_id,
     (SELECT w.customer_id FROM app.workspace w WHERE w.id=b.workspace_id),b.actor) k ON k.id=x.id
   WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF l.period='monthly' THEN PERFORM billing.roll_period(l.id,at_ms); END IF;
   bucket:=CASE l.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE l.period END;
   IF NOT billing.hold_counter(l,bucket,cents) THEN RAISE SQLSTATE 'CF001'; END IF;
   INSERT INTO billing.visibility_batch_hold(batch_id,ref,budget,"window",amount) VALUES(b.id,ref,l.id,bucket,cents);
 END LOOP;
 RETURN 'ok';
EXCEPTION
 WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 WHEN SQLSTATE 'CF002' THEN RETURN 'balance';
 -- The seller has no open agreement for this data (billing.guard_purchase_reservation).
 WHEN insufficient_privilege THEN RETURN 'closed';
END $$;

CREATE FUNCTION billing.close_visibility_batch(b jobs.visibility_batch,ref uuid,held integer,capture integer,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF (capture BETWEEN 0 AND held) IS NOT TRUE THEN RAISE check_violation; END IF;
 IF held=0 THEN RETURN; END IF;
 IF b.payer='wallet' AND NOT billing.wallet_settle(b.organization_id,'visibility',ref,capture,at_ms)
   THEN RAISE check_violation; END IF;
 FOR h IN SELECT l.*,x.period FROM billing.visibility_batch_hold l JOIN billing.budget x ON x.id=l.budget
     WHERE l.ref=close_visibility_batch.ref AND NOT l.settled ORDER BY x.id FOR UPDATE OF l,x LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0 ELSE capture END
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.visibility_batch_hold l SET settled=true,captured=capture,settled_at=at_ms WHERE l.ref=close_visibility_batch.ref AND NOT l.settled;
END $$;

-- ---------- Start ----------
-- The one place that knows whether a website still buys answers. Closing a website replaces it.
CREATE FUNCTION jobs.visibility_site_open(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT EXISTS(SELECT FROM app.workspace WHERE id=w) $$;

-- agreed is written by the server only: payer, priceVersion, markup and one line per provider.
CREATE FUNCTION jobs.visibility_terms_valid(agreed jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_typeof(agreed->'lines')='array' AND agreed->>'payer' IN ('operator','wallet')
   AND agreed->>'priceVersion' ~ '^[1-9][0-9]{0,8}$' AND agreed->>'markup' ~ '^[1-9][0-9]?([.][0-9]{1,3})?$'
   AND CASE WHEN jsonb_typeof(agreed->'lines')='array' THEN
     jsonb_array_length(agreed->'lines') BETWEEN 1 AND 8 AND NOT EXISTS(
       SELECT FROM jsonb_array_elements(agreed->'lines') l
       WHERE (l->>'estimatedMicros' ~ '^[0-9]{1,12}$' AND l->>'maximumMicros' ~ '^[0-9]{1,12}$'
         AND length(l->>'provider') BETWEEN 1 AND 40 AND length(l->>'model') BETWEEN 1 AND 100
         AND (l->>'estimatedMicros')::bigint<=(l->>'maximumMicros')::bigint) IS NOT TRUE)
     AND (SELECT count(DISTINCT l->>'provider') FROM jsonb_array_elements(agreed->'lines') l)=jsonb_array_length(agreed->'lines')
   END,false)
$$;

-- The approval of a schedule: the terms, the moment and the most all its runs may cost until the end date.
-- Only a schedule whose answers are all free may run without an end.
CREATE FUNCTION jobs.visibility_consent_valid(agreed jsonb,rhythm jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jobs.visibility_terms_valid(agreed) AND agreed->>'agreedAt' ~ '^[1-9][0-9]{0,15}$'
   AND CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(agreed->'lines') l WHERE (l->>'maximumMicros')::bigint>0)
     THEN agreed->>'totalCents' ~ '^[1-9][0-9]{0,15}$' AND rhythm->>'endDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     ELSE true END,false)
$$;
ALTER TABLE jobs.automation_schedule ADD CONSTRAINT automation_schedule_visibility_end
 CHECK (tool_kind<>'visibility' OR jobs.visibility_consent_valid(scope->'agreed',rhythm));

-- Creates the run, its work list and one reservation. The caller holds billing.lock_parents.
-- Questions beyond the first count stay visible as not asked.
CREATE FUNCTION jobs.open_visibility_batch(kind text,w uuid,run uuid,who text,req uuid,prompts uuid[],first_count integer,
 agreed jsonb,maximum integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b jobs.visibility_batch; decision text;
BEGIN
 INSERT INTO jobs.visibility_batch(source,organization_id,workspace_id,automation_run_id,actor,request,payer,price_version,
   markup,maximum_cents,budget_micros,measured_at)
 SELECT kind,x.organization_id,w,run,who,req,agreed->>'payer',(agreed->>'priceVersion')::integer,
   (agreed->>'markup')::numeric,maximum,maximum::bigint*10000,at_ms
 FROM app.workspace x WHERE x.id=w RETURNING * INTO STRICT b;
 INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,maximum_micros,state,reason,touched_at)
 SELECT b.id,p.id,l->>'provider',l->>'model',(l->>'maximumMicros')::bigint,
   CASE WHEN p.pos<=first_count THEN 'waiting' ELSE 'not_asked' END,CASE WHEN p.pos>first_count THEN 'limit' END,at_ms+p.pos
 FROM unnest(prompts) WITH ORDINALITY p(id,pos) CROSS JOIN jsonb_array_elements(agreed->'lines') l;
 decision:=billing.hold_visibility_batch(b,b.id,maximum,at_ms);
 IF decision<>'ok' THEN DELETE FROM jobs.visibility_batch WHERE id=b.id; END IF;
 RETURN decision;
END $$;

CREATE FUNCTION jobs.admit_automation_visibility(s jobs.automation_schedule,rid uuid,slot_ms bigint,at_ms bigint,
 m_start bigint,m_end bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE agreed jsonb:=s.scope->'agreed'; prompts uuid[]; total integer; n integer; each_micros bigint; top_micros bigint;
 whole_micros bigint; left_cents bigint; rest_cents bigint; need_cents bigint; maximum integer; decision text;
BEGIN
 IF NOT jobs.visibility_terms_valid(agreed) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','no_price');
 END IF;
 IF NOT jobs.visibility_site_open(s.workspace_id) OR EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
     WHERE o.id=s.organization_id AND 'visibility'=ANY(i.disabled_modules||o.disabled_modules)) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','permission');
 END IF;
 IF agreed->>'payer'='wallet' AND NOT EXISTS(SELECT FROM billing.wallet x WHERE x.organization_id=s.organization_id
     AND x.price_version=(agreed->>'priceVersion')::integer) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','price_changed');
 END IF;
 SELECT coalesce(array_agg(d.id ORDER BY d.created_at,d.id),'{}') INTO prompts FROM (
   SELECT q.id,q.created_at FROM data.document q WHERE q.workspace_id=s.workspace_id AND q.kind='prompt'
     AND q.body->>'tracked'='true' AND (s.scope->>'prompts'='tracked' OR s.scope->'promptIds' ? q.id::text)
   ORDER BY q.created_at,q.id LIMIT 200) d;
 total:=cardinality(prompts);
 IF total=0 THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','no_prompts'); END IF;
 SELECT sum((l->>'estimatedMicros')::bigint),max((l->>'maximumMicros')::bigint),sum((l->>'maximumMicros')::bigint)
   INTO each_micros,top_micros,whole_micros FROM jsonb_array_elements(agreed->'lines') l;
 UPDATE jobs.automation_schedule SET estimated_run_cents=ceil(each_micros*total/10000.0)::integer
   WHERE id=s.id AND estimated_run_cents<>ceil(each_micros*total/10000.0)::integer;
 IF s.cap_per_run_cents IS NULL OR s.cap_per_month_cents IS NULL THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded');
 END IF;
 -- New questions join only while the expected cost plus the dearest single answer fits the confirmed limit,
 -- or while the limit covers the highest price of every answer.
 n:=CASE WHEN each_micros=0 AND top_micros<=s.cap_per_run_cents::bigint*10000 THEN total
   WHEN each_micros=0 THEN 0
   ELSE least(total::numeric,greatest(floor((s.cap_per_run_cents::bigint*10000-top_micros)::numeric/each_micros),
     floor(s.cap_per_run_cents::bigint*10000/whole_micros::numeric)))::integer END;
 IF n<1 THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded'); END IF;
 -- A run that the month cannot pay for would lack answers and could not be compared.
 left_cents:=s.cap_per_month_cents-jobs.automation_month_spent(s,m_start,m_end);
 need_cents:=least(ceil((each_micros*n+top_micros)/10000.0)::bigint,ceil(whole_micros*n/10000.0)::bigint);
 IF need_cents>left_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','month_cap_exceeded');
 END IF;
 -- The confirmed total also covers runs started by hand between the dates. Null while everything is free.
 rest_cents:=(agreed->>'totalCents')::bigint-(
   SELECT coalesce(sum(CASE WHEN b.state='running' THEN b.maximum_cents ELSE b.cost_cents+coalesce(b.rest_cents,0) END),0)
   FROM jobs.visibility_batch b JOIN jobs.automation_run r ON r.id=b.automation_run_id
   WHERE r.schedule_id=s.id AND b.measured_at>=(agreed->>'agreedAt')::bigint);
 IF need_cents>rest_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','total_cap_exceeded');
 END IF;
 maximum:=least(s.cap_per_run_cents::bigint,left_cents,rest_cents,ceil(whole_micros*n/10000.0)::bigint)::integer;
 decision:=jobs.open_visibility_batch('schedule',s.workspace_id,rid,s.created_by,rid,prompts,n,agreed,maximum,at_ms);
 IF decision<>'ok' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','denied'); END IF;
 UPDATE jobs.automation_run SET status='started',cost_cents=maximum WHERE id=rid;
 RETURN jobs.automation_decision(s,rid,'admit_visibility');
END $$;

-- "Measure now" for many questions. Returns at once, the server sends the questions.
CREATE FUNCTION jobs.start_visibility_batch(w uuid,req uuid,picks jsonb,agreed jsonb,cents integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); at_ms bigint; client uuid; prior record;
 prompts uuid[]; whole bigint; need bigint; decision text;
BEGIN
 IF session_user<>'cf_app' OR req IS NULL OR NOT jobs.visibility_terms_valid(agreed)
   OR jsonb_typeof(picks) IS DISTINCT FROM 'array' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT x.customer_id INTO client FROM app.workspace x WHERE x.id=w AND x.organization_id=team;
 IF NOT FOUND OR NOT jobs.visibility_site_open(w) THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_parents(w,team,client,who);
 PERFORM app.lock_module(w,'visibility');
 PERFORM app.lock_purchase(w);
 SELECT b.workspace_id,b.actor INTO prior FROM jobs.visibility_batch b WHERE b.organization_id=team AND b.request=req;
 IF FOUND THEN RETURN CASE WHEN (prior.workspace_id,prior.actor)=(w,who) THEN 'replay' ELSE 'conflict' END; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT array_agg(d.id ORDER BY p.pos) INTO prompts FROM jsonb_array_elements(picks) WITH ORDINALITY p(item,pos)
   JOIN data.document d ON d.workspace_id=w AND d.kind='prompt' AND d.id=(p.item->>'prompt')::uuid
     AND d.version=(p.item->>'version')::integer;
 IF prompts IS NULL OR cardinality(prompts)<>jsonb_array_length(picks) OR cardinality(prompts)>200
   OR (SELECT count(DISTINCT x) FROM unnest(prompts) x)<>cardinality(prompts) THEN RETURN 'conflict'; END IF;
 IF agreed->>'payer'='wallet' AND NOT EXISTS(SELECT FROM billing.wallet x WHERE x.organization_id=team
     AND x.price_version=(agreed->>'priceVersion')::integer) THEN RETURN 'conflict'; END IF;
 SELECT ceil(sum((l->>'maximumMicros')::bigint)*cardinality(prompts)/10000.0),
     ceil((sum((l->>'estimatedMicros')::bigint)*cardinality(prompts)+max((l->>'maximumMicros')::bigint))/10000.0)
   INTO whole,need FROM jsonb_array_elements(agreed->'lines') l;
 -- Enough for the expected cost and one dear answer, never more than all maxima together.
 IF (cents BETWEEN least(whole,need) AND whole) IS NOT TRUE OR cents>10000000 THEN RETURN 'conflict'; END IF;
 decision:=jobs.open_visibility_batch('manual',w,NULL,who,req,prompts,cardinality(prompts),agreed,cents,at_ms);
 IF decision='ok' THEN PERFORM app.changed(w); END IF;
 RETURN decision;
END $$;

-- Taking over the single plans, in the transaction that saves the schedule. Answers already on their way
-- are finished and settled by their old plan. The first run waits for them (visibility_query_pending).
CREATE FUNCTION jobs.retire_visibility_plans(w uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE
   OR NOT EXISTS(SELECT FROM jobs.automation_schedule WHERE workspace_id=w AND tool_kind='visibility')
   THEN RAISE insufficient_privilege; END IF;
 UPDATE data.visibility_plan SET remaining=0,next_at=NULL WHERE workspace_id=w AND remaining>0;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;

-- ---------- Sending ----------
-- Why nothing more may be asked. NULL while the run may go on. After six hours the rest counts as unavailable,
-- otherwise a missing provider would keep the run open forever.
CREATE FUNCTION jobs.visibility_batch_stop(b jobs.visibility_batch) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN NOT jobs.visibility_site_open(b.workspace_id) THEN 'closed'
   WHEN EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=b.organization_id
     AND 'visibility'=ANY(i.disabled_modules||o.disabled_modules)) THEN 'module'
   WHEN NOT EXISTS(SELECT FROM app.authority(b.actor,b.workspace_id) p
     JOIN app.membership m ON m.organization_id=p.org AND m.user_id=b.actor AND m.active
     WHERE p.org=b.organization_id AND p.writable AND (m.role IN ('owner','admin') OR m.level='manage'
       OR (b.source='manual' AND m.level='edit'))) THEN 'permission'
   WHEN b.source='schedule' AND NOT EXISTS(SELECT FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
     WHERE r.id=b.automation_run_id AND s.state='active' AND s.created_by=b.actor) THEN 'schedule'
   WHEN b.measured_at<floor(extract(epoch FROM clock_timestamp())*1000)-21600000 THEN 'unavailable' END
$$;

-- What a run has spent, what is on its way and what has no receipt yet.
CREATE FUNCTION jobs.visibility_batch_used(run uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(CASE WHEN a.state IN ('sending','unresolved') THEN a.maximum_micros ELSE a.actual_micros END),0)::bigint
 FROM jobs.visibility_ask a WHERE a.run_id=run
$$;

-- The seller's contract is checked again before every request that the balance pays for.
CREATE FUNCTION jobs.visibility_sale_open(sup text,locking boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a record;
BEGIN
 IF billing.test_profile() THEN RETURN true; END IF;
 FOR a IN SELECT x.channel,x.supplier,x.account_hash FROM billing.supplier_agreement x WHERE x.supplier=sup
     AND 'visibility'=ANY(x.products) AND x.channel=billing.sales_channel((SELECT i.service_mode FROM app.installation i))
     ORDER BY x.account_hash LOOP
   IF (CASE WHEN locking THEN billing.purchase_lock(a.channel,a.supplier,'visibility',a.account_hash)
     ELSE billing.purchase_block(a.channel,a.supplier,'visibility',a.account_hash) END) IS NULL THEN RETURN true; END IF;
 END LOOP;
 RETURN false;
END $$;

-- The run that waited longest for this supplier account. The server then builds the offers of its website.
-- NULL: nothing to send, or the account is busy or paused.
CREATE FUNCTION jobs.next_visibility_batch(sup text,providers text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); lane jobs.supplier_lane; result jsonb;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO lane FROM jobs.supplier_lane WHERE supplier=sup;
 IF NOT FOUND OR lane.paused_until>now_ms
   OR (SELECT count(*) FROM jobs.visibility_ask WHERE supplier=sup AND state='sending')>=lane.parallel THEN RETURN NULL; END IF;
 SELECT jsonb_build_object('id',x.id,'workspaceId',x.workspace_id,'organizationId',x.organization_id,
     'customerId',w.customer_id,'priceVersion',v.price_version) INTO result
   FROM jobs.visibility_batch x JOIN app.workspace w ON w.id=x.workspace_id
   JOIN billing.wallet v ON v.organization_id=x.organization_id
   WHERE x.state='running'
   AND EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='waiting' AND a.provider=ANY(providers))
   AND (SELECT count(*) FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='sending')<4
   ORDER BY x.served_at,x.id LIMIT 1;
 RETURN result;
END $$;

-- Takes at most one question of this run for one supplier account and returns the ticket of data.take_visibility.
-- "next": the run had nothing to send, choose again. NULL: the account is busy or paused.
-- Locks in the order of data.lock_visibility, then the run, last the account. That lock makes the count binding
-- for several servers.
CREATE FUNCTION jobs.take_visibility_ask(sup text,run uuid,offers jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); lane jobs.supplier_lane; b jobs.visibility_batch;
 found_run record; q record; doc jsonb; auth text; why text; used bigint; price integer; answer uuid; client uuid; ready boolean:=false;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
   OR jsonb_typeof(offers) IS DISTINCT FROM 'array' THEN RAISE insufficient_privilege; END IF;
 SELECT x.id,x.workspace_id,x.actor INTO found_run FROM jobs.visibility_batch x WHERE x.id=run;
 IF NOT FOUND OR NOT data.lock_visibility(found_run.workspace_id,found_run.actor,true) THEN RETURN '"next"'; END IF;
 UPDATE jobs.visibility_batch SET served_at=now_ms WHERE id=found_run.id AND state='running' RETURNING * INTO b;
 IF NOT FOUND THEN RETURN '"next"'; END IF;
 why:=jobs.visibility_batch_stop(b);
 IF why IS NOT NULL THEN
   UPDATE jobs.visibility_ask SET state='not_asked',reason=why,touched_at=now_ms WHERE run_id=b.id AND state='waiting';
   RETURN '"next"';
 END IF;
 IF (SELECT count(*) FROM jobs.visibility_ask WHERE run_id=b.id AND state='sending')>=4 THEN RETURN '"next"'; END IF;
 SELECT x.price_version INTO price FROM billing.wallet x WHERE x.organization_id=b.organization_id;
 SELECT x.customer_id INTO client FROM app.workspace x WHERE x.id=b.workspace_id;
 used:=jobs.visibility_batch_used(b.id);
 FOR q IN
   SELECT a.prompt,a.provider,a.maximum_micros,o.item AS offer,(o.item->>'maximumMicros')::bigint AS top
   FROM jobs.visibility_ask a JOIN jsonb_array_elements(offers) o(item) ON o.item->>'provider'=a.provider
   WHERE a.run_id=b.id AND a.state='waiting' AND (o.item->>'priceVersion' IS NULL OR (o.item->>'priceVersion')::integer=price)
     AND (a.provider='local' OR o.item->>'payer'=b.payer)
   ORDER BY a.touched_at,a.prompt,a.provider
 LOOP
   -- The price of today decides, also when it went up since the consent.
   IF q.top<>q.maximum_micros THEN
     UPDATE jobs.visibility_ask SET maximum_micros=q.top WHERE (run_id,prompt,provider)=(b.id,q.prompt,q.provider);
   END IF;
   CONTINUE WHEN used+q.top>b.budget_micros;
   SELECT d.body INTO doc FROM data.document d WHERE d.workspace_id=b.workspace_id AND d.id=q.prompt AND d.kind='prompt'
     AND (b.source='manual' OR d.body->>'tracked'='true');
   auth:=data.visibility_authority(b.workspace_id,q.prompt,b.actor);
   IF doc IS NULL OR auth IS NULL THEN
     UPDATE jobs.visibility_ask SET state='not_asked',reason='prompt',touched_at=now_ms
       WHERE (run_id,prompt,provider)=(b.id,q.prompt,q.provider);
     CONTINUE;
   END IF;
   -- The same question is still open somewhere else. It waits instead of being bought twice.
   CONTINUE WHEN data.visibility_query_pending(b.workspace_id,data.visibility_query(b.workspace_id,doc->>'text',
     doc->>'market',doc->>'language'),q.provider,q.offer->>'profile');
   CONTINUE WHEN q.provider='local' AND EXISTS(SELECT FROM data.visibility_run r WHERE r.provider='local'
     AND r.finished_at IS NULL AND r.started_at>now_ms-120000);
   ready:=true;
   EXIT;
 END LOOP;
 IF NOT ready OR (b.payer='wallet' AND q.provider<>'local' AND NOT jobs.visibility_sale_open(sup,true)) THEN RETURN '"next"'; END IF;
 SELECT * INTO lane FROM jobs.supplier_lane WHERE supplier=sup FOR UPDATE;
 IF lane.paused_until>now_ms
   OR (SELECT count(*) FROM jobs.visibility_ask WHERE supplier=sup AND state='sending')>=lane.parallel THEN RETURN NULL; END IF;
 answer:=gen_random_uuid();
 -- maximum_cents is zero: the run holds the money, not the single answer.
 INSERT INTO data.visibility_run(id,workspace_id,prompt,plan,actor,authority,provider,profile,model,maximum_cents,
   price_version,eur_per_usd,external_usd,started_at)
 VALUES(answer,b.workspace_id,q.prompt,b.id,b.actor,auth,q.provider,q.offer->>'profile',q.offer->>'model',0,
   b.price_version,q.offer->>'eurPerUsd',q.offer->>'maximumUsd',now_ms);
 UPDATE jobs.visibility_ask SET state='sending',attempts=attempts+1,supplier=sup,model=q.offer->>'model',
   answer_run_id=answer,reason=NULL,touched_at=now_ms WHERE (run_id,prompt,provider)=(b.id,q.prompt,q.provider);
 RETURN jsonb_build_object('id',answer,'workspaceId',b.workspace_id,'organizationId',b.organization_id,'customerId',client,
   'prompt',q.prompt,'provider',q.provider,'model',q.offer->>'model','profile',q.offer->>'profile','maximumCents',0,
   'priceVersion',b.price_version,'eurPerUsd',q.offer->>'eurPerUsd','input',doc);
END $$;

-- The state of a question follows its answer, whoever finishes it: the sender, data.recover_visibility after a
-- crash or a receipt found later. Only what was certainly not charged is asked again, at most three times.
CREATE FUNCTION jobs.record_visibility_answer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.visibility_ask; b jobs.visibility_batch; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 http text:=NEW.receipt->>'httpStatus'; refused text:=NEW.receipt->>'limit'; cost bigint; billed boolean; next_state text; why text;
BEGIN
 SELECT * INTO a FROM jobs.visibility_ask x WHERE x.answer_run_id=NEW.id AND x.run_id=NEW.plan
   AND x.state IN ('sending','unresolved') FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT b FROM jobs.visibility_batch WHERE id=a.run_id;
 billed:=NEW.failure IS NULL OR (NEW.failure IN ('revoked','unavailable') AND NEW.actual_usd IS NOT NULL AND NEW.actual_usd::numeric>0);
 -- Without a reported amount the maximum counts, as in the operator's own meter.
 -- A receipt more than 24 hours after sending is free, also while the run is not settled yet.
 cost:=CASE WHEN NEW.failure='unresolved' THEN NULL WHEN NOT billed OR NEW.provider='local' THEN 0
   WHEN a.state='unresolved' AND NEW.sent_at<=now_ms-86400000 THEN 0
   WHEN NEW.actual_usd IS NULL OR NEW.eur_per_usd IS NULL THEN a.maximum_micros
   ELSE least(a.maximum_micros::numeric,ceil(NEW.actual_usd::numeric*NEW.eur_per_usd::numeric*b.markup*1000000))::bigint END;
 why:=CASE WHEN NEW.failure IS NULL THEN NULL WHEN refused IS NOT NULL THEN 'provider_limit' WHEN http='429' THEN 'busy'
   WHEN http IN ('401','402','403') THEN 'access' WHEN http IN ('400','404','422') THEN 'request' ELSE NEW.failure END;
 next_state:=CASE
   WHEN NEW.failure IS NULL THEN 'delivered'
   WHEN NEW.failure='unresolved' THEN 'unresolved'
   WHEN billed THEN 'failed'
   -- The operator's own limit for this account is used up. Asking again would not help today.
   WHEN refused IS NOT NULL AND refused<>'conflict' THEN 'not_asked'
   WHEN b.state<>'running' OR why='request' THEN 'failed'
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
   ELSIF why IN ('busy','access') OR NEW.failure IN ('unavailable','unresolved') THEN
     UPDATE jobs.supplier_lane l SET strikes=least(1000,l.strikes+1),paused_until=CASE
       WHEN why='access' THEN now_ms+900000
       WHEN why='busy' THEN greatest(coalesce(l.paused_until,0),now_ms+least(900000,30000*power(2,least(l.strikes,5))::integer))
       -- Single failures happen. Three in a row are an outage.
       WHEN l.strikes>=2 THEN greatest(coalesce(l.paused_until,0),now_ms+least(900000,30000*power(2,least(l.strikes-2,5))::integer))
       ELSE l.paused_until END
     WHERE l.supplier=a.supplier;
   END IF;
 END IF;
 RETURN NULL;
END $$;
-- Runs after settle_visibility_run, which closes the operator's meter in the same statement.
CREATE TRIGGER visibility_batch_answer AFTER UPDATE OF finished_at,failure,receipt ON data.visibility_run
 FOR EACH ROW WHEN (NEW.plan IS NOT NULL AND NEW.finished_at IS NOT NULL) EXECUTE FUNCTION jobs.record_visibility_answer();

-- ---------- Settlement ----------
-- Settles at most one run and returns its id, NULL when there is nothing to do. Runs without any provider too.
--   1. Website closed, schedule gone or paused, right lost, six hours over: waiting questions are not asked.
--   2. No waiting question fits the limit and nothing is being sent: they are not asked.
--   3. A request without an end becomes unresolved (data.recover_visibility) and is never bought again.
--   4. Nothing waits and nothing is being sent: charge once and finish, also on a closed website.
-- An answer without a receipt keeps its own maximum reserved for at most 24 hours after it was sent. One moment
-- counts for the whole run: the oldest open answer. A receipt after that is free.
CREATE FUNCTION jobs.settle_visibility_batch() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); c record; b jobs.visibility_batch; why text;
 spent bigint; cost integer; rest integer; rest_end bigint; client uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT x.id,x.organization_id,x.workspace_id,x.actor INTO c FROM jobs.visibility_batch x
 WHERE (x.state='running' AND CASE
     WHEN EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='waiting') THEN
       (x.served_at<now_ms-60000 AND jobs.visibility_batch_stop(x) IS NOT NULL)
       OR (NOT EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='sending')
         AND jobs.visibility_batch_used(x.id)+(SELECT min(a.maximum_micros) FROM jobs.visibility_ask a
           WHERE a.run_id=x.id AND a.state='waiting')>x.budget_micros)
     ELSE NOT EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='sending') END)
   OR (x.rest_cents IS NOT NULL AND (x.rest_until<=now_ms
     OR NOT EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=x.id AND a.state='unresolved')))
 ORDER BY x.measured_at,x.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT w.customer_id INTO STRICT client FROM app.workspace w WHERE w.id=c.workspace_id;
 PERFORM billing.lock_parents(c.workspace_id,c.organization_id,client,c.actor);
 SELECT * INTO b FROM jobs.visibility_batch WHERE id=c.id FOR UPDATE;
 IF NOT FOUND THEN RETURN c.id; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);

 IF b.state='settled' THEN
   -- Second and last booking: receipts that arrived in time.
   IF b.rest_cents IS NULL OR (b.rest_until>now_ms
     AND EXISTS(SELECT FROM jobs.visibility_ask WHERE run_id=b.id AND state='unresolved')) THEN RETURN c.id; END IF;
   SELECT coalesce(sum(actual_micros),0) INTO spent FROM jobs.visibility_ask WHERE run_id=b.id;
   cost:=least(b.rest_cents,greatest(0,ceil(spent/10000.0)::integer-b.cost_cents));
   PERFORM billing.close_visibility_batch(b,b.rest_id,b.rest_cents,cost,now_ms);
   UPDATE jobs.visibility_batch SET cost_cents=cost_cents+cost,rest_cents=NULL,rest_until=NULL WHERE id=b.id;
   UPDATE jobs.automation_run SET cost_cents=b.cost_cents+cost WHERE id=b.automation_run_id AND status IN ('completed','failed');
 ELSE
   why:=jobs.visibility_batch_stop(b);
   IF why IS NULL AND NOT EXISTS(SELECT FROM jobs.visibility_ask WHERE run_id=b.id AND state='sending')
     AND jobs.visibility_batch_used(b.id)+(SELECT min(maximum_micros) FROM jobs.visibility_ask WHERE run_id=b.id AND state='waiting')
       >b.budget_micros THEN why:='limit'; END IF;
   IF why IS NOT NULL THEN
     UPDATE jobs.visibility_ask SET state='not_asked',reason=why,touched_at=now_ms WHERE run_id=b.id AND state='waiting';
   END IF;
   IF NOT EXISTS(SELECT FROM jobs.visibility_ask WHERE run_id=b.id AND state IN ('waiting','sending')) THEN
     SELECT coalesce(sum(actual_micros),0) INTO spent FROM jobs.visibility_ask WHERE run_id=b.id;
     cost:=least(b.maximum_cents,ceil(spent/10000.0)::integer);
     PERFORM billing.close_visibility_batch(b,b.id,b.maximum_cents,cost,now_ms);
     rest:=least(b.maximum_cents,ceil(jobs.visibility_batch_used(b.id)/10000.0)::integer)-cost;
     SELECT min(coalesce(r.sent_at,b.measured_at))+86400000 INTO rest_end FROM jobs.visibility_ask a
       LEFT JOIN data.visibility_run r ON r.id=a.answer_run_id WHERE a.run_id=b.id AND a.state='unresolved';
     -- A run settled late, for example after an outage, holds nothing any more.
     IF (rest_end>now_ms) IS NOT TRUE THEN rest:=0; END IF;
     -- If the balance cannot hold the rest any more, a late receipt is not charged.
     IF rest>0 AND billing.hold_visibility_batch(b,b.rest_id,rest,now_ms)<>'ok' THEN rest:=0; END IF;
     UPDATE jobs.visibility_batch SET state='settled',finished_at=now_ms,cost_cents=cost,
       rest_cents=nullif(rest,0),rest_until=CASE WHEN rest>0 THEN rest_end END WHERE id=b.id;
   END IF;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=b.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN c.id;
END $$;

-- One answer without a receipt, looked up again every 15 minutes until 30 hours after the start of its run.
-- Only Google searches can be found again. Same fields as data.visibility_run_receipt.
CREATE FUNCTION jobs.next_visibility_receipt() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); picked uuid; result jsonb;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.visibility_ask t SET touched_at=now_ms WHERE (t.run_id,t.prompt,t.provider)=(
   SELECT a.run_id,a.prompt,a.provider FROM jobs.visibility_ask a JOIN jobs.visibility_batch b ON b.id=a.run_id
   WHERE a.state='unresolved' AND a.provider IN ('google_ai_overview','google_ai_mode') AND a.answer_run_id IS NOT NULL
     AND a.touched_at<now_ms-900000 AND b.measured_at>now_ms-108000000 AND jobs.visibility_site_open(b.workspace_id)
   ORDER BY a.touched_at LIMIT 1 FOR UPDATE OF a SKIP LOCKED) RETURNING t.answer_run_id INTO picked;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT jsonb_build_object('id',r.id,'workspaceId',r.workspace_id,'organizationId',w.organization_id,'customerId',w.customer_id,
   'profile',r.profile,'prompt',r.prompt,'request',r.request,'provider',r.provider,'model',r.model,'maximumCents',r.maximum_cents,
   'eurPerUsd',r.eur_per_usd,'startedAt',r.started_at,'sentAt',r.sent_at,'failure',r.failure,'receipt',r.receipt,'input',d.body)
 INTO result FROM data.visibility_run r JOIN app.workspace w ON w.id=r.workspace_id
 LEFT JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=r.prompt AND d.kind='prompt' WHERE r.id=picked;
 RETURN result;
END $$;

-- ---------- Reading ----------
CREATE FUNCTION jobs.visibility_batch_status(run uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN b.state='running' THEN 'running' WHEN count(*) FILTER (WHERE a.state='delivered')=count(*) THEN 'completed'
   WHEN bool_or(a.state='delivered') THEN 'partial' WHEN bool_or(a.state='unresolved') THEN 'unresolved' ELSE 'failed' END
 FROM jobs.visibility_batch b JOIN jobs.visibility_ask a ON a.run_id=b.id WHERE b.id=run GROUP BY b.state
$$;
-- Members without the right to see costs get the answers without amounts.
CREATE FUNCTION jobs.visibility_batch_lines(run uuid,costs boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('provider',l.provider,'model',l.model,'asked',l.asked,'delivered',l.delivered,
   'missing',l.missing,'unresolved',l.unresolved,'costMicros',CASE WHEN costs THEN l.cost END,'reason',l.reason) ORDER BY l.provider),'[]')
 FROM (SELECT a.provider,max(a.model) AS model,count(*)::integer AS asked,
     count(*) FILTER (WHERE a.state='delivered')::integer AS delivered,
     count(*) FILTER (WHERE a.state IN ('failed','not_asked'))::integer AS missing,
     count(*) FILTER (WHERE a.state='unresolved')::integer AS unresolved,
     coalesce(sum(a.actual_micros),0)::bigint AS cost,
     mode() WITHIN GROUP (ORDER BY a.reason) FILTER (WHERE a.state IN ('failed','not_asked')) AS reason
   FROM jobs.visibility_ask a WHERE a.run_id=run GROUP BY a.provider) l
$$;

-- Runs of a website and the single plans that still wait for the consent to one schedule.
CREATE FUNCTION jobs.visibility_overview(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE costs boolean;
BEGIN
 IF session_user<>'cf_app' OR w IS DISTINCT FROM app.module_site('visibility',false) THEN RAISE insufficient_privilege; END IF;
 costs:=billing.wallet_summary(app.config('org')::uuid) IS NOT NULL;
 RETURN jsonb_build_object('canManage',app.preferences(w)->'canManage','canBuy',app.preferences(w)->'canBuy',
   'closed',(SELECT coalesce(jsonb_agg(x),'[]') FROM unnest(ARRAY['openrouter','dataforseo']) x
     WHERE NOT jobs.visibility_sale_open(x,false)),
   'questions',coalesce((SELECT jsonb_agg(jsonb_build_object('prompt',d.id,'version',d.version,'text',d.body->>'text')
       ORDER BY d.created_at,d.id)
     FROM (SELECT * FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true'
       ORDER BY created_at,id LIMIT 200) d),'[]'),
   'runs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'source',b.source,'status',jobs.visibility_batch_status(b.id),
       'measuredAt',b.measured_at,'finishedAt',b.finished_at,'maximumCents',CASE WHEN costs THEN b.maximum_cents END,'costCents',CASE WHEN costs THEN b.cost_cents END,
       'restCents',CASE WHEN costs THEN b.rest_cents END,'lines',jobs.visibility_batch_lines(b.id,costs)) ORDER BY b.measured_at DESC,b.id)
     FROM (SELECT * FROM jobs.visibility_batch WHERE workspace_id=w ORDER BY measured_at DESC,id LIMIT 30) b),'[]'),
   -- Questions of the newest run that have no answer, so they can be asked again.
   'missing',coalesce((SELECT jsonb_agg(jsonb_build_object('provider',a.provider,'prompt',d.id,'version',d.version)
       ORDER BY a.provider,d.created_at,d.id)
     FROM jobs.visibility_ask a JOIN data.document d ON d.workspace_id=w AND d.id=a.prompt AND d.kind='prompt'
     WHERE a.state IN ('failed','not_asked') AND a.run_id=(SELECT b.id FROM jobs.visibility_batch b
       WHERE b.workspace_id=w ORDER BY b.measured_at DESC,b.id LIMIT 1)),'[]'),
   'plans',coalesce((SELECT jsonb_agg(jsonb_build_object('prompt',v.prompt,'text',d.body->>'text','provider',v.provider,
       'days',v.interval_days,'remaining',v.remaining,'nextAt',v.next_at) ORDER BY v.next_at,v.prompt,v.provider)
     FROM data.visibility_plan v JOIN data.document d ON d.workspace_id=w AND d.id=v.prompt AND d.kind='prompt'
     WHERE v.workspace_id=w AND v.remaining>0),'[]'));
END $$;

-- Result of a scheduled run for jobs.complete_automation_runs. NULL while it is running.
CREATE FUNCTION jobs.automation_visibility_result(r jobs.automation_run) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN x.id IS NULL THEN jsonb_build_object('status','failed','cost',0,'reason','removed')
   WHEN x.state='running' THEN NULL
   ELSE jsonb_build_object('status',CASE WHEN x.delivered>0 THEN 'completed' ELSE 'failed' END,'cost',x.cost_cents,'at',x.finished_at,
     'reason',CASE WHEN x.delivered=0 THEN 'no_answers' END,
     'summary',jsonb_build_object('batchId',x.id,'asked',x.asked,'delivered',x.delivered)) END
 FROM (SELECT 1) one LEFT JOIN (
   SELECT b.*,(SELECT count(*) FROM jobs.visibility_ask a WHERE a.run_id=b.id) AS asked,
     (SELECT count(*) FROM jobs.visibility_ask a WHERE a.run_id=b.id AND a.state='delivered') AS delivered
   FROM jobs.visibility_batch b WHERE b.automation_run_id=r.id) x ON true
$$;

-- AI runs start within one hour after the chosen time, each schedule always at the same minute. That spreads
-- websites that all chose the same hour.
CREATE FUNCTION jobs.automation_start_delay(kind text,sid uuid) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='visibility' THEN (hashtextextended(sid::text,0) & 9223372036854775807)%3600000 ELSE 0 END
$$;

-- The part of the spending report about whole runs, one row per run. Dollars appear only where the
-- installation paid the supplier of the market data itself.
CREATE FUNCTION billing.spending_visibility(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH own AS MATERIALIZED (SELECT app.service_mode()='selfhost' AS supplier), booked AS MATERIALIZED (
   SELECT DISTINCT e.source_id FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.source='visibility' AND e.at>=from_ms AND e.at<=as_of
 )
 SELECT b.id,'visibility',b.workspace_id,NULL::uuid,b.actor,b.source='schedule',NULL::text,NULL::text,b.measured_at,
   CASE WHEN b.finished_at<=as_of THEN b.finished_at END,
   CASE WHEN g.missing>0 THEN 'unclear' WHEN n.delivered=n.asked THEN 'delivered' WHEN n.delivered>0 THEN 'partial'
     WHEN b.rest_cents IS NOT NULL THEN 'unclear' ELSE 'none' END,
   NULL::text,NULL::bigint,b.payer='operator',g.usd,CASE WHEN g.usd IS NOT NULL THEN coalesce(g.lost,0) END
 FROM own JOIN jobs.visibility_batch b ON b.organization_id=team AND CASE b.payer
     WHEN 'wallet' THEN EXISTS(SELECT FROM booked k WHERE k.source_id IN (b.id,b.rest_id))
     ELSE own.supplier AND b.measured_at>=from_ms-86400000 AND b.measured_at<=as_of END
 CROSS JOIN LATERAL (SELECT count(*) AS asked,count(*) FILTER(WHERE a.state='delivered') AS delivered
   FROM jobs.visibility_ask a WHERE a.run_id=b.id) n
 CROSS JOIN LATERAL (SELECT sum(q.actual_usd::numeric) AS usd,sum(q.actual_usd::numeric) FILTER(WHERE q.failure IS NOT NULL) AS lost,
     count(*) FILTER(WHERE q.finished_at IS NULL OR q.failure='unresolved') AS missing
   FROM jobs.visibility_ask a JOIN data.visibility_run q ON q.workspace_id=b.workspace_id AND q.prompt=a.prompt
     AND q.provider=a.provider AND q.plan=b.id
   WHERE a.run_id=b.id AND b.payer='operator' AND a.provider IN ('google_ai_overview','google_ai_mode')
     AND q.sent_at IS NOT NULL AND q.receipt->>'simulated' IS DISTINCT FROM 'true') g
 WHERE b.payer='wallet' OR g.usd>0 OR g.missing>0
$$;

REVOKE ALL ON FUNCTION billing.spending_visibility(uuid,bigint,bigint),billing.hold_visibility_batch(jobs.visibility_batch,uuid,integer,bigint),
 billing.close_visibility_batch(jobs.visibility_batch,uuid,integer,integer,bigint),jobs.visibility_terms_valid(jsonb),
 jobs.visibility_consent_valid(jsonb,jsonb),jobs.visibility_site_open(uuid),jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint),
 jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint),
 jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer),jobs.retire_visibility_plans(uuid),
 jobs.visibility_batch_stop(jobs.visibility_batch),jobs.visibility_batch_used(uuid),jobs.visibility_sale_open(text,boolean),
 jobs.next_visibility_batch(text,text[]),jobs.take_visibility_ask(text,uuid,jsonb),jobs.record_visibility_answer(),jobs.settle_visibility_batch(),
 jobs.next_visibility_receipt(),jobs.visibility_batch_status(uuid),
 jobs.visibility_batch_lines(uuid,boolean),jobs.visibility_overview(uuid),jobs.automation_visibility_result(jobs.automation_run),
 jobs.automation_start_delay(text,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer),jobs.retire_visibility_plans(uuid),
 jobs.next_visibility_batch(text,text[]),jobs.take_visibility_ask(text,uuid,jsonb),jobs.settle_visibility_batch(),
 jobs.next_visibility_receipt(),jobs.visibility_overview(uuid) TO cf_app;

-- ---------- Existing functions ----------
-- Each marker must match the installed definition exactly once.
DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('jobs.valid_automation_scope(text,jsonb)',$old$      ELSE true
$old$,$new$      WHEN 'visibility' THEN coalesce(scope->>'prompts' IN ('tracked','selected'),false)
        AND jobs.visibility_terms_valid(scope->'agreed')
      ELSE true
$new$),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)',
   $old$    RETURN jobs.admit_automation_links(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);$old$,
   $new$    RETURN jobs.admit_automation_links(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);
  ELSIF s.tool_kind='visibility' THEN
    RETURN jobs.admit_automation_visibility(s,rid,slot_ms,at_ms,m_start,m_end);$new$),
  -- Repeated AI questions belong to the manage level from the first save to the last, as the single plans did.
  -- jobs.guard_automation_schedule lets the edit level rename and pause the paid schedules of other tools.
  ('jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint)',
   $old$  mstamp := app.module_stamp(a.organization_id);$old$,
   $new$  IF payload->>'toolKind'='visibility' AND jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  mstamp := app.module_stamp(a.organization_id);$new$),
  ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)',$old$  IF NOT FOUND THEN RETURN NULL; END IF;$old$,
   $new$  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.tool_kind='visibility' AND jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;$new$),
  ('jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint)',$old$  IF NOT FOUND THEN RETURN NULL; END IF;$old$,
   $new$  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.tool_kind='visibility' AND jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;$new$),
  ('app.save_automation_rules(uuid,uuid,jsonb)',$old$  IF NOT FOUND THEN RETURN NULL; END IF;$old$,
   $new$  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.tool_kind='visibility' AND jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;$new$),
  ('jobs.due_automation_schedules(bigint,integer)','AND next_run_at <= at_ms',
   'AND next_run_at + jobs.automation_start_delay(tool_kind,id) <= at_ms'),
  -- Many AI runs last for minutes. They must not push finished runs of other tools out of the window.
  ('jobs.complete_automation_runs(bigint)',$old$WHERE status='started' ORDER BY created_at$old$,
   $new$WHERE status='started' AND NOT EXISTS(SELECT FROM jobs.visibility_batch b
      WHERE b.automation_run_id=jobs.automation_run.id AND b.state='running') ORDER BY created_at$new$),
  ('jobs.complete_automation_runs(bigint)',$old$    ELSIF s.tool_kind='links' THEN
      link:=jobs.automation_link_result(r);$old$,$new$    ELSIF s.tool_kind IN ('links','visibility') THEN
      link:=CASE s.tool_kind WHEN 'links' THEN jobs.automation_link_result(r) ELSE jobs.automation_visibility_result(r) END;$new$),
  ('jobs.complete_automation_runs(bigint)',$old$AND NOT EXISTS(SELECT FROM jobs.keyword_order x WHERE x.id=r.keyword_order_id$old$,
   $new$AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.automation_run_id=r.id AND b.payer='operator')
        AND NOT EXISTS(SELECT FROM jobs.keyword_order x WHERE x.id=r.keyword_order_id$new$),
  ('jobs.automation_month_spent(jobs.automation_schedule,bigint,bigint)',$old$IN ('tracking','links')$old$,
   $new$IN ('tracking','links','visibility')$new$),
  ('jobs.automation_alert_facts(uuid)',$old$ELSIF s.tool_kind IN ('tracking','links') THEN$old$,
   $new$ELSIF s.tool_kind IN ('tracking','links','visibility') THEN$new$),
  ('jobs.automation_alert_facts(uuid)',$old$prepaid:=EXISTS(SELECT FROM jobs.market_order m$old$,
   $new$prepaid:=EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.automation_run_id=r.id AND b.payer='wallet')
     OR EXISTS(SELECT FROM jobs.market_order m$new$),
  ('jobs.automation_job_backref(uuid,uuid)',$old$CASE WHEN r.market_order_id IS NULL THEN 'report'$old$,
   $new$CASE WHEN r.market_order_id IS NULL AND r.report_delivery IS NULL THEN 'visibility' WHEN r.market_order_id IS NULL THEN 'report'$new$),
  ('jobs.automation_job_backref(uuid,uuid)',$old$WHERE jid IN (r.report_delivery,r.market_order_id) AND$old$,
   $new$WHERE (jid IN (r.report_delivery,r.market_order_id)
      OR r.id=(SELECT b.automation_run_id FROM jobs.visibility_batch b WHERE b.id=jid)) AND$new$),
  ('jobs.automation_job_backref(uuid,uuid)',$old$OR jid IN (r.report_delivery,r.market_order_id))$old$,
   $new$OR jid IN (r.report_delivery,r.market_order_id)
    OR r.id=(SELECT b.automation_run_id FROM jobs.visibility_batch b WHERE b.id=jid))$new$),
  ('jobs.automation_job_links(uuid,uuid[])',$old$AND r.market_order_id=ANY(jids)$old$,$new$AND r.market_order_id=ANY(jids)
      UNION ALL
      SELECT jsonb_build_object('jobId',b.id,'scheduleId',s.id,'scheduleName',s.name,'toolKind',s.tool_kind)
      FROM jobs.visibility_batch b JOIN jobs.automation_run r ON r.id=b.automation_run_id
      JOIN jobs.automation_schedule s ON s.id=r.schedule_id
      WHERE b.workspace_id=w AND b.organization_id=app.config('org')::uuid AND b.id=ANY(jids)$new$),
  -- One row for the whole run, single answers are part of it.
  ('jobs.run_entries(uuid)',$old$ SELECT r.id,'visibility',$old$,$new$ SELECT b.id,'visibility',jobs.visibility_batch_status(b.id),b.measured_at,b.actor=t.subject,b.source,
   concat_ws(' ','KI-Sichtbarkeit AI visibility KI-Tracking AI tracking',(SELECT string_agg(DISTINCT a.model,' ')
     FROM jobs.visibility_ask a WHERE a.run_id=b.id)),
   jsonb_build_object('channel','visibilityRun','lines',jobs.visibility_batch_lines(b.id,t.costs),'finishedAt',b.finished_at,
     'payer',b.payer,'priceVersion',CASE WHEN t.costs THEN b.price_version END,
     'maximumCents',CASE WHEN t.costs THEN b.maximum_cents END,'chargedCents',CASE WHEN t.costs THEN b.cost_cents END,
     'restCents',CASE WHEN t.costs THEN b.rest_cents END),
   NULL::uuid,NULL::text,NULL::text
 FROM target t JOIN jobs.visibility_batch b ON t.visibility AND b.workspace_id=w AND b.organization_id=t.team
 UNION ALL
 SELECT r.id,'visibility',$new$),
  ('jobs.run_entries(uuid)',$old$ON t.visibility AND r.workspace_id=w$old$,
   $new$ON t.visibility AND r.workspace_id=w
   AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan)$new$),
  -- Before sending, a pause stops the question. What was sent is paid for, its answer is still stored.
  ('data.continue_visibility(uuid,text)',$old$     ELSE app.config('credential') IS NULL AND EXISTS($old$,
   $new$     WHEN EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan) THEN app.config('credential') IS NULL
       AND (r.sent_at IS NOT NULL OR EXISTS(SELECT FROM jobs.visibility_batch b
         WHERE b.id=r.plan AND jobs.visibility_batch_stop(b) IS NULL))
     ELSE app.config('credential') IS NULL AND EXISTS($new$),
  ('data.reconcile_visibility(uuid,uuid,jsonb)',$old$(r.plan IS NOT NULL AND NOT EXISTS($old$,
   $new$(r.plan IS NOT NULL AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan) AND NOT EXISTS($new$),
  ('data.visibility_origin(uuid,uuid)',$old$CASE WHEN plan IS NULL THEN$old$,
   $new$CASE WHEN plan IS NULL OR EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=plan AND b.source='manual') THEN$new$),
  ('data.visibility_status(uuid,uuid,jsonb)',$old$'scheduled',r.plan IS NOT NULL,$old$,
   $new$'scheduled',r.plan IS NOT NULL AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan AND b.source='manual'),$new$),
  ('data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,text,integer,integer,integer,integer)',
   $old$ PERFORM data.lock_visibility(w,subject,false);$old$,$new$ PERFORM data.lock_visibility(w,subject,false);
 -- One schedule covers the whole website. A single plan next to it would buy the same answers twice.
 IF runs>0 AND EXISTS(SELECT FROM jobs.automation_schedule WHERE workspace_id=w AND tool_kind='visibility') THEN RETURN 'conflict'; END IF;$new$),
  -- An answer of a run without a receipt blocks the same question for a day, not forever.
  ('data.visibility_query_pending(uuid,text,text,text,boolean)',$old$(r.finished_at IS NULL OR r.failure='unresolved')$old$,
   $new$(r.finished_at IS NULL OR (r.failure='unresolved'
       AND (r.started_at>extract(epoch FROM clock_timestamp())*1000-86400000
         OR NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan))))$new$),
  ('data.visibility_pending(uuid,uuid,text)',$old$(r.finished_at IS NULL OR r.failure='unresolved')$old$,
   $new$(r.finished_at IS NULL OR (r.failure='unresolved'
       AND (r.started_at>extract(epoch FROM clock_timestamp())*1000-86400000
         OR NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan))))$new$),
  ('app.transfer_blocks(app.workspace,uuid,text)',$old$OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)$old$,
   $new$OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM jobs.visibility_batch WHERE workspace_id=s.id)$new$),
  -- Claude and Perplexity can be asked through the operator's OpenRouter account. The reservation names the account
  -- that was charged, the receipt names the maker. Every other pair of names stays refused.
  ('data.settle_visibility_operator(uuid,text,jsonb,boolean)',$old$ AND kind=supplier AND maximum_cents>=cost$old$,
   $new$ AND (kind=supplier OR (kind='openrouter' AND source IN ('anthropic','perplexity'))) AND maximum_cents>=cost$new$),
  ('jobs.unified_schedules(uuid,bigint,bigint,jsonb)',
   $old$AND u.kind=CASE WHEN billing.visibility_market(v.provider) THEN 'dataforseo' ELSE v.provider END$old$,
   $new$AND (u.kind=CASE WHEN billing.visibility_market(v.provider) THEN 'dataforseo' ELSE v.provider END
            OR (u.kind='openrouter' AND v.provider IN ('anthropic','perplexity')))$new$),
  -- The spending report counts a run as one job. A late booking belongs to the run.
  ('billing.spending_money(uuid,bigint,bigint)',$old$coalesce(l.operation_id,t.source_id) AS id FROM touched t$old$,
   $new$coalesce(l.operation_id,(SELECT b.id FROM jobs.visibility_batch b WHERE t.source='visibility' AND b.rest_id=t.source_id),
     t.source_id) AS id FROM touched t$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$WHERE r.provider IN ('google_ai_overview','google_ai_mode') AND r.maximum_cents=0$old$,
   $new$WHERE NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=r.plan)
     AND r.provider IN ('google_ai_overview','google_ai_mode') AND r.maximum_cents=0$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$ SELECT r.id,'agent',r.workspace_id$old$,
   $new$ SELECT v.* FROM billing.spending_visibility(team,from_ms,as_of) v
 UNION ALL
 SELECT r.id,'agent',r.workspace_id$new$),
  ('billing.spending_month(uuid,bigint)',$old$   SELECT r.finished_at,r.charged_cents FROM cap JOIN billing.visibility_hold h$old$,
   $new$   SELECT h.settled_at,h.captured FROM cap JOIN billing.visibility_batch_hold h ON h.budget=cap.id AND h.settled_at>=cap.from_ms
   UNION ALL
   SELECT r.finished_at,r.charged_cents FROM cap JOIN billing.visibility_hold h$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
