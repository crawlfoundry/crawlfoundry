-- Keyword discovery after the review of 17 Dec 2026.
--
-- * Tasks are delivered through pg-boss (keyword-discovery-v1) and run in the
--   worker role. The queue entry commits with the task (discovery_queue).
-- * Every paid request stores a send intent before it leaves
--   (data.discovery_send). A takeover never sends a step with an intent
--   again. A step without a receipt keeps its maximum on hold for at most
--   24 hours, then the customer hold is released and the step stays
--   unresolved. The operator ledger keeps the maximum.
-- * The amount of a task is rounded once: confirmed EUR costs of all
--   receipts are summed, then rounded up to whole cents, capped by the
--   confirmed maximum.
-- * Admission uses the registered limits (billing.budget) in the shared lock
--   order. The own monthly budget model of keyword_discovery.sql is removed.
-- * Candidate pages are filtered, sorted and paged in SQL. Saved state,
--   positions, topics and terms are stored per run and refreshed after a
--   change instead of on every request.
-- * Retention: expired quotes are deleted, a site keeps 20 runs, runs can be
--   deleted, quotes and live suggestions are rate limited per person and
--   Google suggestions are paced for the whole installation.

-- Tasks: takeover generation, start time, request hash and the customer hold
-- of unresolved sends.
ALTER TABLE data.discovery_task
 ADD COLUMN generation integer NOT NULL DEFAULT 0,
 ADD COLUMN started_at bigint,
 ADD COLUMN request_hash text,
 ADD COLUMN held_cents integer NOT NULL DEFAULT 0,
 ADD COLUMN held_until bigint;
UPDATE data.discovery_task SET found=least(found,5000) WHERE found>5000;
UPDATE data.discovery_task SET started_at=coalesce(accepted_at,created_at)
 WHERE state NOT IN ('quoted','expired','queued') AND started_at IS NULL;
ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound CHECK (
  kind IN ('collect','metrics','related','competitor','fanout')
  AND state IN ('quoted','queued','running','completed','partial','failed','unresolved','expired')
  AND jsonb_typeof(plan)='object' AND octet_length(plan::text)<=262144
  AND jsonb_typeof(progress)='object' AND octet_length(progress::text)<=65536
  AND maximum_cents BETWEEN 0 AND 100000000 AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND 100000000)
  AND found BETWEEN 0 AND 5000 AND attempts BETWEEN 0 AND 1000 AND generation BETWEEN 0 AND 1000
  AND (kind='collect')=(maximum_cents=0 AND expires_at IS NULL)
  AND (state<>'quoted' OR (kind<>'collect' AND accepted_at IS NULL AND idempotency IS NULL AND expires_at IS NOT NULL))
  AND (kind='collect' OR state IN ('quoted','expired') OR (accepted_at IS NOT NULL AND idempotency IS NOT NULL))
  AND (lease IS NULL)=(lease_until IS NULL)
  AND (issue IS NULL OR issue IN ('unavailable','provider','limit','not_exposed'))
  AND (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$')
  AND held_cents BETWEEN 0 AND 100000000 AND (held_cents=0 OR (state='unresolved' AND held_until IS NOT NULL))
);
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_customer
 FOREIGN KEY (organization_id,customer_id) REFERENCES app.customer(organization_id,id) ON DELETE CASCADE NOT VALID;
ALTER TABLE data.discovery_task VALIDATE CONSTRAINT discovery_task_customer;
CREATE INDEX discovery_task_expiry ON data.discovery_task(expires_at) WHERE state IN ('quoted','expired');
CREATE INDEX discovery_task_held ON data.discovery_task(held_until) WHERE held_cents>0;
CREATE INDEX discovery_task_turn ON data.discovery_task(organization_id,started_at);
CREATE INDEX discovery_run_age ON data.discovery_run(workspace_id,created_at);

-- One row per paid request, committed before the request leaves. A row in
-- state sent without receipt means the provider may have accepted it.
CREATE TABLE data.discovery_send (
 task_id uuid NOT NULL REFERENCES data.discovery_task(id) ON DELETE CASCADE,
 step integer NOT NULL,
 part smallint NOT NULL,
 sender uuid NOT NULL,
 state text NOT NULL,
 maximum_eur numeric(20,10) NOT NULL,
 cost_eur numeric(20,10),
 sent_at bigint NOT NULL,
 answered_at bigint,
 PRIMARY KEY (task_id,step,part),
 CONSTRAINT discovery_send_bound CHECK (
   step BETWEEN 0 AND 10000 AND part BETWEEN 0 AND 3 AND state IN ('sent','answered')
   AND maximum_eur BETWEEN 0 AND 1000000 AND (cost_eur IS NULL OR cost_eur BETWEEN 0 AND 1000000)
   AND (state='answered')=(cost_eur IS NOT NULL AND answered_at IS NOT NULL) AND sent_at>0
 )
);
ALTER TABLE data.discovery_send ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_send FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.discovery_send TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.discovery_send FROM PUBLIC,cf_app,cf_worker;

-- Registered limits held by a confirmed task until it settles.
CREATE TABLE billing.discovery_hold (
 task_id uuid NOT NULL REFERENCES data.discovery_task(id) ON DELETE CASCADE,
 budget uuid NOT NULL,
 "window" text NOT NULL,
 amount integer NOT NULL CHECK (amount>=0),
 settled boolean NOT NULL DEFAULT false,
 CONSTRAINT discovery_hold_pk PRIMARY KEY (task_id,budget),
 CONSTRAINT discovery_hold_counter_fk FOREIGN KEY (budget,"window") REFERENCES billing.counter(budget,"window")
);
ALTER TABLE billing.discovery_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.discovery_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.discovery_hold TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.discovery_hold FROM PUBLIC,cf_app,cf_worker;

-- Stored enrichment of candidates and the topics of a run.
ALTER TABLE data.discovery_run ADD COLUMN enriched_at bigint;
ALTER TABLE data.discovery_candidate
 ADD COLUMN saved boolean NOT NULL DEFAULT false,
 ADD COLUMN position numeric(6,1),
 ADD COLUMN position_url text,
 ADD COLUMN position_source text,
 ADD COLUMN topic text,
 ADD COLUMN terms text[] NOT NULL DEFAULT '{}';
ALTER TABLE data.discovery_candidate ADD CONSTRAINT discovery_candidate_enrichment CHECK (
  (position IS NULL OR position BETWEEN 0 AND 1000)
  AND (position IS NULL)=(position_source IS NULL)
  AND (position_source IS NULL OR position_source IN ('search_console','ranking'))
  AND (position_url IS NULL OR (position IS NOT NULL AND length(position_url) BETWEEN 1 AND 1100))
  AND (topic IS NULL OR topic ~ '^[0-9a-f]{16}$')
  AND cardinality(terms)<=40
);
CREATE TABLE data.discovery_topic (
 run_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 id text NOT NULL,
 rank integer NOT NULL,
 name text NOT NULL,
 PRIMARY KEY (run_id,id),
 FOREIGN KEY (workspace_id,run_id) REFERENCES data.discovery_run(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT discovery_topic_bound CHECK (id ~ '^[0-9a-f]{16}$' AND rank BETWEEN 0 AND 5000 AND length(name) BETWEEN 1 AND 120)
);
CREATE INDEX discovery_topic_site ON data.discovery_topic(workspace_id,run_id,rank);
ALTER TABLE data.discovery_topic ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_topic FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.discovery_topic TO cf_migrate USING (true) WITH CHECK (true);

-- Rate limits per person and purpose. Live suggestions and quotes.
ALTER TABLE data.discovery_usage ADD COLUMN purpose text NOT NULL DEFAULT 'live';
ALTER TABLE data.discovery_usage ADD CONSTRAINT discovery_usage_purpose CHECK (purpose IN ('live','quote'));
DROP INDEX data.discovery_usage_actor;
CREATE INDEX discovery_usage_actor ON data.discovery_usage(actor,purpose,created_at);
CREATE INDEX discovery_usage_age ON data.discovery_usage(created_at);

-- One installation-wide pace for Google suggestions, shared by the live
-- suggestions of the app and the collection of the worker.
CREATE TABLE app.autocomplete_pace (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 next_at bigint NOT NULL
);
INSERT INTO app.autocomplete_pace(id,next_at) VALUES (true,0);
ALTER TABLE app.autocomplete_pace ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.autocomplete_pace FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.autocomplete_pace TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.autocomplete_pace FROM PUBLIC,cf_app,cf_worker;

-- The own monthly budget model gives way to the registered limits.
DROP FUNCTION data.discovery_budget_view(uuid);
DROP FUNCTION data.set_discovery_budget(uuid,integer,integer);
DROP FUNCTION data.discovery_spent(uuid,bigint);
DROP TABLE app.discovery_budget;
DROP FUNCTION data.take_discovery_usage(uuid,integer);
DROP FUNCTION data.claim_discovery_task(uuid);

-- The worker holds a lease on exactly one task and reaches only its workspace.
CREATE OR REPLACE FUNCTION data.discovery_lease_site() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.workspace_id FROM data.discovery_task t
 WHERE session_user='cf_worker'
   AND t.id=app.config('discovery_task')::uuid AND t.lease=app.config('discovery_lease')::uuid
   AND t.state='running' AND t.lease_until>floor(extract(epoch FROM clock_timestamp())*1000)
$$;
REVOKE ALL ON FUNCTION data.discovery_lease_site() FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.discovery_lease_site() TO cf_worker;

-- Users reach their workspace through the keywords module, the worker only
-- the leased task. Task changes of the worker go through the functions below.
DROP POLICY run_read ON data.discovery_run;
DROP POLICY run_update ON data.discovery_run;
DROP POLICY candidate_read ON data.discovery_candidate;
DROP POLICY candidate_write ON data.discovery_candidate;
DROP POLICY metric_read ON data.discovery_metric;
DROP POLICY metric_write ON data.discovery_metric;
DROP POLICY fanout_read ON data.discovery_fanout;
DROP POLICY fanout_write ON data.discovery_fanout;
DROP POLICY task_read ON data.discovery_task;
DROP POLICY task_update ON data.discovery_task;
REVOKE UPDATE ON data.discovery_task FROM cf_app;
REVOKE INSERT ON data.discovery_fanout FROM cf_app;
CREATE POLICY run_read ON data.discovery_run FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY run_update ON data.discovery_run FOR UPDATE TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY candidate_read ON data.discovery_candidate FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY candidate_write ON data.discovery_candidate FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY metric_read ON data.discovery_metric FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY metric_write ON data.discovery_metric FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY fanout_read ON data.discovery_fanout FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY task_read ON data.discovery_task FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY topic_read ON data.discovery_topic FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
GRANT SELECT ON data.discovery_topic TO cf_app;

CREATE POLICY worker_run ON data.discovery_run TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY worker_candidate ON data.discovery_candidate TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY worker_metric ON data.discovery_metric TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY worker_fanout ON data.discovery_fanout TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
-- The worker reads only the task it leases.
CREATE POLICY worker_task ON data.discovery_task FOR SELECT TO cf_worker
 USING (id=app.config('discovery_task')::uuid AND workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY worker_cache ON app.autocomplete_cache TO cf_worker USING (true) WITH CHECK (true);
GRANT SELECT,UPDATE ON data.discovery_run TO cf_worker;
GRANT SELECT,INSERT,UPDATE ON data.discovery_candidate,data.discovery_metric TO cf_worker;
GRANT SELECT,INSERT ON data.discovery_fanout TO cf_worker;
GRANT SELECT ON data.discovery_task TO cf_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON app.autocomplete_cache TO cf_worker;

-- The worker meters operator-paid AI requests like the app.
CREATE OR REPLACE FUNCTION app.reserve_provider_usage(k text,ref uuid,maximum integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); prior text;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF k NOT IN ('dataforseo','openai','gemini','anthropic','perplexity','openrouter') OR maximum IS NULL
   OR maximum NOT BETWEEN 0 AND 100000000 THEN RETURN 'conflict'; END IF;
 SELECT settings INTO s FROM app.provider_setting WHERE kind=k FOR UPDATE;
 IF s IS NULL THEN RETURN 'not_configured'; END IF;
 IF k='dataforseo' THEN PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo')); END IF;
 SELECT u.kind INTO prior FROM app.provider_usage u WHERE u.id=ref;
 IF FOUND THEN RETURN CASE WHEN prior=k THEN 'ok' ELSE 'conflict' END; END IF;
 IF app.provider_spent(k,app.month_start(at_ms))+maximum>(s->>'monthlyLimitCents')::bigint
   OR (k='dataforseo' AND app.provider_spent(k,at_ms/86400000*86400000)+maximum>(s->>'dailyLimitCents')::bigint)
 THEN RETURN 'limit'; END IF;
 INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES(ref,k,maximum,at_ms);
 RETURN 'ok';
END $$;
CREATE OR REPLACE FUNCTION app.settle_provider_usage(ref uuid,cost integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF cost IS NULL OR cost NOT BETWEEN 0 AND 100000000 THEN RETURN false; END IF;
 UPDATE app.provider_usage SET cost_cents=cost,settled_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE id=ref AND cost_cents IS NULL;
 RETURN FOUND;
END $$;
GRANT EXECUTE ON FUNCTION app.reserve_provider_usage(text,uuid,integer),app.settle_provider_usage(uuid,integer) TO cf_worker;

-- A queued task always has its delivery in the same transaction.
CREATE FUNCTION data.check_discovery_queue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='keyword-discovery-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Undelivered discovery task' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.check_discovery_queue() FROM PUBLIC,cf_app,cf_worker;
CREATE CONSTRAINT TRIGGER discovery_queue AFTER INSERT OR UPDATE OF state ON data.discovery_task
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='queued' AND NEW.attempts=0)
 EXECUTE FUNCTION data.check_discovery_queue();

-- Returns registered limits of a confirmed task. Parallel limits always
-- return. The money hold of an unresolved send stays until its deadline.
CREATE FUNCTION data.settle_discovery_hold(task uuid,capture integer,sent boolean,keep_money boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.discovery_hold l JOIN billing.budget b ON b.id=l.budget
   WHERE l.task_id=task AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   CONTINUE WHEN keep_money AND h.unit='cents';
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' AND sent THEN 1
       WHEN h.unit='cents' THEN least(capture,h.amount) ELSE 0 END
   WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
   UPDATE billing.discovery_hold SET settled=true WHERE task_id=task AND budget=h.budget;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION data.settle_discovery_hold(uuid,integer,boolean,boolean) FROM PUBLIC,cf_app,cf_worker;

-- Closes a task from its durable sends. Confirmed costs are summed in EUR and
-- rounded up once. A send without receipt makes the task unresolved: its
-- maximum stays on hold for the customer for at most 24 hours and in the
-- operator ledger for good. Nothing is ever sent again for it.
CREATE FUNCTION data.close_discovery(task uuid,outcome text,found_count integer,problem text,extra jsonb,now_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 first_open bigint; charged integer; held integer; final text;
BEGIN
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
   count(*) FILTER (WHERE state='sent'),count(*),min(sent_at) FILTER (WHERE state='sent')
 INTO confirmed,unknown,open_sends,total_sends,first_open FROM data.discovery_send WHERE task_id=task;
 IF t.kind='collect' THEN charged:=NULL; held:=0;
 ELSE
   charged:=least(t.maximum_cents,ceil(confirmed*100))::integer;
   held:=least(t.maximum_cents-charged,ceil(unknown*100))::integer;
 END IF;
 final:=CASE WHEN open_sends>0 THEN 'unresolved' ELSE outcome END;
 UPDATE data.discovery_task SET state=final,charged_cents=charged,held_cents=held,
   held_until=CASE WHEN held>0 THEN first_open+86400000 END,
   found=least(5000,greatest(0,found_count)),
   issue=CASE WHEN open_sends>0 THEN 'provider' ELSE problem END,
   progress=progress||coalesce(extra,'{}'::jsonb)||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
   finished_at=now_ms,lease=NULL,lease_until=NULL
 WHERE id=task;
 IF t.kind<>'collect' THEN
   IF t.plan->>'meter'='dataforseo' THEN PERFORM app.settle_provider_usage(t.id,charged+held); END IF;
   PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,held>0);
 END IF;
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN jsonb_build_object('state',final,'chargedCents',charged,'heldCents',held);
END $$;
REVOKE ALL ON FUNCTION data.close_discovery(uuid,text,integer,text,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Work lanes. Google suggestions share one pace, paid providers run in parallel.
CREATE FUNCTION data.discovery_lane(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'collect' THEN 'autocomplete' WHEN 'fanout' THEN 'ai' ELSE 'dataforseo' END
$$;
-- Room for one more running task: two per organization, two suggestion
-- tasks and four tasks per paid provider for the whole installation.
CREATE FUNCTION data.discovery_room(t data.discovery_task,now_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM data.discovery_task r WHERE r.state='running' AND r.lease_until>now_ms
     AND r.organization_id=t.organization_id)<2
   AND (SELECT count(*) FROM data.discovery_task r WHERE r.state='running' AND r.lease_until>now_ms
     AND data.discovery_lane(r.kind)=data.discovery_lane(t.kind))<CASE data.discovery_lane(t.kind) WHEN 'autocomplete' THEN 2 ELSE 4 END
$$;
REVOKE ALL ON FUNCTION data.discovery_lane(text),data.discovery_room(data.discovery_task,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Hands one due task to the worker: the wanted one or the next in a fair
-- order across organizations (longest without a start first). A takeover
-- raises the generation and returns the steps already sent. A task that ran
-- 30 minutes, failed five times or whose module was switched off is closed
-- without any further request.
CREATE FUNCTION data.claim_discovery_task(new_lease uuid,wanted uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); off boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR new_lease IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.claim'));
 SELECT c.* INTO t FROM data.discovery_task c
 WHERE (wanted IS NULL OR c.id=wanted)
   AND (c.state='queued' OR (c.state='running' AND c.lease_until<=now_ms))
   AND data.discovery_room(c,now_ms)
 ORDER BY (SELECT max(r.started_at) FROM data.discovery_task r WHERE r.organization_id=c.organization_id) ASC NULLS FIRST,
   c.created_at,c.id
 LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT 'keywords'=ANY(i.disabled_modules||o.disabled_modules) INTO off
 FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id;
 IF off IS DISTINCT FROM false OR t.attempts>=5 OR t.started_at<now_ms-1800000 THEN
   PERFORM data.close_discovery(t.id,'failed',t.found,CASE WHEN off IS DISTINCT FROM false THEN 'unavailable' ELSE 'provider' END,
     NULL,now_ms);
   RETURN jsonb_build_object('skipped',t.id);
 END IF;
 UPDATE data.discovery_task SET state='running',lease=new_lease,lease_until=now_ms+120000,attempts=t.attempts+1,
   generation=t.generation+1,started_at=coalesce(t.started_at,now_ms)
 WHERE id=t.id;
 RETURN jsonb_build_object('id',t.id,'workspaceId',t.workspace_id,'organizationId',t.organization_id,
   'customerId',t.customer_id,'runId',t.run_id,'kind',t.kind,'plan',t.plan,'progress',t.progress,
   'attempts',t.attempts+1,'generation',t.generation+1,'maximumCents',t.maximum_cents,'found',t.found,
   'sends',(SELECT coalesce(jsonb_agg(jsonb_build_object('step',s.step,'part',s.part,'state',s.state) ORDER BY s.step,s.part),'[]'::jsonb)
     FROM data.discovery_send s WHERE s.task_id=t.id));
END $$;

-- Lease heartbeat with progress. No heartbeat extends a task beyond 30 minutes.
CREATE FUNCTION data.discovery_beat(task uuid,held_lease uuid,extra jsonb,found_count integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE data.discovery_task SET lease_until=now_ms+120000,progress=progress||coalesce(extra,'{}'::jsonb),
   found=least(5000,greatest(0,found_count))
 WHERE id=task AND lease=held_lease AND state='running' AND lease_until>now_ms AND started_at>now_ms-1800000;
 RETURN FOUND;
END $$;

-- Stores the intent of one paid request right before it leaves. The rights of
-- the person who confirmed the task and the module are checked again. An
-- existing intent is never sent again.
CREATE FUNCTION data.discovery_intent(task uuid,held_lease uuid,at_step integer,at_part integer,maximum numeric)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF NOT FOUND OR t.lease IS DISTINCT FROM held_lease OR t.state<>'running' OR t.lease_until<=now_ms
   OR t.started_at<=now_ms-1800000 THEN RETURN 'lost'; END IF;
 IF EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND s.step=at_step AND s.part=at_part) THEN
   RETURN 'sent';
 END IF;
 IF t.kind='collect' OR maximum IS NULL OR maximum<0 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id
     AND 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
   OR NOT EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a WHERE a.org=t.organization_id AND a.writable)
 THEN RETURN 'revoked'; END IF;
 INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,sent_at)
 VALUES(task,at_step,at_part,held_lease,'sent',maximum,now_ms);
 UPDATE data.discovery_task SET lease_until=now_ms+120000 WHERE id=task;
 RETURN 'ok';
END $$;

-- Records the receipt of a sent request. Only the sender may record it, also
-- after its lease ended, so a late receipt is kept for the reconciliation.
CREATE FUNCTION data.discovery_answer(task uuid,held_lease uuid,at_step integer,at_part integer,cost numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR cost IS NULL OR cost<0 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.discovery_send SET state='answered',cost_eur=least(cost,1000000),
   answered_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE task_id=task AND step=at_step AND part=at_part AND sender=held_lease AND state='sent';
 RETURN FOUND;
END $$;

-- Final step of the lease holder.
CREATE FUNCTION data.finish_discovery(task uuid,held_lease uuid,outcome text,found_count integer,problem text,extra jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR outcome NOT IN ('completed','partial','failed')
   OR (problem IS NOT NULL AND problem NOT IN ('unavailable','provider','limit','not_exposed')) THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' AND lease_until>now_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN data.close_discovery(task,outcome,found_count,problem,extra,now_ms);
END $$;

-- Housekeeping of the worker: quotes one hour after expiry are deleted,
-- customer holds of unresolved sends are released after their deadline.
CREATE FUNCTION data.sweep_discovery() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); t data.discovery_task;
 expired integer; removed integer; released integer:=0;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE data.discovery_task SET state='expired' WHERE id IN (SELECT id FROM data.discovery_task
   WHERE state='quoted' AND expires_at<=now_ms ORDER BY expires_at LIMIT 500);
 GET DIAGNOSTICS expired=ROW_COUNT;
 DELETE FROM data.discovery_task WHERE id IN (SELECT id FROM data.discovery_task
   WHERE state='expired' AND expires_at<=now_ms-3600000 ORDER BY expires_at LIMIT 500);
 GET DIAGNOSTICS removed=ROW_COUNT;
 FOR t IN SELECT * FROM data.discovery_task WHERE held_cents>0 AND held_until<=now_ms
   ORDER BY held_until LIMIT 100 FOR UPDATE SKIP LOCKED LOOP
   UPDATE data.discovery_task SET held_cents=0 WHERE id=t.id;
   PERFORM data.settle_discovery_hold(t.id,coalesce(t.charged_cents,0),true,false);
   UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=t.workspace_id AND id=t.run_id;
   released:=released+1;
 END LOOP;
 DELETE FROM data.discovery_usage WHERE id IN (SELECT id FROM data.discovery_usage
   WHERE created_at<now_ms-3600000 ORDER BY created_at LIMIT 5000);
 RETURN jsonb_build_object('expired',expired,'removed',removed,'released',released);
END $$;

REVOKE ALL ON FUNCTION data.claim_discovery_task(uuid,uuid),data.discovery_beat(uuid,uuid,jsonb,integer),
 data.discovery_intent(uuid,uuid,integer,integer,numeric),data.discovery_answer(uuid,uuid,integer,integer,numeric),
 data.finish_discovery(uuid,uuid,text,integer,text,jsonb),data.sweep_discovery() FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.claim_discovery_task(uuid,uuid),data.discovery_beat(uuid,uuid,jsonb,integer),
 data.discovery_intent(uuid,uuid,integer,integer,numeric),data.discovery_answer(uuid,uuid,integer,integer,numeric),
 data.finish_discovery(uuid,uuid,text,integer,text,jsonb),data.sweep_discovery() TO cf_worker;

-- Confirms one quote. The request row (the confirmation key of the
-- workspace) comes first, then the parents in the shared order (person,
-- payer, membership, customer, workspace), the task, the registered limits by
-- id and finally the operator's installation limit. The same key with another
-- task or price is a conflict. Only the self-hosted channel can buy until
-- a wallet exists for discovery.
CREATE OR REPLACE FUNCTION data.admit_discovery(w uuid,task uuid,idem uuid,confirm_max integer,price_version integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; prior data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 hash text; decision text; b billing.budget; bucket text; amount integer;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF w IS NULL OR task IS NULL OR idem IS NULL OR confirm_max IS NULL OR price_version IS NULL THEN RETURN 'conflict'; END IF;
 hash:=encode(sha256(convert_to(jsonb_build_array(w,task,confirm_max,price_version)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND OR t.kind='collect' THEN RETURN 'not_found'; END IF;
 PERFORM billing.lock_parents(w,team,t.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 -- A concurrent first use of the key commits while this call waits for the locks.
 IF prior.id IS NULL THEN
   SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 END IF;
 IF prior.id IS NOT NULL THEN
   RETURN CASE WHEN prior.id=task AND prior.request_hash=hash THEN 'replay' ELSE 'conflict' END;
 END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.idempotency IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF t.state<>'quoted' OR t.expires_at<=now_ms THEN RETURN 'expired'; END IF;
 IF t.maximum_cents<>confirm_max OR (t.plan->>'priceVersion')::int IS DISTINCT FROM price_version THEN
   RETURN 'conflict';
 END IF;
 IF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel'; END IF;
 BEGIN
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,t.customer_id,who) k ON k.id=x.id
     WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
     bucket:=CASE b.period WHEN 'daily' THEN (now_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN t.maximum_cents ELSE 1 END;
     IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
       ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
       WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.discovery_hold(task_id,budget,"window",amount) VALUES(t.id,b.id,bucket,amount);
   END LOOP;
   IF t.plan->>'meter'='dataforseo' THEN
     decision:=app.reserve_provider_usage('dataforseo',t.id,t.maximum_cents);
     IF decision<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 END;
 UPDATE data.discovery_task SET state='queued',idempotency=idem,request_hash=hash,accepted_at=now_ms,actor=who
 WHERE id=t.id;
 RETURN 'ok';
END $$;

-- Registered money limits that apply to a person in this workspace and how
-- much of each is used in its current window.
CREATE FUNCTION data.discovery_limits(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS (
   SELECT app.config('org')::uuid AS team,app.config('actor') AS who,
     floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at_ms,s.customer_id AS customer
   FROM app.workspace s WHERE s.id=w AND app.module_site('keywords',false)=w
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('scope',b.kind,'period',b.period,'maximumCents',b.maximum,
   'usedCents',coalesce(c.reserved,0)+coalesce(c.consumed,0)) ORDER BY b.id),'[]'::jsonb)
 FROM ctx CROSS JOIN LATERAL billing.applies(w,ctx.team,ctx.customer,ctx.who) b
 LEFT JOIN billing.counter c ON c.budget=b.id
   AND c."window"=CASE b.period WHEN 'daily' THEN (ctx.at_ms/86400000)::text ELSE b.period END
 WHERE b.unit='cents' AND b.period<>'parallel'
$$;

-- Per person and minute: live suggestions and quotes.
CREATE FUNCTION data.take_discovery_usage(w uuid,per_minute integer,kind text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); who text:=app.config('actor');
BEGIN
 IF app.module_site('keywords',true) IS DISTINCT FROM w OR who IS NULL OR kind NOT IN ('live','quote')
   OR per_minute NOT BETWEEN 1 AND 600 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.usage'),hashtext(who||':'||kind));
 IF (SELECT count(*) FROM data.discovery_usage u WHERE u.actor=who AND u.purpose=kind AND u.created_at>=now_ms-60000)>=per_minute THEN
   RETURN false;
 END IF;
 INSERT INTO data.discovery_usage(organization_id,actor,purpose,created_at) VALUES(app.config('org')::uuid,who,kind,now_ms);
 RETURN true;
END $$;

-- One installation-wide pace for Google suggestions. Returns the wait in
-- milliseconds before the caller may send, or -1 when that wait would exceed
-- its patience (nothing is taken then).
CREATE FUNCTION app.take_autocomplete_slot(gap integer,patience integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); start_at bigint;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR gap NOT BETWEEN 50 AND 10000 OR patience NOT BETWEEN 0 AND 600000 THEN
   RAISE insufficient_privilege;
 END IF;
 UPDATE app.autocomplete_pace SET next_at=greatest(next_at,now_ms)+gap
 WHERE greatest(next_at,now_ms)-now_ms<=patience RETURNING next_at-gap INTO start_at;
 IF NOT FOUND THEN RETURN -1; END IF;
 RETURN (start_at-now_ms)::integer;
END $$;

-- Stored enrichment of one run: saved state, position, topic and terms per
-- candidate and the topic names. Derived from data the reader may already
-- see, so reading access suffices. A newer refresh is never overwritten.
CREATE FUNCTION data.store_discovery_enrichment(w uuid,run uuid,stamp bigint,items jsonb,named jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.module_site('keywords',false) IS DISTINCT FROM w OR stamp IS NULL
   OR jsonb_typeof(items)<>'array' OR jsonb_typeof(named)<>'array' OR jsonb_array_length(items)>5000
   OR jsonb_array_length(named)>5000 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.discovery_run r WHERE r.workspace_id=w AND r.id=run
   AND (r.enriched_at IS NULL OR r.enriched_at<stamp) FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE data.discovery_candidate c SET saved=x.saved,position=x.position,position_url=x.url,
   position_source=x.origin,topic=x.topic,terms=coalesce(x.terms,'{}')
 FROM jsonb_to_recordset(items) AS x(key text,saved boolean,position numeric,url text,origin text,topic text,terms text[])
 WHERE c.workspace_id=w AND c.run_id=run AND c.key=x.key;
 DELETE FROM data.discovery_topic WHERE workspace_id=w AND run_id=run;
 INSERT INTO data.discovery_topic(run_id,workspace_id,id,rank,name)
 SELECT run,w,x.id,x.rank,x.name FROM jsonb_to_recordset(named) AS x(id text,rank integer,name text);
 UPDATE data.discovery_run SET enriched_at=stamp WHERE workspace_id=w AND id=run;
 RETURN true;
END $$;

-- Deletes one run with its candidates, tasks and topics. A run with open
-- work or an open hold stays.
CREATE FUNCTION data.discovery_run_open(w uuid,run uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.discovery_task t WHERE t.workspace_id=w AND t.run_id=run
   AND (t.state IN ('queued','running') OR t.held_cents>0
     OR EXISTS(SELECT FROM billing.discovery_hold h WHERE h.task_id=t.id AND NOT h.settled)))
$$;
REVOKE ALL ON FUNCTION data.discovery_run_open(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION data.delete_discovery_run(w uuid,num integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target uuid;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 SELECT id INTO target FROM data.discovery_run WHERE workspace_id=w AND number=num FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF data.discovery_run_open(w,target) THEN RETURN 'busy'; END IF;
 DELETE FROM data.discovery_run WHERE workspace_id=w AND id=target;
 RETURN 'ok';
END $$;

-- A site keeps its 20 newest runs, like the run limit of site audits. Older
-- runs go when a new one starts, unless they still have open work.
CREATE FUNCTION data.trim_discovery_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.discovery_run r WHERE r.workspace_id=NEW.workspace_id AND r.id IN (
   SELECT o.id FROM (SELECT x.id,row_number() OVER (ORDER BY x.number DESC) AS position
     FROM data.discovery_run x WHERE x.workspace_id=NEW.workspace_id) o
   WHERE o.position>20 AND NOT data.discovery_run_open(NEW.workspace_id,o.id));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.trim_discovery_runs() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER discovery_run_cap AFTER INSERT ON data.discovery_run FOR EACH ROW EXECUTE FUNCTION data.trim_discovery_runs();

REVOKE ALL ON FUNCTION data.discovery_limits(uuid),data.take_discovery_usage(uuid,integer,text),
 app.take_autocomplete_slot(integer,integer),data.store_discovery_enrichment(uuid,uuid,bigint,jsonb,jsonb),
 data.delete_discovery_run(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_limits(uuid),data.take_discovery_usage(uuid,integer,text),
 data.store_discovery_enrichment(uuid,uuid,bigint,jsonb,jsonb),data.delete_discovery_run(uuid,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION app.take_autocomplete_slot(integer,integer) TO cf_app,cf_worker;
