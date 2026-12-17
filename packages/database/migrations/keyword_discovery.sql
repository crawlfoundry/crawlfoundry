-- Keyword discovery: saved research runs per workspace, their candidate rows,
-- reusable purchased metrics, AI search fanout cells and one task table for
-- free collection and paid expansions. Users read and write through the
-- keywords module. The in-process runner of the application holds a lease on
-- exactly one task and reaches only that task's workspace (discovery_lease_site).
-- A purchase is admitted only by data.admit_discovery, never by a direct update.

CREATE TABLE data.discovery_run (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 number integer NOT NULL,
 seeds jsonb NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 groups text[] NOT NULL,
 sources jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_by text NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT discovery_run_number UNIQUE(workspace_id,number),
 CONSTRAINT discovery_run_scope UNIQUE(workspace_id,id),
 CONSTRAINT discovery_run_bound CHECK (
   number>0 AND jsonb_typeof(seeds)='array' AND jsonb_array_length(seeds) BETWEEN 1 AND 100
   AND octet_length(seeds::text)<=32768 AND market ~ '^[A-Z]{2}$' AND language IN ('de','en','fr','es')
   AND groups <@ ARRAY['base','questions','prepositions','modifiers','alphabet']::text[]
   AND jsonb_typeof(sources)='object' AND octet_length(sources::text)<=16384
   AND length(created_by) BETWEEN 1 AND 200 AND created_at>0 AND updated_at>=created_at
 )
);

CREATE TABLE data.discovery_candidate (
 run_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 key text NOT NULL,
 phrase text NOT NULL,
 words smallint NOT NULL,
 question text,
 sources text[] NOT NULL,
 provenance jsonb NOT NULL,
 created_at bigint NOT NULL,
 PRIMARY KEY (run_id,key),
 FOREIGN KEY (workspace_id,run_id) REFERENCES data.discovery_run(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT discovery_candidate_bound CHECK (
   length(key) BETWEEN 1 AND 512 AND length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'
   AND words BETWEEN 1 AND 40 AND (question IS NULL OR length(question) BETWEEN 1 AND 20)
   AND cardinality(sources) BETWEEN 1 AND 12
   AND sources <@ ARRAY['seed','autocomplete','questions','search_console','saved','audit','serp_related','related','competitor','fanout']::text[]
   AND jsonb_typeof(provenance)='array' AND octet_length(provenance::text)<=8192 AND created_at>0
 )
);
CREATE INDEX discovery_candidate_site ON data.discovery_candidate(workspace_id,run_id);

-- Purchased keyword data, reusable by every run of the workspace in the same market.
CREATE TABLE data.discovery_metric (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 market text NOT NULL,
 language text NOT NULL,
 key text NOT NULL,
 phrase text NOT NULL,
 volume bigint,
 difficulty smallint,
 competition smallint,
 cpc_minor integer,
 cpc_currency text,
 intent text,
 trend jsonb NOT NULL DEFAULT '[]'::jsonb,
 measured_at bigint NOT NULL,
 PRIMARY KEY (workspace_id,market,language,key),
 CONSTRAINT discovery_metric_bound CHECK (
   length(key) BETWEEN 1 AND 512 AND length(phrase) BETWEEN 1 AND 180
   AND (volume IS NULL OR volume BETWEEN 0 AND 10000000000)
   AND (difficulty IS NULL OR difficulty BETWEEN 0 AND 100)
   AND (competition IS NULL OR competition BETWEEN 0 AND 100)
   AND (cpc_minor IS NULL OR cpc_minor BETWEEN 0 AND 100000000)
   AND (cpc_minor IS NULL)=(cpc_currency IS NULL)
   AND (cpc_currency IS NULL OR cpc_currency IN ('EUR','USD','GBP','CHF','CAD','AUD'))
   AND (intent IS NULL OR intent IN ('informational','navigational','commercial','transactional'))
   AND jsonb_typeof(trend)='array' AND jsonb_array_length(trend)<=24 AND measured_at>0
 )
);

CREATE TABLE data.discovery_task (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 customer_id uuid NOT NULL,
 run_id uuid NOT NULL,
 kind text NOT NULL,
 state text NOT NULL,
 plan jsonb NOT NULL,
 progress jsonb NOT NULL DEFAULT '{}'::jsonb,
 maximum_cents integer NOT NULL,
 charged_cents integer,
 found integer NOT NULL DEFAULT 0,
 actor text NOT NULL,
 idempotency uuid,
 created_at bigint NOT NULL,
 expires_at bigint,
 accepted_at bigint,
 lease uuid,
 lease_until bigint,
 attempts integer NOT NULL DEFAULT 0,
 finished_at bigint,
 issue text,
 FOREIGN KEY (workspace_id,run_id) REFERENCES data.discovery_run(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT discovery_task_idempotency UNIQUE(workspace_id,idempotency),
 CONSTRAINT discovery_task_bound CHECK (
   kind IN ('collect','metrics','related','competitor','fanout')
   AND state IN ('quoted','queued','running','completed','partial','failed','unresolved','expired')
   AND jsonb_typeof(plan)='object' AND octet_length(plan::text)<=262144
   AND jsonb_typeof(progress)='object' AND octet_length(progress::text)<=65536
   AND maximum_cents BETWEEN 0 AND 100000000 AND (charged_cents IS NULL OR charged_cents BETWEEN 0 AND 100000000)
   AND found BETWEEN 0 AND 100000 AND attempts BETWEEN 0 AND 1000
   AND (kind='collect')=(maximum_cents=0 AND expires_at IS NULL)
   AND (state<>'quoted' OR (kind<>'collect' AND accepted_at IS NULL AND idempotency IS NULL AND expires_at IS NOT NULL))
   AND (kind='collect' OR state IN ('quoted','expired') OR (accepted_at IS NOT NULL AND idempotency IS NOT NULL))
   AND (lease IS NULL)=(lease_until IS NULL)
   AND (issue IS NULL OR issue IN ('unavailable','provider','limit','not_exposed'))
 )
);
CREATE INDEX discovery_task_due ON data.discovery_task(state,created_at) WHERE state IN ('queued','running');
CREATE INDEX discovery_task_run ON data.discovery_task(workspace_id,run_id,created_at);
CREATE INDEX discovery_task_spend ON data.discovery_task(organization_id,accepted_at) WHERE accepted_at IS NOT NULL;

CREATE TABLE data.discovery_fanout (
 order_id uuid NOT NULL REFERENCES data.discovery_task(id) ON DELETE CASCADE,
 run_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 prompt text NOT NULL,
 seed text NOT NULL,
 provider text NOT NULL,
 model text NOT NULL,
 state text NOT NULL,
 queries jsonb NOT NULL,
 language text NOT NULL,
 created_at bigint NOT NULL,
 PRIMARY KEY (order_id,prompt,provider,model),
 FOREIGN KEY (workspace_id,run_id) REFERENCES data.discovery_run(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT discovery_fanout_bound CHECK (
   length(prompt) BETWEEN 1 AND 400 AND length(seed) BETWEEN 1 AND 180
   AND length(provider) BETWEEN 1 AND 40 AND length(model) BETWEEN 1 AND 100
   AND state IN ('ok','no_search','not_exposed','failed')
   AND jsonb_typeof(queries)='array' AND jsonb_array_length(queries)<=25 AND octet_length(queries::text)<=8192
   AND (state='ok')=(jsonb_array_length(queries)>0) AND language IN ('de','en','fr','es') AND created_at>0
 )
);
CREATE INDEX discovery_fanout_run ON data.discovery_fanout(workspace_id,run_id);

-- Monthly budget of an organization for discovery purchases. Without a row 50 EUR apply.
CREATE TABLE app.discovery_budget (
 organization_id uuid PRIMARY KEY REFERENCES app.organization(id) ON DELETE CASCADE,
 monthly_cents integer NOT NULL,
 version integer NOT NULL,
 updated_at bigint NOT NULL,
 updated_by text NOT NULL,
 CONSTRAINT discovery_budget_bound CHECK (monthly_cents BETWEEN 0 AND 100000000 AND version>0)
);

-- Installation-wide autocomplete cache. The key is a hash of source, phrase,
-- market and language. Suggestions are public data without tenant reference.
CREATE TABLE app.autocomplete_cache (
 key text PRIMARY KEY,
 suggestions jsonb NOT NULL,
 fetched_at bigint NOT NULL,
 CONSTRAINT autocomplete_cache_bound CHECK (
   key ~ '^[0-9a-f]{64}$' AND jsonb_typeof(suggestions)='array' AND jsonb_array_length(suggestions)<=100
   AND octet_length(suggestions::text)<=32768 AND fetched_at>0
 )
);
CREATE INDEX autocomplete_cache_age ON app.autocomplete_cache(fetched_at);

CREATE TABLE data.discovery_usage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 actor text NOT NULL,
 created_at bigint NOT NULL
);
CREATE INDEX discovery_usage_actor ON data.discovery_usage(actor,created_at);

ALTER TABLE data.discovery_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_run FORCE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_candidate ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_candidate FORCE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_metric ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_metric FORCE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_task FORCE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_fanout ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_fanout FORCE ROW LEVEL SECURITY;
ALTER TABLE app.discovery_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.discovery_budget FORCE ROW LEVEL SECURITY;
ALTER TABLE app.autocomplete_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.autocomplete_cache FORCE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.discovery_run TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.discovery_candidate TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.discovery_metric TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.discovery_task TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.discovery_fanout TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON app.discovery_budget TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON app.autocomplete_cache TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.discovery_usage TO cf_migrate USING (true) WITH CHECK (true);

-- The workspace of the one task the runner currently leases, without a user credential.
CREATE FUNCTION data.discovery_lease_site() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.workspace_id FROM data.discovery_task t
 WHERE session_user='cf_app' AND app.config('credential') IS NULL
   AND t.id=app.config('discovery_task')::uuid AND t.lease=app.config('discovery_lease')::uuid
   AND t.state='running' AND t.lease_until>floor(extract(epoch FROM clock_timestamp())*1000)
$$;

CREATE POLICY run_read ON data.discovery_run FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY run_insert ON data.discovery_run FOR INSERT TO cf_app
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)) AND organization_id=app.config('org')::uuid);
CREATE POLICY run_update ON data.discovery_run FOR UPDATE TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY candidate_read ON data.discovery_candidate FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY candidate_write ON data.discovery_candidate FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY metric_read ON data.discovery_metric FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY metric_write ON data.discovery_metric FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY fanout_read ON data.discovery_fanout FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) OR workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY fanout_write ON data.discovery_fanout FOR INSERT TO cf_app
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY task_read ON data.discovery_task FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) OR workspace_id=(SELECT data.discovery_lease_site()));
-- Users only create free collection tasks and unconfirmed quotes.
CREATE POLICY task_insert ON data.discovery_task FOR INSERT TO cf_app
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)) AND organization_id=app.config('org')::uuid
   AND lease IS NULL AND charged_cents IS NULL AND accepted_at IS NULL AND idempotency IS NULL
   AND ((kind='collect' AND state='queued') OR (kind<>'collect' AND state='quoted')));
-- Only the runner changes its leased task.
CREATE POLICY task_update ON data.discovery_task FOR UPDATE TO cf_app
 USING (workspace_id=(SELECT data.discovery_lease_site()))
 WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()) AND state<>'quoted');
CREATE POLICY cache_use ON app.autocomplete_cache TO cf_app USING (true) WITH CHECK (true);

GRANT SELECT,INSERT,UPDATE ON data.discovery_run,data.discovery_candidate,data.discovery_metric TO cf_app;
GRANT SELECT,INSERT ON data.discovery_fanout TO cf_app;
GRANT SELECT,INSERT,UPDATE ON data.discovery_task TO cf_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON app.autocomplete_cache TO cf_app;

-- Hands one due task to the runner. A lost lease is taken over after expiry.
-- Tasks of a workspace whose keywords module was switched off fail unbilled.
CREATE FUNCTION data.claim_discovery_task(new_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); off boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR NOT app.ready() OR new_lease IS NULL THEN
   RAISE insufficient_privilege;
 END IF;
 UPDATE data.discovery_task SET state='expired' WHERE id IN (SELECT id FROM data.discovery_task
   WHERE state='quoted' AND expires_at<=now_ms ORDER BY expires_at LIMIT 100);
 SELECT * INTO t FROM data.discovery_task
 WHERE state='queued' OR (state='running' AND lease_until<=now_ms)
 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT 'keywords'=ANY(i.disabled_modules||o.disabled_modules) INTO off
 FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id;
 IF off IS DISTINCT FROM false OR t.attempts>=5 THEN
   UPDATE data.discovery_task SET state=CASE WHEN t.progress ? 'dispatched' THEN 'unresolved' ELSE 'failed' END,
     issue='unavailable',lease=NULL,lease_until=NULL,finished_at=now_ms,
     charged_cents=CASE WHEN t.kind='collect' THEN NULL WHEN t.progress ? 'dispatched' THEN t.maximum_cents ELSE 0 END
   WHERE id=t.id;
   -- Nothing was sent: the reserved installation limit returns at once.
   IF t.plan->>'meter'='dataforseo' AND NOT t.progress ? 'dispatched' THEN
     PERFORM app.settle_provider_usage(t.id,0);
   END IF;
   RETURN jsonb_build_object('skipped',t.id);
 END IF;
 UPDATE data.discovery_task SET state='running',lease=new_lease,lease_until=now_ms+120000,attempts=t.attempts+1
 WHERE id=t.id;
 RETURN jsonb_build_object('id',t.id,'workspaceId',t.workspace_id,'organizationId',t.organization_id,
   'customerId',t.customer_id,'runId',t.run_id,'kind',t.kind,'plan',t.plan,'progress',t.progress,
   'attempts',t.attempts+1,'maximumCents',t.maximum_cents);
END $$;

-- Monthly spend of an organization: settled charges, open orders at their maximum.
CREATE FUNCTION data.discovery_spent(team uuid,from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(t.charged_cents,t.maximum_cents)),0)::bigint FROM data.discovery_task t
 WHERE team=app.config('org')::uuid AND t.organization_id=team AND t.accepted_at IS NOT NULL
   AND (t.accepted_at>=from_ms OR t.finished_at IS NULL)
$$;

CREATE FUNCTION data.discovery_budget_view(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH team AS (SELECT app.config('org')::uuid AS id,floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at_ms
   WHERE app.module_site('keywords',false)=w),
 b AS (SELECT coalesce((SELECT monthly_cents FROM app.discovery_budget d,team WHERE d.organization_id=team.id),5000) AS cents,
   coalesce((SELECT version FROM app.discovery_budget d,team WHERE d.organization_id=team.id),0) AS version)
 SELECT jsonb_build_object('monthlyCents',b.cents,'version',b.version,
   'spentCents',data.discovery_spent(team.id,app.month_start(team.at_ms)),
   'canManage',EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team.id
     AND m.user_id=app.config('actor') AND m.active AND m.role IN ('owner','admin')))
 FROM team,b
$$;

CREATE FUNCTION data.set_discovery_budget(w uuid,cents integer,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; prior integer; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'keywords');
 team:=app.config('org')::uuid;
 IF NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team AND m.user_id=app.config('actor')
   AND m.active AND m.role IN ('owner','admin')) THEN RAISE insufficient_privilege; END IF;
 IF cents IS NULL OR cents NOT BETWEEN 0 AND 100000000 THEN RETURN 'invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.budget'),hashtext(team::text));
 SELECT version INTO prior FROM app.discovery_budget WHERE organization_id=team FOR UPDATE;
 IF coalesce(prior,0)<>expected THEN RETURN 'conflict'; END IF;
 INSERT INTO app.discovery_budget(organization_id,monthly_cents,version,updated_at,updated_by)
 VALUES(team,cents,expected+1,now_ms,app.config('actor'))
 ON CONFLICT (organization_id) DO UPDATE SET monthly_cents=excluded.monthly_cents,version=excluded.version,
   updated_at=excluded.updated_at,updated_by=excluded.updated_by;
 RETURN 'ok';
END $$;

-- Confirms one quote. The budget lock serializes concurrent confirmations of
-- the organization. The operator's installation limit is reserved in the
-- same transaction for supplier purchases. A retry with the same key replays.
CREATE FUNCTION data.admit_discovery(w uuid,task uuid,idem uuid,confirm_max integer,price_version integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; team uuid; budget bigint; decision text;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'keywords');
 team:=app.config('org')::uuid;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.budget'),hashtext(team::text));
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team FOR UPDATE;
 IF NOT FOUND OR t.kind='collect' THEN RETURN 'not_found'; END IF;
 IF t.idempotency IS NOT NULL THEN
   RETURN CASE WHEN t.idempotency=idem THEN 'replay' ELSE 'conflict' END;
 END IF;
 IF t.state<>'quoted' OR t.expires_at<=now_ms THEN RETURN 'expired'; END IF;
 IF t.maximum_cents<>confirm_max OR (t.plan->>'priceVersion')::int IS DISTINCT FROM price_version THEN
   RETURN 'conflict';
 END IF;
 budget:=coalesce((SELECT monthly_cents FROM app.discovery_budget WHERE organization_id=team),5000);
 IF data.discovery_spent(team,app.month_start(now_ms))+t.maximum_cents>budget THEN RETURN 'budget'; END IF;
 IF t.plan->>'meter'='dataforseo' THEN
   decision:=app.reserve_provider_usage('dataforseo',t.id,t.maximum_cents);
   IF decision<>'ok' THEN RETURN 'limit'; END IF;
 END IF;
 UPDATE data.discovery_task SET state='queued',idempotency=idem,accepted_at=now_ms,actor=app.config('actor')
 WHERE id=t.id;
 RETURN 'ok';
END $$;

-- Live suggestions: at most per_minute lookups per person and minute.
CREATE FUNCTION data.take_discovery_usage(w uuid,per_minute integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); who text:=app.config('actor');
BEGIN
 IF app.module_site('keywords',true) IS DISTINCT FROM w OR who IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.discovery.live'),hashtext(who));
 DELETE FROM data.discovery_usage WHERE id IN (SELECT id FROM data.discovery_usage
   WHERE created_at<now_ms-60000 ORDER BY created_at LIMIT 1000);
 IF (SELECT count(*) FROM data.discovery_usage WHERE actor=who AND created_at>=now_ms-60000)>=per_minute THEN
   RETURN false;
 END IF;
 INSERT INTO data.discovery_usage(organization_id,actor,created_at) VALUES(app.config('org')::uuid,who,now_ms);
 RETURN true;
END $$;

-- Page titles of the latest site audit, already redacted by the audit.
CREATE FUNCTION data.discovery_audit_titles(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(DISTINCT p.facts->>'title') FILTER (WHERE length(p.facts->>'title') BETWEEN 3 AND 200),'[]'::jsonb)
 FROM (SELECT a.id FROM data.audit a WHERE a.workspace_id=w AND app.module_site('keywords',false)=w
   ORDER BY a.checked_at DESC LIMIT 1) latest
 JOIN LATERAL (SELECT facts FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=latest.id LIMIT 5000) p ON true
$$;

REVOKE ALL ON FUNCTION data.discovery_lease_site(),data.claim_discovery_task(uuid),data.discovery_spent(uuid,bigint),
 data.discovery_budget_view(uuid),data.set_discovery_budget(uuid,integer,integer),
 data.admit_discovery(uuid,uuid,uuid,integer,integer),data.take_discovery_usage(uuid,integer),
 data.discovery_audit_titles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_lease_site(),data.claim_discovery_task(uuid),
 data.discovery_budget_view(uuid),data.set_discovery_budget(uuid,integer,integer),
 data.admit_discovery(uuid,uuid,uuid,integer,integer),data.take_discovery_usage(uuid,integer),
 data.discovery_audit_titles(uuid) TO cf_app;
