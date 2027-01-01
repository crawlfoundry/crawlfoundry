CREATE TABLE data.content_comparison (
  "workspace_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  "number" integer NOT NULL,
  "customer_id" uuid NOT NULL,
  "request" uuid NOT NULL,
  "created_by" text NOT NULL,
  "actor" text NOT NULL,
  "stamp" text NOT NULL,
  "buyer_hash" text NOT NULL,
  "grant_id" uuid,
  "epoch" uuid NOT NULL,
  "generation" uuid NOT NULL,
  "lease_until" bigint,
  "started_at" bigint NOT NULL,
  "phrase" text NOT NULL,
  "phrase_key" text NOT NULL,
  "market" text NOT NULL,
  "language" text NOT NULL,
  "device" text NOT NULL,
  "location" text,
  "assistants" jsonb NOT NULL,
  "own_choice" text,
  "own" jsonb,
  "state" text NOT NULL,
  "reason" text,
  "method" text NOT NULL,
  "result" jsonb,
  "entries" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" bigint NOT NULL,
  "finished_at" bigint,
  "expires_at" bigint NOT NULL,
  "removed_at" bigint,
  CONSTRAINT comparison_scope UNIQUE (workspace_id,organization_id,id),
  CONSTRAINT comparison_number UNIQUE (workspace_id,number),
  CONSTRAINT comparison_request UNIQUE (workspace_id,request),
  CONSTRAINT comparison_site FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
  CONSTRAINT comparison_reason CHECK (reason in ('no_results','too_few_pages','supplier','limit','balance','stopped','timeout','model_unusable','operator')),
  CONSTRAINT comparison_bounds CHECK (number>0 and length(phrase) between 1 and 400
    and length(phrase_key) between 1 and 512 and market ~ '^[A-Z]{2}$' and language in ('de','en')
    and device in ('desktop','mobile') and length(location)<=64 and length(own_choice)<=4096
    and jsonb_typeof(assistants)='array' and jsonb_array_length(assistants)<=6
    and assistants <@ '["openai","gemini","perplexity","anthropic","openrouter","google_ai_overview","local"]'::jsonb
    and method in ('model','words') and state in ('queued','asking','reading','matching','ready','partial','stopped','failed')
    and (finished_at is null)=(state in ('queued','asking','reading','matching'))
    and (state<>'failed' or reason is not null) and (state not in ('ready','partial') or result is not null)
    and (result is null or (result @> '{"version":1}'::jsonb and octet_length(result::text)<=262144))
    and (own is null or (jsonb_typeof(own)='object' and octet_length(own::text)<=65536))
    and jsonb_typeof(entries)='object' and octet_length(entries::text)<=65536
    and expires_at between created_at+1 and created_at+7776000000)
);
CREATE INDEX comparison_expiry ON data.content_comparison (expires_at);
CREATE INDEX comparison_pending ON data.content_comparison (started_at) WHERE finished_at is null;
CREATE INDEX comparison_search ON data.content_comparison (workspace_id,phrase_key,created_at);

CREATE TABLE jobs.content_comparison_part (
  "workspace_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "comparison_id" uuid NOT NULL,
  "operation_id" uuid PRIMARY KEY NOT NULL,
  "request" uuid NOT NULL,
  "input_hash" text NOT NULL,
  "actor" text NOT NULL,
  "kind" text NOT NULL,
  "provider" text,
  "order_ref" uuid,
  "source_id" uuid,
  "source_version" integer,
  "current" boolean NOT NULL DEFAULT true,
  "state" text NOT NULL,
  "reason" text,
  CONSTRAINT comparison_part_run FOREIGN KEY (workspace_id,organization_id,comparison_id) REFERENCES data.content_comparison(workspace_id,organization_id,id) ON DELETE CASCADE,
  CONSTRAINT comparison_part_reason CHECK (reason in ('no_results','too_few_pages','supplier','limit','balance','stopped','timeout','model_unusable','operator')),
  CONSTRAINT comparison_part_bounds CHECK (kind in ('serp','answer','text') and (kind='answer')=(provider is not null)
    and provider in ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','local')
    and state in ('stored','waiting','ready','failed','unknown','skipped')
    and (state not in ('waiting','unknown') or order_ref is not null)
    and (state<>'failed' or reason is not null)
    and (state not in ('stored','ready') or kind='text' or source_id is not null))
);
CREATE INDEX comparison_parts ON jobs.content_comparison_part (workspace_id,comparison_id);
CREATE INDEX comparison_action ON jobs.content_comparison_part (workspace_id,request);
CREATE INDEX comparison_order ON jobs.content_comparison_part (order_ref);

CREATE TABLE jobs.content_comparison_page (
  "workspace_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "comparison_id" uuid NOT NULL,
  "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  "url" text NOT NULL,
  "url_key" text NOT NULL,
  "host" text NOT NULL,
  "role" text NOT NULL,
  "place" integer,
  "state" text NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "lease_until" bigint,
  "reason" text,
  "whole" boolean NOT NULL DEFAULT false,
  "facts" jsonb,
  "passages" jsonb,
  "read_at" bigint,
  CONSTRAINT comparison_url UNIQUE (comparison_id,url_key),
  CONSTRAINT comparison_page_run FOREIGN KEY (workspace_id,organization_id,comparison_id) REFERENCES data.content_comparison(workspace_id,organization_id,id) ON DELETE CASCADE,
  CONSTRAINT comparison_page_reason CHECK (reason in ('blocked','robots','opt_out','not_html','too_large','timeout','status','empty')),
  CONSTRAINT comparison_page_bounds CHECK (length(url) between 1 and 4096 and length(url_key) between 1 and 512
    and length(host) between 1 and 253 and role in ('result','cited','own') and place between 1 and 10
    and state in ('waiting','reading','ready','failed','skipped') and attempts between 0 and 3
    and (state='reading')=(lease_until is not null) and (not whole or state='ready')
    and (state<>'failed' or reason is not null)
    and (facts is null or (jsonb_typeof(facts)='object' and octet_length(facts::text)<=65536))
    and (passages is null or (read_at is not null and jsonb_typeof(passages)='array' and octet_length(passages::text)<=1048576)))
);
CREATE INDEX comparison_passages ON jobs.content_comparison_page (read_at) WHERE passages is not null;
-- Only the owning functions can read the tables.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['jobs.content_comparison_part','jobs.content_comparison_page','data.content_comparison'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK(true)',t);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker,cf_auth',t);
  INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
   SELECT max(position)+1,t,'erase','workspace_id=$1','organization_id=$1',
    CASE WHEN t='data.content_comparison' THEN 'created_by=$1 OR actor=$1' END,'{}','content comparison' FROM app.erasure_rule;
 END LOOP;
END $$;

ALTER TABLE app.address_counter DROP CONSTRAINT address_counter_kind_check, ADD CONSTRAINT address_counter_kind_check
 CHECK (kind IN ('run','job','schedule','package','document','connection','answer_lab','comparison'));

-- Preserve every existing clause, including the legacy text and evidence checks.
DO $$
DECLARE r record; body text; changed integer:=0; list text:=$a$(ARRAY\['(?:ranking|stored)'::text[^]]*)\]$a$;
BEGIN
 FOR r IN SELECT conrelid::regclass rel,conname,pg_get_constraintdef(oid) definition,
   CASE conname WHEN 'data_proof_bound' THEN 2 ELSE 1 END lists FROM pg_constraint WHERE
  (conrelid='data.data_evidence'::regclass AND conname='data_proof_bound') OR
  (conrelid='jobs.company_brief'::regclass AND conname='company_brief_bound') LOOP
  IF regexp_count(r.definition,list)<>r.lists THEN RAISE EXCEPTION 'Unexpected check %',r.conname; END IF;
  body:=regexp_replace(r.definition,list,$b$\1, 'comparison'::text]$b$,'g'); changed:=changed+1;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',r.rel,r.conname,r.conname,body);
 END LOOP;
 IF changed<>2 THEN RAISE EXCEPTION 'Missing source constraint'; END IF;
END $$;

CREATE FUNCTION data.comparison_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM app.workspace s WHERE s.id=NEW.workspace_id AND s.organization_id=NEW.organization_id
   AND s.customer_id=NEW.customer_id AND (NEW.own_choice IS NULL OR data.on_host(s.domain,NEW.own_choice||'/')
    OR data.on_host(split_part(s.origin,'/',3),NEW.own_choice||'/'))) THEN RAISE SQLSTATE 'CF404'; END IF;
 IF (SELECT count(*)>40 OR bool_or(key !~ '^[A-Za-z0-9_-]{1,64}$' OR jsonb_typeof(value)<>'string'
    OR length(value#>>'{}')>200) FROM jsonb_each(NEW.entries))
    OR (SELECT count(*)<>count(DISTINCT value) FROM jsonb_array_elements_text(NEW.assistants))
 THEN RAISE check_violation; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER comparison_guard BEFORE INSERT OR UPDATE OF workspace_id,organization_id,customer_id,entries,assistants,own_choice
 ON data.content_comparison FOR EACH ROW EXECUTE FUNCTION data.comparison_guard();

CREATE FUNCTION jobs.comparison_clear() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.content_comparison_page SET passages=NULL,lease_until=NULL,
  state=CASE WHEN state='reading' THEN 'skipped' ELSE state END
 WHERE comparison_id=NEW.id AND workspace_id=NEW.workspace_id AND organization_id=NEW.organization_id;
 RETURN NULL;
END $$;
CREATE TRIGGER comparison_clear AFTER UPDATE OF finished_at ON data.content_comparison
 FOR EACH ROW WHEN (NEW.finished_at IS NOT NULL) EXECUTE FUNCTION jobs.comparison_clear();

CREATE FUNCTION jobs.comparison_blocks(w uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.content_comparison WHERE workspace_id=w AND finished_at IS NULL)
 OR EXISTS(SELECT FROM jobs.content_comparison_part p WHERE p.workspace_id=w AND p.state IN ('waiting','unknown')
   AND (EXISTS(SELECT FROM data.discovery_task d WHERE d.workspace_id=w AND d.id=p.order_ref AND (d.finished_at IS NULL OR d.charged_cents IS NULL))
    OR EXISTS(SELECT FROM data.visibility_exploration e WHERE e.workspace_id=w AND e.id=p.order_ref AND e.state IN ('running','unresolved'))))
 OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=w AND source='comparison' AND (settled_at IS NULL OR charged_cents IS NULL))
$$;

-- Results are bound to their original customer, orders and grants.
CREATE FUNCTION jobs.comparison_move() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.comparison_blocks(OLD.id) THEN RAISE SQLSTATE 'CF410'; END IF;
 DELETE FROM app.trash_entry WHERE workspace_id=OLD.id AND kind='content.comparison';
 DELETE FROM data.content_comparison WHERE workspace_id=OLD.id AND organization_id=OLD.organization_id AND customer_id=OLD.customer_id;
 RETURN NEW;
END $$;
CREATE TRIGGER comparison_move BEFORE UPDATE OF customer_id,organization_id ON app.workspace FOR EACH ROW
 WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.organization_id IS DISTINCT FROM NEW.organization_id)
 EXECUTE FUNCTION jobs.comparison_move();

CREATE FUNCTION jobs.comparison_close() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.content_comparison r SET state='stopped',reason='stopped',finished_at=billing.now_ms(),lease_until=NULL,generation=gen_random_uuid()
 WHERE r.finished_at IS NULL AND (NEW.kind,NEW.target) IN (('site',r.workspace_id::text),('customer',r.customer_id::text),
   ('organization',r.organization_id::text),('person',r.actor));
 RETURN NULL;
END $$;
CREATE TRIGGER comparison_close AFTER INSERT OR UPDATE OF state ON app.closure FOR EACH ROW EXECUTE FUNCTION jobs.comparison_close();

CREATE FUNCTION jobs.comparison_restore() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.content_comparison SET state='stopped',reason='stopped',finished_at=billing.now_ms(),generation=gen_random_uuid(),lease_until=NULL
 WHERE epoch=OLD.epoch AND finished_at IS NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER comparison_restore AFTER UPDATE OF epoch ON app.installation FOR EACH ROW
 WHEN (OLD.epoch IS DISTINCT FROM NEW.epoch) EXECUTE FUNCTION jobs.comparison_restore();

INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('content','buy','content'),('content','buy','')
 ON CONFLICT DO NOTHING;

CREATE FUNCTION data.comparison_scope(w uuid,need text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND app.ready() AND app.module_site('content',need<>'read')=w
  AND (app.channel()='app' OR (app.grant_allows(w,'content','read') AND app.grant_allows(w,'content',need)
    AND (need='read' OR (app.config('credential')::jsonb->>'area'='content' AND app.config('credential')::jsonb->>'right'=need))))
  AND (need<>'buy' OR app.preferences(w)->>'canBuy'='true')
  AND (need<>'delete' OR app.channel()<>'app' OR app.preferences(w)->>'canManage'='true'),false)
$$;

CREATE FUNCTION data.comparison_visibility(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((app.channel()='app' OR app.grant_allows(w,'ai_visibility','read'))
   AND EXISTS(SELECT FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND jobs.schedule_module_enabled(s.organization_id,'visibility',w))
   AND (app.channel()<>'app' OR app.module_site('visibility',false)=w),false)
$$;

-- Source ids refer to a lookup, a versioned measured answer or a one-off exploration.
CREATE FUNCTION data.comparison_source(r data.content_comparison,p jobs.content_comparison_part,way text,recipient uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
 WHEN p.kind='text' THEN true
 WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN EXISTS(
   SELECT FROM data.serp_lookup l WHERE l.workspace_id=r.workspace_id AND l.id=p.source_id AND l.kind='page'
    AND l.value IS NOT NULL AND (p.order_ref IS NULL OR p.order_ref=l.order_id)
    AND (p.state<>'stored' OR l.measured_at>=r.created_at-86400000)
    AND (l.normalized,l.market,l.language,l.device,l.location)=(r.phrase_key,r.market,r.language,r.device,coalesce(r.location,''))
    AND NOT app.in_trash(l.workspace_id,'research.serp',l.id::text)
    AND (way='app' OR EXISTS(SELECT FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
     CROSS JOIN app.installation i WHERE d.workspace_id=l.workspace_id AND d.organization_id=r.organization_id AND d.id=l.order_id
     AND billing.supplier_permitted(d.organization_id,d.workspace_id,i.epoch,d.account_hash,data.discovery_product(d.kind),way,recipient))))
 WHEN p.source_version IS NOT NULL THEN EXISTS(
   SELECT FROM data.visibility_answer a WHERE a.workspace_id=r.workspace_id AND a.answer=p.source_id AND a.version=p.source_version
    AND (p.state<>'stored' OR a.measured_at>=r.created_at-86400000) AND a.provider=p.provider AND a.question=r.phrase AND a.counted_at IS NOT NULL AND a.mentioned IS NOT NULL
    AND EXISTS(SELECT FROM data.document d WHERE d.workspace_id=r.workspace_id AND d.id=a.prompt AND d.kind='prompt'
      AND (d.body->>'text',d.body->>'market',d.body->>'language')=(r.phrase,r.market,r.language))
    AND (way='app' OR billing.visibility_permitted(r.workspace_id,a.answer,way,recipient)))
 ELSE EXISTS(SELECT FROM data.visibility_exploration e WHERE e.workspace_id=r.workspace_id AND e.id=p.source_id
   AND (p.state<>'stored' OR e.finished_at>=r.created_at-86400000) AND e.organization_id=r.organization_id AND e.customer_id=r.customer_id AND (e.prompt_text,e.market,e.language)=(r.phrase,r.market,r.language)
   AND (p.order_ref IS NULL OR p.order_ref=e.id) AND EXISTS(SELECT FROM jsonb_array_elements(e.results) x
     WHERE x->>'provider'=p.provider AND x->>'response' IS NOT NULL)
   AND (way='app' OR NOT billing.visibility_supplied(p.provider))) END
$$;

CREATE FUNCTION data.comparison_visible(r data.content_comparison,exporting boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(r.organization_id=app.config('org')::uuid AND r.removed_at IS NULL AND r.expires_at>billing.now_ms()
  AND data.comparison_scope(r.workspace_id,'read')
  AND EXISTS(SELECT FROM app.workspace s WHERE s.id=r.workspace_id AND s.organization_id=r.organization_id AND s.customer_id=r.customer_id)
  AND NOT app.in_trash(r.workspace_id,'content.comparison',r.id::text)
  AND (app.channel()='app' OR app.grant_allows(r.workspace_id,'research','read'))
  AND jobs.schedule_module_enabled(r.organization_id,'keywords',r.workspace_id)
  AND (app.channel()<>'app' OR app.module_site('keywords',false)=r.workspace_id)
  AND NOT EXISTS(SELECT FROM jobs.content_comparison_part p WHERE p.workspace_id=r.workspace_id AND p.organization_id=r.organization_id
   AND p.comparison_id=r.id AND p.state IN ('stored','ready')
   AND (p.kind<>'answer' OR data.comparison_visibility(r.workspace_id) OR exporting)
   AND data.comparison_source(r,p,CASE WHEN exporting THEN 'export' ELSE app.channel() END,
      CASE WHEN exporting THEN r.customer_id ELSE app.market_recipient(r.workspace_id,app.channel()) END) IS NOT TRUE),false)
$$;

CREATE FUNCTION data.comparison_row(r data.content_comparison,ai boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'number',r.number,'phrase',r.phrase,'market',r.market,'language',r.language,
  'device',r.device,'location',r.location,'assistants',CASE WHEN ai THEN r.assistants ELSE '[]' END,'ownChoice',r.own_choice,
  'method',r.method,'state',r.state,'reason',r.reason,'createdAt',r.created_at,'finishedAt',r.finished_at,'expiresAt',r.expires_at)
$$;

-- Never send a hidden answer, its quotes or the pages known only from its citations.
CREATE FUNCTION data.comparison_pages(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 WITH pages AS (SELECT x FROM jsonb_array_elements(v->'sources') x WHERE x->>'role' IN ('result','own')),
 topics AS (SELECT t||jsonb_build_object('cells',coalesce((SELECT jsonb_agg(c) FROM jsonb_array_elements(t->'cells') c
   WHERE c->>'source' IN (SELECT x->>'id' FROM pages)),'[]')) item FROM jsonb_array_elements(v->'topics') t
   WHERE EXISTS(SELECT FROM jsonb_array_elements(t->'cells') c WHERE c ? 'quote' AND c->>'source' IN (SELECT x->>'id' FROM pages)))
 SELECT v||jsonb_build_object('answers','[]'::jsonb,'sources',coalesce((SELECT jsonb_agg(x) FROM pages),'[]'),
   'topics',coalesce((SELECT jsonb_agg(item) FROM topics),'[]'),'drafts',coalesce((SELECT jsonb_agg(d)
    FROM jsonb_array_elements(v->'drafts') d WHERE d->>'topic' IN (SELECT item->>'id' FROM topics)),'[]'))
$$;

-- Count a shared exploration or an overview on a paid lookup only once.
CREATE FUNCTION data.comparison_cost(r data.content_comparison) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH refs AS (SELECT DISTINCT CASE WHEN provider='google_ai_overview' THEN 'serp' ELSE kind END kind,order_ref
    FROM jobs.content_comparison_part WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id
     AND comparison_id=r.id AND order_ref IS NOT NULL AND state<>'stored'),
 costs AS (SELECT CASE kind
   WHEN 'serp' THEN (SELECT charged_cents FROM data.discovery_task x WHERE x.id=order_ref AND x.workspace_id=r.workspace_id AND x.organization_id=r.organization_id)
   WHEN 'answer' THEN (SELECT charged_cents FROM data.visibility_exploration x WHERE x.id=order_ref AND x.workspace_id=r.workspace_id AND x.organization_id=r.organization_id)
   WHEN 'text' THEN (SELECT charged_cents FROM jobs.company_brief x WHERE x.id=order_ref AND x.workspace_id=r.workspace_id AND x.organization_id=r.organization_id)
  END cents FROM refs)
 SELECT CASE WHEN count(*)=count(cents) AND count(*)>0 THEN sum(cents) END FROM costs
 WHERE app.preferences(r.workspace_id)->>'canBuy'='true' AND (app.channel()='app' OR (app.grant_allows(r.workspace_id,'content','buy')
  AND app.grant_allows(r.workspace_id,'research','buy') AND (r.assistants='[]' OR app.grant_allows(r.workspace_id,'ai_visibility','buy'))))
$$;

CREATE FUNCTION data.comparison_read(w uuid,team uuid,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.content_comparison; ai boolean; exporting boolean:=op IN ('export','exportList');
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.comparison_scope(w,'read') THEN RETURN NULL; END IF;
 ai:=data.comparison_visibility(w);
 IF op='reuse' THEN
  IF NOT ai THEN RETURN '[]'; END IF;
  -- The original measurement, not the most recent reuse, starts the 24-hour window.
  RETURN (WITH measured AS (
    SELECT p.provider,p.source_id,p.source_version,coalesce(a.measured_at,e.finished_at) AS at_ms
    FROM data.content_comparison c JOIN jobs.content_comparison_part p
     ON p.workspace_id=c.workspace_id AND p.organization_id=c.organization_id AND p.comparison_id=c.id
    LEFT JOIN data.visibility_answer a ON p.source_version=a.version AND a.answer=p.source_id AND a.workspace_id=w
    LEFT JOIN data.visibility_exploration e ON p.source_version IS NULL AND e.id=p.source_id AND e.workspace_id=w AND e.organization_id=team
    WHERE c.workspace_id=w AND c.organization_id=team AND c.phrase_key=q->>'phraseKey' AND c.phrase=q->>'phrase'
     AND c.market=q->>'market' AND c.language=q->>'language' AND c.finished_at>billing.now_ms()-86400000
     AND p.current AND p.kind='answer' AND p.provider<>'google_ai_overview' AND (q->'assistants') ? p.provider
     AND p.state IN ('stored','ready') AND data.comparison_visible(c))
   SELECT coalesce(jsonb_agg(jsonb_build_object('provider',provider,'sourceId',source_id,
     'sourceVersion',source_version,'measuredAt',at_ms) ORDER BY provider),'[]')
   FROM (SELECT DISTINCT ON (provider) * FROM measured WHERE at_ms>billing.now_ms()-86400000
     ORDER BY provider,at_ms DESC,source_id) latest);
 END IF;
 IF op IN ('list','exportList') THEN
  RETURN (WITH visible AS MATERIALIZED(SELECT a.number,data.comparison_row(a,ai) AS item FROM data.content_comparison a
    WHERE a.workspace_id=w AND a.organization_id=team AND data.comparison_visible(a,exporting))
   SELECT jsonb_build_object('total',count(*),'visibility',ai,'rows',coalesce((SELECT jsonb_agg(item ORDER BY number DESC)
    FROM (SELECT * FROM visible ORDER BY number DESC LIMIT 25 OFFSET (((q->>'page')::int-1)*25)) page),'[]')) FROM visible);
 END IF;
 SELECT * INTO r FROM data.content_comparison a WHERE a.workspace_id=w AND a.organization_id=team
   AND (a.id=(q->>'id')::uuid OR a.number=(q->>'number')::int);
 IF NOT FOUND OR NOT data.comparison_visible(r,exporting) THEN RETURN NULL; END IF;
 RETURN data.comparison_row(r,ai)||jsonb_build_object('visibility',ai,'own',r.own,'entries',r.entries,
  'result',CASE WHEN ai OR r.assistants='[]' THEN r.result ELSE data.comparison_pages(r.result) END,
  'progress',(SELECT jsonb_build_object('total',count(*),'done',count(*) FILTER(WHERE state IN ('ready','failed','skipped')))
    FROM jobs.content_comparison_page WHERE comparison_id=r.id AND workspace_id=w AND organization_id=team AND (ai OR role<>'cited')),
  'parts',coalesce((SELECT jsonb_agg(jsonb_build_object('operationId',operation_id,'kind',kind,'provider',provider,
   'state',state,'reason',reason) ORDER BY kind,provider) FROM jobs.content_comparison_part
   WHERE comparison_id=r.id AND workspace_id=w AND organization_id=team AND current AND (ai OR kind<>'answer')),'[]'),
  'chargedCents',CASE WHEN NOT exporting AND (ai OR r.assistants='[]') THEN data.comparison_cost(r) END);
END $$;

CREATE FUNCTION data.comparison_change(w uuid,team uuid,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.content_comparison; answer jsonb;
BEGIN
 PERFORM app.lock_module(w,'content');
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.comparison_scope(w,CASE WHEN op='remove' THEN 'delete' ELSE 'write' END)
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.content_comparison WHERE workspace_id=w AND organization_id=team AND id=(q->>'id')::uuid FOR UPDATE;
 IF NOT FOUND OR r.removed_at IS NOT NULL OR r.expires_at<=billing.now_ms() THEN RAISE SQLSTATE 'CF404'; END IF;
 IF op='remove' THEN
  answer:=app.trash_put(w,NULL,'content.comparison',r.id::text);
  IF answer->>'error'='not_found' THEN RAISE SQLSTATE 'CF404'; END IF;
  IF answer IS NULL OR answer ? 'error' THEN RAISE SQLSTATE 'CF410'; END IF;
  RETURN '{"removed":true}';
 END IF;
 IF NOT data.comparison_visible(r) THEN RAISE SQLSTATE 'CF404'; END IF;
 IF op='stop' THEN
  UPDATE data.content_comparison SET state='stopped',reason='stopped',finished_at=billing.now_ms(),lease_until=NULL,generation=gen_random_uuid()
   WHERE id=r.id AND workspace_id=w AND organization_id=team AND finished_at IS NULL;
 ELSIF op='fill' THEN
  IF r.finished_at IS NULL OR r.result IS NULL THEN RAISE SQLSTATE 'CF410'; END IF;
  IF EXISTS(SELECT FROM jsonb_object_keys(q->'entries') k WHERE NOT EXISTS(
    SELECT FROM jsonb_array_elements((CASE WHEN r.assistants='[]' OR data.comparison_visibility(w)
      THEN r.result ELSE data.comparison_pages(r.result) END)->'drafts') d,jsonb_array_elements(d->'parts') p WHERE p->>'gap'=k))
   THEN RAISE SQLSTATE 'CF400'; END IF;
  UPDATE data.content_comparison SET entries=q->'entries' WHERE id=r.id AND workspace_id=w AND organization_id=team;
 ELSE RAISE SQLSTATE 'CF400'; END IF;
 PERFORM app.changed(w);
 RETURN data.comparison_read(w,team,'read',q);
END $$;

CREATE FUNCTION data.comparison_find(w uuid,item text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.phrase FROM data.content_comparison r WHERE r.workspace_id=w AND r.id=data.trash_uuid(item)
 AND r.organization_id=app.config('org')::uuid AND r.expires_at>billing.now_ms()
 AND (data.comparison_scope(w,'delete') OR (r.removed_at IS NOT NULL AND data.comparison_scope(w,'write')))
$$;
CREATE FUNCTION data.comparison_park(w uuid,item text) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.content_comparison SET removed_at=billing.now_ms(),generation=gen_random_uuid(),lease_until=NULL,
  reason=CASE WHEN finished_at IS NULL THEN 'stopped' ELSE reason END,state=CASE WHEN finished_at IS NULL THEN 'stopped' ELSE state END,
  finished_at=coalesce(finished_at,billing.now_ms())
 WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND id=data.trash_uuid(item);
 RETURN NULL;
END $$;
CREATE FUNCTION data.comparison_unpark(w uuid,item text) RETURNS text LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.content_comparison SET removed_at=NULL WHERE workspace_id=w AND organization_id=app.config('org')::uuid
   AND id=data.trash_uuid(item) AND expires_at>billing.now_ms() RETURNING NULL::text
$$;
CREATE FUNCTION data.comparison_erase(w uuid,item text) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.content_comparison WHERE workspace_id=w AND id=data.trash_uuid(item) AND removed_at IS NOT NULL
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('content.comparison','site','content','data.comparison_find','data.comparison_erase','data.comparison_park','data.comparison_unpark');

CREATE FUNCTION jobs.comparison_job(r data.content_comparison) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'workspaceId',r.workspace_id,'organizationId',r.organization_id,'generation',r.generation,'epoch',r.epoch)
$$;

-- References, never price or payment state. The calling purchase owns the transaction.
CREATE FUNCTION jobs.comparison_parts(r data.content_comparison,q jsonb,digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; p jobs.content_comparison_part; w uuid:=r.workspace_id;
BEGIN
 FOR v IN SELECT * FROM jsonb_array_elements(q->'parts') LOOP
  IF v->>'state' NOT IN ('stored','waiting','skipped') OR v->>'kind' NOT IN ('serp','answer','text')
   OR (v->>'kind'='answer' AND NOT r.assistants ? (v->>'provider')) THEN RAISE SQLSTATE 'CF400'; END IF;
  UPDATE jobs.content_comparison_part SET current=false WHERE comparison_id=r.id AND workspace_id=w
    AND organization_id=r.organization_id AND kind=v->>'kind' AND provider IS NOT DISTINCT FROM v->>'provider' AND current;
  INSERT INTO jobs.content_comparison_part(workspace_id,organization_id,comparison_id,operation_id,request,input_hash,actor,
    kind,provider,order_ref,source_id,source_version,state,reason)
  VALUES(w,r.organization_id,r.id,(v->>'operationId')::uuid,(q->>'request')::uuid,digest,r.actor,
    v->>'kind',v->>'provider',(v->>'orderRef')::uuid,(v->>'sourceId')::uuid,(v->>'sourceVersion')::int,v->>'state',v->>'reason')
  RETURNING * INTO p;
  IF (p.state='waiting')<>(p.order_ref IS NOT NULL) OR (p.state<>'stored' AND p.source_id IS NOT NULL)
     OR (p.source_version IS NOT NULL AND (p.kind<>'answer' OR p.source_id IS NULL))
    THEN RAISE SQLSTATE 'CF400'; END IF;
  IF p.state='waiting' AND NOT (CASE
    WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN EXISTS(SELECT FROM data.discovery_task x
      WHERE x.workspace_id=w AND x.organization_id=r.organization_id AND x.customer_id=r.customer_id AND x.id=p.order_ref
        AND x.kind='serps' AND x.actor=r.actor AND x.accepted_at IS NOT NULL)
    WHEN p.kind='answer' THEN EXISTS(SELECT FROM data.visibility_exploration x WHERE x.workspace_id=w AND x.organization_id=r.organization_id
      AND x.customer_id=r.customer_id AND x.id=p.order_ref AND x.actor=r.actor AND x.prompt_text=r.phrase
      AND x.market=r.market AND x.language=r.language AND x.providers @> jsonb_build_array(jsonb_build_object('provider',p.provider)))
    ELSE EXISTS(SELECT FROM jobs.company_brief x WHERE x.workspace_id=w AND x.organization_id=r.organization_id AND x.customer_id=r.customer_id
      AND x.id=p.order_ref AND x.actor=r.actor AND x.source='comparison' AND x.settled_at IS NULL) END)
    THEN RAISE SQLSTATE 'CF404'; END IF;
  IF p.state='stored' AND data.comparison_source(r,p,app.channel(),app.market_recipient(w,app.channel())) IS NOT TRUE
    THEN RAISE SQLSTATE 'CF404'; END IF;
 END LOOP;
 IF (SELECT count(*) FILTER(WHERE kind='serp')<>1 OR count(*) FILTER(WHERE kind='answer')<>jsonb_array_length(r.assistants)
    OR count(*) FILTER(WHERE kind='text')>1 FROM jobs.content_comparison_part WHERE workspace_id=w AND organization_id=r.organization_id
    AND comparison_id=r.id AND current) THEN RAISE SQLSTATE 'CF400'; END IF;
 IF EXISTS(SELECT FROM jobs.content_comparison_part o JOIN jobs.content_comparison_part s
    ON s.workspace_id=o.workspace_id AND s.comparison_id=o.comparison_id AND s.current AND s.kind='serp'
   WHERE o.workspace_id=w AND o.organization_id=r.organization_id AND o.comparison_id=r.id AND o.current
    AND o.provider='google_ai_overview' AND (s.order_ref,s.source_id) IS DISTINCT FROM (o.order_ref,o.source_id))
  THEN RAISE SQLSTATE 'CF400'; END IF;
END $$;

CREATE FUNCTION jobs.comparison_admit(w uuid,team uuid,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.content_comparison; a jsonb:=q->'action'; client uuid; token uuid; who text:=app.config('actor');
 t bigint:=billing.now_ms(); req uuid:=(q->>'request')::uuid; digest text:=data.data_fingerprint(q-'parts');
 old jobs.content_comparison_part; buyer text; uses_ai boolean;
BEGIN
 PERFORM app.lock_module(w,'content');
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.comparison_scope(w,'buy')
   OR jobs.schedule_module_enabled(team,'keywords',w) IS NOT TRUE
   OR (app.channel()='app' AND app.module_site('keywords',false) IS DISTINCT FROM w) THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id INTO STRICT client FROM app.workspace WHERE id=w AND organization_id=team FOR UPDATE;
 SELECT grant_id INTO token FROM app.connected_customer();
 IF app.channel()<>'app' AND (token IS NULL OR NOT app.grant_allows(w,'research','read')) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO old FROM jobs.content_comparison_part WHERE workspace_id=w AND organization_id=team AND request=req LIMIT 1;
 IF FOUND THEN
  IF old.actor<>who OR old.input_hash<>digest THEN RAISE SQLSTATE 'CF410'; END IF;
  SELECT * INTO r FROM data.content_comparison WHERE workspace_id=w AND organization_id=team AND id=old.comparison_id;
  IF NOT FOUND OR NOT data.comparison_visible(r) THEN RAISE SQLSTATE 'CF404'; END IF;
  RETURN jsonb_build_object('id',r.id,'job',NULL);
 END IF;
 IF (SELECT count(*) FROM data.content_comparison WHERE workspace_id=w AND organization_id=team AND finished_at IS NULL)>=3
  THEN RAISE SQLSTATE 'CF409'; END IF;
 buyer:=coalesce(app.session_digest(),(SELECT encode(sha256(convert_to(i.binding,'UTF8')),'hex') FROM app.identity() i));
 IF a->>'action'='start' THEN
  INSERT INTO data.content_comparison(workspace_id,organization_id,customer_id,number,request,created_by,actor,stamp,buyer_hash,
   grant_id,epoch,generation,started_at,phrase,phrase_key,market,language,device,location,assistants,own_choice,state,method,created_at,expires_at)
  VALUES(w,team,client,app.next_number(w,'comparison'),req,who,who,app.config('stamp'),buyer,token,app.config('epoch')::uuid,
   gen_random_uuid(),t,a->>'phrase',q->>'phraseKey',a->>'market',a->>'language',a->>'device',a->>'location',a->'assistants',
   a->>'ownChoice','queued',q->>'method',t,t+7776000000) RETURNING * INTO r;
 ELSIF a->>'action' IN ('retry','own') THEN
  SELECT * INTO r FROM data.content_comparison WHERE id=(a->>'id')::uuid AND workspace_id=w AND organization_id=team FOR UPDATE;
  IF NOT FOUND OR NOT data.comparison_visible(r) THEN RAISE SQLSTATE 'CF404'; END IF;
  IF r.finished_at IS NULL OR jobs.comparison_pending(r) THEN RAISE SQLSTATE 'CF410'; END IF;
  IF a->>'action'='retry' AND NOT EXISTS(SELECT FROM jobs.content_comparison_part p WHERE p.workspace_id=w AND p.organization_id=team
   AND p.comparison_id=r.id AND p.current AND p.operation_id=(a->>'part')::uuid AND p.kind='answer' AND p.state='failed'
   AND EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x WHERE x->>'kind'='answer' AND x->>'provider'=p.provider))
   THEN RAISE SQLSTATE 'CF410'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x WHERE x->>'kind'<>'text'
    AND (a->>'action'='own' OR x->>'kind'<>'answer' OR x->>'provider'='google_ai_overview'))
    OR (SELECT count(*) FROM jsonb_array_elements(q->'parts') x WHERE x->>'kind'='answer')>1
   THEN RAISE SQLSTATE 'CF400'; END IF;
  IF a->>'action'='own' THEN
   DELETE FROM jobs.content_comparison_page WHERE comparison_id=r.id AND workspace_id=w AND organization_id=team AND role='own';
  END IF;
  UPDATE data.content_comparison SET state='queued',reason=NULL,finished_at=NULL,method=q->>'method',
    own_choice=coalesce(a->>'url',own_choice),own=CASE WHEN a->>'action'='own' THEN NULL ELSE own END,
    started_at=t,lease_until=NULL,generation=gen_random_uuid(),actor=who,stamp=app.config('stamp'),buyer_hash=buyer,
    grant_id=token,epoch=app.config('epoch')::uuid WHERE workspace_id=w AND organization_id=team AND id=r.id RETURNING * INTO r;
 ELSE RAISE SQLSTATE 'CF400'; END IF;
 uses_ai:=r.assistants<>'[]';
 IF uses_ai AND NOT data.comparison_visibility(w) THEN RAISE insufficient_privilege; END IF;
 IF token IS NOT NULL AND EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x WHERE x->>'state'='waiting'
    AND NOT app.grant_allows(w,CASE WHEN x->>'kind'='serp' OR x->>'provider'='google_ai_overview' THEN 'research'
      WHEN x->>'kind'='answer' THEN 'ai_visibility' ELSE 'content' END,'buy')) THEN RAISE insufficient_privilege; END IF;
 IF coalesce(jsonb_array_length(q->'parts'),0) NOT BETWEEN 1 AND 8
    OR EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x GROUP BY x->>'kind',x->>'provider' HAVING count(*)>1) THEN RAISE SQLSTATE 'CF400'; END IF;
 PERFORM jobs.comparison_parts(r,q,digest);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('id',r.id,'job',jobs.comparison_job(r));
END $$;

-- A comparison text order cannot commit without its own admitted run.
CREATE FUNCTION jobs.comparison_reserved() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.content_comparison_part p JOIN data.content_comparison r
  ON r.id=p.comparison_id AND r.workspace_id=p.workspace_id AND r.organization_id=p.organization_id
  WHERE p.order_ref=NEW.id AND p.kind='text' AND p.current AND p.state='waiting' AND p.actor=NEW.actor
   AND p.workspace_id=NEW.workspace_id AND p.organization_id=NEW.organization_id AND r.customer_id=NEW.customer_id
   AND r.epoch=app.config('epoch')::uuid AND r.actor=NEW.actor AND r.method='model' AND r.finished_at IS NULL)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER comparison_reserved AFTER INSERT ON jobs.company_brief DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (NEW.source='comparison') EXECUTE FUNCTION jobs.comparison_reserved();

CREATE FUNCTION jobs.comparison_allowed(r data.content_comparison) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=r.workspace_id; way text:='app'; ai boolean:=r.assistants<>'[]';
BEGIN
 IF r.removed_at IS NOT NULL OR r.finished_at IS NOT NULL OR r.expires_at<=billing.now_ms()
  OR r.epoch IS DISTINCT FROM app.config('epoch')::uuid OR app.ready() IS NOT TRUE OR app.closure_state(w) IS NOT NULL
  OR app.account_open(r.actor) IS NOT TRUE OR app.person_closure(r.actor) IS NOT NULL OR app.closed_to(w,r.actor)
  OR jobs.buyer_signed_off(r.actor,r.buyer_hash,r.started_at)
  OR NOT EXISTS(SELECT FROM app.authority(r.actor,w) x WHERE x.site=w AND x.org=r.organization_id
    AND x.customer=r.customer_id AND x.writable AND x.stamp=r.stamp)
  OR jobs.schedule_module_enabled(r.organization_id,'content',w) IS NOT TRUE
  OR jobs.schedule_module_enabled(r.organization_id,'keywords',w) IS NOT TRUE
  OR (ai AND jobs.schedule_module_enabled(r.organization_id,'visibility',w) IS NOT TRUE)
  OR app.in_trash(w,'content.comparison',r.id::text) THEN RETURN false; END IF;
 IF r.grant_id IS NOT NULL THEN
  SELECT g.kind INTO way FROM app.access_grant g JOIN app.grant_site s ON s.grant_id=g.id AND s.workspace_id=w
   WHERE g.id=r.grant_id AND g.user_id=r.actor AND g.organization_id=r.organization_id AND g.customer_id=r.customer_id
    AND app.live_grant(g) AND app.grant_owner(g)
    AND NOT EXISTS(SELECT FROM (VALUES ('content','read'),('content','buy'),('research','read'),('ai_visibility','read')) n(area,need)
      WHERE (ai OR n.area<>'ai_visibility') AND NOT EXISTS(SELECT FROM app.grant_right h
        WHERE h.grant_id=g.id AND h.area=n.area AND h.need=n.need)) FOR SHARE OF g;
  IF NOT FOUND OR EXISTS(SELECT FROM jobs.content_comparison_part p
    WHERE p.workspace_id=w AND p.organization_id=r.organization_id AND p.comparison_id=r.id AND p.current
      AND p.order_ref IS NOT NULL AND NOT EXISTS(SELECT FROM app.grant_right h WHERE h.grant_id=r.grant_id AND h.need='buy'
        AND h.area=CASE WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN 'research'
          WHEN p.kind='answer' THEN 'ai_visibility' ELSE 'content' END)) THEN RETURN false; END IF;
 END IF;
 RETURN NOT EXISTS(SELECT FROM jobs.content_comparison_part p WHERE p.workspace_id=w AND p.organization_id=r.organization_id
  AND p.comparison_id=r.id AND p.state IN ('stored','ready')
  AND data.comparison_source(r,p,way,r.grant_id) IS NOT TRUE);
END $$;

CREATE FUNCTION jobs.comparison_measurement(r data.content_comparison,p jobs.content_comparison_part) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p.state IN ('stored','ready') THEN CASE
  WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN
   (SELECT jsonb_build_object('at',l.measured_at,'value',l.value) FROM data.serp_lookup l WHERE l.workspace_id=r.workspace_id AND l.id=p.source_id)
  WHEN p.kind='answer' AND p.source_version IS NOT NULL THEN
   (SELECT jsonb_build_object('at',a.measured_at,'value',d.body) FROM data.visibility_answer a JOIN data.document d
    ON d.workspace_id=a.workspace_id AND d.id=a.answer AND d.kind='answer'
    WHERE a.workspace_id=r.workspace_id AND a.answer=p.source_id AND a.version=p.source_version)
  WHEN p.kind='answer' THEN (SELECT jsonb_build_object('at',e.finished_at,'value',jsonb_build_object('response',x->'response',
     'citations',x->'citations','sources',x->'sources','followUps',x->'followUps')) FROM data.visibility_exploration e,
     jsonb_array_elements(e.results) x WHERE e.workspace_id=r.workspace_id AND e.organization_id=r.organization_id
     AND e.id=p.source_id AND x->>'provider'=p.provider LIMIT 1) END END
$$;

CREATE FUNCTION jobs.comparison_inputs(r data.content_comparison) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('run',data.comparison_row(r,true),'startedAt',r.started_at,'own',r.own,'result',r.result,
  'parts',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',kind,'provider',provider,'operationId',operation_id,'orderRef',order_ref,
    'measurement',jobs.comparison_measurement(r,p),'sourceId',source_id,'sourceVersion',source_version,'state',state,'reason',reason) ORDER BY kind,provider)
   FROM jobs.content_comparison_part p WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id AND comparison_id=r.id AND current),'[]'),
  'pages',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'url',url,'urlKey',url_key,'host',host,'role',role,'place',place,
    'state',state,'attempts',attempts,'leaseUntil',lease_until,'reason',reason,'whole',whole,'facts',facts,'readAt',read_at,
    'passages',CASE WHEN read_at>billing.now_ms()-86400000 THEN passages END) ORDER BY place,id)
   FROM jobs.content_comparison_page WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id AND comparison_id=r.id),'[]'))
$$;

CREATE FUNCTION jobs.comparison_pages(r data.content_comparison,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=r.workspace_id; t bigint:=billing.now_ms(); p jobs.content_comparison_page; n int;
BEGIN
 IF op='pages' THEN
  PERFORM pg_advisory_xact_lock(hashtext('cf.comparison'),hashtext(r.organization_id::text));
  IF EXISTS(SELECT FROM jsonb_array_elements(q->'pages') x JOIN app.workspace s ON s.id=w
    WHERE NOT data.on_host(x->>'host',(x->>'url')||'/') OR (x->>'role'='own' AND NOT data.on_host(s.domain,(x->>'url')||'/')
      AND NOT data.on_host(split_part(s.origin,'/',3),(x->>'url')||'/'))) THEN RAISE SQLSTATE 'CF400'; END IF;
  INSERT INTO jobs.content_comparison_page(workspace_id,organization_id,comparison_id,url,url_key,host,role,place,state)
   SELECT w,r.organization_id,r.id,x->>'url',x->>'urlKey',x->>'host',x->>'role',(x->>'place')::integer,'waiting'
   FROM jsonb_array_elements(q->'pages') x ON CONFLICT (comparison_id,url_key) DO NOTHING;
  IF EXISTS(SELECT FROM jobs.content_comparison_page WHERE workspace_id=w AND organization_id=r.organization_id AND comparison_id=r.id
    GROUP BY role HAVING count(*)>CASE role WHEN 'own' THEN 3 WHEN 'result' THEN 10 ELSE 6 END)
    OR (SELECT sum(data.compared_pages(s.id,t-86400000)) FROM app.workspace s WHERE s.organization_id=r.organization_id)>1000
   THEN RAISE SQLSTATE 'CF409'; END IF;
  RETURN 'true';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.link_check'));
 t:=billing.now_ms();
 SELECT * INTO p FROM jobs.content_comparison_page WHERE workspace_id=w AND organization_id=r.organization_id
   AND comparison_id=r.id AND id=(q->>'id')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op='take' THEN
  IF p.state NOT IN ('waiting','reading') OR p.lease_until>t OR p.attempts>=3 OR NOT data.host_rests(p.host,t)
   OR (SELECT count(*) FROM jobs.content_comparison_page WHERE workspace_id=w AND comparison_id=r.id AND state='reading' AND lease_until>t)>=5
   THEN RETURN NULL; END IF;
  UPDATE jobs.content_comparison_page SET state='reading',lease_until=t+60000,attempts=attempts+1,reason=NULL
   WHERE id=p.id AND comparison_id=r.id AND workspace_id=w AND organization_id=r.organization_id RETURNING attempts INTO n;
  RETURN to_jsonb(n);
 END IF;
 IF p.state<>'reading' OR p.lease_until<=t OR p.attempts IS DISTINCT FROM (q->>'attempt')::int THEN RETURN NULL; END IF;
 IF op='save' THEN
  UPDATE jobs.content_comparison_page SET state=q->>'state',lease_until=NULL,read_at=t,reason=q->>'reason',
    whole=(q->>'whole')::boolean,facts=nullif(q->'facts','null'),passages=nullif(q->'passages','null')
   WHERE id=p.id AND comparison_id=r.id AND workspace_id=w AND organization_id=r.organization_id;
 END IF;
 RETURN 'true';
END $$;

CREATE FUNCTION jobs.comparison_work(j jsonb,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.content_comparison; w uuid:=(j->>'workspaceId')::uuid; t bigint; stage text:=q->>'state';
 p jobs.content_comparison_part; why text:=q->>'reason'; answer jsonb; requested text:=op;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.content_comparison WHERE workspace_id=w AND id=(j->>'id')::uuid
   AND organization_id=(j->>'organizationId')::uuid AND generation=(j->>'generation')::uuid
   AND epoch=(j->>'epoch')::uuid AND epoch=app.config('epoch')::uuid AND finished_at IS NULL FOR UPDATE;
 t:=billing.now_ms();
 IF NOT FOUND OR (op='claim' AND r.lease_until>t) OR (op NOT IN ('claim','fail') AND coalesce(r.lease_until,0)<=t) THEN RETURN NULL; END IF;
 IF op='fail' THEN stage:='failed'; END IF;
 IF t>=r.started_at+1800000 THEN stage:='failed'; why:='timeout'; op:='fail';
 ELSIF NOT jobs.comparison_allowed(r) THEN stage:='stopped'; why:='stopped'; op:='fail'; END IF;
 IF op='claim' THEN
  UPDATE jobs.content_comparison_page SET state='failed',reason='timeout',lease_until=NULL,read_at=t
   WHERE workspace_id=w AND organization_id=r.organization_id AND comparison_id=r.id AND state='reading' AND lease_until<=t AND attempts=3;
  UPDATE data.content_comparison SET lease_until=t+60000 WHERE workspace_id=w AND organization_id=r.organization_id AND id=r.id;
  RETURN jobs.comparison_inputs(r);
 ELSIF op IN ('pages','take','permit','save') AND r.state='reading' THEN
  RETURN jobs.comparison_pages(r,op,q);
 ELSIF op='model' AND r.state='matching' AND r.method='model' THEN
  RETURN to_jsonb(EXISTS(SELECT FROM jobs.content_comparison_part x JOIN jobs.company_brief b ON b.id=x.order_ref
    AND b.organization_id=r.organization_id AND b.workspace_id=w AND b.customer_id=r.customer_id AND b.actor=r.actor
   WHERE x.workspace_id=w AND x.organization_id=r.organization_id AND x.comparison_id=r.id AND x.current AND x.kind='text'
    AND x.operation_id=(q->>'operationId')::uuid AND x.state='waiting' AND b.source='comparison' AND b.settled_at IS NULL
    AND jobs.company_brief_current(b.id) AND jobs.agent_may_send('brief',b.id)));
 ELSIF op='part' THEN
  UPDATE jobs.content_comparison_part SET state=stage,reason=why,source_id=(q->>'sourceId')::uuid,source_version=(q->>'sourceVersion')::int
   WHERE workspace_id=w AND organization_id=r.organization_id AND comparison_id=r.id AND operation_id=(q->>'operationId')::uuid
    AND current AND state IN ('waiting','unknown') AND stage IN ('ready','failed','skipped','unknown')
    AND (state<>'unknown' OR stage IN ('ready','failed','unknown')) RETURNING * INTO p;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT jobs.comparison_allowed(r) THEN RAISE insufficient_privilege; END IF;
  RETURN 'true';
 ELSIF op='next' AND (stage=r.state OR (r.state,stage) IN (('queued','asking'),('asking','reading'),('reading','matching'))) THEN
  UPDATE data.content_comparison SET state=stage,generation=gen_random_uuid(),lease_until=NULL,
   own=coalesce(q->'own',own),result=coalesce(q->'result',result)
   WHERE workspace_id=w AND organization_id=r.organization_id AND id=r.id RETURNING * INTO r;
  answer:=jobs.comparison_job(r);
 ELSIF (op='finish' AND stage IN ('ready','partial','failed','stopped')) OR op='fail' THEN
  UPDATE data.content_comparison SET state=coalesce(stage,'failed'),reason=why,finished_at=t,lease_until=NULL,
   method=CASE WHEN op='finish' THEN coalesce(q->>'method',method) ELSE method END,
   result=CASE WHEN op='finish' THEN coalesce(q->'result',result) ELSE result END,
   own=CASE WHEN op='finish' THEN coalesce(q#>'{result,own}',own) ELSE own END
   WHERE workspace_id=w AND organization_id=r.organization_id AND id=r.id;
  answer:=CASE WHEN requested=op THEN 'true'::jsonb END;
 ELSE RAISE SQLSTATE 'CF400'; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN answer;
END $$;

CREATE FUNCTION jobs.comparison_maintenance() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE data.content_comparison SET state='failed',reason='timeout',finished_at=t,lease_until=NULL
  WHERE finished_at IS NULL AND started_at<=t-1800000;
 UPDATE jobs.content_comparison_page SET passages=NULL WHERE read_at<=t-86400000 AND passages IS NOT NULL;
 DELETE FROM app.trash_entry e USING data.content_comparison r WHERE r.expires_at<=t AND e.kind='content.comparison'
  AND e.workspace_id=r.workspace_id AND e.item=r.id::text;
 DELETE FROM data.content_comparison WHERE expires_at<=t;
END $$;

CREATE FUNCTION data.comparison_candidates(w uuid) RETURNS TABLE(run_id uuid,ref text,at_ms bigint,finding jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id,data.data_fingerprint(jsonb_build_array('comparison',w,r.id,t->>'id')),r.finished_at,
   jsonb_build_object('source','comparison','number',r.number,'topic',t->>'id','question',t->>'question','url',r.result#>>'{own,url}')
 FROM data.content_comparison r CROSS JOIN LATERAL jsonb_array_elements(r.result->'topics') t
 WHERE r.workspace_id=w AND r.state IN ('ready','partial','stopped') AND data.comparison_visible(r)
  AND (app.channel()='app' OR app.grant_allows(w,'actions','read'))
  AND (r.assistants='[]' OR data.comparison_visibility(w))
  AND EXISTS(SELECT FROM jsonb_array_elements(r.result->'drafts') d WHERE d->>'topic'=t->>'id'
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(d->'parts') x WHERE x ? 'gap' AND nullif(btrim(r.entries->>(x->>'gap')),'') IS NULL))
$$;

CREATE FUNCTION data.comparison_task(w uuid,team uuid,run uuid,topic text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.comparison_scope(w,'write')
  OR (app.channel()<>'app' AND NOT app.grant_allows(w,'actions','write')) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT ref FROM data.comparison_candidates(w) WHERE run_id=run AND finding->>'topic'=topic);
END $$;

DO $$
DECLARE r record; body text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('app.handover_blocks(app.workspace,uuid)',$a$OR jobs.study_blocks(s.id)$a$,
  $b$OR jobs.comparison_blocks(s.id) OR jobs.study_blocks(s.id)$b$),
 ('app.customer_context(uuid,text,integer,uuid,uuid)',$a$AND jobs.study_blocks(w)$a$,
  $b$AND (jobs.comparison_blocks(w) OR jobs.study_blocks(w))$b$),
 ('app.empty_domain_data(app.workspace)',$a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,
  $b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
     AND NOT EXISTS(SELECT FROM data.content_comparison WHERE workspace_id=s.id)
     AND NOT EXISTS(SELECT FROM jobs.content_comparison_page WHERE workspace_id=s.id)
     AND NOT EXISTS(SELECT FROM jobs.content_comparison_part WHERE workspace_id=s.id)$b$),
 ('data.host_rests(text,bigint)',$a$FROM (SELECT regexp_replace(name,$a$,
  $b$AND NOT EXISTS(SELECT FROM jobs.content_comparison_page y WHERE y.host IN (b.bare,'www.'||b.bare)
     AND (y.read_at>at_ms-5000 OR y.lease_until>at_ms))
    FROM (SELECT regexp_replace(name,$b$),
 ('data.compared_pages(uuid,bigint)',$a$WHERE c.workspace_id=w AND c.created_at>since)$a$,
  $b$WHERE c.workspace_id=w AND c.created_at>since)
    +(SELECT count(*) FROM jobs.content_comparison_page p JOIN data.content_comparison r ON r.id=p.comparison_id
      WHERE p.workspace_id=w AND r.workspace_id=w AND r.started_at>since)$b$),
 ('data.task_origin(uuid,uuid)',$a$WHEN 'study' THEN 'competitors'$a$,$b$WHEN 'comparison' THEN 'comparison' WHEN 'study' THEN 'competitors'$b$),
 ('data.data_feature(text)',$a$WHEN 'study' THEN 'keywords'$a$,$b$WHEN 'comparison' THEN 'content' WHEN 'study' THEN 'keywords'$b$),
 ('data.data_candidates(uuid,text,bigint)',$a$(SELECT 'ranking',data.data_fingerprint$a$,
  $b$SELECT 'comparison'::text,c.ref,NULL::uuid,NULL::uuid,c.at_ms,c.finding FROM data.comparison_candidates(w) c
   WHERE octet_length(c.finding::text)<=4096 AND data.expiry(c.at_ms)>moment
   UNION ALL (SELECT 'ranking',data.data_fingerprint$b$),
 ('data.finding_shared(uuid,text,uuid,uuid,bigint)',$a$WHEN kind='ranking'$a$,
  $b$WHEN kind='comparison' THEN app.grant_allows(w,'content','read') AND app.grant_allows(w,'actions','read') WHEN kind='ranking'$b$),
 ('data.data_proof(data.data_evidence)',$a$WHEN e.id IS NULL THEN NULL$a$,
  $b$WHEN e.id IS NULL THEN NULL WHEN e.source='comparison' AND NOT EXISTS(
    SELECT FROM data.comparison_candidates(e.workspace_id) c WHERE c.finding=e.snapshot)
    THEN jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','withheld')$b$),
 ('jobs.brief_module(text)',$a$WHEN 'review' THEN 'keywords'$a$,$b$WHEN 'comparison' THEN 'content' WHEN 'review' THEN 'keywords'$b$),
 ('jobs.brief_tool(text)',$a$WHEN 'analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'comparison' THEN 'contentComparison' WHEN 'analysis' THEN 'websiteAnalysis'$b$),
 ('jobs.brief_words(text)',$a$WHEN 'answer_lab' THEN$a$,$b$WHEN 'comparison' THEN 'Content-Vergleich Content comparison' WHEN 'answer_lab' THEN$b$),
 ('jobs.brief_shown(uuid,text)',$a$WHEN 'study' THEN$a$,$b$WHEN 'comparison' THEN jobs.run_shown(w,'content') WHEN 'study' THEN$b$),
 ('jobs.company_brief_paid(uuid)',$a$WHERE b.source<>'study'$a$,$b$WHERE b.source<>'comparison' AND b.source<>'study'$b$),
 ('jobs.note_agent_order()',$a$IF NEW.workspace_id IS DISTINCT FROM o.workspace_id THEN$a$,
  $b$IF origin='brief' AND ((o.kind='content.comparison') IS DISTINCT FROM (to_jsonb(NEW)->>'source'='comparison'))
   THEN RAISE insufficient_privilege; END IF;
  IF NEW.workspace_id IS DISTINCT FROM o.workspace_id THEN$b$),
 ('jobs.run_area(text,text)',$a$WHEN 'studyWording' THEN 'competitors'$a$,$b$WHEN 'contentComparison' THEN 'content' WHEN 'studyWording' THEN 'competitors'$b$),
 ('jobs.connect_text_offer(uuid,text)',$a$connect_text_offer.origin IN ('review','stored','address','document')$a$,
  $b$connect_text_offer.origin IN ('review','stored','address','document','comparison')$b$),
 ('jobs.connect_text_offer(uuid,text)',$a$CASE WHEN connect_text_offer.origin='review'$a$,
  $b$CASE WHEN connect_text_offer.origin='comparison' THEN 'content' WHEN connect_text_offer.origin='review'$b$),
 ('billing.operator_ai_receipts(bigint,bigint)',$a$WHEN b.source='study' THEN 'studyWording'$a$,
  $b$WHEN b.source='comparison' THEN 'contentComparison' WHEN b.source='study' THEN 'studyWording'$b$),
 ('billing.operator_totals(bigint,bigint,boolean)',$a$WHEN 'study' THEN 'studyWording'$a$,
  $b$WHEN 'comparison' THEN 'contentComparison' WHEN 'study' THEN 'studyWording'$b$),
 ('billing.booking_job(uuid,text,uuid)',$a$WHEN 'answer_lab' THEN 'answer_lab'$a$,
  $b$WHEN 'comparison' THEN 'comparison' WHEN 'answer_lab' THEN 'answer_lab'$b$),
 ('billing.monthly_usage(uuid,uuid,text)',$a$WHEN 'answer_lab' THEN j.purpose$a$,
  $b$WHEN 'comparison' THEN j.purpose WHEN 'answer_lab' THEN j.purpose$b$),
 ('billing.monthly_usage(uuid,uuid,text)',$a$WHEN 'answer_lab' THEN 'answerLab'$a$,
  $b$WHEN 'comparison' THEN 'contentComparison' WHEN 'answer_lab' THEN 'answerLab'$b$)
 ) changes(routine,marker,replacement) LOOP
  body:=pg_get_functiondef(r.routine::regprocedure);
  IF cardinality(string_to_array(body,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
  EXECUTE replace(body,r.marker,r.replacement);
 END LOOP;
END $$;

DO $$
DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace IN ('jobs'::regnamespace,'data'::regnamespace)
  AND starts_with(p.proname,'comparison_') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker,cf_auth',fn);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.comparison_read(uuid,uuid,text,jsonb),data.comparison_change(uuid,uuid,text,jsonb),
 data.comparison_task(uuid,uuid,uuid,text),jobs.comparison_admit(uuid,uuid,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.comparison_work(jsonb,text,jsonb),jobs.comparison_maintenance() TO cf_worker;

