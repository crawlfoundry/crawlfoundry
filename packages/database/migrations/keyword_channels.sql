-- The external reader must prove the original purchase, not merely present a
-- currently enabled tariff. Reuse across devices inside one workspace uses
-- the same app authorization. Cross-workspace reuse is a separate channel.
CREATE FUNCTION billing.keyword_permitted(w uuid,order_id uuid,channel text,recipient uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; product text; target uuid:=recipient; mode text; q jsonb; rates jsonb;
BEGIN
 SELECT o.* INTO j FROM jobs.keyword_order o JOIN app.workspace a
   ON (a.id,a.organization_id,a.customer_id)=(o.workspace_id,o.organization_id,o.customer_id)
 WHERE o.workspace_id=w AND o.id=order_id AND o.epoch::text=app.config('epoch')
   AND (o.state IN ('completed','partial','unresolved') OR (o.state='failed' AND EXISTS(
     SELECT FROM app.system_event e WHERE e.event='keyword_redelivered' AND e.target=o.id)));
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT i.service_mode INTO mode FROM app.installation i WHERE i.epoch=j.epoch AND app.ready();
 IF NOT FOUND THEN RETURN false; END IF;
 q:=j.plan->'quote'; rates:=j.plan->'rates';
 product:=CASE WHEN q->>'kind'='metrics' THEN 'keywordMetrics'
               WHEN q->>'kind' IN ('serp','tracking') THEN 'organic' END;
 IF channel='app' THEN
   IF (w=app.module_site('keywords',false) AND j.scope_key=app.config('keyword_scope')
       AND q->>'channel'=app.config('keyword_channel') AND billing.connect_readable(w)) IS NOT TRUE
     THEN RETURN false; END IF;
   IF q->>'channel' IN ('selfhost','connect') AND mode IN ('selfhost','connect-local') THEN RETURN true; END IF;
   -- Early example imports stored only the quote, without a rate card.
   IF q->'simulated'='true'::jsonb AND (rates IS NULL OR rates->'simulated'='true'::jsonb) THEN RETURN true; END IF;
   target:=w;
 ELSIF channel IN ('api','mcp') THEN
   SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=j.organization_id AND g.kind=channel;
   IF NOT FOUND OR (recipient IS NOT NULL AND recipient<>target) THEN RETURN false; END IF;
 ELSIF channel NOT IN ('report','export','reuse') OR channel IS NULL THEN RETURN false;
 END IF;
 IF (jsonb_typeof(j.receipt->'tickets')='array' AND jsonb_typeof(j.receipt->'statuses')='array'
     AND jsonb_typeof(j.tags)='array') IS NOT TRUE THEN RETURN false; END IF;
 IF (product IS NOT NULL AND j.plan->>'scope'=j.scope_key AND q->>'id'=j.id::text
     AND q->>'workspaceId'=w::text AND q->>'organizationId'=j.organization_id::text
     AND q->>'channel'=rates->>'channel' AND q->'simulated'=rates->'simulated'
     -- rateScope in keyword-quote.ts uses a compact JSON array.
     AND pg_input_is_valid(rates->>'accountId','uuid')
     AND j.scope_key=encode(sha256(convert_to(format('["keyword-data/v1","%s",%s]',
       lower(rates->>'accountId'),rates->>'simulated'),'UTF8')),'hex')
     AND j.settled_at IS NOT NULL AND j.receipt->>'costCents' IS NOT NULL
     AND jsonb_array_length(j.receipt->'tickets')>0 AND jobs.keyword_evidence(j,j.receipt,'[]')) IS NOT TRUE
 THEN RETURN false; END IF;
 IF q->'simulated'='true'::jsonb AND NOT (rates ? 'direct') THEN RETURN true; END IF;
 -- A local Connect rate card identifies the pairing. It does not disclose
 -- the cloud's contractual supplier account. Its transfer grant alone
 -- cannot authorize another distribution channel.
 IF q->>'channel' NOT IN ('selfhost','cloud') THEN RETURN false; END IF;
 RETURN coalesce(q->'simulated'='false'::jsonb AND target IS NOT NULL
    AND billing.supplier_permitted(j.organization_id,w,j.epoch,j.scope_key,product,channel,target),false);
END $$;

-- Ranking aggregates and archived SERPs retain a profile rather than an
-- order ID. Its scope and channel are fixed by the authenticated session.
CREATE FUNCTION billing.ranking_profile_allowed(w uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('keywords',false) THEN RETURN false; END IF;
 IF app.config('keyword_channel')='connect' THEN RETURN billing.connect_readable(w); END IF;
 IF app.config('keyword_channel')='selfhost' THEN RETURN true; END IF;
 IF app.config('keyword_channel') IS DISTINCT FROM 'cloud' THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM jobs.keyword_order j JOIN app.workspace a
     ON (a.id,a.organization_id,a.customer_id)=(j.workspace_id,j.organization_id,j.customer_id)
   WHERE j.workspace_id=w AND j.scope_key=app.config('keyword_scope') AND j.epoch::text=app.config('epoch')
     AND j.plan#>>'{quote,channel}'='cloud'
     AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
     AND j.state IN ('completed','partial','unresolved','failed')
     AND billing.keyword_permitted(w,j.id,'app'));
END $$;

CREATE OR REPLACE FUNCTION jobs.keyword_readable(w uuid,oid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.keyword_source_readable(w,oid) AND billing.keyword_permitted(w,oid,'app')
$$;

-- Check each cloud order before choosing the newest metric or counting a
-- reusable unit. A hidden purchase must not displace a valid local reading.
-- Leave the enclosing Connect checks and existing sibling joins unchanged.
DO $$
DECLARE f text; fn regprocedure;
 needle text:=$old$AND j.scope_key=$old$;
BEGIN
 FOREACH fn IN ARRAY ARRAY['data.keyword_source_metrics(uuid,uuid[],boolean)'::regprocedure,
   'jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)'::regprocedure] LOOP
   f:=pg_get_functiondef(fn);
   IF strpos(f,needle)=0 THEN RAISE EXCEPTION 'unexpected keyword cache reader'; END IF;
   EXECUTE replace(f,needle,$new$AND (app.config('keyword_channel')<>'cloud'
     OR billing.keyword_permitted(w,j.id,'app')) AND j.scope_key=$new$);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION data.rank_profile() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(a.organization_id,a.customer_id,app.config('epoch')::uuid,
   app.config('keyword_scope'),app.config('keyword_channel'))::text,'UTF8')),'hex')
 FROM app.workspace a
 WHERE a.id=app.module_site('keywords',false) AND a.organization_id=app.config('org')::uuid
   AND app.config('keyword_scope') ~ '^[0-9a-f]{64}$' AND billing.ranking_profile_allowed(a.id)
$$;

-- Apply the same profile decision before ORDER BY and LIMIT in both archive
-- queries. This preserves manual history even if a newer supplier row is hidden.
DO $$
DECLARE f text:=pg_get_functiondef('data.keyword_positions(uuid,uuid[],bigint,integer,integer)'::regprocedure);
 needle text:=$old$AND app.config('keyword_channel') IN ('cloud','connect','selfhost') THEN$old$;
BEGIN
 IF strpos(f,needle)=0 THEN RAISE EXCEPTION 'unexpected keyword archive reader'; END IF;
 EXECUTE replace(f,needle,$new$AND billing.ranking_profile_allowed(w) THEN$new$);
END $$;

-- Google AI search is supplied by DataForSEO. The visibility offer hashes
-- model, tariff and simulation settings, but not the contractual account.
-- A real response cannot be licensed for redistribution from this hash.
CREATE FUNCTION billing.visibility_market(provider text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT provider IN ('google_ai_overview','google_ai_mode')
$$;

-- An operator-owned installation key has zero wallet exposure. Reject a
-- commercial intermediary before it can reserve or send, including old
-- tickets and mixed Explorer selections. Test funds exist only on loopback.
CREATE FUNCTION billing.guard_visibility_wallet() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF billing.test_profile() THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='visibility_run' THEN
   IF NEW.maximum_cents>0 AND billing.visibility_market(NEW.provider) THEN RAISE insufficient_privilege; END IF;
 ELSIF EXISTS(SELECT FROM jsonb_array_elements(NEW.providers) item
   WHERE billing.visibility_market(item->>'provider') AND (item->>'maximumCents')::int IS DISTINCT FROM 0)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER market_run_wallet BEFORE INSERT OR UPDATE OF sent_at ON data.visibility_run
 FOR EACH ROW EXECUTE FUNCTION billing.guard_visibility_wallet();
CREATE TRIGGER market_explorer_wallet BEFORE INSERT OR UPDATE OF sent_at ON data.visibility_exploration
 FOR EACH ROW EXECUTE FUNCTION billing.guard_visibility_wallet();

-- Exclude ineligible scheduled offers before picking the next due plan.
-- Raising at insertion alone would starve later, unrelated providers.
DO $$
DECLARE f text:=pg_get_functiondef('data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid)'::regprocedure);
 needle text:='WHERE v.next_at<=at_ms';
BEGIN
 IF strpos(f,needle)=0 THEN RAISE EXCEPTION 'unexpected visibility scheduler'; END IF;
 EXECUTE replace(f,needle,needle||' AND (v.maximum_cents=0 OR NOT billing.visibility_market(v.provider) OR billing.test_profile())');
END $$;

CREATE INDEX visibility_explorer_saved ON data.visibility_exploration(workspace_id,saved_prompt_id)
 WHERE saved_prompt_id IS NOT NULL;
CREATE FUNCTION billing.visibility_permitted(w uuid,run_id uuid,channel text,recipient uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE answer jsonb; r data.visibility_run;
BEGIN
 SELECT d.body INTO answer FROM data.document d WHERE d.workspace_id=w AND d.id=run_id AND d.kind='answer';
 IF NOT FOUND THEN RETURN false; END IF;
 IF channel='app' THEN RETURN coalesce(w=app.module_site('visibility',false),false); END IF;
 IF channel IN ('api','mcp') THEN
   IF NOT EXISTS(SELECT FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
      JOIN app.measurement_reader m ON m.grant_id=g.id AND m.feature='visibility'
      WHERE a.granted_site=w AND a.granted_org=app.config('org')::uuid AND g.kind=channel
        AND (recipient IS NULL OR g.id=recipient)) THEN RETURN false; END IF;
 ELSIF channel NOT IN ('report','export','reuse') OR channel IS NULL THEN RETURN false;
 END IF;
 SELECT * INTO r FROM data.visibility_run v WHERE v.workspace_id=w AND v.id=run_id;
 IF FOUND THEN
   RETURN NOT billing.visibility_market(r.provider) OR coalesce(
     r.receipt->'simulated'='true'::jsonb AND r.receipt->>'provider'=r.provider,false);
 END IF;
 -- Saving an exploration creates a fresh answer ID for every completed
 -- line. Match its prompt and model. A separate imported answer has no
 -- matching provider line and keeps its existing permission.
 RETURN NOT EXISTS(
   SELECT FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.results) item
   WHERE e.workspace_id=w AND e.saved_prompt_id=(answer->>'prompt')::uuid
     AND billing.visibility_market(item->>'provider') AND item->>'state'='completed'
     AND item->>'model'=answer->>'model' AND NOT EXISTS(
       SELECT FROM jsonb_array_elements(e.receipt->'items') proof
       WHERE proof->>'provider'=item->>'provider' AND proof->>'status'='completed'
        AND proof->'simulated'='true'::jsonb));
END $$;

-- Keep the scope, period and content projections in the original reader.
-- Apply the visibility permission before counting or deriving timestamps.
DO $$
DECLARE f text:=pg_get_functiondef('data.reader_activity(uuid,text,bigint,bigint)'::regprocedure);
 needle text:=$old$WHERE d.workspace_id=w AND d.kind='answer'$old$;
BEGIN
 IF strpos(f,needle)=0 THEN RAISE EXCEPTION 'unexpected measurement reader'; END IF;
 EXECUTE replace(f,needle,needle||$new$
     AND billing.visibility_permitted(w,d.id,CASE WHEN app.config('credential')::jsonb->>'kind'='session'
       THEN 'app' ELSE app.config('credential')::jsonb->>'kind' END)$new$);
END $$;

CREATE FUNCTION billing.visibility_export(w uuid,recipient uuid,ids uuid[] DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.customer_id=recipient)
  AND (ids IS NULL OR cardinality(ids)>0)
  AND NOT EXISTS(SELECT FROM (
    SELECT unnest(ids) AS answer_id UNION ALL
    SELECT d.id FROM data.document d WHERE ids IS NULL AND d.workspace_id=w AND d.kind='answer'
   ) answers WHERE billing.visibility_permitted(w,answer_id,'export',recipient) IS NOT TRUE)
$$;

-- Discovery saves reusable purchases as source='file'. Keep a reference to
-- the copied row even if a later purchase replaces the cache value or the
-- research run is removed. No payload or supplier credential is duplicated.
CREATE TABLE billing.discovery_copy (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 observed_at bigint NOT NULL,
 kind text NOT NULL DEFAULT 'metrics' CHECK (kind='metrics'),
 profile text NOT NULL DEFAULT '' CHECK (profile=''),
 PRIMARY KEY(workspace_id,keyword_id,observed_at),
 FOREIGN KEY(workspace_id,keyword_id,kind,observed_at,profile)
   REFERENCES data.keyword_reading(workspace_id,keyword_id,kind,observed_at,profile) ON DELETE CASCADE
);
ALTER TABLE billing.discovery_copy ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.discovery_copy FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.discovery_copy TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.discovery_copy FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.discovery_reading_free(w uuid,term uuid,observed_at bigint)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM billing.discovery_copy c
   WHERE c.workspace_id=w AND c.keyword_id=term AND c.observed_at=$3)
$$;

CREATE INDEX keyword_discovery_origin ON data.keyword(workspace_id,market,language,data.rank_fold(normalized));

-- An imported reading may also have populated this cache. Preserve it when
-- its own, earlier observation can be established. A newly copied reading
-- must never serve as its own proof.
CREATE FUNCTION billing.discovery_import(m data.discovery_metric,except_id uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.keyword k JOIN data.keyword_reading r
   ON (r.workspace_id,r.keyword_id)=(k.workspace_id,k.id)
   WHERE k.workspace_id=m.workspace_id AND k.market=m.market AND k.language=m.language
     AND data.rank_fold(k.normalized)=m.key AND k.id IS DISTINCT FROM except_id
     AND r.kind='metrics' AND r.observed_at=m.measured_at AND r.source IN ('manual','file')
     AND r.value=jsonb_build_object('volume',m.volume,'difficulty',m.difficulty,'competition',m.competition,
        'cpc',CASE WHEN m.cpc_minor IS NOT NULL THEN jsonb_build_object('minor',m.cpc_minor,'currency',m.cpc_currency) END,
        'intent',m.intent,'trend',m.trend)
     AND billing.discovery_reading_free(k.workspace_id,k.id,r.observed_at))
$$;
CREATE FUNCTION billing.remember_discovery_copy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO billing.discovery_copy(workspace_id,keyword_id,observed_at)
 SELECT k.workspace_id,k.id,m.measured_at FROM data.keyword k JOIN data.discovery_metric m
   ON (m.workspace_id,m.market,m.language,m.key)=(k.workspace_id,k.market,k.language,data.rank_fold(k.normalized))
 WHERE k.workspace_id=NEW.workspace_id AND k.id=NEW.keyword_id AND m.measured_at=NEW.observed_at
   AND NOT billing.discovery_import(m,k.id);
 RETURN NEW;
END $$;
CREATE TRIGGER discovery_copy AFTER INSERT ON data.keyword_reading
 FOR EACH ROW WHEN (NEW.kind='metrics' AND NEW.source='file') EXECUTE FUNCTION billing.remember_discovery_copy();

-- For legacy copies only use a matching source, market, time and a billed
-- discovery request in that market. Never classify unrelated imports by age.
INSERT INTO billing.discovery_copy(workspace_id,keyword_id,observed_at)
SELECT k.workspace_id,k.id,r.observed_at FROM data.keyword k JOIN data.keyword_reading r
 ON (r.workspace_id,r.keyword_id)=(k.workspace_id,k.id)
 JOIN data.discovery_metric m ON (m.workspace_id,m.market,m.language,m.key)=
   (k.workspace_id,k.market,k.language,data.rank_fold(k.normalized))
 WHERE r.kind='metrics' AND r.source='file' AND m.measured_at=r.observed_at AND EXISTS(
   SELECT FROM data.discovery_task t JOIN data.discovery_run d ON d.id=t.run_id AND d.workspace_id=t.workspace_id
   WHERE t.workspace_id=k.workspace_id AND d.market=k.market AND d.language=k.language
     AND t.plan->>'meter'='dataforseo' AND t.accepted_at<=m.measured_at
     AND (t.finished_at IS NULL OR t.finished_at>=m.measured_at));

-- Match the same sibling metrics and compact history used by the library,
-- plus the discovery cache used by the rankings CSV. Archived SERPs have
-- lost their order ID and cannot independently prove redistribution rights.
CREATE FUNCTION billing.keyword_export(w uuid,recipient uuid,ids uuid[] DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.customer_id=recipient)
   AND (ids IS NULL OR (cardinality(ids)>0 AND NOT EXISTS(
     SELECT FROM unnest(ids) x(term) WHERE NOT EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=x.term))))
   AND NOT EXISTS(SELECT FROM (
     SELECT DISTINCT r.order_id FROM data.keyword_matches r WHERE r.workspace_id=w AND r.source='provider'
       AND (ids IS NULL OR r.keyword_id=ANY(ids))
   ) orders WHERE billing.keyword_permitted(w,orders.order_id,'export',recipient) IS NOT TRUE)
   AND NOT EXISTS(SELECT FROM data.keyword_position p WHERE p.workspace_id=w AND p.source='provider'
     AND (ids IS NULL OR p.keyword_id=ANY(ids)))
   AND NOT EXISTS(SELECT FROM billing.discovery_copy c WHERE c.workspace_id=w AND (ids IS NULL OR c.keyword_id=ANY(ids)))
   AND NOT EXISTS(SELECT FROM data.keyword k JOIN data.discovery_metric m
     ON (m.workspace_id,m.market,m.language,m.key)=(k.workspace_id,k.market,k.language,data.rank_fold(k.normalized))
     WHERE k.workspace_id=w AND (ids IS NULL OR k.id=ANY(ids)) AND NOT billing.discovery_import(m))
$$;

-- No account ID is recorded for a Discovery purchase. Only independent
-- candidate sources, imported metrics and own rankings may be downloaded.
CREATE FUNCTION billing.discovery_keys(w uuid,run_id uuid,keys text[]) RETURNS SETOF text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.key FROM data.discovery_run d JOIN data.discovery_candidate c ON c.run_id=d.id AND c.workspace_id=w
 LEFT JOIN data.discovery_metric m ON (m.workspace_id,m.market,m.language,m.key)=(w,d.market,d.language,c.key)
 WHERE d.workspace_id=w AND d.id=$2 AND c.key=ANY(keys)
   AND NOT (c.sources && ARRAY['related','competitor'])
   AND (m.workspace_id IS NULL OR billing.discovery_import(m))
   AND (c.position_source IS DISTINCT FROM 'ranking' OR EXISTS(
     SELECT FROM data.keyword k JOIN data.keyword_reading r ON (r.workspace_id,r.keyword_id)=(w,k.id)
      WHERE k.workspace_id=w AND k.market=d.market AND k.language=d.language AND data.rank_fold(k.normalized)=c.key
        AND r.kind='serp' AND r.source IN ('manual','file') AND r."position"=c."position"
        AND r.landing IS NOT DISTINCT FROM c.position_url))
   AND (NOT 'serp_related'=ANY(c.sources) OR EXISTS(
     SELECT FROM data.keyword_reading r JOIN data.keyword k ON (k.workspace_id,k.id)=(r.workspace_id,r.keyword_id)
     WHERE r.workspace_id=w AND r.kind='serp' AND r.source IN ('manual','file')
       AND k.market=d.market AND k.language=d.language AND
       (r.value->'questions' ? c.phrase OR r.value->'related' ? c.phrase)))
$$;
CREATE FUNCTION billing.discovery_export(w uuid,run_id uuid,keys text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT cardinality(keys)>0 AND cardinality(keys)=(SELECT count(*) FROM billing.discovery_keys(w,run_id,keys))
$$;

-- These two definer functions serve the existing authenticated CSV paths.
-- They disclose no data and independently check the session's workspace.
CREATE FUNCTION data.keyword_csv(w uuid,ids uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND w=app.module_site('keywords',false)
   AND billing.keyword_export(w,a.customer_id,ids))
$$;
CREATE FUNCTION data.discovery_csv(w uuid,run_id uuid,keys text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT key FROM billing.discovery_keys(w,run_id,keys) key WHERE w=app.module_site('keywords',false)
$$;
REVOKE ALL ON FUNCTION data.keyword_csv(uuid,uuid[]),data.discovery_csv(uuid,uuid,text[])
 FROM PUBLIC,cf_auth,cf_worker;
GRANT EXECUTE ON FUNCTION data.keyword_csv(uuid,uuid[]),data.discovery_csv(uuid,uuid,text[]) TO cf_app;

-- Agent tools feed an external model. They have no approved recipient for
-- purchased rankings. Keep manual and imported evidence within that tool.
DO $$
DECLARE f text; fn regprocedure;
 rank_query text:='FROM data.rank_latest r WHERE r.workspace_id=w AND r.keyword_id=k.id';
 metrics_query text:=$old$WHERE m.workspace_id=w AND m.keyword_id=k.id AND m.kind='metrics'$old$;
BEGIN
 FOREACH fn IN ARRAY ARRAY['data.evidence_rankings(uuid,text,integer)'::regprocedure,
                           'data.evidence_competitors(uuid,text,integer)'::regprocedure] LOOP
   f:=pg_get_functiondef(fn);
   IF strpos(f,rank_query)=0 THEN RAISE EXCEPTION 'unexpected rank evidence reader'; END IF;
   f:=replace(f,rank_query,rank_query||$new$ AND r.profile=''$new$);
   IF fn='data.evidence_rankings(uuid,text,integer)'::regprocedure THEN
     IF strpos(f,metrics_query)=0 THEN RAISE EXCEPTION 'unexpected metrics evidence reader'; END IF;
     f:=replace(f,metrics_query,metrics_query||$new$ AND m.source<>'provider'
       AND billing.discovery_reading_free(w,k.id,m.observed_at)$new$);
   END IF;
   EXECUTE f;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.keyword_permitted(uuid,uuid,text,uuid),billing.ranking_profile_allowed(uuid),
 billing.visibility_market(text),billing.guard_visibility_wallet(),billing.visibility_permitted(uuid,uuid,text,uuid),
 billing.visibility_export(uuid,uuid,uuid[]),billing.discovery_reading_free(uuid,uuid,bigint),
 billing.discovery_import(data.discovery_metric,uuid),billing.remember_discovery_copy(),
 billing.keyword_export(uuid,uuid,uuid[]),billing.discovery_keys(uuid,uuid,text[]),billing.discovery_export(uuid,uuid,text[])
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
