-- Upgrade AI visibility from a single free local model (10/site/24h, 100/install)
-- to real consumer-default providers with paid EUR wallet reservations, daily/monthly
-- budget holds, idempotent dispatch tracking (no double-buy on ambiguous outcome),
-- reconciliation, Prompt Explorer runs, and legacy tracker bounds (200 prompts,
-- 3,000 answers per run). Keep the free local loopback model as opt-in.

ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source CHECK (
  ((source IS NULL) = (source_id IS NULL))
  AND source IN ('audit','keyword','connect','market','visibility')
  AND ((kind IN ('reserve','capture','return')) = (source IS NOT NULL))
);

CREATE OR REPLACE FUNCTION billing.wallet_reserve(
  team uuid,origin text,reference_id uuid,actor_id text,
  cents integer,paid_ceiling integer,price_version integer,at_ms bigint
) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.ledger_event; op uuid; state jsonb; payable bigint; liquid bigint;
 remaining integer:=cents; cash integer:=0; share integer; g record;
BEGIN
 IF origin IS NULL OR origin NOT IN ('audit','keyword','connect','market','visibility') OR reference_id IS NULL
   OR actor_id IS NULL OR length(trim(actor_id)) NOT BETWEEN 1 AND 200 OR cents IS NULL OR cents<=0
   OR paid_ceiling IS NULL OR paid_ceiling NOT BETWEEN 0 AND cents OR price_version IS NULL OR price_version<=0
   OR at_ms IS NULL OR at_ms<=0 THEN RAISE check_violation; END IF;
 PERFORM billing.lock_book(team);
 op:=left(encode(sha256(convert_to(jsonb_build_array('wallet.v1',team,origin,reference_id,paid_ceiling)::text,'UTF8')),'hex'),32)::uuid;
 SELECT * INTO prior FROM billing.ledger_event e WHERE e.organization_id=team AND e.kind='reserve'
   AND e.source=origin AND e.source_id=reference_id;
 IF FOUND THEN
   IF (prior.id,prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (op,cents,at_ms,actor_id,price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 state:=billing.reconciliation(team,at_ms);
 payable:=(state->>'availableCents')::bigint;
 IF payable IS NULL OR payable<cents THEN RETURN false; END IF;
 IF paid_ceiling<cents THEN
   SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
     WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   IF payable-liquid<cents-paid_ceiling THEN RETURN false; END IF;
 END IF;
 PERFORM billing.record_event(team,op,'reserve',NULL,cents,at_ms,
   person=>actor_id,version=>price_version,origin=>origin,ref=>reference_id);
 FOR g IN SELECT * FROM billing.funding(team) f
   WHERE f.available>0 AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms)
     AND (f.expires_at IS NULL OR f.expires_at>at_ms)
   ORDER BY (f.kind='gift') DESC,f.expires_at NULLS LAST,f.granted_at,f.grant_id LOOP
   share:=least(g.available,remaining);
   IF g.kind='gift' THEN share:=least(share,billing.gift_remaining(g.beneficiary,at_ms));
   ELSE cash:=cash+share; END IF;
   PERFORM billing.post(team,op,g.grant_id,'available','reserved',share);
   remaining:=remaining-share;
   EXIT WHEN remaining=0;
 END LOOP;
 IF remaining<>0 OR cash>paid_ceiling THEN RAISE check_violation; END IF;
 PERFORM billing.adjust_wallet(team,0,cents);
 RETURN true;
END $$;

ALTER TABLE data.visibility_plan
  ADD COLUMN provider text NOT NULL DEFAULT 'local',
  ADD COLUMN maximum_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN price_version integer;
ALTER TABLE data.visibility_plan DROP CONSTRAINT visibility_plan_workspace_id_prompt_pk;
ALTER TABLE data.visibility_plan ADD CONSTRAINT visibility_plan_pk PRIMARY KEY (workspace_id,prompt,provider);
ALTER TABLE data.visibility_plan DROP CONSTRAINT visibility_plan_bound;
ALTER TABLE data.visibility_plan ADD CONSTRAINT visibility_plan_bound CHECK (
  provider IN ('openai','gemini','perplexity','anthropic','google_ai_overview','google_ai_mode','local')
  AND interval_days IN (1,7)
  AND remaining BETWEEN 0 AND 30
  AND (remaining=0)=(next_at IS NULL)
  AND length(model) BETWEEN 1 AND 100
  AND maximum_cents BETWEEN 0 AND 1000000
  AND (price_version IS NULL OR price_version>0)
  AND ((provider='local' AND maximum_cents=0) OR (provider<>'local' AND maximum_cents>0))
  AND authority ~ '^[0-9a-f]{64}$'
  AND profile ~ '^[0-9a-f]{64}$'
);

ALTER TABLE data.visibility_run
  ADD COLUMN provider text NOT NULL DEFAULT 'local',
  ADD COLUMN maximum_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN charged_cents integer,
  ADD COLUMN price_version integer,
  ADD COLUMN eur_per_usd text,
  ADD COLUMN external_usd text,
  ADD COLUMN actual_usd text,
  ADD COLUMN sent_at bigint,
  ADD COLUMN receipt jsonb;
ALTER TABLE data.visibility_run DROP CONSTRAINT visibility_run_bound;
ALTER TABLE data.visibility_run ADD CONSTRAINT visibility_run_bound CHECK (
  (request IS NULL)<>(plan IS NULL)
  AND provider IN ('openai','gemini','perplexity','anthropic','google_ai_overview','google_ai_mode','local')
  AND length(model) BETWEEN 1 AND 100
  AND authority ~ '^[0-9a-f]{64}$'
  AND profile ~ '^[0-9a-f]{64}$'
  AND maximum_cents BETWEEN 0 AND 1000000
  AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND maximum_cents)
  AND (price_version IS NULL OR price_version>0)
  AND (failure IS NULL OR (finished_at IS NOT NULL AND failure IN ('unavailable','invalid','interrupted','revoked','unresolved')))
);
CREATE INDEX visibility_run_unresolved ON data.visibility_run(workspace_id,started_at) WHERE failure='unresolved';

CREATE TABLE data.visibility_exploration (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspace(id),
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  customer_id uuid NOT NULL,
  actor text NOT NULL,
  request uuid NOT NULL,
  prompt_text text NOT NULL,
  brand text NOT NULL,
  market text NOT NULL,
  language text NOT NULL,
  providers jsonb NOT NULL,
  maximum_cents integer NOT NULL,
  charged_cents integer,
  price_version integer,
  eur_per_usd text,
  actual_usd text,
  state text NOT NULL DEFAULT 'running',
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  receipt jsonb,
  saved_prompt_id uuid,
  created_at bigint NOT NULL,
  sent_at bigint,
  finished_at bigint,
  CONSTRAINT visibility_exploration_req UNIQUE (workspace_id,request),
  CONSTRAINT visibility_exploration_bound CHECK (
    state IN ('running','completed','partial','failed','unresolved')
    AND length(btrim(prompt_text)) BETWEEN 1 AND 1200
    AND length(btrim(brand)) BETWEEN 1 AND 120
    AND maximum_cents BETWEEN 0 AND 1000000
    AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND maximum_cents)
    AND (price_version IS NULL OR price_version>0)
    AND (charged_cents IS NULL OR state IN ('completed','partial','failed'))
  )
);
CREATE INDEX visibility_exploration_recent ON data.visibility_exploration(workspace_id,created_at DESC);
ALTER TABLE data.visibility_exploration ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.visibility_exploration FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.visibility_exploration TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON data.visibility_exploration FROM PUBLIC,cf_app,cf_worker;

CREATE TABLE billing.visibility_hold (
  run_id uuid NOT NULL REFERENCES data.visibility_run(id) ON DELETE CASCADE,
  budget uuid NOT NULL,
  "window" text NOT NULL,
  amount integer NOT NULL CHECK (amount>=0),
  settled boolean NOT NULL DEFAULT false,
  CONSTRAINT visibility_hold_pk PRIMARY KEY (run_id,budget),
  CONSTRAINT visibility_hold_counter_fk FOREIGN KEY (budget,"window") REFERENCES billing.counter(budget,"window")
);
ALTER TABLE billing.visibility_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.visibility_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.visibility_hold TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.visibility_hold FROM PUBLIC,cf_app,cf_worker;

CREATE TABLE billing.visibility_exploration_hold (
  exploration_id uuid NOT NULL REFERENCES data.visibility_exploration(id) ON DELETE CASCADE,
  budget uuid NOT NULL,
  "window" text NOT NULL,
  amount integer NOT NULL CHECK (amount>=0),
  settled boolean NOT NULL DEFAULT false,
  CONSTRAINT visibility_exploration_hold_pk PRIMARY KEY (exploration_id,budget),
  CONSTRAINT visibility_exploration_hold_counter_fk FOREIGN KEY (budget,"window") REFERENCES billing.counter(budget,"window")
);
ALTER TABLE billing.visibility_exploration_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.visibility_exploration_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.visibility_exploration_hold TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.visibility_exploration_hold FROM PUBLIC,cf_app,cf_worker;

-- Legacy limit: at most 200 tracked prompts per workspace.
CREATE FUNCTION data.enforce_tracked_prompt_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE used integer;
BEGIN
 IF NEW.kind='prompt' AND NEW.body->>'tracked'='true'
    AND (TG_OP='INSERT' OR OLD.body->>'tracked' IS DISTINCT FROM 'true') THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.visibility.prompts'),hashtext(NEW.workspace_id::text));
   SELECT count(*)::integer INTO used FROM data.document
     WHERE workspace_id=NEW.workspace_id AND kind='prompt' AND body->>'tracked'='true' AND id<>NEW.id;
   IF used>=200 THEN RAISE EXCEPTION 'Tracked prompt limit reached' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.enforce_tracked_prompt_limit() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER enforce_tracked_prompt_limit BEFORE INSERT OR UPDATE ON data.document
  FOR EACH ROW EXECUTE FUNCTION data.enforce_tracked_prompt_limit();

CREATE FUNCTION billing.visibility_wallet_info(w uuid,subject_id text,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'availableCents',coalesce((billing.reconciliation(a.organization_id,at_ms)->>'availableCents')::integer,0),
   'priceVersion',wl.price_version,
   'dailyRemainingCents',(
     SELECT min(greatest(0,b.maximum-coalesce(c.reserved,0)-coalesce(c.consumed,0)))::integer
     FROM billing.applies(w,a.organization_id,a.customer_id,subject_id) b
     LEFT JOIN billing.counter c ON c.budget=b.id AND c."window"=(at_ms/86400000)::text
     WHERE b.unit='cents' AND b.period='daily'
   )
 )
 FROM app.workspace a
 JOIN billing.wallet wl ON wl.organization_id=a.organization_id
 WHERE a.id=w
$$;
REVOKE ALL ON FUNCTION billing.visibility_wallet_info(uuid,text,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.visibility_reserve_budget(
  w uuid,team uuid,customer uuid,actor_id text,ref_id uuid,is_exploration boolean,max_cents integer,ver integer,at_ms bigint
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; bucket text; amount integer;
BEGIN
 IF max_cents=0 THEN RETURN 'ok'; END IF;
 IF max_cents IS NULL OR max_cents<0 OR ver IS NULL OR ver<=0 THEN RETURN 'conflict'; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team AND price_version=ver FOR UPDATE;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 BEGIN
   IF NOT billing.wallet_reserve(team,'visibility',ref_id,actor_id,max_cents,max_cents,ver,at_ms) THEN
     RAISE SQLSTATE 'CF002';
   END IF;
   FOR b IN SELECT * FROM billing.applies(w,team,customer,actor_id) WHERE unit<>'pages' ORDER BY id LOOP
     bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN max_cents ELSE 1 END;
     IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
       ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
       WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
     IF is_exploration THEN
       INSERT INTO billing.visibility_exploration_hold(exploration_id,budget,"window",amount) VALUES(ref_id,b.id,bucket,amount);
     ELSE
       INSERT INTO billing.visibility_hold(run_id,budget,"window",amount) VALUES(ref_id,b.id,bucket,amount);
     END IF;
   END LOOP;
   RETURN 'ok';
 EXCEPTION
   WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   WHEN SQLSTATE 'CF002' THEN RETURN 'balance';
 END;
END $$;
REVOKE ALL ON FUNCTION billing.visibility_reserve_budget(uuid,uuid,uuid,text,uuid,boolean,integer,integer,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.visibility_settle_budget(
  ref_id uuid,is_exploration boolean,team uuid,max_cents integer,capture integer,sent boolean,at_ms bigint
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF capture IS NULL OR capture<0 OR capture>max_cents THEN RAISE check_violation; END IF;
 IF max_cents>0 THEN
   IF NOT billing.wallet_settle(team,'visibility',ref_id,capture,at_ms) THEN RAISE check_violation; END IF;
 END IF;
 IF is_exploration THEN
   FOR h IN SELECT l.*,b.period,b.unit FROM billing.visibility_exploration_hold l
     JOIN billing.budget b ON b.id=l.budget WHERE l.exploration_id=ref_id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
     UPDATE billing.counter SET reserved=reserved-h.amount,
       consumed=consumed+CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' AND sent THEN 1 WHEN h.unit='cents' THEN capture ELSE 0 END
       WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;
   END LOOP;
   UPDATE billing.visibility_exploration_hold SET settled=true WHERE exploration_id=ref_id AND NOT settled;
 ELSE
   FOR h IN SELECT l.*,b.period,b.unit FROM billing.visibility_hold l
     JOIN billing.budget b ON b.id=l.budget WHERE l.run_id=ref_id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
     UPDATE billing.counter SET reserved=reserved-h.amount,
       consumed=consumed+CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' AND sent THEN 1 WHEN h.unit='cents' THEN capture ELSE 0 END
       WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;
   END LOOP;
   UPDATE billing.visibility_hold SET settled=true WHERE run_id=ref_id AND NOT settled;
 END IF;
END $$;
REVOKE ALL ON FUNCTION billing.visibility_settle_budget(uuid,boolean,uuid,integer,integer,boolean,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION data.visibility_authority(w uuid,p uuid,subject text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(a.stamp,subject,p,d.version,i.modules_version,o.modules_version)::text,'UTF8')),'hex')
 FROM app.authority(subject,w) a
 JOIN app.membership m ON m.organization_id=a.org AND m.user_id=subject AND m.active
 JOIN app.organization o ON o.id=a.org
 JOIN data.document d ON d.workspace_id=a.site AND d.id=p AND d.kind='prompt'
 CROSS JOIN app.installation i
 WHERE a.writable AND (m.role IN ('owner','admin') OR m.level='manage')
   AND 'visibility'=ANY(app.features()) AND NOT 'visibility'=ANY(i.disabled_modules||o.disabled_modules)
   AND i.epoch=app.config('epoch')::uuid
$$;

DROP FUNCTION data.visibility_status(uuid,uuid,text);
CREATE FUNCTION data.visibility_status(w uuid,p uuid,offers_json jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS MATERIALIZED (
   SELECT extract(epoch FROM statement_timestamp())::bigint*1000 AS at_ms,
     app.preferences(w)->>'canManage'='true' AS can_manage
 ), winfo AS (
   SELECT billing.visibility_wallet_info(w,app.config('actor'),c.at_ms) AS info FROM ctx c
 ), tcount AS (
   SELECT count(*)::integer AS n FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true'
 ), plans_agg AS (
   SELECT
     jsonb_agg(jsonb_build_object(
       'version',v.version,
       'provider',v.provider,
       'model',v.model,
       'days',v.interval_days,
       'remaining',v.remaining,
       'nextAt',v.next_at,
       'maximumCents',v.maximum_cents,
       'priceVersion',v.price_version,
       'active',coalesce(
         v.next_at IS NOT NULL
         AND v.authority=data.visibility_authority(w,p,v.actor)
         AND (v.price_version IS NULL OR v.price_version=(wi.info->>'priceVersion')::integer)
         AND EXISTS(SELECT FROM jsonb_array_elements(coalesce(offers_json,'[]'::jsonb)) o
           WHERE o->>'provider'=v.provider AND o->>'model'=v.model
             AND o->>'profile'=v.profile AND (o->>'maximumCents')::integer=v.maximum_cents),
         false)
     ) ORDER BY v.provider) AS items
   FROM data.visibility_plan v, winfo wi
   WHERE v.workspace_id=w AND v.prompt=p
 )
 SELECT jsonb_build_object(
   'workspaceId',w,
   'prompt',p,
   'version',d.version,
   'canManage',c.can_manage,
   'wallet',wi.info,
   'quotas',jsonb_build_object(
     'trackedPromptsUsed',tc.n,
     'trackedPromptsLimit',200,
     'answersPerRunLimit',3000
   ),
   'plan',(SELECT item FROM jsonb_array_elements(coalesce(pa.items,'[]'::jsonb)) item
     ORDER BY (item->>'active')::boolean DESC, item->>'provider' LIMIT 1),
   'plans',coalesce(pa.items,'[]'::jsonb),
   'runs',coalesce((
     SELECT jsonb_agg(row_data ORDER BY started_at DESC) FROM (
       SELECT r.started_at,jsonb_build_object(
         'id',r.id,
         'provider',r.provider,
         'model',r.model,
         'at',r.started_at,
         'scheduled',r.plan IS NOT NULL,
         'maximumCents',r.maximum_cents,
         'chargedCents',r.charged_cents,
         'actualUsd',r.actual_usd,
         'reconcilable',coalesce(r.failure='unresolved' AND r.sent_at IS NOT NULL AND r.provider IN ('google_ai_overview','google_ai_mode'),false),
         'state',CASE
           WHEN r.failure IS NOT NULL THEN r.failure
           WHEN r.finished_at IS NOT NULL THEN CASE WHEN a.id IS NULL THEN 'removed' ELSE 'completed' END
           WHEN r.started_at<=c.at_ms-120000 THEN 'interrupted'
           ELSE 'running' END,
         'answer',CASE WHEN r.finished_at IS NOT NULL AND r.failure IS NULL THEN a.id END
       ) AS row_data
       FROM data.visibility_run r
       LEFT JOIN data.document a ON a.workspace_id=w AND a.id=r.id AND a.kind='answer'
       WHERE r.workspace_id=w AND r.prompt=p ORDER BY r.started_at DESC LIMIT 20
     ) recent
   ),'[]'::jsonb)
 )
 FROM ctx c, winfo wi, tcount tc, plans_agg pa, data.document d
 WHERE w=app.module_site('visibility',false) AND d.workspace_id=w AND d.id=p AND d.kind='prompt'
$$;

DROP FUNCTION data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,integer,integer);
CREATE FUNCTION data.set_visibility_plan(
  w uuid,p uuid,revision integer,expected uuid,provider_name text,configured text,
  model_name text,max_cents integer,ver integer,days integer,runs integer
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); previous uuid; current_authority text;
 used integer; team uuid; wallet_ver integer; next_time bigint;
BEGIN
 PERFORM data.lock_visibility(w,subject,false);
 SELECT version INTO previous FROM data.visibility_plan
   WHERE workspace_id=w AND prompt=p AND provider=provider_name FOR UPDATE;
 IF previous IS DISTINCT FROM expected OR NOT EXISTS(
   SELECT FROM data.document WHERE workspace_id=w AND id=p AND kind='prompt' AND version=revision
     AND (runs=0 OR body->>'tracked'='true')) THEN RETURN 'conflict'; END IF;
 IF runs=0 THEN
   UPDATE data.visibility_plan SET version=gen_random_uuid(),remaining=0,next_at=NULL
     WHERE workspace_id=w AND prompt=p AND provider=provider_name AND version=expected;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 ELSE
   SELECT count(*)::integer INTO used FROM data.document
     WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true';
   IF used>200 THEN RETURN 'quota'; END IF;
   current_authority:=data.visibility_authority(w,p,subject);
   IF current_authority IS NULL OR configured IS NULL OR model_name IS NULL
     OR provider_name NOT IN ('openai','gemini','perplexity','anthropic','google_ai_overview','google_ai_mode','local')
     OR days NOT IN (1,7) OR runs NOT BETWEEN 1 AND 30 OR max_cents IS NULL OR max_cents<0
     OR (provider_name='local' AND max_cents<>0) OR (provider_name<>'local' AND (max_cents=0 OR ver IS NULL))
   THEN RAISE insufficient_privilege; END IF;
   IF max_cents>0 THEN
     SELECT a.organization_id INTO team FROM app.workspace a WHERE a.id=w;
     SELECT price_version INTO wallet_ver FROM billing.wallet WHERE organization_id=team FOR SHARE;
     IF wallet_ver IS DISTINCT FROM ver THEN RETURN 'conflict'; END IF;
   END IF;
   next_time:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint+days*86400000;
   INSERT INTO data.visibility_plan(workspace_id,prompt,provider,actor,authority,profile,model,maximum_cents,price_version,interval_days,remaining,next_at)
   VALUES(w,p,provider_name,subject,current_authority,configured,model_name,max_cents,ver,days,runs,next_time)
   ON CONFLICT(workspace_id,prompt,provider) DO UPDATE SET
     version=excluded.version,actor=excluded.actor,authority=excluded.authority,
     profile=excluded.profile,model=excluded.model,maximum_cents=excluded.maximum_cents,
     price_version=excluded.price_version,interval_days=excluded.interval_days,
     remaining=excluded.remaining,next_at=excluded.next_at;
 END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

DROP FUNCTION data.take_visibility(text,text,uuid,uuid,integer,uuid);
CREATE FUNCTION data.take_visibility(
  offers_json jsonb,w uuid,p uuid,revision integer,provider_name text,configured text,
  model_name text,max_cents integer,ver integer,eur_usd text,ext_usd text,request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); subject text; consent uuid;
 auth_hash text; input jsonb; new_run_id uuid; scheduled boolean:=request_id IS NULL; prior data.visibility_run;
 team uuid; customer uuid; lock_key bigint; reserve_result text; offer_row jsonb; wallet_ver integer;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR scheduled IS DISTINCT FROM (app.config('credential') IS NULL)
   THEN RAISE insufficient_privilege; END IF;
 IF scheduled THEN
   IF offers_json IS NULL OR jsonb_typeof(offers_json)<>'array' THEN RETURN NULL; END IF;
   SELECT v.workspace_id,v.prompt,v.actor,v.version,v.provider,v.profile,v.model,v.maximum_cents,
          coalesce((o->>'priceVersion')::integer,wl.price_version),o->>'eurPerUsd',o->>'maximumUsd'
   INTO w,p,subject,consent,provider_name,configured,model_name,max_cents,ver,eur_usd,ext_usd
   FROM data.visibility_plan v
   JOIN app.workspace aw ON aw.id=v.workspace_id
   JOIN billing.wallet wl ON wl.organization_id=aw.organization_id
   JOIN jsonb_array_elements(offers_json) o ON o->>'provider'=v.provider
     AND o->>'model'=v.model AND o->>'profile'=v.profile
     AND (o->>'maximumCents')::integer=v.maximum_cents
   WHERE v.next_at<=at_ms
     AND v.authority=data.visibility_authority(v.workspace_id,v.prompt,v.actor)
     AND (v.price_version IS NULL OR v.price_version=wl.price_version)
   ORDER BY v.next_at,v.workspace_id,v.prompt,v.provider LIMIT 1;
   IF NOT FOUND THEN RETURN NULL; END IF;
   offer_row:=jsonb_build_object('provider',provider_name);
 ELSE
   IF configured IS NULL OR model_name IS NULL OR provider_name IS NULL THEN RAISE insufficient_privilege; END IF;
   subject:=app.config('actor');
 END IF;
 IF provider_name='local' THEN
   IF NOT pg_try_advisory_xact_lock(hashtext('cf.visibility')) THEN RETURN '"busy"'::jsonb; END IF;
 ELSE
   lock_key:=hashtext('cf.visibility:'||w::text||':'||p::text||':'||provider_name);
   IF NOT pg_try_advisory_xact_lock(lock_key) THEN RETURN '"busy"'::jsonb; END IF;
 END IF;
 IF NOT data.lock_visibility(w,subject,scheduled) THEN RETURN NULL; END IF;
 SELECT a.organization_id,a.customer_id INTO team,customer FROM app.workspace a WHERE a.id=w;
 auth_hash:=data.visibility_authority(w,p,subject);
 IF auth_hash IS NULL THEN RETURN NULL; END IF;
 SELECT body INTO input FROM data.document WHERE workspace_id=w AND id=p AND kind='prompt'
   AND (scheduled OR version=revision);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT scheduled THEN
   SELECT * INTO prior FROM data.visibility_run WHERE workspace_id=w AND request=request_id;
   IF FOUND THEN
     IF (prior.prompt,prior.actor,prior.provider,prior.profile,prior.model,prior.authority,prior.maximum_cents)
       IS DISTINCT FROM (p,subject,provider_name,configured,model_name,auth_hash,max_cents) THEN RETURN NULL; END IF;
     RETURN '"replay"'::jsonb;
   END IF;
 END IF;
 IF provider_name='local' THEN
   IF EXISTS(SELECT FROM data.visibility_run WHERE provider='local' AND started_at>at_ms-120000 AND finished_at IS NULL)
     THEN RETURN '"busy"'::jsonb; END IF;
 ELSE
   IF EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=w AND prompt=p AND provider=provider_name
     AND started_at>at_ms-120000 AND finished_at IS NULL) THEN RETURN '"busy"'::jsonb; END IF;
 END IF;
 IF (SELECT count(*) FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true')>200 THEN
   RETURN '"quota"'::jsonb;
 END IF;
 IF max_cents>0 THEN
   IF ver IS NULL THEN SELECT price_version INTO ver FROM billing.wallet WHERE organization_id=team FOR SHARE; END IF;
   SELECT price_version INTO wallet_ver FROM billing.wallet WHERE organization_id=team FOR SHARE;
   IF wallet_ver IS DISTINCT FROM ver THEN RETURN NULL; END IF;
 END IF;
 new_run_id:=gen_random_uuid();
 IF scheduled THEN
   UPDATE data.visibility_plan SET remaining=remaining-1,
     next_at=CASE WHEN remaining>1 THEN next_at+((at_ms-next_at)/(interval_days*86400000)+1)*(interval_days*86400000) END
   WHERE workspace_id=w AND prompt=p AND provider=provider_name AND version=consent AND authority=auth_hash
     AND next_at<=at_ms AND profile=configured AND model=model_name AND maximum_cents=max_cents AND input->>'tracked'='true';
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 INSERT INTO data.visibility_run(
   id,workspace_id,prompt,request,plan,actor,authority,provider,profile,model,
   maximum_cents,price_version,eur_per_usd,external_usd,started_at
 ) VALUES(
   new_run_id,w,p,request_id,consent,subject,auth_hash,provider_name,configured,model_name,
   max_cents,CASE WHEN max_cents>0 THEN ver END,eur_usd,ext_usd,at_ms
 );
 reserve_result:=billing.visibility_reserve_budget(w,team,customer,subject,new_run_id,false,max_cents,ver,at_ms);
 IF reserve_result<>'ok' THEN
   DELETE FROM billing.visibility_hold h WHERE h.run_id=new_run_id;
   DELETE FROM data.visibility_run r WHERE r.id=new_run_id;
   IF scheduled AND reserve_result IN ('balance','limit') THEN
     UPDATE data.visibility_plan SET next_at=NULL, remaining=remaining+1
       WHERE workspace_id=w AND prompt=p AND provider=provider_name AND version=consent;
   END IF;
   RETURN to_jsonb(reserve_result);
 END IF;
 UPDATE app.workspace SET revision=app.workspace.revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object(
   'id',new_run_id,'workspaceId',w,'organizationId',team,'customerId',customer,'prompt',p,
   'provider',provider_name,'model',model_name,'profile',configured,'maximumCents',max_cents,
   'priceVersion',CASE WHEN max_cents>0 THEN ver END,'eurPerUsd',eur_usd,'input',input
 );
END $$;

CREATE FUNCTION data.send_visibility(run_id uuid,configured text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; at_ms bigint;
BEGIN
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL) THEN RETURN false; END IF;
 IF NOT data.continue_visibility(run_id,configured) THEN RETURN false; END IF;
 IF r.sent_at IS NOT NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.visibility_run SET sent_at=at_ms WHERE id=r.id AND sent_at IS NULL AND finished_at IS NULL;
 RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION data.continue_visibility(run_id uuid,configured text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND EXISTS(
   SELECT FROM data.visibility_run r WHERE r.id=run_id AND r.profile=configured AND r.finished_at IS NULL
   AND r.started_at>extract(epoch FROM statement_timestamp())*1000-120000
   AND r.authority=data.visibility_authority(r.workspace_id,r.prompt,r.actor)
   AND CASE WHEN r.plan IS NULL THEN r.actor=app.config('actor') AND r.workspace_id=app.module_site('visibility',true)
     ELSE app.config('credential') IS NULL AND EXISTS(
       SELECT FROM data.visibility_plan v WHERE v.workspace_id=r.workspace_id AND v.prompt=r.prompt
         AND v.provider=r.provider AND v.version=r.plan AND v.actor=r.actor
         AND v.authority=r.authority AND v.profile=r.profile AND v.model=r.model
         AND v.maximum_cents=r.maximum_cents)
     END)
$$;

CREATE OR REPLACE FUNCTION data.finish_visibility(run_id uuid,configured text,result jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; at_ms bigint; payload jsonb; team uuid;
 capture_cents integer; final_issue text:=issue; confirmed_unbilled boolean;
BEGIN
 IF issue IS NOT NULL AND issue NOT IN ('invalid','unavailable','interrupted','revoked') THEN RAISE insufficient_privilege; END IF;
 IF issue IS NULL AND result IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL) THEN RETURN false; END IF;
 IF NOT data.continue_visibility(run_id,configured) THEN final_issue:='revoked'; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT organization_id INTO STRICT team FROM app.workspace WHERE id=r.workspace_id;
 IF final_issue IS NULL THEN
   IF jsonb_typeof(result->'response') IS DISTINCT FROM 'string' OR length(btrim(result->>'response')) NOT BETWEEN 1 AND 48000
      OR jsonb_typeof(result->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'citations')>50
      OR jsonb_typeof(result->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'sources')>50
      OR (result ? 'followUps' AND (jsonb_typeof(result->'followUps') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'followUps')>25))
     THEN RAISE insufficient_privilege; END IF;
   payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',at_ms,
     'response',result->'response','citations',result->'citations','sources',result->'sources',
     'followUps',coalesce(result->'followUps','[]'::jsonb));
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
   IF r.maximum_cents=0 THEN capture_cents:=0;
   ELSE capture_cents:=least(r.maximum_cents,greatest(0,coalesce((result->>'chargedCents')::integer,r.maximum_cents))); END IF;
   PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,capture_cents,r.sent_at IS NOT NULL,at_ms);
   UPDATE data.visibility_run SET finished_at=at_ms,failure=NULL,
     charged_cents=capture_cents,actual_usd=result->>'actualUsd',receipt=result->'receipt'
     WHERE id=r.id AND finished_at IS NULL;
 ELSE
   confirmed_unbilled:=coalesce((result->>'confirmedUnbilled')::boolean,false);
   IF r.maximum_cents=0 OR r.sent_at IS NULL OR confirmed_unbilled THEN
     PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,0,r.sent_at IS NOT NULL AND r.maximum_cents=0,at_ms);
     UPDATE data.visibility_run SET finished_at=at_ms,failure=final_issue,
       charged_cents=0,actual_usd='0',receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   ELSIF final_issue='revoked' AND issue IS NULL THEN
     -- Supplier already delivered a billed response before consent revocation; settle metered cost without publishing.
     capture_cents:=least(r.maximum_cents,greatest(0,coalesce((result->>'chargedCents')::integer,r.maximum_cents)));
     PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,capture_cents,true,at_ms);
     UPDATE data.visibility_run SET finished_at=at_ms,failure='revoked',
       charged_cents=capture_cents,actual_usd=result->>'actualUsd',receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   ELSE
     UPDATE data.visibility_run SET finished_at=at_ms,failure='unresolved',
       charged_cents=NULL,receipt=result->'receipt'
       WHERE id=r.id AND finished_at IS NULL;
   END IF;
 END IF;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN final_issue IS DISTINCT FROM 'revoked';
END $$;

CREATE FUNCTION data.reconcile_visibility(w uuid,run_id uuid,resolution jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; team uuid; at_ms bigint; payload jsonb; capture_cents integer; st text;
 scheduled boolean:=app.config('credential') IS NULL;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND workspace_id=w AND failure='unresolved' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT data.lock_visibility(r.workspace_id,CASE WHEN scheduled THEN r.actor ELSE app.config('actor') END,scheduled) THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT organization_id INTO STRICT team FROM app.workspace WHERE id=r.workspace_id;
 st:=resolution->>'status';
 IF st='completed' THEN
   IF jsonb_typeof(resolution->'response') IS DISTINCT FROM 'string' OR length(btrim(resolution->>'response')) NOT BETWEEN 1 AND 48000
      OR jsonb_typeof(resolution->'citations') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'citations')>50
      OR jsonb_typeof(resolution->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'sources')>50
     THEN RAISE insufficient_privilege; END IF;
   payload:=jsonb_build_object('kind','answer','prompt',r.prompt,'model',r.model,'observedAt',at_ms,
     'response',resolution->'response','citations',resolution->'citations','sources',resolution->'sources',
     'followUps',coalesce(resolution->'followUps','[]'::jsonb));
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(r.workspace_id,r.id,'answer',r.model,payload,at_ms,at_ms,encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
   ON CONFLICT (workspace_id,id) DO NOTHING;
   capture_cents:=CASE WHEN r.maximum_cents=0 THEN 0
     ELSE least(r.maximum_cents,greatest(0,coalesce((resolution->>'chargedCents')::integer,r.maximum_cents))) END;
   PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,capture_cents,true,at_ms);
   UPDATE data.visibility_run SET failure=NULL,charged_cents=capture_cents,
     actual_usd=resolution->>'actualUsd',receipt=resolution->'receipt' WHERE id=r.id;
 ELSIF st='failed' THEN
   PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,0,r.sent_at IS NOT NULL,at_ms);
   UPDATE data.visibility_run SET failure='unavailable',charged_cents=0,
     actual_usd=coalesce(resolution->>'actualUsd','0'),receipt=resolution->'receipt' WHERE id=r.id;
 ELSE
   RETURN false;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- Prompt Explorer queries & paid persistence
CREATE FUNCTION data.explorer_row(e data.visibility_exploration) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'id',e.id,
   'workspaceId',e.workspace_id,
   'text',e.prompt_text,
   'brand',e.brand,
   'market',e.market,
   'language',e.language,
   'state',e.state,
   'maximumCents',e.maximum_cents,
   'chargedCents',e.charged_cents,
   'actualUsd',e.actual_usd,
   'eurPerUsd',e.eur_per_usd,
   'priceVersion',e.price_version,
   'createdAt',e.created_at,
   'finishedAt',e.finished_at,
   'savedPromptId',e.saved_prompt_id,
   'results',e.results
 )
$$;
REVOKE ALL ON FUNCTION data.explorer_row(data.visibility_exploration) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.explorer_status(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS MATERIALIZED (
   SELECT extract(epoch FROM statement_timestamp())::bigint*1000 AS at_ms,
     app.preferences(w)->>'canManage'='true' AS can_manage
 ), winfo AS (
   SELECT billing.visibility_wallet_info(w,app.config('actor'),c.at_ms) AS info FROM ctx c
 ), tcount AS (
   SELECT count(*)::integer AS n FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true'
 )
 SELECT jsonb_build_object(
   'workspaceId',w,
   'prompt',NULL,
   'version',0,
   'canManage',c.can_manage,
   'wallet',wi.info,
   'quotas',jsonb_build_object(
     'trackedPromptsUsed',tc.n,
     'trackedPromptsLimit',200,
     'answersPerRunLimit',3000
   ),
   'plan',NULL,
   'plans','[]'::jsonb,
   'runs','[]'::jsonb,
   'explorations',coalesce((
     SELECT jsonb_agg(data.explorer_row(e) ORDER BY e.created_at DESC) FROM (
       SELECT * FROM data.visibility_exploration WHERE workspace_id=w ORDER BY created_at DESC LIMIT 20
     ) e
   ),'[]'::jsonb)
 )
 FROM ctx c, winfo wi, tcount tc
 WHERE w=app.module_site('visibility',false)
$$;

CREATE FUNCTION data.start_exploration(
  w uuid,request_id uuid,prompt_text text,brand_name text,mkt text,lang text,
  selection_json jsonb,max_cents integer,ver integer,eur_usd text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 team uuid; customer uuid; eid uuid; prior data.visibility_exploration; res text; wallet_ver integer;
 initial_results jsonb;
BEGIN
 PERFORM data.lock_visibility(w,subject,false);
 SELECT organization_id,customer_id INTO STRICT team,customer FROM app.workspace WHERE id=w;
 IF selection_json IS NULL OR jsonb_typeof(selection_json)<>'array' OR jsonb_array_length(selection_json) NOT BETWEEN 1 AND 7
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO prior FROM data.visibility_exploration WHERE workspace_id=w AND request=request_id FOR UPDATE;
 IF FOUND THEN
   IF (prior.prompt_text,prior.brand,prior.market,prior.language,prior.providers,prior.maximum_cents)
     IS DISTINCT FROM (prompt_text,brand_name,mkt,lang,selection_json,max_cents) THEN RETURN NULL; END IF;
   RETURN jsonb_build_object('status','replay','exploration',data.explorer_row(prior));
 END IF;
 IF max_cents>0 THEN
   SELECT price_version INTO wallet_ver FROM billing.wallet WHERE organization_id=team FOR SHARE;
   IF wallet_ver IS DISTINCT FROM ver THEN RETURN jsonb_build_object('status','conflict'); END IF;
 END IF;
 SELECT jsonb_agg(jsonb_build_object(
   'provider',s->>'provider',
   'label',s->>'label',
   'model',s->>'model',
   'state','failed',
   'response',NULL,
   'citations','[]'::jsonb,
   'sources','[]'::jsonb,
   'followUps','[]'::jsonb,
   'brands','[]'::jsonb,
   'mentioned',false,
   'cited',false,
   'maximumCents',(s->>'maximumCents')::integer,
   'chargedCents',NULL,
   'actualUsd',NULL
 )) INTO initial_results FROM jsonb_array_elements(selection_json) s;
 eid:=gen_random_uuid();
 INSERT INTO data.visibility_exploration(
   id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
   providers,maximum_cents,price_version,eur_per_usd,state,results,created_at
 ) VALUES(
   eid,w,team,customer,subject,request_id,prompt_text,brand_name,mkt,lang,
   selection_json,max_cents,CASE WHEN max_cents>0 THEN ver END,eur_usd,'running',initial_results,at_ms
 );
 res:=billing.visibility_reserve_budget(w,team,customer,subject,eid,true,max_cents,ver,at_ms);
 IF res<>'ok' THEN
   DELETE FROM billing.visibility_exploration_hold WHERE exploration_id=eid;
   DELETE FROM data.visibility_exploration WHERE id=eid;
   RETURN jsonb_build_object('status',res);
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('status','ok','id',eid);
END $$;

CREATE FUNCTION data.mark_exploration_sent(w uuid,eid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration; at_ms bigint;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 SELECT * INTO e FROM data.visibility_exploration WHERE id=eid AND workspace_id=w AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND OR e.sent_at IS NOT NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE data.visibility_exploration SET sent_at=at_ms WHERE id=e.id AND sent_at IS NULL;
 RETURN FOUND;
END $$;

CREATE FUNCTION data.finish_exploration(
  w uuid,eid uuid,final_state text,results_json jsonb,charged integer,act_usd text,receipt_json jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration; at_ms bigint; capture_cents integer;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 IF final_state NOT IN ('completed','partial','failed','unresolved') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM data.visibility_exploration WHERE id=eid AND workspace_id=w AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF final_state='unresolved' THEN
   UPDATE data.visibility_exploration SET state='unresolved',results=results_json,charged_cents=NULL,
     actual_usd=act_usd,receipt=receipt_json,finished_at=at_ms WHERE id=e.id;
 ELSE
   capture_cents:=CASE WHEN e.maximum_cents=0 THEN 0 ELSE least(e.maximum_cents,greatest(0,coalesce(charged,e.maximum_cents))) END;
   PERFORM billing.visibility_settle_budget(e.id,true,e.organization_id,e.maximum_cents,capture_cents,e.sent_at IS NOT NULL,at_ms);
   UPDATE data.visibility_exploration SET state=final_state,results=results_json,charged_cents=capture_cents,
     actual_usd=act_usd,receipt=receipt_json,finished_at=at_ms WHERE id=e.id;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

CREATE FUNCTION data.reconcile_exploration(
  w uuid,eid uuid,final_state text,results_json jsonb,charged integer,act_usd text,receipt_json jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration; at_ms bigint; capture_cents integer;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 IF final_state NOT IN ('completed','partial','failed') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM data.visibility_exploration WHERE id=eid AND workspace_id=w AND state='unresolved' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 capture_cents:=CASE WHEN e.maximum_cents=0 THEN 0 ELSE least(e.maximum_cents,greatest(0,coalesce(charged,e.maximum_cents))) END;
 PERFORM billing.visibility_settle_budget(e.id,true,e.organization_id,e.maximum_cents,capture_cents,e.sent_at IS NOT NULL,at_ms);
 UPDATE data.visibility_exploration SET state=final_state,results=results_json,charged_cents=capture_cents,
   actual_usd=act_usd,receipt=receipt_json WHERE id=e.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

CREATE FUNCTION data.save_exploration_prompt(w uuid,eid uuid,doc_id uuid,doc_title text,is_tracked boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration; at_ms bigint; used integer; p_body jsonb; item jsonb; ans_id uuid; a_body jsonb;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 SELECT * INTO e FROM data.visibility_exploration WHERE id=eid AND workspace_id=w FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF e.saved_prompt_id IS NOT NULL AND EXISTS(
   SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=e.saved_prompt_id
 ) THEN RETURN jsonb_build_object('status','ok','promptId',e.saved_prompt_id); END IF;
 IF is_tracked THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.visibility.prompts'),hashtext(w::text));
   SELECT count(*)::integer INTO used FROM data.document WHERE workspace_id=w AND kind='prompt' AND body->>'tracked'='true';
   IF used>=200 THEN RETURN jsonb_build_object('status','quota'); END IF;
 END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 p_body:=jsonb_build_object('kind','prompt','text',e.prompt_text,'market',e.market,'language',e.language,'brand',e.brand,'tracked',is_tracked);
 INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
 VALUES(w,doc_id,'prompt',doc_title,p_body,at_ms,at_ms,encode(sha256(convert_to(p_body::text,'UTF8')),'hex'));
 FOR item IN SELECT * FROM jsonb_array_elements(e.results) LOOP
   IF item->>'state'='completed' AND item->>'response' IS NOT NULL THEN
     ans_id:=gen_random_uuid();
     a_body:=jsonb_build_object(
       'kind','answer','prompt',doc_id,'model',item->'model','observedAt',coalesce(e.finished_at,at_ms),
       'response',item->'response','citations',item->'citations','sources',item->'sources','followUps',item->'followUps'
     );
     INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
     VALUES(w,ans_id,'answer',item->>'model',a_body,at_ms,at_ms,encode(sha256(convert_to(a_body::text,'UTF8')),'hex'));
   END IF;
 END LOOP;
 UPDATE data.visibility_exploration SET saved_prompt_id=doc_id WHERE id=e.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('status','ok','promptId',doc_id);
END $$;

CREATE FUNCTION data.visibility_wallet(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.visibility_wallet_info(w,app.config('actor'),extract(epoch FROM statement_timestamp())::bigint*1000)
 FROM app.workspace a
 WHERE a.id=w AND session_user='cf_app' AND app.ready() AND w=app.module_site('visibility',false)
$$;

CREATE FUNCTION data.visibility_run_receipt(w uuid,run_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'id',r.id,'workspaceId',r.workspace_id,'organizationId',aw.organization_id,'customerId',aw.customer_id,
   'prompt',r.prompt,'request',r.request,'provider',r.provider,'model',r.model,'maximumCents',r.maximum_cents,
   'eurPerUsd',r.eur_per_usd,'startedAt',r.started_at,'sentAt',r.sent_at,
   'failure',r.failure,'receipt',r.receipt,'input',d.body
 )
 FROM data.visibility_run r
 JOIN app.workspace aw ON aw.id=r.workspace_id
 LEFT JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=r.prompt AND d.kind='prompt'
 WHERE r.workspace_id=w AND r.id=run_id AND session_user='cf_app' AND app.ready()
   AND (app.config('credential') IS NULL OR w=app.module_site('visibility',false))
$$;

CREATE FUNCTION data.due_visibility_wallets() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(DISTINCT wl.price_version),'[]'::jsonb)
 FROM data.visibility_plan v
 JOIN app.workspace aw ON aw.id=v.workspace_id
 JOIN billing.wallet wl ON wl.organization_id=aw.organization_id
 WHERE v.next_at<=extract(epoch FROM statement_timestamp())::bigint*1000
   AND session_user='cf_app' AND app.ready() AND app.config('credential') IS NULL
$$;

REVOKE ALL ON FUNCTION
  data.visibility_status(uuid,uuid,jsonb),
  data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,text,integer,integer,integer,integer),
  data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid),
  data.send_visibility(uuid,text),
  data.continue_visibility(uuid,text),
  data.finish_visibility(uuid,text,jsonb,text),
  data.reconcile_visibility(uuid,uuid,jsonb),
  data.explorer_status(uuid),
  data.start_exploration(uuid,uuid,text,text,text,text,jsonb,integer,integer,text),
  data.mark_exploration_sent(uuid,uuid),
  data.finish_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
  data.reconcile_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
  data.save_exploration_prompt(uuid,uuid,uuid,text,boolean),
  data.visibility_wallet(uuid),
  data.visibility_run_receipt(uuid,uuid),
  data.due_visibility_wallets()
FROM PUBLIC,cf_worker;

GRANT EXECUTE ON FUNCTION
  data.visibility_status(uuid,uuid,jsonb),
  data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,text,integer,integer,integer,integer),
  data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid),
  data.send_visibility(uuid,text),
  data.continue_visibility(uuid,text),
  data.finish_visibility(uuid,text,jsonb,text),
  data.reconcile_visibility(uuid,uuid,jsonb),
  data.explorer_status(uuid),
  data.start_exploration(uuid,uuid,text,text,text,text,jsonb,integer,integer,text),
  data.mark_exploration_sent(uuid,uuid),
  data.finish_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
  data.reconcile_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
  data.save_exploration_prompt(uuid,uuid,uuid,text,boolean),
  data.visibility_wallet(uuid),
  data.visibility_run_receipt(uuid,uuid),
  data.due_visibility_wallets()
TO cf_app;
