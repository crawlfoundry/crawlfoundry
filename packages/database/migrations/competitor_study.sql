CREATE TABLE jobs.competitor_study(
 "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
 "workspace_id" uuid NOT NULL,
 "organization_id" uuid NOT NULL,
 "customer_id" uuid NOT NULL,
 "actor" text NOT NULL,
 "grant_id" uuid,
 "epoch" uuid NOT NULL,
 "stamp" text NOT NULL,
 "generation" uuid NOT NULL,
 "request_id" uuid NOT NULL,
 "input_hash" text NOT NULL,
 "host" text NOT NULL,
 "scope" jsonb NOT NULL,
 "number" bigint NOT NULL,
 "source_refs" jsonb NOT NULL,
 "version" integer NOT NULL DEFAULT 1,
 "previous_id" uuid,
 "automatic" boolean NOT NULL DEFAULT false,
 "state" text NOT NULL,
 "reason" text,
 "planned" integer NOT NULL DEFAULT 0,
 "read" integer NOT NULL DEFAULT 0,
 "skipped" integer NOT NULL DEFAULT 0,
 "requests" integer NOT NULL DEFAULT 0,
 "sends" integer NOT NULL DEFAULT 0,
 "attempts" integer NOT NULL DEFAULT 0,
 "maps" boolean NOT NULL DEFAULT false,
 "last_sent" bigint,
 "lease_until" bigint,
 "due_at" bigint NOT NULL,
 "cancel_at" bigint,
 "deadline" bigint NOT NULL,
 "created_at" bigint NOT NULL,
 "finished_at" bigint,
 "expires_at" bigint NOT NULL,
 CONSTRAINT study_reason CHECK (reason in ('no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt')),
 CONSTRAINT study_bounds CHECK (state in ('queued','reading','evaluating','cancelling','completed','partial','cancelled','failed')
 and (finished_at is null)=(state in ('queued','reading','evaluating','cancelling'))
 and (state<>'failed' or reason is not null) and requests between 0 and 230 and sends between 0 and least(200,requests)
 and planned between 0 and 200 and "read" >=0 and skipped>=0 and "read"+skipped<=planned
 and jsonb_typeof(scope)='object' and octet_length(scope::text)<=60000 and host=scope->>'host'
 and jsonb_typeof(source_refs)='object' and octet_length(source_refs::text)<=1048576
 and expires_at<=created_at+7776000000 and deadline<=created_at+1800000),
 CONSTRAINT study_run UNIQUE (workspace_id,id),
 CONSTRAINT study_number UNIQUE (workspace_id,number),
 CONSTRAINT study_request UNIQUE (workspace_id,actor,request_id),
 CONSTRAINT study_site FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX study_active ON jobs.competitor_study(workspace_id) WHERE finished_at is null;
CREATE INDEX study_host ON jobs.competitor_study(workspace_id,host,created_at);
CREATE INDEX study_due ON jobs.competitor_study(due_at) WHERE finished_at is null;
CREATE INDEX study_expiry ON jobs.competitor_study(expires_at);
CREATE INDEX study_lease ON jobs.competitor_study(lease_until) WHERE lease_until is not null;
CREATE INDEX study_pace ON jobs.competitor_study(host,last_sent);
CREATE TABLE data.competitor_study_page(
 "workspace_id" uuid NOT NULL,
 "run_id" uuid NOT NULL,
 "page_key" text NOT NULL,
 "url" text NOT NULL,
 "slot" integer,
 "attempt" integer NOT NULL DEFAULT 0,
 "status" text NOT NULL,
 "measured_at" bigint,
 "measurement" jsonb,
 "projection" jsonb,
 "sitemap" jsonb,
 CONSTRAINT study_page_bounds CHECK ((slot is null or slot between 1 and 200) and length(page_key)<=2100 and length(url)<=2100 and
 status in ('waiting','started','read','skipped','listed') and attempt between 0 and 3
 and (measurement is null or (jsonb_typeof(measurement)='object' and octet_length(measurement::text)<=8192))
 and (projection is null or (jsonb_typeof(projection)='object' and octet_length(projection::text)<=8192))),
 CONSTRAINT study_slot UNIQUE (run_id,slot),
 CONSTRAINT competitor_study_page_workspace_id_run_id_page_key_pk PRIMARY KEY (workspace_id,run_id,page_key),
 CONSTRAINT study_page_run FOREIGN KEY (workspace_id,run_id) REFERENCES jobs.competitor_study(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX study_reuse ON data.competitor_study_page(workspace_id,page_key,measured_at);
CREATE TABLE data.competitor_study_result(
 "workspace_id" uuid NOT NULL,
 "run_id" uuid NOT NULL,
 "result" jsonb NOT NULL,
 "variants" jsonb,
 "preview" jsonb,
 "brief" uuid,
 "wording_state" text NOT NULL,
 "reason" text,
 "sent" boolean NOT NULL DEFAULT false,
 CONSTRAINT study_text_reason CHECK (reason in ('no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt')),
 CONSTRAINT study_result_bounds CHECK (jsonb_typeof(result)='object' and jsonb_array_length(result->'ideas')<=7 and
 octet_length(result::text)<=1048576 and wording_state in ('idle','pending','ready','failed')
 and (preview is null or octet_length(preview::text)<=65536) and (variants is null or octet_length(variants::text)<=131072)),
 CONSTRAINT study_brief UNIQUE (brief),
 CONSTRAINT competitor_study_result_workspace_id_run_id_pk PRIMARY KEY (workspace_id,run_id),
 CONSTRAINT study_result_run FOREIGN KEY (workspace_id,run_id) REFERENCES jobs.competitor_study(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE data.competitor_study_watch(
 "workspace_id" uuid NOT NULL,
 "actor" text NOT NULL,
 "scope" jsonb NOT NULL,
 "selection" text NOT NULL,
 "enabled" boolean NOT NULL,
 "stamp" text NOT NULL,
 "epoch" uuid NOT NULL,
 "grant_id" uuid,
 "seen" bigint NOT NULL,
 "due_at" bigint NOT NULL,
 "last_source" text,
 CONSTRAINT study_watch_bound CHECK (jsonb_typeof(scope)='object' and octet_length(scope::text)<=60000),
 CONSTRAINT competitor_study_watch_workspace_id_actor_selection_pk PRIMARY KEY (workspace_id,actor,selection),
 CONSTRAINT study_watch_site FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE
);
CREATE INDEX study_watch_due ON data.competitor_study_watch(due_at) WHERE enabled;

DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['data.competitor_study_page','data.competitor_study_result',
   'data.competitor_study_watch','jobs.competitor_study'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK(true)',rel);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',rel);
  INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
   SELECT max(position)+1,rel,'erase','workspace_id=$1',CASE WHEN rel='jobs.competitor_study' THEN 'organization_id=$1' END,
    CASE WHEN rel IN ('jobs.competitor_study','data.competitor_study_watch') THEN 'actor=$1' END,'{}','competitor studies'
   FROM app.erasure_rule;
 END LOOP;
END $$;

INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('competitors','run','keywords'),('competitors','run','backlinks') ON CONFLICT DO NOTHING;

CREATE FUNCTION jobs.study_actor(w uuid,who text,token uuid,revision text,needed text DEFAULT 'write') RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.authority(who,w) a WHERE a.site=w AND a.stamp=revision AND a.writable
  AND app.ready() AND app.account_open(who) AND app.person_closure(who) IS NULL
  AND jobs.schedule_module_enabled(a.org,'keywords',w)
  AND (token IS NULL OR EXISTS(SELECT FROM app.access_grant g JOIN app.grant_site s ON s.grant_id=g.id
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area='competitors' AND r.need=needed
   WHERE g.id=token AND s.workspace_id=w AND g.user_id=who AND g.organization_id=a.org AND g.customer_id=a.customer
    AND app.live_grant(g) AND app.grant_owner(g)
    AND EXISTS(SELECT FROM app.grant_right gr WHERE gr.grant_id=g.id AND gr.area='competitors' AND gr.need='read'))))
$$;

-- The worker has no session. Use the same settled orders and adoption proofs
-- with the actor and recipient checked by study_visible.
CREATE FUNCTION jobs.study_market(a jobs.competitor_study,o data.domain_observation) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE channel text:=a.source_refs->>'channel'; target uuid:=coalesce(a.grant_id,a.workspace_id); j jobs.market_order;
BEGIN
 IF a.grant_id IS NULL THEN
  IF channel IS DISTINCT FROM 'app' THEN RETURN false; END IF;
  IF o.source='library' THEN RETURN true; END IF;
  IF o.workspace_id<>a.workspace_id THEN RETURN billing.market_permitted(o.workspace_id,o.document_id,'reuse',a.workspace_id); END IF;
  IF app.service_mode() IN ('selfhost','connect-local') THEN RETURN true; END IF;
 ELSIF o.workspace_id<>a.workspace_id OR NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=a.grant_id
     AND app.live_grant(g) AND g.kind=channel) THEN RETURN false;
 END IF;
 FOR j IN SELECT * FROM jobs.market_order WHERE workspace_id=a.workspace_id AND document_id=o.document_id LOOP
  IF (j.organization_id=a.organization_id AND j.customer_id=a.customer_id AND
   billing.market_receipt(j,a.workspace_id,channel,target)) IS NOT TRUE THEN RETURN false; END IF;
 END LOOP;
 IF FOUND THEN RETURN true; END IF;
 IF o.source='library' THEN RETURN NOT EXISTS(SELECT FROM jobs.market_order WHERE workspace_id=a.workspace_id AND document_id=o.document_id); END IF;
 RETURN billing.adoption_permitted(a.workspace_id,o.document_id,channel,target);
END $$;

CREATE FUNCTION jobs.study_ranks(a jobs.competitor_study,profile_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(bool_and(CASE
   WHEN a.grant_id IS NULL AND j.plan#>>'{quote,channel}'='selfhost' THEN app.service_mode()='selfhost'
   WHEN a.grant_id IS NULL AND j.plan#>>'{quote,channel}'='connect' THEN
     billing.connect_enabled(j.organization_id,(j.plan#>>'{rates,accountId}')::uuid)
     AND billing.connect_access((j.plan#>>'{rates,accountId}')::uuid,false)
   WHEN j.plan#>>'{quote,simulated}'='true' AND NOT (j.plan->'rates' ? 'direct') THEN true
   ELSE j.plan#>>'{quote,channel}' IN ('cloud','selfhost') AND j.settled_at IS NOT NULL AND
    billing.supplier_permitted(j.organization_id,a.workspace_id,j.epoch,j.scope_key,'organic',
     a.source_refs->>'channel',coalesce(a.grant_id,a.workspace_id)) END IS TRUE),false)
 FROM jobs.keyword_order j WHERE j.workspace_id=a.workspace_id AND j.organization_id=a.organization_id AND j.customer_id=a.customer_id
  AND j.epoch=a.epoch AND j.accepted_at IS NOT NULL AND j.state IN ('completed','partial','unresolved','failed') AND j.delivered>0 AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
  AND encode(sha256(convert_to(jsonb_build_array(j.organization_id,j.customer_id,j.epoch,j.scope_key,
   j.plan#>>'{quote,channel}')::text,'UTF8')),'hex')=profile_key
$$;

-- Recheck the originating customer, current reader and the channel of each list.
CREATE FUNCTION jobs.study_local(a jobs.competitor_study,working boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s JOIN data.competitor c ON c.workspace_id=s.id AND c.host=a.host AND c.state='confirmed'
 WHERE s.id=a.workspace_id AND s.organization_id=a.organization_id AND s.customer_id=a.customer_id
 AND a.expires_at>billing.now_ms() AND app.ready()
 AND CASE WHEN working THEN a.epoch=app.config('epoch')::uuid AND jobs.study_actor(s.id,a.actor,a.grant_id,a.stamp,CASE WHEN a.automatic THEN 'write' ELSE 'run' END)
  ELSE s.id=app.module_site('keywords',false) AND (app.channel()='app' OR app.grant_allows(s.id,'competitors','read')) END
 AND NOT EXISTS(SELECT FROM (
   SELECT 'rankings' area WHERE jsonb_array_length(a.source_refs->'ranks')>0
   UNION SELECT CASE WHEN d->>'kind'='links' THEN 'backlinks' ELSE 'domains' END FROM jsonb_array_elements(a.source_refs->'docs') d
   UNION SELECT jsonb_array_elements_text(a.source_refs->'features')
  ) areas WHERE CASE WHEN working THEN a.grant_id IS NOT NULL AND NOT EXISTS(SELECT FROM app.grant_right gr
    WHERE gr.grant_id=a.grant_id AND gr.area=areas.area AND gr.need='read')
   -- A chat names one area for each read. Its modules and every bought source are checked below.
   ELSE app.channel() NOT IN ('app','chat') AND app.grant_allows(s.id,areas.area,'read') IS NOT TRUE END)
 AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(a.source_refs->'features') f
   WHERE NOT jobs.schedule_module_enabled(s.organization_id,f,s.id)
    OR (NOT working AND app.channel()='app' AND app.module_site(f,false) IS DISTINCT FROM s.id))
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(a.source_refs->'docs') x WHERE NOT EXISTS(
  SELECT FROM data.domain_observation o JOIN data.domain_profile p ON p.id=o.profile_id
  JOIN app.workspace v ON v.id=o.workspace_id AND v.organization_id=p.organization_id AND v.customer_id=p.customer_id
  JOIN data.document d ON d.workspace_id=v.id AND d.id=o.document_id AND d.kind=o.kind
  WHERE o.document_id=(x->>'id')::uuid AND o.workspace_id=(x->>'site')::uuid AND p.customer_id=s.customer_id AND p.organization_id=s.organization_id
   AND o.erased_at IS NULL AND o.compacted_at IS NULL AND NOT data.domain_parked(v.id,d.id)
   AND (x->>'kind'='links')=(d.kind='linkReport')
   AND x->>'side' IN ('own','rival') AND regexp_replace(lower(p.domain),'^www[.]','')=
    regexp_replace(lower(CASE WHEN x->>'side'='own' THEN s.domain ELSE a.host END),'^www[.]','')
   AND d.updated_at=(x->>'at')::bigint AND d.kind IN ('domainReport','domainSnapshot','linkReport')
   AND (data.domain_feature(o.module)<>'backlinks' OR a.source_refs->'features' ? 'backlinks')
   AND CASE WHEN working THEN jobs.study_market(a,o) ELSE data.market_source(s.id,o) END))
 AND (NOT (a.source_refs->'features' ? 'knowledge') OR data.company_available(s.id))
 AND (a.source_refs->>'audit' IS NULL OR (a.source_refs->'features' ? 'content' AND EXISTS(
  SELECT FROM data.audit x WHERE x.workspace_id=s.id AND x.id=(a.source_refs->>'audit')::uuid AND x.domain=s.domain)))
 AND (NOT working OR NOT EXISTS(SELECT FROM (SELECT DISTINCT r->>'profile' profile_key FROM jsonb_array_elements(a.source_refs->'ranks') r) keys
   WHERE profile_key<>'' AND jobs.study_ranks(a,profile_key) IS NOT TRUE))
 AND NOT EXISTS(SELECT FROM jsonb_to_recordset(a.source_refs->'ranks') r(id uuid,day integer,profile text,at bigint,prior jsonb)
   WHERE (NOT working AND r.profile<>'' AND r.profile IS DISTINCT FROM data.rank_profile())
   OR (r.prior IS NOT NULL AND NOT EXISTS(SELECT FROM data.rank_point o WHERE o.workspace_id=s.id AND o.keyword_id=r.id
    AND o.profile=r.profile AND o.day=(r.prior->>0)::int AND o.day<r.day AND o.observed_at=(r.prior->>1)::bigint AND o.results>0))
   OR NOT EXISTS(SELECT FROM data.rank_point p JOIN data.keyword k ON k.workspace_id=p.workspace_id AND k.id=p.keyword_id
    WHERE p.workspace_id=s.id AND p.keyword_id=r.id AND p.day=r.day AND p.profile=r.profile AND p.observed_at=r.at AND k.removal IS NULL
     AND k.market=a.scope#>>'{market,market}' AND k.language=a.scope#>>'{market,language}' AND k.device=a.scope#>>'{market,device}'
     AND coalesce(k.location,'')=coalesce(a.scope#>>'{market,location}',''))))
$$;

CREATE FUNCTION jobs.study_visible(a jobs.competitor_study,working boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.study_local(a,working) AND (a.previous_id IS NULL OR EXISTS(
  SELECT FROM jobs.competitor_study p WHERE p.workspace_id=a.workspace_id AND p.id=a.previous_id
   AND p.organization_id=a.organization_id AND p.customer_id=a.customer_id AND jobs.study_local(p,working)))
$$;

CREATE FUNCTION jobs.study_head(a jobs.competitor_study) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',a.id,'number',a.number,'scope',a.scope,'state',a.state,'reason',a.reason,
 'planned',a.planned,'read',a.read,'skipped',a.skipped,'createdAt',a.created_at,'finishedAt',a.finished_at)
$$;
CREATE FUNCTION jobs.study_job(a jobs.competitor_study) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('v',1,'runId',a.id,'generation',a.generation,'workspaceId',a.workspace_id,'organizationId',a.organization_id)
$$;
CREATE FUNCTION jobs.study_key(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(v::text,'UTF8')),'hex')
$$;
-- What a subscription and its runs have in common. The period ends today and moves on every day.
CREATE FUNCTION jobs.study_selection(scope jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.study_key(scope-'period')
$$;

CREATE FUNCTION jobs.study_feature(w uuid,team uuid,f text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.schedule_module_enabled(team,f,w) AND CASE WHEN app.channel()='app' THEN app.module_site(f,false)=w
  ELSE app.grant_allows(w,f,'read') END
$$;

CREATE FUNCTION jobs.study_inventory(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('audit',CASE WHEN jobs.study_feature(w,s.organization_id,'content') THEN
  (SELECT id FROM data.audit WHERE workspace_id=w AND domain=s.domain ORDER BY checked_at DESC,revision DESC LIMIT 1) END,
  'knowledge',coalesce(jobs.study_feature(w,s.organization_id,'knowledge') AND data.company_available(w)
   AND EXISTS(SELECT FROM data.knowledge_entries(w,false,NULL) WHERE state='confirmed' AND area='offer' AND NOT gone AND nullif(btrim(words),'') IS NOT NULL),false),
  'channel',app.channel()) FROM app.workspace s WHERE s.id=w AND w=app.module_site('keywords',false)
  AND (app.channel()='app' OR app.grant_allows(w,'competitors','read'))
$$;

CREATE FUNCTION jobs.study_ref(a jobs.competitor_study,i jsonb) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array('study',a.host,a.scope->'market',i->>'kind',
  lower(normalize(i->>'subject',NFKC)),data.rank_page(i->>'target'))) WHERE i->>'target' IS NOT NULL
$$;
CREATE FUNCTION jobs.study_idea(a jobs.competitor_study,i jsonb,v jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i||coalesce(v->(i->>'id'),'{}')||jsonb_build_object('ref',jobs.study_ref(a,i),'packageId',
  (SELECT p.id FROM data.work_package p WHERE p.workspace_id=a.workspace_id AND p.fingerprint=jobs.study_ref(a,i)
   AND jobs.schedule_module_enabled(a.organization_id,'agents',a.workspace_id) AND (app.channel()='app' OR app.grant_allows(a.workspace_id,'actions','read'))
   ORDER BY p.created_at DESC LIMIT 1))
$$;
CREATE FUNCTION jobs.study_detail(a jobs.competitor_study) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('run',jobs.study_head(a),'wordingState',coalesce(r.wording_state,'idle'),'wordingReason',r.reason,
  'result',r.result||jsonb_build_object('ideas',coalesce((SELECT jsonb_agg(jobs.study_idea(a,i,r.variants->(r.variants->>'current')) ORDER BY n)
    FROM jsonb_array_elements(r.result->'ideas') WITH ORDINALITY t(i,n)),'[]')))
 FROM (SELECT 1) x LEFT JOIN data.competitor_study_result r ON r.workspace_id=a.workspace_id AND r.run_id=a.id
$$;

CREATE FUNCTION jobs.study_released(a jobs.competitor_study) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.lists_released(a.workspace_id,ARRAY(SELECT (d->>'id')::uuid FROM jobs.competitor_study x
  CROSS JOIN LATERAL jsonb_array_elements(x.source_refs->'docs') d
  WHERE x.workspace_id=a.workspace_id AND x.id IN (a.id,a.previous_id)))
$$;

CREATE FUNCTION jobs.study_read(w uuid,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; who text:=app.config('actor'); offset_n bigint:=(q->>'page')::bigint-1;
BEGIN
 IF app.module_site('keywords',false) IS DISTINCT FROM w OR w IS NULL THEN RAISE insufficient_privilege; END IF;
 IF app.channel()<>'app' AND app.grant_allows(w,'competitors','read') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF op='watch' THEN RETURN jsonb_build_object('scope',q,'enabled',EXISTS(SELECT FROM data.competitor_study_watch t
   WHERE t.workspace_id=w AND t.actor=who AND t.selection=jobs.study_selection(q) AND t.enabled AND t.epoch=app.config('epoch')::uuid
   AND jobs.study_actor(w,t.actor,t.grant_id,t.stamp))); END IF;
 IF op='notices' THEN RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(v) FROM (
   SELECT x.id,x.number,x.host,jsonb_array_length(r.result->'newWinners') AS count,r.result->>'day' AS day
   FROM data.competitor_study_watch t JOIN jobs.competitor_study x ON x.workspace_id=w AND x.number>t.seen
    AND x.host=t.scope->>'host' AND jobs.study_selection(x.scope)=t.selection
   JOIN data.competitor_study_result r ON r.workspace_id=w AND r.run_id=x.id
   WHERE t.workspace_id=w AND t.actor=who AND t.enabled AND t.epoch=app.config('epoch')::uuid
    AND jobs.study_actor(w,t.actor,t.grant_id,t.stamp) AND jsonb_array_length(r.result->'newWinners')>0
    AND jobs.study_visible(x,false) ORDER BY x.number DESC LIMIT 50) v),'[]')); END IF;
 IF op='list' THEN RETURN (WITH visible AS MATERIALIZED (SELECT jobs.study_head(x) head,x.number FROM jobs.competitor_study x
   WHERE x.workspace_id=w AND x.host=q->>'host' AND jobs.study_visible(x,false))
   SELECT jsonb_build_object('total',(SELECT count(*) FROM visible),'items',coalesce(jsonb_agg(head ORDER BY number DESC),'[]'))
    FROM (SELECT * FROM visible ORDER BY number DESC LIMIT 50 OFFSET offset_n*50) v); END IF;
 IF op='reuse' THEN RETURN (SELECT jsonb_build_object('keys',coalesce(jsonb_agg(DISTINCT p.page_key),'[]'),
   'active',(SELECT jobs.study_head(x) FROM jobs.competitor_study x WHERE x.workspace_id=w AND x.finished_at IS NULL AND jobs.study_visible(x,false)))
   FROM jobs.competitor_study x JOIN data.competitor_study_page p ON p.workspace_id=w AND p.run_id=x.id
   WHERE x.workspace_id=w AND x.host=q->>'host' AND x.state IN ('partial','completed') AND x.scope->'market'=q->'market'
    AND x.actor=who AND x.grant_id IS NOT DISTINCT FROM (SELECT grant_id FROM app.connected_customer()) AND p.measured_at>billing.now_ms()-604800000 AND jobs.study_visible(x,false)); END IF;
 SELECT * INTO a FROM jobs.competitor_study x WHERE x.workspace_id=w AND
  (x.id=(q->>'id')::uuid OR x.number=(q->>'number')::bigint) AND jobs.study_visible(x,false);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op='detail' THEN RETURN jobs.study_detail(a); END IF;
 IF op='release' THEN RETURN to_jsonb(jobs.study_released(a)); END IF;
 IF op='rows' THEN RETURN (WITH matches AS MATERIALIZED (
   SELECT projection AS p,page_key FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id AND projection IS NOT NULL
    AND (NOT q?'standing' OR projection->>'standing'=q->>'standing') AND (NOT q?'topic' OR projection->>'topic'=q->>'topic')
    AND (NOT q?'course' OR projection->>'course'=q->>'course')), ordered AS (
   SELECT p,row_number() OVER (ORDER BY
    CASE WHEN q->>'sort'='topic' AND (q->>'descending')::boolean THEN p->>'topic' END DESC,
    CASE WHEN q->>'sort'='topic' THEN p->>'topic' END,
    (CASE WHEN q->>'sort'='change' THEN p->>'delta' WHEN p->>'basis'='top10' THEN p->>'top10Terms' ELSE p->>'visits' END)::numeric
     * CASE WHEN (q->>'descending')::boolean THEN -1 ELSE 1 END NULLS LAST,page_key) AS n FROM matches)
   SELECT jsonb_build_object('items',coalesce(jsonb_agg(p ORDER BY n),'[]'),'total',(SELECT count(*) FROM matches))
    FROM ordered WHERE n>offset_n*50 AND n<=offset_n*50+50); END IF;
 RAISE insufficient_privilege;
END $$;

-- Counted per website, so a number never tells how much other customers use. Callers hold the lock of the website.
CREATE FUNCTION jobs.study_number(w uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(max(number),0)+1 FROM jobs.competitor_study WHERE workspace_id=w
$$;

CREATE FUNCTION jobs.study_command(w uuid,op text,q jsonb,refs jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; t bigint:=billing.now_ms(); who text:=app.config('actor'); token uuid; choice jsonb:=q->'scope';
 team uuid:=app.config('org')::uuid; client uuid; hash text:=jobs.study_key(q-'requestId'); i jsonb; target text;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 IF app.channel()<>'app' AND (app.grant_allows(w,'competitors','read') IS NOT TRUE
   OR app.config('credential')::jsonb->>'right' IS DISTINCT FROM (CASE WHEN op IN ('start','cancel') THEN 'run' ELSE 'write' END)
   OR app.grant_allows(w,'competitors',CASE WHEN op IN ('start','cancel') THEN 'run' ELSE 'write' END) IS NOT TRUE OR
   app.config('credential')::jsonb->>'area' IS DISTINCT FROM 'competitors') THEN RAISE insufficient_privilege; END IF;
 SELECT grant_id INTO token FROM app.connected_customer();
 SELECT customer_id INTO STRICT client FROM app.workspace WHERE id=w AND organization_id=team;
 IF app.channel()<>'app' AND token IS NULL THEN RAISE insufficient_privilege; END IF;
 IF octet_length(q::text)>65536 THEN RAISE SQLSTATE 'CF409'; END IF;
 -- An ended subscription leaves nothing behind, also after its competitor has gone.
 IF op='watch' AND (q->>'enabled')::boolean IS NOT TRUE THEN
  DELETE FROM data.competitor_study_watch WHERE workspace_id=w AND actor=who AND selection=jobs.study_selection(choice);
  RETURN q;
 END IF;
 IF op IN ('start','watch') THEN
  IF NOT EXISTS(SELECT FROM data.competitor WHERE workspace_id=w AND state='confirmed' AND host=choice->>'host')
    THEN RETURN NULL; END IF;
 ELSE
  SELECT * INTO a FROM jobs.competitor_study x WHERE x.workspace_id=w AND x.id=(q->>'id')::uuid
   AND jobs.study_visible(x,false) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  choice:=a.scope;
 END IF;
 IF op='watch' THEN
  INSERT INTO data.competitor_study_watch AS old(workspace_id,actor,scope,selection,enabled,stamp,epoch,grant_id,seen,due_at)
   VALUES(w,who,choice,jobs.study_selection(choice),true,app.config('stamp'),app.config('epoch')::uuid,token,
    (SELECT coalesce(max(number),0) FROM jobs.competitor_study WHERE workspace_id=w),t)
   ON CONFLICT(workspace_id,actor,selection) DO UPDATE SET seen=greatest(old.seen,excluded.seen),
   scope=excluded.scope,enabled=true,stamp=excluded.stamp,epoch=excluded.epoch,grant_id=excluded.grant_id;
  RETURN q;
 ELSIF op='seen' THEN
  UPDATE data.competitor_study_watch SET seen=greatest(seen,a.number)
   WHERE workspace_id=w AND actor=who AND selection=jobs.study_selection(choice);
  RETURN jobs.study_head(a);
 ELSIF op='cancel' THEN
  IF a.actor<>who AND app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
  IF a.finished_at IS NULL THEN
   UPDATE jobs.competitor_study SET state='cancelled',cancel_at=t,finished_at=t,generation=gen_random_uuid(),
    lease_until=NULL,expires_at=least(expires_at,t+86400000) WHERE id=a.id AND workspace_id=w RETURNING * INTO a;
  END IF;
  RETURN jobs.study_head(a);
 ELSIF op='target' THEN
  SELECT 'https://'||s.domain||u.path INTO target FROM app.workspace s JOIN data.url_ref u ON u.workspace_id=s.id AND u.host=0
   WHERE s.id=w AND s.organization_id=team AND jobs.study_feature(w,s.organization_id,'content') AND u.path LIKE '/%' AND strpos(u.path,'?')=0 AND left(u.path,2)<>'//'
   AND q->>'page' IN (u.path,'https://'||s.domain||u.path) AND EXISTS(SELECT FROM data.audit_page p
    WHERE p.workspace_id=w AND p.url_id=u.id AND p.status=200 AND p.facts->'noindex' IS DISTINCT FROM 'true'::jsonb AND p.audit_id=(a.source_refs->>'audit')::uuid);
  IF target IS NULL THEN RETURN '"conflict"'; END IF;
  UPDATE data.competitor_study_result r SET variants=NULL,wording_state='idle',preview=NULL,result=jsonb_set(result,'{ideas}',(
   SELECT jsonb_agg(CASE WHEN x->>'id'=q->>'idea' THEN x||jsonb_build_object('target',target) ELSE x END ORDER BY n)
    FROM jsonb_array_elements(result->'ideas') WITH ORDINALITY t(x,n)))
   WHERE workspace_id=w AND run_id=a.id AND wording_state<>'pending' AND reason IS DISTINCT FROM 'unknown_receipt' AND EXISTS(
    SELECT FROM jsonb_array_elements(result->'ideas') x WHERE x->>'id'=q->>'idea' AND x->>'target' IS NULL);
  SELECT x INTO i FROM jsonb_array_elements(jobs.study_detail(a)#>'{result,ideas}') x
   WHERE x->>'id'=q->>'idea' AND x->>'target'=target;
  RETURN coalesce(i,'"conflict"');
 ELSIF op<>'start' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.competitor_study x WHERE workspace_id=w AND actor=who AND request_id=(q->>'requestId')::uuid;
 IF NOT FOUND THEN SELECT * INTO a FROM jobs.competitor_study WHERE workspace_id=w AND finished_at IS NULL; END IF;
 IF FOUND THEN
  IF hash<>a.input_hash OR NOT jobs.study_visible(a,false) OR token IS DISTINCT FROM a.grant_id THEN RETURN '"conflict"'; END IF;
  RETURN jsonb_build_object('head',jobs.study_head(a));
 END IF;
 IF q?'repeatOf' AND NOT EXISTS(SELECT FROM jobs.competitor_study x WHERE x.workspace_id=w AND x.scope-'period'=choice-'period'
   AND x.id=(q->>'repeatOf')::uuid AND jobs.study_visible(x,false)) THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM jobs.competitor_study WHERE workspace_id=w AND created_at>t-86400000)>=10 THEN RAISE SQLSTATE 'CF409'; END IF;
 INSERT INTO jobs.competitor_study(workspace_id,organization_id,customer_id,actor,grant_id,epoch,stamp,generation,request_id,
  input_hash,host,scope,number,source_refs,state,due_at,deadline,created_at,expires_at,planned)
 VALUES(w,team,client,who,token,app.config('epoch')::uuid,app.config('stamp'),gen_random_uuid(),(q->>'requestId')::uuid,
  hash,choice->>'host',choice,jobs.study_number(w),refs||jsonb_build_object('channel',app.channel()),'queued',t+120000,t+1800000,t,t+7776000000,
  (refs->>'planned')::integer) RETURNING * INTO a;
 IF NOT jobs.study_visible(a,false) OR NOT jobs.study_visible(a,true) THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('head',jobs.study_head(a),'job',jobs.study_job(a));
END $$;

CREATE FUNCTION jobs.study_hits(a jobs.competitor_study,earlier boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(v),'[]') FROM (SELECT DISTINCT ON(k.id,h.url) k.phrase,h.url,h.organic AS position
  FROM jsonb_to_recordset(a.source_refs->'ranks') r(id uuid,day integer,profile text,prior jsonb)
  JOIN data.keyword k ON k.workspace_id=a.workspace_id AND k.id=r.id
  JOIN data.rank_hit h ON h.workspace_id=a.workspace_id AND h.keyword_id=k.id AND h.profile=r.profile
   AND h.day=CASE WHEN earlier THEN (r.prior->>0)::int ELSE r.day END
   AND h.host IN (a.host,'www.'||a.host) AND h.url IS NOT NULL AND NOT h.cut AND h.organic IS NOT NULL
  ORDER BY k.id,h.url,h.organic LIMIT 5001) v
$$;

-- Only the generation owning the lease may load the original inputs.
CREATE FUNCTION jobs.study_inputs(a jobs.competitor_study) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('scope',a.scope,'own',s.domain,'automatic',a.automatic,'maps',a.maps,'deadline',a.deadline,
 'createdAt',a.created_at,'reason',a.reason,'refs',a.source_refs,
 'docs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'body',d.body) ORDER BY n)
  FROM jsonb_array_elements(a.source_refs->'docs') WITH ORDINALITY t(x,n)
  JOIN data.document d ON d.id=(x->>'id')::uuid AND d.workspace_id=(x->>'site')::uuid
  WHERE d.kind IN ('domainSnapshot','domainReport','linkReport')),'[]'),
 'hits',jobs.study_hits(a,false),'priorHits',jobs.study_hits(a,true),
 'ownPages',coalesce((SELECT jsonb_agg(v) FROM (SELECT u.path,p.incoming,left(p.facts->>'title',300) title,
  p.facts#>'{content,words}' words,p.facts#>'{technical,images}' images,p.facts#>'{links,body}' links
  FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=s.id AND u.id=p.url_id AND u.host=0
  WHERE p.workspace_id=s.id AND p.audit_id=(a.source_refs->>'audit')::uuid AND p.status=200
   AND p.facts->'noindex' IS DISTINCT FROM 'true'::jsonb ORDER BY p.ordinal LIMIT 5000) v),'[]'),
 'offers',CASE WHEN a.source_refs->'features' ? 'knowledge' AND data.company_available(s.id)
   THEN coalesce((SELECT jsonb_agg(x.words) FROM (SELECT words FROM data.knowledge_entries(s.id,false,NULL)
     WHERE state='confirmed' AND area='offer' AND NOT gone AND nullif(btrim(words),'') IS NOT NULL ORDER BY updated_at DESC LIMIT 50) x),'[]') ELSE '[]' END,
 'previous',coalesce((SELECT jsonb_agg(p.projection ORDER BY p.page_key) FROM data.competitor_study_page p
   JOIN jobs.competitor_study x ON x.id=p.run_id AND x.workspace_id=s.id WHERE p.workspace_id=s.id AND x.id=a.previous_id
   AND p.projection IS NOT NULL AND jobs.study_visible(x,true)),'[]'),
 'previousId',a.previous_id)
 FROM app.workspace s WHERE s.id=a.workspace_id AND s.organization_id=a.organization_id AND s.customer_id=a.customer_id
$$;

CREATE FUNCTION jobs.study_work(j jsonb,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; t bigint; w uuid:=(j->>'workspaceId')::uuid; n integer; why text:=q->>'reason';
 prior uuid; sent bigint; k text:=q->>'kind'; waiting boolean;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.competitor_study x WHERE x.id=(j->>'runId')::uuid AND x.workspace_id=w
  AND x.organization_id=(j->>'organizationId')::uuid AND x.generation=(j->>'generation')::uuid
  AND x.epoch=app.config('epoch')::uuid AND x.finished_at IS NULL AND x.cancel_at IS NULL FOR UPDATE;
 t:=billing.now_ms();
 IF NOT FOUND OR j->>'v' IS DISTINCT FROM '1' OR (op='claim' AND a.state<>'queued') OR (op<>'claim' AND coalesce(a.lease_until,0)<=t) THEN RETURN NULL; END IF;
 IF NOT jobs.study_visible(a,true) THEN why:='no_access';
 ELSIF a.deadline<=t THEN why:='deadline';
 ELSIF op<>'fail' THEN
  IF op='claim' THEN
   UPDATE jobs.competitor_study SET state='reading',lease_until=t+120000 WHERE workspace_id=w AND id=a.id RETURNING * INTO a;
   RETURN jobs.study_inputs(a);
  ELSIF op='pulse' THEN
   UPDATE jobs.competitor_study SET lease_until=t+120000 WHERE workspace_id=w AND id=a.id;
  ELSIF op='permit' THEN
   IF a.state<>'reading' OR a.automatic OR q->>'host' IS DISTINCT FROM a.host OR k IS NULL
     OR k NOT IN ('dns','page','robots','sitemap') OR a.requests>=230 OR a.sends>=200 THEN RETURN NULL; END IF;
   IF k='dns' THEN RETURN '0'; END IF;
   PERFORM pg_advisory_xact_lock(hashtext('study.host'),hashtext(a.host));
   t:=billing.now_ms();
   IF a.deadline<=t OR a.lease_until<=t OR NOT jobs.study_visible(a,true) THEN RETURN NULL; END IF;
   SELECT max(last_sent) INTO sent FROM jobs.competitor_study WHERE host=a.host;
   IF sent+1000>t THEN RETURN to_jsonb(sent+1000-t); END IF;
   IF k='page' THEN
    UPDATE data.competitor_study_page SET status='started' WHERE workspace_id=w AND run_id=a.id AND slot=(q->>'slot')::int
     AND status IN ('waiting','started');
    IF NOT FOUND THEN RETURN NULL; END IF;
   END IF;
   UPDATE jobs.competitor_study SET last_sent=billing.now_ms(),requests=requests+1,sends=sends+(k='page')::int
    WHERE workspace_id=w AND id=a.id;
   RETURN '0';
  ELSIF op='maps' THEN
   UPDATE jobs.competitor_study SET maps=true WHERE workspace_id=w AND id=a.id AND NOT maps AND NOT automatic;
   IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF op='sample' THEN
   IF NOT EXISTS(SELECT FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id) THEN
    INSERT INTO data.competitor_study_page(workspace_id,run_id,page_key,url,slot,status,measurement,measured_at,sitemap)
     SELECT w,a.id,x.key,x.url,x.slot,CASE WHEN old.measurement IS NOT NULL THEN 'read' WHEN a.automatic THEN 'skipped' ELSE 'waiting' END,
      old.measurement,old.measured_at,x.sitemap FROM jsonb_to_recordset(q->'pages') x(key text,url text,slot int,sitemap jsonb)
     LEFT JOIN LATERAL (SELECT p.measurement,p.measured_at FROM data.competitor_study_page p
       JOIN jobs.competitor_study z ON z.workspace_id=w AND z.id=p.run_id
       WHERE p.workspace_id=w AND z.host=a.host AND z.scope->'market'=a.scope->'market' AND z.state IN ('partial','completed')
        AND z.actor=a.actor AND z.grant_id IS NOT DISTINCT FROM a.grant_id AND p.page_key=x.key AND p.url=x.url
        AND p.measured_at>t-604800000 AND jobs.study_visible(z,true) ORDER BY p.measured_at DESC LIMIT 1) old ON true;
    INSERT INTO data.competitor_study_page(workspace_id,run_id,page_key,url,status,sitemap)
     SELECT w,a.id,p->>'key',p#>>'{entry,url}','listed',p->'entry' FROM jsonb_array_elements(q->'sitemap') p LIMIT 20000
     ON CONFLICT(workspace_id,run_id,page_key) DO UPDATE SET sitemap=excluded.sitemap;
    UPDATE jobs.competitor_study SET planned=b.total,read=b.done,skipped=b.missing FROM
     (SELECT count(*) total,count(*) FILTER(WHERE status='read') done,count(*) FILTER(WHERE status='skipped') missing
      FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id AND slot IS NOT NULL) b WHERE workspace_id=w AND id=a.id;
   END IF;
  ELSIF op='page' THEN
   UPDATE data.competitor_study_page SET status=CASE WHEN q?'measurement' THEN 'read' ELSE 'skipped' END,
    measurement=q->'measurement',measured_at=CASE WHEN q?'measurement' THEN t END
    WHERE workspace_id=w AND run_id=a.id AND slot=(q->>'slot')::integer AND status IN ('started','waiting')
     AND (NOT q?'measurement' OR status='started');
   IF NOT FOUND THEN RETURN NULL; END IF;
   UPDATE jobs.competitor_study SET read=read+(q?'measurement')::int,skipped=skipped+(NOT q?'measurement')::int,
    reason=coalesce(why,reason) WHERE workspace_id=w AND id=a.id;
  ELSIF op='batch' THEN
   RETURN coalesce((SELECT jsonb_agg(v ORDER BY v.slot) FROM (SELECT url,slot,attempt FROM data.competitor_study_page
    WHERE workspace_id=w AND run_id=a.id AND status='waiting' ORDER BY slot LIMIT 5) v),'[]');
  ELSIF op IN ('advance','retry') THEN
   IF op='retry' THEN
    UPDATE data.competitor_study_page SET attempt=attempt+1 WHERE workspace_id=w AND run_id=a.id AND slot=(q->>'slot')::int
      AND status='waiting' AND attempt<2;
    IF NOT FOUND THEN RETURN NULL; END IF;
   END IF;
   SELECT EXISTS(SELECT FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id AND status='waiting') INTO waiting;
   IF why IS NULL AND waiting AND a.sends<200 AND a.requests<230 AND a.deadline>t+20000 THEN
    UPDATE jobs.competitor_study SET generation=gen_random_uuid(),lease_until=NULL,state='queued',due_at=t+150000,attempts=0
     WHERE workspace_id=w AND id=a.id RETURNING * INTO a;
    RETURN jsonb_build_object('job',jobs.study_job(a));
   END IF;
   UPDATE data.competitor_study_page SET status='skipped' WHERE workspace_id=w AND run_id=a.id AND status IN ('waiting','started');
   SELECT x.id INTO prior FROM jobs.competitor_study x WHERE x.workspace_id=w AND x.scope-'period'=a.scope-'period' AND x.id<>a.id AND x.number<a.number
    AND x.state IN ('completed','partial') AND x.source_refs->>'series'=a.source_refs->>'series'
    AND (x.source_refs->>'day')<(a.source_refs->>'day') AND x.source_refs->>'complete'='true' AND a.source_refs->>'complete'='true'
    AND x.actor=a.actor AND x.grant_id IS NOT DISTINCT FROM a.grant_id AND jobs.study_visible(x,true)
    AND x.source_refs->'features'=a.source_refs->'features' ORDER BY x.number DESC LIMIT 1;
   UPDATE jobs.competitor_study SET state='evaluating',skipped=planned-read,previous_id=prior,
    reason=coalesce(why,reason,CASE WHEN waiting THEN CASE WHEN deadline<=t+20000 THEN 'deadline' ELSE 'interrupted' END END)
    WHERE workspace_id=w AND id=a.id RETURNING * INTO a;
   RETURN jsonb_build_object('inputs',jobs.study_inputs(a),'sample',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'measurement',measurement,'at',measured_at) ORDER BY slot) FROM data.competitor_study_page
    WHERE workspace_id=w AND run_id=a.id AND slot IS NOT NULL),'[]'),'sitemap',coalesce((SELECT jsonb_agg(sitemap ORDER BY page_key)
    FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id AND sitemap IS NOT NULL),'[]'));
  ELSIF op='publish' AND a.state='evaluating' THEN
   DELETE FROM data.competitor_study_page WHERE workspace_id=w AND run_id=a.id AND slot IS NULL;
   UPDATE data.competitor_study_page SET sitemap=NULL WHERE workspace_id=w AND run_id=a.id AND sitemap IS NOT NULL;
   INSERT INTO data.competitor_study_result(workspace_id,run_id,result,wording_state) VALUES(w,a.id,q->'result','idle');
   INSERT INTO data.competitor_study_page(workspace_id,run_id,page_key,url,status,projection)
    SELECT w,a.id,p->>'key',p#>>'{value,url}','listed',p->'value' FROM jsonb_array_elements(q->'pages') p LIMIT 1200
    ON CONFLICT(workspace_id,run_id,page_key) DO UPDATE SET projection=excluded.projection;
   UPDATE jobs.competitor_study SET state=CASE WHEN reason IS NOT NULL OR skipped>0 OR q->>'partial'='true' THEN 'partial' ELSE 'completed' END,
    lease_until=NULL,finished_at=t WHERE workspace_id=w AND id=a.id;
  ELSE RAISE insufficient_privilege; END IF;
  RETURN 'true';
 END IF;
 UPDATE jobs.competitor_study SET state='failed',finished_at=t,lease_until=NULL,reason=coalesce(why,'interrupted'),
  expires_at=least(expires_at,t+86400000) WHERE workspace_id=w AND id=a.id;
 RETURN NULL;
END $$;

-- A subscription may only replace complete lists of the same series. It cannot grant a fetch.
CREATE FUNCTION jobs.study_repeat(t data.competitor_study_watch,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; x jsonb; newer jsonb; refs jsonb; token text; request uuid; observed text; updated jsonb; later integer;
BEGIN
 IF NOT jobs.study_actor(t.workspace_id,t.actor,t.grant_id,t.stamp) OR t.epoch<>app.config('epoch')::uuid THEN
  DELETE FROM data.competitor_study_watch WHERE workspace_id=t.workspace_id AND actor=t.actor AND selection=t.selection;
  RETURN NULL;
 END IF;
 SELECT * INTO a FROM jobs.competitor_study z WHERE z.workspace_id=t.workspace_id AND z.host=t.scope->>'host'
  AND jobs.study_selection(z.scope)=t.selection AND z.actor=t.actor
  AND z.grant_id IS NOT DISTINCT FROM t.grant_id AND z.state IN ('partial','completed') AND z.source_refs->>'complete'='true'
  AND jobs.study_visible(z,true) ORDER BY z.number DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 refs:=a.source_refs;
 SELECT d INTO x FROM jsonb_array_elements(refs->'docs') d WHERE d->>'side'='rival' AND d->>'part' IN ('pages','ranked')
  ORDER BY (d->>'part'='pages') DESC,d->>'day' DESC LIMIT 1;
 IF x IS NOT NULL THEN
  SELECT jsonb_build_object('id',o.document_id,'site',o.workspace_id,'at',d.updated_at,'day',o.observed_day,
    'list',coalesce(o.delivery,o.document_id),'page',1,'whole',true,'total',o.total,'kind',x->'kind','part',x->'part','side','rival')
   INTO newer FROM data.domain_observation old JOIN data.domain_observation o ON o.profile_id=old.profile_id AND o.module=old.module
    AND o.market_key=old.market_key AND o.workspace_id=old.workspace_id AND o.source=old.source AND o.simulated IS NOT DISTINCT FROM old.simulated
   JOIN data.document d ON d.id=o.document_id AND d.workspace_id=o.workspace_id
   WHERE old.document_id=(x->>'id')::uuid AND old.workspace_id=(x->>'site')::uuid
    AND o.observed_day>refs->>'day' AND o.compacted_at IS NULL AND o.erased_at IS NULL AND NOT o.partial
    AND coalesce(o.page,1)=1 AND o.rows<=1000 AND NOT data.domain_parked(o.workspace_id,o.document_id)
   ORDER BY o.observed_day DESC,d.updated_at DESC LIMIT 1;
  IF newer IS NULL THEN RETURN NULL; END IF;
  observed:=newer->>'day';
  refs:=jsonb_set(refs,'{docs}',jsonb_build_array(newer)||coalesce((SELECT jsonb_agg(d) FROM jsonb_array_elements(refs->'docs') d
    WHERE d->>'side'<>'rival' OR d->>'part'<>x->>'part'),'[]'));
 ELSE
  SELECT jsonb_agg(jsonb_build_object('id',r.id,'day',p.day,'profile',p.profile,'at',p.observed_at) ORDER BY r.id),
   to_char(date '1970-01-01'+max(p.day)::integer,'YYYY-MM-DD') INTO updated,observed
  FROM jsonb_to_recordset(refs->'ranks') r(id uuid,day integer,profile text)
  JOIN LATERAL (SELECT q.day,q.profile,q.observed_at FROM data.rank_point q WHERE q.workspace_id=a.workspace_id
    AND q.keyword_id=r.id AND q.profile=r.profile AND q.day>r.day AND q.results>0 ORDER BY q.day DESC LIMIT 1) p ON true;
  IF updated IS NULL OR jsonb_array_length(updated)<>jsonb_array_length(refs->'ranks') THEN RETURN NULL; END IF;
  refs:=jsonb_set(refs,'{ranks}',updated);
 END IF;
 refs:=jsonb_set(refs,'{day}',to_jsonb(observed));
 token:=jobs.study_key(jsonb_build_array(t.selection,a.stamp,a.grant_id,refs));
 IF token=t.last_source THEN RETURN NULL; END IF;
 request:=left(token,32)::uuid;
 a.source_refs:=refs;
 -- The same length of time, ending today as in a run a person starts.
 later:=greatest(0,(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC')::date-(a.scope#>>'{period,to}')::date);
 a.scope:=jsonb_set(a.scope,'{period}',jsonb_build_object('from',to_char((a.scope#>>'{period,from}')::date+later,'YYYY-MM-DD'),
  'to',to_char((a.scope#>>'{period,to}')::date+later,'YYYY-MM-DD')));
 IF NOT jobs.study_visible(a,true) OR (SELECT count(*) FROM jobs.competitor_study WHERE workspace_id=t.workspace_id
    AND created_at>at_ms-86400000)>=10 THEN RETURN NULL; END IF;
 INSERT INTO jobs.competitor_study(workspace_id,organization_id,customer_id,actor,grant_id,epoch,stamp,generation,request_id,
  input_hash,host,scope,number,source_refs,state,due_at,deadline,created_at,expires_at,automatic)
 VALUES(a.workspace_id,a.organization_id,a.customer_id,t.actor,t.grant_id,t.epoch,t.stamp,gen_random_uuid(),request,
  token,a.host,a.scope,jobs.study_number(a.workspace_id),refs,'queued',at_ms+120000,at_ms+1800000,at_ms,at_ms+7776000000,true)
 ON CONFLICT DO NOTHING RETURNING * INTO a;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE data.competitor_study_watch SET last_source=token WHERE workspace_id=t.workspace_id AND actor=t.actor AND selection=t.selection;
 RETURN jobs.study_job(a);
END $$;

CREATE FUNCTION jobs.study_maintenance() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; t bigint:=billing.now_ms(); result jsonb:='[]'; why text; n int;
 sub data.competitor_study_watch; job jsonb; stale uuid;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 FOR a IN SELECT * FROM jobs.competitor_study WHERE finished_at IS NULL AND (coalesce(lease_until,due_at)<=t OR deadline<=t
   OR epoch<>app.config('epoch')::uuid) ORDER BY due_at LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
  why:=CASE WHEN a.epoch<>app.config('epoch')::uuid OR NOT jobs.study_visible(a,true) THEN 'no_access'
   WHEN a.deadline<=t THEN 'deadline' WHEN a.attempts>=2 THEN 'interrupted' END;
  UPDATE data.competitor_study_page SET status='skipped' WHERE workspace_id=a.workspace_id AND run_id=a.id AND status='started';
  GET DIAGNOSTICS n=ROW_COUNT;
  UPDATE jobs.competitor_study SET state=CASE WHEN why IS NULL THEN 'queued' ELSE 'failed' END,
   generation=gen_random_uuid(),lease_until=NULL,due_at=t+120000,skipped=skipped+n,attempts=attempts+1,
   finished_at=CASE WHEN why IS NOT NULL THEN t END,reason=coalesce(why,reason,CASE WHEN n>0 THEN 'interrupted' END),
   expires_at=CASE WHEN why IS NULL THEN expires_at ELSE least(expires_at,t+86400000) END
   WHERE workspace_id=a.workspace_id AND id=a.id RETURNING * INTO a;
  IF why IS NULL THEN result:=result||jobs.study_job(a); END IF;
 END LOOP;
 FOR sub IN SELECT * FROM data.competitor_study_watch WHERE enabled AND due_at<=t ORDER BY due_at LIMIT 30 FOR UPDATE SKIP LOCKED LOOP
  IF NOT EXISTS(SELECT FROM app.workspace WHERE id=sub.workspace_id FOR UPDATE SKIP LOCKED) THEN CONTINUE; END IF;
  IF EXISTS(SELECT FROM jobs.competitor_study WHERE workspace_id=sub.workspace_id AND finished_at IS NULL) THEN CONTINUE; END IF;
  job:=jobs.study_repeat(sub,t);
  IF job IS NOT NULL THEN result:=result||job; END IF;
  UPDATE data.competitor_study_watch SET due_at=t+86400000 WHERE workspace_id=sub.workspace_id AND actor=sub.actor AND selection=sub.selection;
 END LOOP;
 FOR stale IN SELECT r.brief FROM data.competitor_study_result r JOIN jobs.company_brief b
   ON b.id=r.brief AND b.workspace_id=r.workspace_id AND b.source='study' AND b.settled_at IS NULL
   WHERE r.wording_state='pending' AND NOT r.sent AND (r.preview->>'expires')::bigint<=t
   ORDER BY r.brief LIMIT 20 FOR UPDATE OF r SKIP LOCKED LOOP
  PERFORM jobs.settle_company_brief(stale,'failed',0,0,0);
 END LOOP;
 UPDATE data.competitor_study_result r SET wording_state='failed',reason=CASE WHEN b.charged_cents IS NULL THEN 'unknown_receipt' ELSE 'interrupted' END
  FROM jobs.company_brief b WHERE b.workspace_id=r.workspace_id AND b.id=r.brief AND b.source='study' AND b.settled_at IS NOT NULL
   AND r.wording_state='pending';
 DELETE FROM jobs.competitor_study x WHERE x.finished_at IS NOT NULL AND (x.expires_at<=t OR x.id IN (
  SELECT id FROM (SELECT id,row_number() OVER (PARTITION BY workspace_id,host ORDER BY number DESC) place
    FROM jobs.competitor_study WHERE finished_at IS NOT NULL) old WHERE place>20))
  AND NOT EXISTS(SELECT FROM data.competitor_study_result r WHERE r.workspace_id=x.workspace_id AND r.run_id=x.id AND r.wording_state='pending');
 RETURN result;
END $$;

CREATE FUNCTION jobs.study_alerts() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE answer jsonb; t bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('study_alerts'));
 WITH due AS (SELECT DISTINCT ON (a.organization_id,why) a.organization_id,a.actor,coalesce(r.brief,a.id) id,why
   FROM jobs.competitor_study a LEFT JOIN data.competitor_study_result r ON r.workspace_id=a.workspace_id AND r.run_id=a.id
   CROSS JOIN LATERAL (SELECT coalesce(r.reason,a.reason) why) y
   WHERE why IN ('gateway_off','unknown_receipt') AND NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=a.organization_id
     AND e.action='operatorIssue' AND e.after='study' AND e.target=why AND e.subject=coalesce(r.brief,a.id)::text)
   ORDER BY a.organization_id,why,a.number),
 recorded AS (INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,after)
   SELECT organization_id,t,'operatorIssue',actor,id::text,why,'study' FROM due RETURNING subject,target)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',subject,'reason',target,'day',to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
  'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id))),'[]') INTO answer FROM recorded;
 RETURN answer;
END $$;

-- Append to the live source lists. Everything else in both checks stays as it is.
DO $$
DECLARE r record; body text; changed integer:=0; list text:=$a$(ARRAY\['(?:ranking|stored)'::text[^]]*)\]$a$;
BEGIN
 FOR r IN SELECT conrelid::regclass rel,conname,pg_get_constraintdef(oid) definition,
   CASE conname WHEN 'data_proof_bound' THEN 2 ELSE 1 END lists FROM pg_constraint WHERE
  (conrelid='data.data_evidence'::regclass AND conname='data_proof_bound') OR
  (conrelid='jobs.company_brief'::regclass AND conname='company_brief_bound') LOOP
  IF regexp_count(r.definition,list)<>r.lists THEN RAISE EXCEPTION 'Unexpected check %',r.conname; END IF;
  body:=regexp_replace(r.definition,list,$b$\1, 'study'::text]$b$,'g'); changed:=changed+1;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',r.rel,r.conname,r.conname,body);
 END LOOP;
 IF changed<>2 THEN RAISE EXCEPTION 'Missing source constraint'; END IF;
END $$;

CREATE FUNCTION jobs.study_export(w uuid,file_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.competitor_study a WHERE a.workspace_id=w AND a.state IN ('partial','completed')
  AND file_name LIKE 'competitors-study-'||a.number||'-%' AND jobs.study_visible(a,false)
  AND jobs.study_released(a))
$$;

CREATE FUNCTION jobs.study_blocks(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.competitor_study a WHERE a.workspace_id=w AND a.finished_at IS NULL)
 OR EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id=w AND b.source='study' AND (b.settled_at IS NULL OR b.charged_cents IS NULL))
$$;

CREATE FUNCTION jobs.study_move() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.study_blocks(OLD.id) THEN RAISE SQLSTATE 'CF410'; END IF;
 DELETE FROM data.competitor_study_watch WHERE workspace_id=OLD.id;
 DELETE FROM jobs.competitor_study WHERE workspace_id=OLD.id AND organization_id=OLD.organization_id AND customer_id=OLD.customer_id;
 RETURN NEW;
END $$;
CREATE TRIGGER study_move BEFORE UPDATE OF customer_id,organization_id ON app.workspace FOR EACH ROW
 WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.organization_id IS DISTINCT FROM NEW.organization_id)
 EXECUTE FUNCTION jobs.study_move();

CREATE FUNCTION jobs.study_restore() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.competitor_study_watch WHERE epoch=OLD.epoch;
 UPDATE jobs.competitor_study SET state='failed',reason='interrupted',generation=gen_random_uuid(),lease_until=NULL,
   finished_at=billing.now_ms(),expires_at=least(expires_at,billing.now_ms()+86400000) WHERE epoch=OLD.epoch AND finished_at IS NULL;
 UPDATE data.competitor_study_result SET preview=NULL,wording_state=CASE WHEN wording_state='pending' THEN 'failed' ELSE wording_state END,
   reason=CASE WHEN wording_state='pending' THEN CASE WHEN sent THEN 'unknown_receipt' ELSE 'interrupted' END ELSE reason END;
 RETURN NEW;
END $$;
CREATE TRIGGER study_restore AFTER UPDATE OF epoch ON app.installation FOR EACH ROW
 WHEN (OLD.epoch IS DISTINCT FROM NEW.epoch) EXECUTE FUNCTION jobs.study_restore();

CREATE FUNCTION jobs.study_finding(a jobs.competitor_study,i jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('source','study','url',i->'target','rival',a.host,'subject',i->'subject','strategy',i->'id',
  'check',i->'check','evidence',(SELECT jsonb_agg(jsonb_build_object('url',v->'url','day',coalesce(v->>'day',a.source_refs->>'day'),
    'label',coalesce(nullif(left(v->>'title',90),''),i->>'subject'),'value',coalesce(nullif(v->'visits','null'),v->'top10Terms'),
    'unit',CASE WHEN jsonb_typeof(v->'visits')='number' THEN 'visits' WHEN jsonb_typeof(v->'top10Terms')='number' THEN 'terms' END) ORDER BY n)
    FROM jsonb_array_elements(i->'evidence') WITH ORDINALITY t(v,n) WHERE n<=2))
$$;
CREATE FUNCTION jobs.study_candidates(w uuid) RETURNS TABLE(fingerprint text,checked_at bigint,snapshot jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH recent AS MATERIALIZED (SELECT DISTINCT ON (a.scope-'period') a AS run,r.result FROM jobs.competitor_study a
  JOIN data.competitor_study_result r ON r.run_id=a.id AND r.workspace_id=w WHERE a.workspace_id=w AND jobs.study_visible(a,false)
   AND app.module_site('agents',false)=w ORDER BY a.scope-'period',a.number DESC)
 SELECT DISTINCT ON (jobs.study_ref(run,i)) jobs.study_ref(run,i),(run).finished_at,jobs.study_finding(run,i)
 FROM recent CROSS JOIN LATERAL jsonb_array_elements(result->'ideas') i
 WHERE i->>'target' IS NOT NULL AND octet_length(jobs.study_finding(run,i)::text)<=4096
  AND EXISTS(SELECT FROM app.workspace s JOIN data.url_ref u ON u.workspace_id=s.id AND u.host=0
   WHERE s.id=w AND i->>'target'='https://'||s.domain||u.path AND EXISTS(SELECT FROM data.audit_page p
    WHERE p.workspace_id=w AND p.url_id=u.id AND p.audit_id=((run).source_refs->>'audit')::uuid AND p.status=200))
 ORDER BY jobs.study_ref(run,i),(run).number DESC
$$;
CREATE FUNCTION jobs.study_proof(w uuid,v jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.competitor_study a JOIN data.competitor_study_result r ON r.workspace_id=w AND r.run_id=a.id
 CROSS JOIN LATERAL jsonb_array_elements(r.result->'ideas') i
 WHERE a.workspace_id=w AND a.host=v->>'rival' AND jobs.study_visible(a,false) AND jobs.study_finding(a,i)=v)
$$;

-- Only compare the same measured feature on the same own page.
CREATE FUNCTION jobs.study_value(f jsonb,attribute text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE attribute WHEN 'words' THEN (f#>>'{content,words}')::numeric
  WHEN 'images' THEN (f#>>'{technical,images}')::numeric
  WHEN 'titleChars' THEN length(f->>'title') END
$$;

CREATE FUNCTION jobs.study_followup(w uuid,b data.data_evidence,since bigint)
RETURNS TABLE(moment bigint,outcome text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH target AS (
  SELECT u.id,i->>'subject' AS feature,(i#>>'{figures,strong}')::numeric AS desired
  FROM jobs.competitor_study a JOIN data.competitor_study_result r ON r.run_id=a.id AND r.workspace_id=w
  CROSS JOIN LATERAL jsonb_array_elements(r.result->'ideas') i
  JOIN app.workspace s ON s.id=w JOIN data.url_ref u ON u.workspace_id=w AND u.host=0 AND 'https://'||s.domain||u.path=i->>'target'
  WHERE b.source='study' AND a.workspace_id=w AND a.host=b.snapshot->>'rival' AND i->>'kind'='feature'
   AND jobs.study_finding(a,i)=b.snapshot AND jobs.study_visible(a,false)
  ORDER BY a.number DESC LIMIT 1
 )
 SELECT later.checked_at,CASE WHEN abs(later.val-t.desired)<abs(earlier.val-t.desired) THEN 'improved'
  WHEN abs(later.val-t.desired)>abs(earlier.val-t.desired) THEN 'worse' ELSE 'unchanged' END
 FROM target t
 CROSS JOIN LATERAL (SELECT jobs.study_value(p.facts,t.feature) val
  FROM data.audit x JOIN data.audit_page p ON p.audit_id=x.id AND p.workspace_id=w AND p.url_id=t.id AND p.status=200
  WHERE x.workspace_id=w AND x.checked_at<=since ORDER BY x.checked_at DESC LIMIT 1) earlier
 CROSS JOIN LATERAL (SELECT x.checked_at,jobs.study_value(p.facts,t.feature) val
  FROM data.audit x JOIN data.audit_page p ON p.audit_id=x.id AND p.workspace_id=w AND p.url_id=t.id AND p.status=200
  WHERE x.workspace_id=w AND x.checked_at>since ORDER BY x.checked_at LIMIT 1) later
 WHERE t.desired IS NOT NULL AND earlier.val IS NOT NULL AND later.val IS NOT NULL
$$;

-- Every edit is anchored in the installed body. Keep other products and prior branches.
DO $$
DECLARE r record; body text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 -- The chat reads saved studies. Plans and personal notices stay closed, as does all of it for agents.
 ('app.chat_reader()',$a$('backlinks',ARRAY['overview'$a$,
  $b$('competitors',ARRAY['study_list','study_detail','study_pages']),
       ('backlinks',ARRAY['overview'$b$),
 ('app.export_open(uuid,uuid,text,text,text)',$a$SELECT * INTO p FROM app.identity();$a$,
  $b$IF kind_name='competitors.study' AND jobs.study_export(w,file_name) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO p FROM app.identity();$b$),
 ('app.export_find(uuid,uuid,uuid)',$a$WHERE f.id=file$a$,$b$WHERE (f.kind<>'competitors.study' OR jobs.study_export(w,f.name)) AND f.id=file$b$),
 ('app.handover_blocks(app.workspace,uuid)',$a$THEN 'jobs' END,$a$,$b$OR jobs.study_blocks(s.id) THEN 'jobs' END,$b$),
 ('app.customer_context(uuid,text,integer,uuid,uuid)',$a$RETURN details;$a$,
  $b$IF details ? 'customer' AND jobs.study_blocks(w) THEN RETURN jsonb_build_object('error','conflict'); END IF; RETURN details;$b$),
 ('app.empty_domain_data(app.workspace)',$a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,$b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.competitor_study WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.competitor_study_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.competitor_study_result WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.competitor_study_watch WHERE workspace_id=s.id)$b$),
 ('data.task_origin(uuid,uuid)',$a$WHEN 'gap' THEN 'competitors'$a$,$b$WHEN 'study' THEN 'competitors' WHEN 'gap' THEN 'competitors'$b$),
 ('data.data_feature(text)',$a$WHEN 'gap' THEN 'keywords'$a$,$b$WHEN 'study' THEN 'keywords' WHEN 'gap' THEN 'keywords'$b$),
 ('data.data_candidates(uuid,text,bigint)',$a$(SELECT 'ranking',data.data_fingerprint$a$,
  $b$SELECT 'study'::text,sc.fingerprint,NULL::uuid,NULL::uuid,sc.checked_at,sc.snapshot FROM jobs.study_candidates(w) sc
   UNION ALL (SELECT 'ranking',data.data_fingerprint$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',$a$SELECT r.observed_at,NULL::uuid,$a$,
  $b$SELECT x.moment,NULL::uuid,x.outcome,b.snapshot FROM jobs.study_followup(w,b,since) x WHERE b.source='study'
   UNION ALL SELECT r.observed_at,NULL::uuid,$b$),
 ('data.finding_shared(uuid,text,uuid,uuid,bigint)',$a$WHEN kind='ranking'$a$,
  $b$WHEN kind='study' THEN app.grant_allows(w,'competitors','read') WHEN kind='ranking'$b$),
 ('data.data_proof(data.data_evidence)',$a$WHEN NOT data.finding_shared($a$,
  $b$WHEN (e.source='study' AND NOT jobs.study_proof(e.workspace_id,e.snapshot)) OR NOT data.finding_shared($b$),
 ('jobs.note_agent_order()',$a$o.kind NOT IN ('knowledge.brief','local.answer') OR o.mandate_id IS NULL$a$,
  $b$(o.kind NOT IN ('knowledge.brief','local.answer','competitors.wording') OR (o.kind<>'competitors.wording' AND o.mandate_id IS NULL))$b$),
 ('jobs.note_agent_order()',$a$IF NEW.workspace_id IS DISTINCT FROM o.workspace_id THEN$a$,
  $b$IF origin='brief' AND ((o.kind='competitors.wording') IS DISTINCT FROM (to_jsonb(NEW)->>'source'='study'))
   THEN RAISE insufficient_privilege; END IF;
  IF NEW.workspace_id IS DISTINCT FROM o.workspace_id THEN$b$),
 ('jobs.brief_module(text)',$a$WHEN 'review' THEN 'keywords'$a$,$b$WHEN 'study' THEN 'keywords' WHEN 'review' THEN 'keywords'$b$),
 ('jobs.brief_tool(text)',$a$WHEN 'analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'study' THEN 'studyWording' WHEN 'analysis' THEN 'websiteAnalysis'$b$),
 ('jobs.run_area(text,text)',$a$WHEN 'websiteAnalysis' THEN 'knowledge'$a$,$b$WHEN 'websiteAnalysis' THEN 'knowledge' WHEN 'studyWording' THEN 'competitors'$b$),
 ('billing.operator_ai_receipts(bigint,bigint)',$a$WHEN b.source='analysis' THEN 'websiteAnalysis'$a$,$b$WHEN b.source='analysis' THEN 'websiteAnalysis' WHEN b.source='study' THEN 'studyWording'$b$),
 ('billing.operator_totals(bigint,bigint,boolean)',$a$WHEN 'analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'analysis' THEN 'websiteAnalysis' WHEN 'study' THEN 'studyWording'$b$),
 ('jobs.company_brief_paid(uuid)',$a$WHERE b.source NOT IN$a$,$b$WHERE b.source<>'study' AND b.source NOT IN$b$),
 ('jobs.brief_words(text)',$a$WHEN 'answer_lab' THEN$a$,$b$WHEN 'study' THEN 'Tiefenanalyse Formulierung Deep analysis wording' WHEN 'answer_lab' THEN$b$),
 ('jobs.brief_shown(uuid,text)',$a$ELSE true END$a$,
  $b$WHEN 'study' THEN app.channel()='app' OR app.grant_allows(w,'competitors','read') ELSE true END$b$),
 ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',$a$IF origin='review' THEN$a$,
  $b$IF origin='study' THEN PERFORM pg_advisory_xact_lock(hashtext('cf.agent_source')); END IF;
  IF origin='study' AND (binding->>'channel' IS DISTINCT FROM 'connect' AND app.service_mode()='selfhost' AND app.agent_source()='own_key'
   AND (app.channel()='app' OR app.grant_allows(w,'competitors','buy')) AND app.agents_enabled(team,w)) IS NOT TRUE
   THEN RETURN 'channel'; END IF;
  IF origin='review' THEN$b$)
 ) changes(routine,marker,replacement) LOOP
  body:=pg_get_functiondef(r.routine::regprocedure);
  IF cardinality(string_to_array(body,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
  EXECUTE replace(body,r.marker,r.replacement);
 END LOOP;
END $$;

CREATE FUNCTION jobs.study_text(w uuid,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; r data.competitor_study_result; team uuid:=app.config('org')::uuid; t bigint:=billing.now_ms();
 own boolean; held jsonb; ref uuid:=(q->>'ref')::uuid; lang text:=q->>'language'; plan jsonb:=q->'plan';
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_purchase(w);
 IF app.channel()<>'app' AND (app.grant_allows(w,'competitors','buy') AND app.grant_allows(w,'competitors','read')) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
 own:=coalesce(app.service_mode()='selfhost' AND app.agent_source()='own_key' AND app.agents_enabled(team,w)
   AND app.preferences(w)->>'canBuy'='true',false);
 IF op='check' THEN RETURN to_jsonb(own); END IF;
 IF NOT own THEN RETURN NULL; END IF;
 IF op='desk' THEN RETURN app.agent_model_desk(team); END IF;
 SELECT * INTO a FROM jobs.competitor_study x WHERE workspace_id=w AND id=(q->>'id')::uuid AND jobs.study_visible(x,false);
 IF NOT FOUND OR lang NOT IN ('de','en') THEN RETURN NULL; END IF;
 SELECT * INTO r FROM data.competitor_study_result WHERE workspace_id=w AND run_id=a.id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op='reuse' THEN
  IF r.variants ? lang AND r.wording_state<>'pending' AND r.reason IS DISTINCT FROM 'unknown_receipt' THEN
   UPDATE data.competitor_study_result SET variants=jsonb_set(variants,'{current}',to_jsonb(lang)),wording_state='ready',reason=NULL
    WHERE workspace_id=w AND run_id=a.id;
   RETURN '"reused"';
  END IF;
  RETURN to_jsonb(CASE WHEN r.wording_state='pending' OR r.reason='unknown_receipt' THEN 'running' ELSE 'open' END);
 END IF;
 IF r.brief=ref AND op='load' AND r.preview->>'buyer'=app.session_digest()
   AND r.preview#>>'{plan,language}'=lang AND r.preview#>>'{plan,maximumCents}'=q->>'maximumCents' AND r.preview->>'ref'=ref::text THEN RETURN '"known"'; END IF;
 IF r.wording_state='pending' OR r.reason='unknown_receipt' OR r.variants ? lang THEN RETURN NULL; END IF;
 IF op='load' THEN
  IF r.preview->>'buyer'=app.session_digest() AND r.preview->>'ref'=ref::text AND r.preview->>'stamp'=app.config('stamp')
   AND r.preview->>'epoch'=app.config('epoch') AND (r.preview->>'expires')::bigint>t AND r.preview#>>'{plan,language}'=lang
   THEN RETURN r.preview->'plan'; END IF;
  RETURN NULL;
 END IF;
 IF plan->>'id' IS DISTINCT FROM a.id::text OR plan->>'language' IS DISTINCT FROM lang OR ref IS NULL THEN RAISE insufficient_privilege; END IF;
 held:=jsonb_build_object('ref',ref,'plan',plan,'stamp',app.config('stamp'),'buyer',app.session_digest(),'epoch',app.config('epoch'),
   'grant',app.buying_connection(),'channel',app.channel());
 IF op='preview' AND app.channel()='app' AND (q->>'expires')::bigint BETWEEN t+1 AND t+300000 THEN
  UPDATE data.competitor_study_result SET preview=held||jsonb_build_object('expires',q->'expires') WHERE workspace_id=w AND run_id=a.id;
  RETURN 'true';
 END IF;
 IF op='accept' AND EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id=w AND b.organization_id=team AND b.customer_id=a.customer_id
   AND b.actor=app.config('actor') AND b.source='study' AND b.id=ref AND b.maximum_cents=(plan->>'maximumCents')::integer AND b.settled_at IS NULL)
   AND ((app.channel()='app' AND r.preview-'expires'=held AND (r.preview->>'expires')::bigint>t) OR
    ((jobs.agent_purchase()).id=ref AND (jobs.agent_purchase()).kind='competitors.wording')) THEN
  UPDATE data.competitor_study_result SET preview=held||jsonb_build_object('expires',t+300000),brief=ref,
   wording_state='pending',sent=false,reason=NULL WHERE workspace_id=w AND run_id=a.id;
  RETURN 'true';
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION jobs.study_reserved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM data.competitor_study_result r WHERE r.workspace_id=NEW.workspace_id
   AND r.brief=NEW.id AND r.wording_state='pending' AND NEW.price_version IS NULL
   AND r.preview#>>'{plan,id}'=r.run_id::text AND (r.preview#>>'{plan,maximumCents}')::integer=NEW.maximum_cents)
  THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER study_reserved AFTER INSERT ON jobs.company_brief DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (NEW.source='study') EXECUTE FUNCTION jobs.study_reserved();

CREATE FUNCTION jobs.study_wording(op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.competitor_study; r data.competitor_study_result; b jobs.company_brief; t bigint:=billing.now_ms(); gen uuid; allow_send boolean;
 words jsonb:=q->'words'; why text:=q->>'reason'; cost jsonb:=q->'cost'; lang text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF op='next' THEN
  SELECT * INTO r FROM data.competitor_study_result WHERE wording_state='pending' AND NOT sent
   AND coalesce((preview->>'lease')::bigint,0)<=t ORDER BY brief LIMIT 1 FOR UPDATE SKIP LOCKED;
 ELSE
  SELECT * INTO r FROM data.competitor_study_result WHERE wording_state='pending' AND brief=(q->>'ref')::uuid
   AND preview->>'generation'=q->>'generation' AND preview->>'epoch'=app.config('epoch') FOR UPDATE;
 END IF;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO a FROM jobs.competitor_study WHERE workspace_id=r.workspace_id AND id=r.run_id;
 SELECT * INTO b FROM jobs.company_brief WHERE workspace_id=r.workspace_id AND organization_id=a.organization_id
   AND customer_id=a.customer_id AND id=r.brief AND source='study' AND settled_at IS NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.agent_source'));
 allow_send:=r.preview->>'epoch'=app.config('epoch') AND (r.preview->>'expires')::bigint>t
  AND app.service_mode()='selfhost' AND app.agent_source()='own_key' AND jobs.study_visible(a,true)
  AND app.agents_enabled(b.organization_id,b.workspace_id) AND app.agent_model_open(b.organization_id,r.preview#>>'{plan,price,model}')
  AND EXISTS(SELECT FROM app.authority(b.actor,b.workspace_id) x JOIN app.membership m ON m.organization_id=x.org AND m.user_id=b.actor
   WHERE x.org=b.organization_id AND x.customer=b.customer_id AND x.stamp=r.preview->>'stamp' AND x.writable
    AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit')))
  AND NOT jobs.buyer_signed_off(b.actor,r.preview->>'buyer',b.created_at)
  AND jobs.buyer_may_spend(b.workspace_id,b.organization_id,b.customer_id,b.actor,b.maximum_cents)
  AND jobs.company_brief_current(b.id) AND jobs.agent_may_send('brief',b.id);
 IF allow_send AND r.preview->>'grant' IS NOT NULL THEN
  a.actor:=b.actor; a.grant_id:=(r.preview->>'grant')::uuid; a.stamp:=r.preview->>'stamp';
  a.source_refs:=jsonb_set(a.source_refs,'{channel}',r.preview->'channel');
  allow_send:=jobs.study_actor(a.workspace_id,a.actor,a.grant_id,a.stamp,'buy')
   AND NOT EXISTS(SELECT FROM jobs.competitor_study z CROSS JOIN LATERAL jsonb_array_elements(z.source_refs->'docs') d
    JOIN data.domain_observation o ON o.document_id=(d->>'id')::uuid AND o.workspace_id=(d->>'site')::uuid
    WHERE z.workspace_id=a.workspace_id AND z.id IN (a.id,a.previous_id) AND jobs.study_market(a,o) IS NOT TRUE)
   AND NOT EXISTS(SELECT FROM (SELECT 'rankings' area WHERE jsonb_array_length(a.source_refs->'ranks')>0
     UNION SELECT CASE WHEN d->>'kind'='links' THEN 'backlinks' ELSE 'domains' END FROM jsonb_array_elements(a.source_refs->'docs') d
     UNION SELECT jsonb_array_elements_text(a.source_refs->'features')) f WHERE NOT EXISTS(
      SELECT FROM app.grant_right gr WHERE gr.grant_id=a.grant_id AND gr.area=f.area AND gr.need='read'))
   AND NOT EXISTS(SELECT FROM (SELECT DISTINCT x->>'profile' p FROM jsonb_array_elements(a.source_refs->'ranks') x) profiles
    WHERE p<>'' AND jobs.study_ranks(a,p) IS NOT TRUE);
 END IF;
 IF op='next' THEN
  gen:=gen_random_uuid();
  UPDATE data.competitor_study_result SET preview=preview||jsonb_build_object('generation',gen,'lease',t+120000)
   WHERE workspace_id=r.workspace_id AND run_id=r.run_id AND brief=b.id;
  RETURN jsonb_build_object('ref',b.id,'generation',gen,'plan',r.preview->'plan','ideas',CASE WHEN allow_send THEN r.result->'ideas' ELSE '[]' END);
 ELSIF op='send' THEN
  IF r.sent OR allow_send IS NOT TRUE OR (r.preview->>'lease')::bigint<=t THEN RETURN 'false'; END IF;
  UPDATE data.competitor_study_result SET sent=true WHERE workspace_id=r.workspace_id AND run_id=r.run_id AND brief=b.id;
  RETURN 'true';
 ELSIF op<>'finish' THEN RAISE insufficient_privilege; END IF;
 IF NOT r.sent THEN cost:='{"chargedCents":0,"supplierCents":0,"usd":"0"}'; why:='no_access';
 ELSIF cost->>'usd' IS NULL THEN why:='unknown_receipt';
 ELSIF allow_send IS NOT TRUE THEN why:='no_access'; END IF;
 IF why IS NULL AND (words IS NULL OR jsonb_typeof(words)<>'object') THEN why:='invalid_response'; END IF;
 lang:=r.preview#>>'{plan,language}';
 UPDATE data.competitor_study_result SET reason=why,wording_state=CASE WHEN why IS NULL THEN 'ready' ELSE 'failed' END,
   variants=CASE WHEN why IS NULL THEN coalesce(variants,'{}')||jsonb_build_object(lang,words,'current',lang) ELSE variants END
  WHERE workspace_id=r.workspace_id AND run_id=r.run_id AND brief=b.id;
 PERFORM jobs.settle_company_brief(b.id,CASE WHEN why IS NULL THEN 'ready' ELSE 'failed' END,
  (cost->>'supplierCents')::int,(cost->>'chargedCents')::int,(cost->>'usd')::numeric);
 RETURN 'true';
END $$;

DO $$
DECLARE r regprocedure;
BEGIN
 FOR r IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace='jobs'::regnamespace
   AND starts_with(p.proname,'study_') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',r);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION jobs.study_inventory(uuid),jobs.study_read(uuid,text,jsonb),jobs.study_command(uuid,text,jsonb,jsonb),
 jobs.study_text(uuid,text,jsonb),jobs.study_wording(text,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.study_work(jsonb,text,jsonb),jobs.study_maintenance(),jobs.study_alerts() TO cf_worker;
