-- Answers from the apps of ChatGPT and Gemini. They are ordered now and fetched later, up to 100 questions
-- in one call. A question that was ordered is paid for: it is never sent again, whatever happens to its
-- receipt. Only runs buy them (jobs.visibility_batch), never a single question, plan or the Explorer.
CREATE FUNCTION jobs.visibility_app(provider text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(provider IN ('chatgpt_app','gemini_app'),false)
$$;
-- The supplier's lists do not confirm German for the Gemini app yet (appSpeaks in the contract). The server
-- refuses it. A German question that was added after the approval is not asked.
CREATE FUNCTION jobs.visibility_app_speaks(provider text,language text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT provider<>'gemini_app' OR language<>'de' $$;

-- Everything the supplier of the market data answers. billing.visibility_market stays Google only, because
-- the choice of single plans depends on it.
CREATE FUNCTION billing.visibility_supplied(provider text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.visibility_market(provider) OR jobs.visibility_app(provider)
$$;

-- ---------- Tables ----------
-- The account that sends the app questions, as a hash of its login. No reading function returns it.
ALTER TABLE jobs.visibility_batch ADD COLUMN account_hash text CHECK (account_hash ~ '^[0-9a-f]{64}$');
-- When the worker looks at the waiting questions of a run again, and how often the operator's meter was busy.
-- Each app has its own row, so one that has to wait never holds up the other.
CREATE TABLE jobs.visibility_app_wait (
  run_id uuid NOT NULL REFERENCES jobs.visibility_batch(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (jobs.visibility_app(provider)),
  next_at bigint NOT NULL,
  waits smallint NOT NULL DEFAULT 0 CHECK (waits BETWEEN 0 AND 1000),
  PRIMARY KEY (run_id,provider)
);
CREATE TABLE jobs.visibility_schedule_account (
  schedule_id uuid PRIMARY KEY REFERENCES jobs.automation_schedule(id) ON DELETE CASCADE,
  account_hash text NOT NULL CHECK (account_hash ~ '^[0-9a-f]{64}$')
);

-- One call to the supplier. It is stored before it leaves, so sent_at is the last moment before sending.
CREATE TABLE jobs.visibility_dispatch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES jobs.visibility_batch(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (jobs.visibility_app(provider)),
  queue text NOT NULL CHECK (queue IN ('standard','priority')),
  -- unclear: sent without a readable receipt. It is looked up, never repeated.
  state text NOT NULL DEFAULT 'intent' CHECK (state IN ('intent','accepted','rejected','unclear','closed')),
  account_hash text NOT NULL CHECK (account_hash ~ '^[0-9a-f]{64}$'),
  sent_at bigint NOT NULL,
  maximum_usd numeric NOT NULL CHECK (maximum_usd>0),
  cost_usd numeric CHECK (cost_usd BETWEEN 0 AND maximum_usd),
  -- The entry in the operator's meter has the id of the call. Zero when the balance pays.
  meter_cents integer NOT NULL CHECK (meter_cents>=0),
  lease uuid,
  lease_until bigint,
  next_check bigint NOT NULL
);
CREATE INDEX visibility_dispatch_due ON jobs.visibility_dispatch(next_check) WHERE state IN ('intent','accepted','unclear');
CREATE INDEX visibility_dispatch_age ON jobs.visibility_dispatch(sent_at) WHERE state IN ('intent','accepted','unclear');
CREATE INDEX visibility_dispatch_run ON jobs.visibility_dispatch(run_id);

-- One question of a call. The id of the answer is also the tag at the supplier.
CREATE TABLE jobs.visibility_task (
  answer uuid PRIMARY KEY REFERENCES data.visibility_run(id) ON DELETE CASCADE,
  dispatch_id uuid NOT NULL REFERENCES jobs.visibility_dispatch(id) ON DELETE CASCADE,
  place smallint NOT NULL CHECK (place BETWEEN 1 AND 100),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','rejected','answered')),
  provider_id text UNIQUE CHECK (length(provider_id) BETWEEN 1 AND 100),
  cost_usd numeric CHECK (cost_usd>=0),
  code integer,
  -- As ordered. The saved question may change while the answer is on its way.
  question text NOT NULL,
  market text NOT NULL,
  language text NOT NULL,
  query_hash text NOT NULL,
  -- Fields of the receipt that the supplier did not repeat.
  unconfirmed text[] NOT NULL DEFAULT '{}',
  checked_at bigint,
  UNIQUE (dispatch_id,place)
);
CREATE INDEX visibility_task_open ON jobs.visibility_task(query_hash) WHERE state='open';

DO $$
DECLARE t regclass; rule record;
BEGIN
 FOREACH t IN ARRAY ARRAY['jobs.visibility_app_wait','jobs.visibility_schedule_account','jobs.visibility_dispatch','jobs.visibility_task']::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',t);
 END LOOP;
 -- These three rules have no name of their own.
 FOR rule IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid='jobs.visibility_ask'::regclass AND c.contype='c'
   AND (pg_get_constraintdef(c.oid) LIKE '%google_ai_mode%' OR pg_get_constraintdef(c.oid) LIKE '%not_asked%'
     OR pg_get_constraintdef(c.oid) LIKE '%supplier IS NOT NULL%') LOOP
   EXECUTE format('ALTER TABLE jobs.visibility_ask DROP CONSTRAINT %I',rule.conname);
 END LOOP;
END $$;
ALTER TABLE jobs.visibility_ask
 ADD CONSTRAINT visibility_ask_provider CHECK (provider IN ('openai','gemini','perplexity','anthropic','openrouter',
   'google_ai_overview','google_ai_mode','chatgpt_app','gemini_app','local')),
 -- ordered: stored as a call to the supplier, the answer follows. Only the apps have it.
 ADD CONSTRAINT visibility_ask_state CHECK (state IN ('waiting','sending','ordered','delivered','failed','unresolved','not_asked')
   AND (state<>'ordered' OR jobs.visibility_app(provider)) AND (state<>'sending' OR NOT jobs.visibility_app(provider))),
 ADD CONSTRAINT visibility_ask_supplier CHECK (state NOT IN ('sending','ordered','unresolved') OR supplier IS NOT NULL);
DROP INDEX jobs.visibility_ask_open;
CREATE INDEX visibility_ask_open ON jobs.visibility_ask(run_id,state) WHERE state IN ('waiting','sending','ordered','unresolved');

-- An app answer always belongs to a run. Single plans keep their own list without the apps.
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
  AND (failure IS NULL OR (finished_at IS NOT NULL AND failure IN ('unavailable','invalid','interrupted','revoked','unresolved','empty')))
);
ALTER TABLE data.visibility_exploration ADD CONSTRAINT visibility_exploration_live CHECK (
  NOT providers @> '[{"provider":"chatgpt_app"}]' AND NOT providers @> '[{"provider":"gemini_app"}]');

-- Only the pause and the failures of this lane are used. A call holds no place for the answers on their way.
INSERT INTO jobs.supplier_lane(supplier,parallel) VALUES('dataforseo_app',1);

-- ---------- Account ----------
CREATE FUNCTION jobs.visibility_own_schedule(w uuid,schedule uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.automation_schedule s WHERE s.id=schedule AND s.workspace_id=w AND s.tool_kind='visibility'
   AND s.organization_id=app.config('org')::uuid)
$$;
-- In the transaction that stores the approval. Without an account the app questions of the schedule rest.
CREATE FUNCTION jobs.save_visibility_account(w uuid,schedule uuid,account text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR w IS NULL OR w IS DISTINCT FROM app.module_site('visibility',true)
   OR jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE OR jobs.visibility_own_schedule(w,schedule) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 IF account IS NULL THEN DELETE FROM jobs.visibility_schedule_account WHERE schedule_id=schedule;
 ELSE INSERT INTO jobs.visibility_schedule_account VALUES(schedule,account)
   ON CONFLICT (schedule_id) DO UPDATE SET account_hash=excluded.account_hash; END IF;
END $$;
-- True when the app questions need a new approval. No account at all is an outage and no change.
CREATE FUNCTION jobs.visibility_account_changed(w uuid,schedule uuid,account text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR w IS NULL OR w IS DISTINCT FROM app.module_site('visibility',false)
   OR jobs.visibility_own_schedule(w,schedule) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN account IS NOT NULL AND EXISTS(SELECT FROM jobs.automation_schedule s
     CROSS JOIN LATERAL jsonb_array_elements(s.scope#>'{agreed,lines}') l
     WHERE s.id=schedule AND jobs.visibility_app(l->>'provider'))
   AND account IS DISTINCT FROM (SELECT x.account_hash FROM jobs.visibility_schedule_account x WHERE x.schedule_id=schedule);
END $$;

-- ---------- Sale ----------
-- Answers of the apps are a product of their own. For them only the contract of the sending account counts.
CREATE FUNCTION jobs.visibility_sale_open(sup text,product text,account text,locking boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a record;
BEGIN
 IF billing.test_profile() THEN RETURN true; END IF;
 FOR a IN SELECT x.channel,x.supplier,x.account_hash FROM billing.supplier_agreement x WHERE x.supplier=sup
     AND product=ANY(x.products) AND x.channel=billing.sales_channel((SELECT i.service_mode FROM app.installation i))
     AND (product<>'visibility_app' OR x.account_hash=account) ORDER BY x.account_hash LOOP
   IF (CASE WHEN locking THEN billing.purchase_lock(a.channel,a.supplier,product,a.account_hash)
     ELSE billing.purchase_block(a.channel,a.supplier,product,a.account_hash) END) IS NULL THEN RETURN true; END IF;
 END LOOP;
 RETURN false;
END $$;

-- dataforseo, openrouter or visibility_app: what sells nothing for the balance now.
CREATE FUNCTION jobs.visibility_closed(locking boolean,account text) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE sup text; result text[]:='{}';
BEGIN
 IF (SELECT i.service_mode FROM app.installation i) IN ('selfhost','connect-local') THEN RETURN result; END IF;
 IF NOT jobs.visibility_sale_open('dataforseo','visibility',NULL,locking) THEN result:=result||'dataforseo'::text; END IF;
 IF NOT jobs.visibility_sale_open('dataforseo','visibility_app',account,locking) THEN result:=result||'visibility_app'::text; END IF;
 IF NOT jobs.visibility_sale_open('openrouter','visibility',NULL,locking) THEN result:=result||'openrouter'::text; END IF;
 RETURN result;
END $$;

-- The lines of agreed terms that cannot be bought now, each with its reason. App questions need the account
-- they were approved for, whoever pays.
CREATE FUNCTION jobs.visibility_closed_lines(agreed jsonb,account text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE names text[]:='{}';
BEGIN
 IF agreed->>'payer'='wallet' THEN names:=jobs.visibility_closed(true,account); END IF;
 RETURN (SELECT coalesce(jsonb_agg(x.line||jsonb_build_object('reason',x.reason) ORDER BY x.pos),'[]') FROM (
   SELECT l.line,l.pos,CASE WHEN jobs.visibility_app(l.line->>'provider') AND account IS NULL THEN 'account_changed'
     WHEN l.line->>'provider'<>'local' AND CASE WHEN jobs.visibility_app(l.line->>'provider') THEN 'visibility_app'
       ELSE billing.visibility_supplier(l.line->>'provider') END=ANY(names) THEN 'sale_closed' END AS reason
   FROM jsonb_array_elements(agreed->'lines') WITH ORDINALITY l(line,pos)) x WHERE x.reason IS NOT NULL);
END $$;

CREATE FUNCTION jobs.visibility_closed_suppliers(w uuid,purchase uuid,account text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR w IS NULL OR w IS DISTINCT FROM app.module_site('visibility',purchase IS NOT NULL)
   THEN RAISE insufficient_privilege; END IF;
 IF purchase IS NOT NULL AND (EXISTS(SELECT FROM data.visibility_run r WHERE r.workspace_id=w AND r.request=purchase)
   OR EXISTS(SELECT FROM data.visibility_exploration e WHERE e.workspace_id=w AND e.request=purchase)) THEN RETURN '[]'; END IF;
 RETURN to_jsonb(jobs.visibility_closed(purchase IS NOT NULL,account));
END $$;

-- ---------- Start ----------
CREATE FUNCTION jobs.open_visibility_batch(kind text,w uuid,run uuid,who text,req uuid,prompts uuid[],first_count integer,
 agreed jsonb,maximum integer,at_ms bigint,account text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b jobs.visibility_batch; decision text; apps boolean:=EXISTS(SELECT FROM jsonb_array_elements(agreed->'lines') l
  WHERE jobs.visibility_app(l->>'provider'));
BEGIN
 IF apps AND account IS NULL THEN RETURN 'conflict'; END IF;
 INSERT INTO jobs.visibility_batch(source,organization_id,workspace_id,automation_run_id,actor,request,payer,price_version,
   markup,maximum_cents,budget_micros,measured_at,account_hash)
 SELECT kind,x.organization_id,w,run,who,req,agreed->>'payer',(agreed->>'priceVersion')::integer,
   (agreed->>'markup')::numeric,maximum,maximum::bigint*10000,at_ms,CASE WHEN apps THEN account END
 FROM app.workspace x WHERE x.id=w RETURNING * INTO STRICT b;
 INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,maximum_micros,state,reason,touched_at)
 SELECT b.id,p.id,l->>'provider',l->>'model',(l->>'maximumMicros')::bigint,
   CASE WHEN p.pos<=first_count THEN 'waiting' ELSE 'not_asked' END,CASE WHEN p.pos>first_count THEN 'limit' END,at_ms+p.pos
 FROM unnest(prompts) WITH ORDINALITY p(id,pos) CROSS JOIN jsonb_array_elements(agreed->'lines') l;
 -- The questions are stored first, billing.visibility_needs reads the products from them.
 decision:=billing.hold_visibility_batch(b,b.id,maximum,at_ms);
 IF decision<>'ok' THEN DELETE FROM jobs.visibility_batch WHERE id=b.id; END IF;
 RETURN decision;
END $$;

-- ---------- Worker ----------
-- The locks of data.lock_visibility for the worker and the server. The payer comes before the website, then
-- the run, the call, the questions, the answers, the lane and last the operator's meter.
CREATE FUNCTION jobs.lock_visibility_app(w uuid,who text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; client uuid;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id,customer_id INTO team,client FROM app.workspace WHERE id=w;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,who);
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND customer_id=client) THEN RAISE serialization_failure; END IF;
 RETURN true;
END $$;

-- Sets when the worker looks at one app of a run again. The caller holds the run.
CREATE FUNCTION jobs.visibility_app_later(run uuid,source text,at_ms bigint,times integer) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO jobs.visibility_app_wait(run_id,provider,next_at,waits) VALUES(run,source,at_ms,times)
 ON CONFLICT (run_id,provider) DO UPDATE SET next_at=excluded.next_at,waits=excluded.waits
$$;
-- The account cannot buy this app now. The run gives way for five minutes, so the next ones are looked at.
CREATE FUNCTION jobs.visibility_app_rest(run uuid,source text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE OR NOT jobs.visibility_app(source) THEN RAISE insufficient_privilege; END IF;
 -- The run before its row, as in jobs.visibility_app_order.
 PERFORM FROM jobs.visibility_batch b WHERE b.id=run AND b.state='running' FOR KEY SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM jobs.visibility_app_later(run,source,floor(extract(epoch FROM clock_timestamp())*1000)::bigint+300000,0);
END $$;

-- What the worker can do now, the longest waiting first, up to 20 runs of each app. An entry without a call
-- orders questions.
-- accounts: the account in use first, then a resting one that still fetches what it ordered.
CREATE FUNCTION jobs.visibility_app_due(accounts text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('run',x.run,'provider',x.provider,'dispatch',x.dispatch,
   'queue',x.queue) ORDER BY x.due),'[]') FROM (
   (SELECT o.id AS run,p.provider,NULL::uuid AS dispatch,o.due,o.queue
    FROM unnest(ARRAY['chatgpt_app','gemini_app']) p(provider) CROSS JOIN LATERAL (
      SELECT b.id,coalesce(w.next_at,b.measured_at) AS due,
        CASE b.source WHEN 'schedule' THEN 'standard' ELSE 'priority' END AS queue
      FROM jobs.visibility_batch b LEFT JOIN jobs.visibility_app_wait w ON w.run_id=b.id AND w.provider=p.provider
      WHERE accounts[1] IS NOT NULL AND b.state='running' AND coalesce(w.next_at,0)<=now_ms
        AND EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=b.id AND a.provider=p.provider AND a.state='waiting')
        AND NOT EXISTS(SELECT FROM jobs.supplier_lane l WHERE l.supplier='dataforseo_app' AND l.paused_until>now_ms)
      ORDER BY 2,b.id LIMIT 20) o)
   UNION ALL
   (SELECT d.run_id,d.provider,d.id,d.next_check,d.queue FROM jobs.visibility_dispatch d
    WHERE d.account_hash=ANY(accounts) AND d.next_check<=now_ms AND coalesce(d.lease_until,0)<=now_ms
      AND (d.state='accepted' OR (d.state IN ('intent','unclear') AND d.sent_at>now_ms-86400000)) AND d.sent_at>now_ms-2592000000
    ORDER BY d.next_check,d.id LIMIT 20)) x);
END $$;

-- Orders up to 100 questions of one provider: stores them as a call and returns them for exactly one request.
-- {"state":"account"}: the worker first reads its account again and then asks with sure.
-- NULL: nothing to order now.
CREATE FUNCTION jobs.visibility_app_order(run uuid,source text,token uuid,offer jsonb,account text,sure boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint; found_run record; b jobs.visibility_batch; q record; d jobs.visibility_dispatch; doc jsonb; auth text; why text;
 top bigint; used bigint; answer uuid; query text; n integer:=0; decision text; tasks jsonb:='[]'; held jobs.visibility_app_wait;
BEGIN
 IF session_user<>'cf_worker' OR NOT jobs.visibility_app(source) OR token IS NULL OR account IS NULL
   OR ((offer->>'maximumUsd')::numeric>0 AND (offer->>'eurPerUsd')::numeric>0) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT x.workspace_id,x.actor INTO found_run FROM jobs.visibility_batch x WHERE x.id=run;
 IF NOT FOUND OR NOT jobs.lock_visibility_app(found_run.workspace_id,found_run.actor) THEN RETURN NULL; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO b FROM jobs.visibility_batch x WHERE x.id=run AND x.state='running' FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO held FROM jobs.visibility_app_wait x WHERE x.run_id=b.id AND x.provider=source;
 IF held.next_at>now_ms THEN RETURN NULL; END IF;
 why:=jobs.visibility_batch_stop(b);
 IF why IS NULL AND b.account_hash IS DISTINCT FROM account THEN
   IF sure IS NOT TRUE THEN RETURN '{"state":"account"}'; END IF;
   why:='account_changed';
 END IF;
 IF why IS NOT NULL THEN
   UPDATE jobs.visibility_ask SET state='not_asked',reason=why,touched_at=now_ms
     WHERE run_id=b.id AND state='waiting' AND (why<>'account_changed' OR jobs.visibility_app(provider));
   RETURN NULL;
 END IF;
 -- A look without an order gives way to other runs for a minute.
 PERFORM jobs.visibility_app_later(b.id,source,now_ms+60000,coalesce(held.waits,0));
 IF offer->>'queue'<>(CASE b.source WHEN 'schedule' THEN 'standard' ELSE 'priority' END)
   OR (b.payer='operator')<>(jsonb_typeof(offer->'binding') IS NOT DISTINCT FROM 'object')
   OR EXISTS(SELECT FROM jobs.supplier_lane WHERE supplier='dataforseo_app' AND paused_until>now_ms)
   OR (b.payer='wallet' AND NOT jobs.visibility_sale_open('dataforseo','visibility_app',account,true)) THEN RETURN NULL; END IF;
 -- The same rounding as for the amount of the receipt in jobs.record_visibility_answer.
 top:=ceil((offer->>'maximumUsd')::numeric*(offer->>'eurPerUsd')::numeric*b.markup*1000000);
 used:=jobs.visibility_batch_used(b.id);
 -- Today's rate also decides in jobs.settle_visibility_batch whether the rest still fits. With the amount of the
 -- approval the run would wait for its last hour. This stays when nothing is ordered below.
 UPDATE jobs.visibility_ask SET maximum_micros=top WHERE run_id=b.id AND provider=source AND state='waiting' AND maximum_micros<>top;
 BEGIN
   INSERT INTO jobs.visibility_dispatch(run_id,provider,queue,account_hash,sent_at,maximum_usd,meter_cents,lease,lease_until,next_check)
   VALUES(b.id,source,CASE b.source WHEN 'schedule' THEN 'standard' ELSE 'priority' END,account,now_ms,(offer->>'maximumUsd')::numeric,
     0,token,now_ms+120000,now_ms+120000) RETURNING * INTO d;
   FOR q IN SELECT a.prompt FROM jobs.visibility_ask a WHERE a.run_id=b.id AND a.provider=source AND a.state='waiting'
       ORDER BY a.touched_at,a.prompt LOOP
     EXIT WHEN n=100 OR used+top>b.budget_micros;
     SELECT x.body INTO doc FROM data.document x WHERE x.workspace_id=b.workspace_id AND x.id=q.prompt AND x.kind='prompt'
       AND (b.source='manual' OR x.body->>'tracked'='true');
     auth:=data.visibility_authority(b.workspace_id,q.prompt,b.actor);
     IF doc IS NULL OR auth IS NULL OR NOT jobs.visibility_app_speaks(source,doc->>'language') THEN
       UPDATE jobs.visibility_ask SET state='not_asked',reason='prompt',touched_at=now_ms WHERE (run_id,prompt,provider)=(b.id,q.prompt,source);
       CONTINUE;
     END IF;
     -- The supplier takes 2,000 characters, counted after both signs are written out.
     IF length(replace(replace(doc->>'text','%','%25'),'+','%2B'))>2000 THEN
       UPDATE jobs.visibility_ask SET state='failed',reason='request',actual_micros=0,touched_at=now_ms WHERE (run_id,prompt,provider)=(b.id,q.prompt,source);
       CONTINUE;
     END IF;
     query:=data.visibility_query(b.workspace_id,doc->>'text',doc->>'market',doc->>'language');
     CONTINUE WHEN data.visibility_query_pending(b.workspace_id,query,source,offer->>'profile');
     n:=n+1; used:=used+top; answer:=gen_random_uuid();
     INSERT INTO data.visibility_run(id,workspace_id,prompt,plan,actor,authority,provider,profile,model,maximum_cents,
       price_version,eur_per_usd,external_usd,started_at,sent_at)
     VALUES(answer,b.workspace_id,q.prompt,b.id,b.actor,auth,source,offer->>'profile',offer->>'model',0,
       b.price_version,offer->>'eurPerUsd',offer->>'maximumUsd',now_ms,now_ms);
     UPDATE jobs.visibility_ask SET state='ordered',attempts=attempts+1,supplier='dataforseo_app',model=offer->>'model',maximum_micros=top,
       answer_run_id=answer,reason=NULL,touched_at=now_ms WHERE (run_id,prompt,provider)=(b.id,q.prompt,source);
     INSERT INTO jobs.visibility_task(answer,dispatch_id,place,question,market,language,query_hash)
     VALUES(answer,d.id,n,doc->>'text',doc->>'market',doc->>'language',query);
     tasks:=tasks||jsonb_build_object('answer',answer,'text',doc->>'text','market',doc->>'market','language',doc->>'language');
   END LOOP;
   IF n=0 THEN DELETE FROM jobs.visibility_dispatch WHERE id=d.id; RETURN NULL; END IF;
   UPDATE jobs.visibility_dispatch SET maximum_usd=maximum_usd*n,
     meter_cents=CASE b.payer WHEN 'operator' THEN ceil(maximum_usd*n*(offer->>'eurPerUsd')::numeric*100) ELSE 0 END
     WHERE id=d.id RETURNING * INTO d;
   IF d.meter_cents>0 THEN
     decision:=app.reserve_provider_usage('dataforseo',d.id,d.meter_cents,offer->'binding');
     IF decision<>'ok' THEN RAISE SQLSTATE 'CF003'; END IF;
   END IF;
 EXCEPTION WHEN SQLSTATE 'CF003' THEN
   -- Nothing was stored and nothing left. A busy meter is asked again later, up to 15 minutes apart.
   IF decision='limit' THEN
     UPDATE jobs.visibility_ask SET state='not_asked',reason='provider_limit',touched_at=now_ms
       WHERE run_id=b.id AND state='waiting' AND jobs.visibility_app(provider);
   ELSE
     PERFORM jobs.visibility_app_later(b.id,source,now_ms+least(900000,30000*power(2,least(coalesce(held.waits,0),5))::integer),
       least(1000,coalesce(held.waits,0)+1));
   END IF;
   RETURN NULL;
 END;
 PERFORM jobs.visibility_app_later(b.id,source,now_ms,0);
 RETURN jsonb_build_object('state','ok','dispatch',d.id,'queue',d.queue,'maximumUsd',d.maximum_usd::text,'tasks',tasks);
END $$;

-- Takes over a call that waits for answers, for two minutes. At most 25 answers are fetched each time.
CREATE FUNCTION jobs.visibility_app_claim(call uuid,token uuid,accounts text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); d jobs.visibility_dispatch; tasks jsonb;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE OR token IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.visibility_dispatch x SET lease=token,lease_until=now_ms+120000,
   -- Its worker ended between storing and sending or before the receipt. Nobody knows which.
   state=CASE x.state WHEN 'intent' THEN 'unclear' ELSE x.state END
   WHERE x.id=call AND x.state IN ('intent','accepted','unclear') AND x.account_hash=ANY(accounts)
     AND coalesce(x.lease_until,0)<=now_ms AND x.next_check<=now_ms RETURNING * INTO d;
 IF NOT FOUND THEN RETURN NULL; END IF;
 WITH picked AS (
   SELECT t.answer FROM jobs.visibility_task t WHERE t.dispatch_id=d.id AND t.state='open' AND t.provider_id IS NOT NULL
     AND coalesce(t.checked_at,0)<=now_ms-240000 ORDER BY t.checked_at NULLS FIRST,t.place LIMIT 25
 ), seen AS (
   UPDATE jobs.visibility_task t SET checked_at=now_ms FROM picked p WHERE t.answer=p.answer RETURNING t.*
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('answer',x.answer,'providerId',x.provider_id,'text',x.question,
     'market',x.market,'language',x.language) ORDER BY x.place),'[]') INTO tasks FROM seen x;
 RETURN jsonb_build_object('provider',d.provider,'queue',d.queue,'account',d.account_hash,'sentAt',d.sent_at,'tasks',tasks,
   -- Questions without an id of the supplier. They are searched for among its finished tasks.
   'lost',(SELECT coalesce(jsonb_agg(t.answer ORDER BY t.place),'[]') FROM jobs.visibility_task t
     WHERE t.dispatch_id=d.id AND t.state='open' AND t.provider_id IS NULL AND d.sent_at>now_ms-86400000));
END $$;

-- The call under all locks, only for the worker that holds it.
CREATE FUNCTION jobs.visibility_app_held(call uuid,token uuid) RETURNS jobs.visibility_dispatch
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x record; d jobs.visibility_dispatch;
BEGIN
 IF session_user<>'cf_worker' OR token IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT b.id,b.workspace_id,b.actor INTO x FROM jobs.visibility_dispatch c JOIN jobs.visibility_batch b ON b.id=c.run_id
   WHERE c.id=call AND c.lease=token;
 IF NOT FOUND OR NOT jobs.lock_visibility_app(x.workspace_id,x.actor) THEN RETURN NULL; END IF;
 PERFORM FROM jobs.visibility_batch WHERE id=x.id FOR UPDATE;
 SELECT * INTO d FROM jobs.visibility_dispatch WHERE id=call AND lease=token FOR UPDATE;
 RETURN d;
END $$;

-- Refused for certain and not charged. http is what jobs.record_visibility_answer reads as the reason.
CREATE FUNCTION jobs.reject_visibility_task(ref uuid,refusal integer,http integer,whole boolean,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.visibility_task SET state='rejected',code=refusal WHERE answer=ref AND state='open' AND provider_id IS NULL;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 UPDATE data.visibility_run r SET finished_at=at_ms,failure='unavailable',charged_cents=0,
   receipt=jsonb_build_object('provider',r.provider,'httpStatus',http,'code',refusal)
     ||CASE WHEN whole THEN '{"dispatchRefused":true}'::jsonb ELSE '{}'::jsonb END
   WHERE r.id=ref AND r.finished_at IS NULL;
END $$;

-- What happened to a call. Only its current holder may tell, false: somebody else holds it.
--   receipt: the supplier answered. Every question was accepted with an id and an amount, or refused.
--   refused: it refused the whole call (401, 402, 403 or 429). That is no attempt, the lane rests.
--   unclear: sent, but without a readable receipt. Never sent again.
--   found:   questions of an unclear call that the supplier lists as finished. Their amount is unknown.
--   wait:    look again later.
CREATE FUNCTION jobs.visibility_app_step(call uuid,token uuid,action text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d jobs.visibility_dispatch:=jobs.visibility_app_held(call,token); now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 item record; http integer:=(payload->>'http')::integer; spent numeric; accepted boolean; lost boolean; meter integer; next_ms bigint;
BEGIN
 IF d.id IS NULL THEN RETURN false; END IF;
 IF action IN ('receipt','refused','unclear') AND d.state<>'intent' THEN RETURN false; END IF;
 IF action='receipt' THEN
   FOR item IN SELECT * FROM jsonb_to_recordset(payload->'tasks') AS x(answer uuid,id text,usd numeric,code integer,http integer,missing jsonb) LOOP
     IF NOT EXISTS(SELECT FROM jobs.visibility_task WHERE answer=item.answer AND dispatch_id=d.id) THEN RAISE check_violation; END IF;
     IF item.id IS NULL THEN PERFORM jobs.reject_visibility_task(item.answer,item.code,item.http,false,now_ms); CONTINUE; END IF;
     UPDATE jobs.visibility_task SET provider_id=item.id,cost_usd=item.usd,
       unconfirmed=ARRAY(SELECT jsonb_array_elements_text(coalesce(item.missing,'[]')))
       WHERE answer=item.answer AND state='open' AND provider_id IS NULL;
     IF NOT FOUND OR item.usd IS NULL THEN RAISE check_violation; END IF;
     -- The amount of the order counts, also for the spending report while the answer is on its way.
     UPDATE data.visibility_run SET actual_usd=item.usd::text WHERE id=item.answer AND finished_at IS NULL;
   END LOOP;
   SELECT coalesce(sum(cost_usd),0),count(*) FILTER (WHERE state='open')>0,count(*) FILTER (WHERE state='open' AND provider_id IS NULL)>0
     INTO spent,accepted,lost FROM jobs.visibility_task WHERE dispatch_id=d.id;
   IF lost THEN RAISE check_violation; END IF;
   UPDATE jobs.visibility_dispatch SET state=CASE WHEN accepted THEN 'accepted' ELSE 'rejected' END,cost_usd=spent,
     lease=NULL,lease_until=NULL,next_check=now_ms+300000 WHERE id=d.id;
   IF accepted THEN
     UPDATE jobs.supplier_lane SET strikes=0,paused_until=NULL WHERE supplier='dataforseo_app' AND (strikes>0 OR paused_until IS NOT NULL);
   END IF;
   IF d.meter_cents>0 THEN
     SELECT ceil(spent*max(r.eur_per_usd::numeric)*100)::integer INTO meter FROM jobs.visibility_task t
       JOIN data.visibility_run r ON r.id=t.answer WHERE t.dispatch_id=d.id;
     PERFORM app.settle_provider_usage(d.id,least(d.meter_cents,meter));
   END IF;
 ELSIF action='refused' THEN
   IF http IN (401,402,403,429) IS NOT TRUE THEN RAISE check_violation; END IF;
   FOR item IN SELECT answer FROM jobs.visibility_task WHERE dispatch_id=d.id ORDER BY place LOOP
     PERFORM jobs.reject_visibility_task(item.answer,http,http,true,now_ms);
   END LOOP;
   UPDATE jobs.visibility_dispatch SET state='rejected',cost_usd=0,lease=NULL,lease_until=NULL WHERE id=d.id;
   -- The same pauses as in jobs.record_visibility_answer. 401 and 402 concern the whole account.
   PERFORM FROM jobs.supplier_lane WHERE supplier IN ('dataforseo','dataforseo_app') ORDER BY supplier FOR UPDATE;
   UPDATE jobs.supplier_lane SET strikes=least(1000,strikes+1),paused_until=greatest(coalesce(paused_until,0),now_ms+
       CASE WHEN http=429 THEN least(900000,30000*power(2,least(strikes,5))::integer) ELSE 900000 END)
     WHERE supplier='dataforseo_app' OR (supplier='dataforseo' AND http IN (401,402));
   IF d.meter_cents>0 THEN PERFORM app.settle_provider_usage(d.id,0); END IF;
 ELSIF action='unclear' THEN
   UPDATE jobs.visibility_dispatch SET state='unclear',lease=NULL,lease_until=NULL,next_check=now_ms+900000 WHERE id=d.id;
 ELSIF action='found' AND d.state='unclear' THEN
   FOR item IN SELECT * FROM jsonb_to_recordset(payload->'tasks') AS x(answer uuid,id text) LOOP
     UPDATE jobs.visibility_task SET provider_id=item.id WHERE answer=item.answer AND dispatch_id=d.id AND state='open' AND provider_id IS NULL;
   END LOOP;
   IF EXISTS(SELECT FROM jobs.visibility_task WHERE dispatch_id=d.id AND state='open' AND provider_id IS NULL) THEN
     UPDATE jobs.visibility_dispatch SET lease=NULL,lease_until=NULL,next_check=now_ms WHERE id=d.id;
   ELSE
     UPDATE jobs.visibility_dispatch SET state=CASE WHEN EXISTS(SELECT FROM jobs.visibility_task WHERE dispatch_id=d.id AND state='open')
       THEN 'accepted' ELSE 'closed' END,lease=NULL,lease_until=NULL,next_check=now_ms WHERE id=d.id;
     IF d.meter_cents>0 THEN PERFORM app.settle_provider_usage(d.id,d.meter_cents); END IF;
   END IF;
 ELSIF action='wait' THEN
   next_ms:=now_ms+CASE WHEN d.sent_at<now_ms-86400000 THEN 86400000 WHEN d.state='unclear' OR d.sent_at<now_ms-3600000 THEN 900000 ELSE 300000 END;
   -- Only 25 answers are fetched at once. The others follow without a pause.
   IF EXISTS(SELECT FROM jobs.visibility_task WHERE dispatch_id=d.id AND state='open' AND provider_id IS NOT NULL
     AND coalesce(checked_at,0)<=now_ms-240000) THEN next_ms:=now_ms; END IF;
   UPDATE jobs.visibility_dispatch SET lease=NULL,lease_until=NULL,next_check=next_ms WHERE id=d.id;
 ELSE RAISE check_violation;
 END IF;
 UPDATE app.workspace s SET revision=revision+1 FROM jobs.visibility_batch b WHERE b.id=d.run_id AND s.id=b.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- The answer document of a run. A receipt found later keeps an answer that is already there.
CREATE FUNCTION data.publish_visibility_answer(r data.visibility_run,result jsonb,observed bigint,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE payload jsonb;
BEGIN
 IF jsonb_typeof(result->'response') IS DISTINCT FROM 'string' OR length(btrim(result->>'response')) NOT BETWEEN 1 AND 48000
    OR jsonb_typeof(result->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'citations')>50
    OR jsonb_typeof(result->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'sources')>50
    OR (result ? 'followUps' AND (jsonb_typeof(result->'followUps') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'followUps')>25))
   THEN RAISE insufficient_privilege; END IF;
 payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',observed,
   'response',result->'response','citations',result->'citations','sources',result->'sources',
   'followUps',coalesce(result->'followUps','[]'::jsonb));
 INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
 VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
 ON CONFLICT (workspace_id,id) DO NOTHING;
 IF NOT FOUND AND r.finished_at IS NULL THEN RAISE unique_violation; END IF;
END $$;

-- Whether an answer that was paid for may still be stored. A changed switch or a new wording of the question
-- in the meantime does not matter, it belongs to the question as it was ordered.
CREATE FUNCTION jobs.visibility_answer_wanted(b jobs.visibility_batch,question uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.visibility_site_open(b.workspace_id)
   AND EXISTS(SELECT FROM app.authority(b.actor,b.workspace_id) p
     JOIN app.membership m ON m.organization_id=p.org AND m.user_id=b.actor AND m.active
     WHERE p.org=b.organization_id AND p.writable)
   AND NOT EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=b.organization_id
     AND 'visibility'=ANY(i.disabled_modules||o.disabled_modules))
   AND EXISTS(SELECT FROM data.document d WHERE d.workspace_id=b.workspace_id AND d.id=question AND d.kind='prompt')
$$;

-- Stores one fetched answer, also after its run was settled. issue 'empty': the supplier answered
-- without a text. Both were paid for with the order.
CREATE FUNCTION jobs.visibility_app_finish(call uuid,token uuid,ref uuid,result jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d jobs.visibility_dispatch:=jobs.visibility_app_held(call,token); now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 b jobs.visibility_batch; r data.visibility_run; why text:=issue;
BEGIN
 IF d.id IS NULL THEN RETURN false; END IF;
 IF issue IS NOT NULL AND issue<>'empty' THEN RAISE check_violation; END IF;
 SELECT * INTO STRICT b FROM jobs.visibility_batch WHERE id=d.run_id;
 PERFORM FROM jobs.visibility_ask WHERE run_id=b.id AND answer_run_id=ref FOR UPDATE;
 SELECT * INTO r FROM data.visibility_run WHERE id=ref AND plan=b.id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE jobs.visibility_task SET state='answered' WHERE answer=ref AND dispatch_id=d.id AND state='open' AND provider_id IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 IF r.finished_at IS NULL OR r.failure='unresolved' THEN
   IF NOT jobs.visibility_answer_wanted(b,r.prompt) THEN why:='revoked'; END IF;
   -- One point in time for the whole run, also for an answer that arrives hours later.
   IF why IS NULL THEN PERFORM data.publish_visibility_answer(r,result,b.measured_at,now_ms); END IF;
   -- Without an amount the maximum counts. An empty answer would otherwise be free and ordered again.
   UPDATE data.visibility_run SET finished_at=coalesce(finished_at,now_ms),failure=why,charged_cents=0,receipt=result->'receipt',
     actual_usd=CASE WHEN why IS NULL THEN actual_usd ELSE coalesce(actual_usd,external_usd) END WHERE id=r.id;
 END IF;
 IF d.state='accepted' AND NOT EXISTS(SELECT FROM jobs.visibility_task WHERE dispatch_id=d.id AND state='open') THEN
   UPDATE jobs.visibility_dispatch SET state='closed' WHERE id=d.id;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=b.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN why IS DISTINCT FROM 'revoked';
END $$;

-- The deadlines of the calls, kept by the server and not by the worker or an account. At most one call each
-- time, NULL when nothing is due. The balance is released by jobs.settle_visibility_batch.
CREATE FUNCTION jobs.expire_visibility_app() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); c record; d jobs.visibility_dispatch;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT x.id,b.id AS run,b.workspace_id,b.actor INTO c FROM jobs.visibility_dispatch x JOIN jobs.visibility_batch b ON b.id=x.run_id
 WHERE x.state IN ('intent','accepted','unclear') AND x.sent_at<=now_ms-43200000 AND (
     EXISTS(SELECT FROM jobs.visibility_task t JOIN data.visibility_run r ON r.id=t.answer WHERE t.dispatch_id=x.id AND r.finished_at IS NULL)
     OR (x.state<>'accepted' AND x.sent_at<=now_ms-86400000) OR x.sent_at<=now_ms-2592000000)
 ORDER BY x.sent_at,x.id LIMIT 1;
 IF NOT FOUND OR NOT jobs.lock_visibility_app(c.workspace_id,c.actor) THEN RETURN NULL; END IF;
 PERFORM FROM jobs.visibility_batch WHERE id=c.run FOR UPDATE;
 SELECT * INTO d FROM jobs.visibility_dispatch WHERE id=c.id AND state IN ('intent','accepted','unclear') FOR UPDATE;
 IF NOT FOUND THEN RETURN c.id; END IF;
 PERFORM FROM jobs.visibility_ask a WHERE a.run_id=c.run AND a.answer_run_id IN (SELECT t.answer FROM jobs.visibility_task t WHERE t.dispatch_id=d.id)
   ORDER BY a.prompt,a.provider FOR UPDATE;
 UPDATE data.visibility_run r SET finished_at=now_ms,failure='unresolved' FROM jobs.visibility_task t
   WHERE t.dispatch_id=d.id AND r.id=t.answer AND r.finished_at IS NULL;
 IF d.state<>'accepted' AND d.sent_at<=now_ms-86400000 THEN
   -- The search for a receipt is over, however late this runs. The operator's meter counts the maximum.
   UPDATE jobs.visibility_task SET state='rejected' WHERE dispatch_id=d.id AND state='open' AND provider_id IS NULL;
   IF d.meter_cents>0 THEN PERFORM app.settle_provider_usage(d.id,d.meter_cents); END IF;
 END IF;
 -- What was found is still fetched, for 30 days after sending.
 UPDATE jobs.visibility_dispatch SET state=CASE WHEN d.sent_at>now_ms-2592000000 AND EXISTS(SELECT FROM jobs.visibility_task t
     WHERE t.dispatch_id=d.id AND t.state='open' AND t.provider_id IS NOT NULL) THEN 'accepted' ELSE 'closed' END
   WHERE id=d.id AND (d.sent_at<=now_ms-2592000000 OR (d.state<>'accepted' AND d.sent_at<=now_ms-86400000));
 UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN d.id;
END $$;

-- The account of the seller, the same for Google and the apps.
CREATE OR REPLACE FUNCTION billing.visibility_supplier(p_provider text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.visibility_supplied(p_provider) THEN 'dataforseo'
   WHEN p_provider IN ('perplexity','anthropic','openrouter') THEN 'openrouter'
   ELSE coalesce(p_provider,'unknown') END
$$;
-- What a run buys: the first reservation covers the questions that wait, the rest those without a receipt.
-- An app question names its account. Without one the row stays and no agreement covers it.
CREATE FUNCTION billing.visibility_batch_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT CASE WHEN k.app THEN 'dataforseo' END,CASE WHEN k.app THEN 'visibility_app' ELSE 'visibility' END,
   CASE WHEN k.app THEN coalesce(b.account_hash,'') END,false
 FROM jobs.visibility_batch b JOIN jobs.visibility_ask a ON a.run_id=b.id AND a.provider<>'local'
   AND a.state=CASE WHEN p_order=b.id THEN 'waiting' ELSE 'unresolved' END
 CROSS JOIN LATERAL (SELECT jobs.visibility_app(a.provider) AS app) k
 WHERE p_order IN (b.id,b.rest_id) AND b.organization_id=p_team
$$;

-- ---------- Existing functions ----------
-- Each marker must match the installed definition as often as named. The first step of a function with a new
-- signature creates it, the old one is dropped below.
DO $change$
DECLARE target text; times integer; prior text; replacement text; source text;
BEGIN
 FOR target,times,prior,replacement IN SELECT * FROM (VALUES
  ('jobs.visibility_terms_valid(jsonb)',1,'BETWEEN 1 AND 8 AND','BETWEEN 1 AND 10 AND'),
  ('jobs.visibility_batch_micros(uuid,boolean)',1,$old$a.state IN ('sending','unresolved')$old$,$new$a.state IN ('sending','ordered','unresolved')$new$),
  -- The apps are never asked live.
  ('jobs.take_visibility_ask(text,uuid,jsonb)',1,$old$WHERE a.run_id=b.id AND a.state='waiting' AND (o.item$old$,
   $new$WHERE a.run_id=b.id AND a.state='waiting' AND NOT jobs.visibility_app(a.provider) AND (o.item$new$),
  ('jobs.take_visibility_ask(text,uuid,jsonb)',1,'jobs.visibility_sale_open(sup,true)',$new$jobs.visibility_sale_open(sup,'visibility',NULL,true)$new$),
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer)',1,'agreed jsonb, cents integer)','agreed jsonb, cents integer, account text)'),
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text)',1,'jobs.visibility_closed_lines(agreed)','jobs.visibility_closed_lines(agreed,account)'),
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text)',1,'agreed,cents,at_ms)','agreed,cents,at_ms,account)'),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,'shut jsonb;','shut jsonb; account text;'),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,'shut:=jobs.visibility_closed_lines(agreed);',
   $new$SELECT x.account_hash INTO account FROM jobs.visibility_schedule_account x WHERE x.schedule_id=s.id;
 shut:=jobs.visibility_closed_lines(agreed,account);$new$),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,
   $old$IF agreed->'lines'='[]' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','sale_closed'); END IF;$old$,
   $new$IF agreed->'lines'='[]' THEN RETURN jobs.reject_automation_run(s,rid,at_ms,'failed',
     CASE WHEN shut @> '[{"reason":"sale_closed"}]' THEN 'sale_closed' ELSE 'account_changed' END); END IF;$new$),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,'agreed,maximum,at_ms)','agreed,maximum,at_ms,account)'),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)',1,$old$'not_asked','sale_closed',at_ms+p.pos$old$,
   $new$'not_asked',l->>'reason',at_ms+p.pos$new$),
  -- What was ordered is waited for like a question that is being sent.
  ('jobs.settle_visibility_batch()',2,$old$a.run_id=x.id AND a.state='sending'$old$,$new$a.run_id=x.id AND a.state IN ('sending','ordered')$new$),
  ('jobs.settle_visibility_batch()',1,$old$run_id=b.id AND state='sending'$old$,$new$run_id=b.id AND state IN ('sending','ordered')$new$),
  ('jobs.settle_visibility_batch()',1,$old$state IN ('waiting','sending')$old$,$new$state IN ('waiting','sending','ordered')$new$),
  -- An app without a text was paid with the order. It is never asked again by itself.
  ('jobs.record_visibility_answer()',1,$old$NEW.failure IN ('revoked','unavailable') AND NEW.actual_usd$old$,
   $new$NEW.failure IN ('revoked','unavailable','empty') AND NEW.actual_usd$new$),
  -- A call that was refused as a whole is no attempt. Only jobs.visibility_app_step writes that mark.
  ('jobs.record_visibility_answer()',1,$old$refused text:=NEW.receipt->>'limit';$old$,
   $new$refused text:=CASE WHEN jobs.visibility_app(NEW.provider) AND NEW.receipt->'dispatchRefused'='true'::jsonb THEN 'conflict'
   ELSE NEW.receipt->>'limit' END;$new$),
  ('jobs.record_visibility_answer()',1,$old$x.state IN ('sending','unresolved')$old$,$new$x.state IN ('sending','ordered','unresolved')$new$),
  -- Written in SQL, so every step has to be valid: first the columns, then their use.
  ('jobs.visibility_batch_lines(uuid,boolean)',1,$old$count(*) FILTER (WHERE a.state='unresolved')::integer AS unresolved,$old$,
   $new$count(*) FILTER (WHERE a.state='unresolved')::integer AS unresolved,
     count(*) FILTER (WHERE a.state='ordered')::integer AS ordered,count(*) FILTER (WHERE a.state='waiting')::integer AS waiting,
     count(*) FILTER (WHERE a.state='failed' AND a.reason='empty')::integer AS empty,$new$),
  ('jobs.visibility_batch_lines(uuid,boolean)',1,$old$'unresolved',l.unresolved,$old$,
   $new$'unresolved',l.unresolved,'ordered',l.ordered,'waiting',l.waiting,'empty',l.empty,$new$),
  ('jobs.visibility_overview(uuid)',1,'jobs.visibility_overview(w uuid)','jobs.visibility_overview(w uuid, account text)'),
  ('jobs.visibility_overview(uuid,text)',1,$old$FROM unnest(ARRAY['openrouter','dataforseo']) x
     WHERE NOT jobs.visibility_sale_open(x,false)),$old$,
   $new$FROM (VALUES('openrouter','openrouter','visibility'),('dataforseo','dataforseo','visibility'),
       ('visibility_app','dataforseo','visibility_app')) v(x,sup,product)
     WHERE NOT jobs.visibility_sale_open(sup,product,account,false)),$new$),
  -- The same question on its way to an app, whatever model, rate or account it was ordered with.
  ('data.visibility_query_pending(uuid,text,text,text,boolean)',1,$old$(source<>'local' AND EXISTS($old$,
   $new$(jobs.visibility_app(source) AND EXISTS(
   SELECT FROM jobs.visibility_task t JOIN jobs.visibility_dispatch d ON d.id=t.dispatch_id JOIN data.visibility_run r ON r.id=t.answer
   WHERE r.workspace_id=w AND r.provider=source AND t.query_hash=q AND t.state='open' AND d.state IN ('intent','accepted','unclear')
     AND d.sent_at>extract(epoch FROM clock_timestamp())*1000-86400000))
   OR (source<>'local' AND EXISTS($new$),
  -- jobs.expire_visibility_app ends these.
  ('data.recover_visibility()',1,$old$r.started_at<=at_ms-120000
   ORDER BY$old$,$new$r.started_at<=at_ms-120000 AND NOT jobs.visibility_app(r.provider)
   ORDER BY$new$),
  ('data.visibility_status(uuid,uuid,jsonb)',1,'WHEN r.started_at<=c.at_ms-120000 THEN',
   'WHEN r.started_at<=c.at_ms-120000 AND NOT jobs.visibility_app(r.provider) THEN'),
  ('app.activity_entries(uuid,uuid,bigint)',1,'(r.finished_at IS NULL AND r.started_at<=','(r.finished_at IS NULL AND NOT jobs.visibility_app(r.provider) AND r.started_at<='),
  ('billing.spending_visibility(uuid,bigint,bigint)',1,$old$a.provider IN ('google_ai_overview','google_ai_mode')$old$,'billing.visibility_supplied(a.provider)'),
  -- An app answer that was found again without an amount was paid for. The operator has to look it up.
  ('billing.spending_visibility(uuid,bigint,bigint)',1,$old$q.finished_at IS NULL OR q.failure='unresolved'$old$,
   $new$q.finished_at IS NULL OR q.failure='unresolved' OR (q.failure IS NULL AND q.actual_usd IS NULL)$new$),
  ('billing.visibility_permitted(uuid,uuid,text,uuid)',2,'billing.visibility_market(','billing.visibility_supplied('),
  ('billing.visibility_needs(uuid,uuid)',1,$old$SELECT NULL,'visibility',NULL,false
 FROM jobs.visibility_batch b WHERE p_order IN (b.id,b.rest_id) AND b.organization_id=p_team$old$,
   'SELECT * FROM billing.visibility_batch_needs(p_team,p_order)'),
  -- The question as it was ordered, also when it was changed while the answer was on its way.
  ('data.visibility_answer_source(data.document)',1,'IF r.id IS NOT NULL THEN',
   $new$SELECT t.question INTO a.question FROM jobs.visibility_task t WHERE t.answer=r.id;
 IF r.id IS NOT NULL AND a.question IS NULL THEN$new$),
  ('data.finish_active_visibility(uuid,text,jsonb,text)',1,$old$   IF jsonb_typeof(result->'response') IS DISTINCT FROM 'string' OR length(btrim(result->>'response')) NOT BETWEEN 1 AND 48000
      OR jsonb_typeof(result->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'citations')>50
      OR jsonb_typeof(result->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'sources')>50
      OR (result ? 'followUps' AND (jsonb_typeof(result->'followUps') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'followUps')>25))
     THEN RAISE insufficient_privilege; END IF;
   payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',at_ms,
     'response',result->'response','citations',result->'citations','sources',result->'sources',
     'followUps',coalesce(result->'followUps','[]'::jsonb));
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));$old$,
   '   PERFORM data.publish_visibility_answer(r,result,at_ms,at_ms);'),
  ('data.settle_visibility_receipt(uuid,uuid,jsonb)',1,$old$   IF jsonb_typeof(resolution->'response') IS DISTINCT FROM 'string' OR length(btrim(resolution->>'response')) NOT BETWEEN 1 AND 48000
      OR jsonb_typeof(resolution->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'citations')>50
      OR jsonb_typeof(resolution->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'sources')>50
     THEN RAISE insufficient_privilege; END IF;
   payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',at_ms,
     'response',resolution->'response','citations',resolution->'citations','sources',resolution->'sources',
     'followUps',coalesce(resolution->'followUps','[]'::jsonb));
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
   ON CONFLICT (workspace_id,id) DO NOTHING;$old$,
   '   PERFORM data.publish_visibility_answer(r,resolution,at_ms,at_ms);')
 ) steps(target,times,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>times+1 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;

DROP FUNCTION jobs.visibility_closed_suppliers(uuid,uuid),jobs.visibility_closed_lines(jsonb),jobs.visibility_closed(boolean),
 jobs.visibility_sale_open(text,boolean),jobs.visibility_overview(uuid),jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer),
 jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint);

REVOKE ALL ON FUNCTION jobs.visibility_app(text),jobs.visibility_app_speaks(text,text),billing.visibility_supplied(text),jobs.visibility_own_schedule(uuid,uuid),
 jobs.save_visibility_account(uuid,uuid,text),jobs.visibility_account_changed(uuid,uuid,text),
 jobs.visibility_sale_open(text,text,text,boolean),jobs.visibility_closed(boolean,text),jobs.visibility_closed_lines(jsonb,text),
 jobs.visibility_closed_suppliers(uuid,uuid,text),
 jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint,text),
 jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text),jobs.visibility_overview(uuid,text),
 jobs.lock_visibility_app(uuid,text),jobs.visibility_app_later(uuid,text,bigint,integer),jobs.visibility_app_rest(uuid,text),
 jobs.visibility_app_due(text[]),jobs.visibility_app_order(uuid,text,uuid,jsonb,text,boolean),
 jobs.visibility_app_claim(uuid,uuid,text[]),jobs.visibility_app_held(uuid,uuid),
 jobs.reject_visibility_task(uuid,integer,integer,boolean,bigint),jobs.visibility_app_step(uuid,uuid,text,jsonb),
 data.publish_visibility_answer(data.visibility_run,jsonb,bigint,bigint),jobs.visibility_answer_wanted(jobs.visibility_batch,uuid),
 jobs.visibility_app_finish(uuid,uuid,uuid,jsonb,text),jobs.expire_visibility_app(),
 billing.visibility_batch_needs(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.save_visibility_account(uuid,uuid,text),jobs.visibility_account_changed(uuid,uuid,text),
 jobs.visibility_closed_suppliers(uuid,uuid,text),jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text),
 jobs.visibility_overview(uuid,text),jobs.expire_visibility_app() TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.visibility_app_due(text[]),jobs.visibility_app_rest(uuid,text),jobs.visibility_app_order(uuid,text,uuid,jsonb,text,boolean),
 jobs.visibility_app_claim(uuid,uuid,text[]),jobs.visibility_app_step(uuid,uuid,text,jsonb),
 jobs.visibility_app_finish(uuid,uuid,uuid,jsonb,text) TO cf_worker;
