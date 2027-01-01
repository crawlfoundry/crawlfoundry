-- Search lab. The existing evidence and text order remain the owners of tasks and money.
ALTER TABLE data.data_evidence DROP CONSTRAINT data_proof_bound,
 ADD CONSTRAINT data_proof_bound CHECK ("data"."data_evidence"."source" in ('ranking','gap','link','market','spam','answer_lab') and ("data"."data_evidence"."source"='ranking')=("data"."data_evidence"."keyword_id" is not null) and ("data"."data_evidence"."source" in ('ranking','market','spam','answer_lab'))=("data"."data_evidence"."document_id" is null) and "data"."data_evidence"."baseline"=("data"."data_evidence"."outcome"='baseline') and "data"."data_evidence"."outcome" in ('baseline','improved','unchanged','worse') and "data"."data_evidence"."checked_at" < "data"."data_evidence"."expires_at" and jsonb_typeof("data"."data_evidence"."snapshot")='object' and "data"."data_evidence"."snapshot"->>'source'="data"."data_evidence"."source" and octet_length("data"."data_evidence"."snapshot"::text)<=4096);

ALTER TABLE app.address_counter DROP CONSTRAINT address_counter_kind_check, ADD CONSTRAINT address_counter_kind_check
 CHECK (kind IN ('run','job','schedule','package','document','connection','answer_lab'));
CREATE TABLE data.answer_lab (
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 id uuid PRIMARY KEY,
 number integer NOT NULL,
 before_id uuid,
 request uuid NOT NULL,
 actor text NOT NULL,
 customer_id uuid NOT NULL,
 revision integer NOT NULL,
 question text NOT NULL,
 prompt uuid,
 prompt_version integer,
 target text,
 speaker text,
 market text NOT NULL,
 language text NOT NULL,
 device text NOT NULL,
 rule integer NOT NULL,
 request_hash text NOT NULL,
 input jsonb NOT NULL,
 sources jsonb NOT NULL,
 selection jsonb,
 result jsonb,
 state text NOT NULL,
 reason text,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 removed boolean NOT NULL,
 CONSTRAINT lab_site_id UNIQUE (workspace_id,id),
 CONSTRAINT lab_site_number UNIQUE (workspace_id,number),
 CONSTRAINT lab_request UNIQUE (workspace_id,actor,request),
 CONSTRAINT lab_runs_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 CONSTRAINT lab_runs_organization_id_fk FOREIGN KEY (organization_id) REFERENCES app.organization(id) ON DELETE CASCADE,
 CONSTRAINT lab_reason CHECK (reason in ('cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')),
 CONSTRAINT lab_state CHECK (state in ('queued','running','ready','partial','stopped','failed')),
 CONSTRAINT lab_limits CHECK (number>0 and revision>0 and rule>0 and length(question) between 1 and 400 and length(target)<=4096 and (prompt is null)=(prompt_version is null) and expires_at between created_at+1 and created_at+7776000000),
 CONSTRAINT lab_data CHECK (jsonb_typeof(input)='object' and octet_length(input::text)<=655360 and jsonb_typeof(sources)='object' and octet_length(sources::text)<=1048576 and jsonb_array_length(selection)<=24 and jsonb_typeof(result)='object' and octet_length(result::text)<=1048576)
);
CREATE INDEX lab_site_time ON data.answer_lab (workspace_id,created_at);

CREATE TABLE data.answer_lab_text (
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 id uuid PRIMARY KEY,
 run_id uuid NOT NULL,
 origin text NOT NULL,
 page text NOT NULL,
 version text NOT NULL,
 words text NOT NULL,
 read_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CONSTRAINT lab_text_version UNIQUE (workspace_id,run_id,origin,page,version),
 CONSTRAINT lab_texts_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 CONSTRAINT lab_texts_organization_id_fk FOREIGN KEY (organization_id) REFERENCES app.organization(id) ON DELETE CASCADE,
 CONSTRAINT lab_texts_run_id_fk FOREIGN KEY (workspace_id,run_id) REFERENCES data.answer_lab(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT lab_text_limits CHECK (origin in ('own','cited') and length(page) between 1 and 1500 and length(version) between 1 and 200 and length(words) between 1 and 150000 and octet_length(words)<=600000 and expires_at between read_at+1 and read_at+case origin when 'own' then 7776000000 else 86400000 end)
);
CREATE INDEX lab_text_expiry ON data.answer_lab_text (expires_at);

CREATE TABLE jobs.answer_lab (
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 id uuid PRIMARY KEY,
 run_id uuid,
 purpose text NOT NULL,
 actor text NOT NULL,
 customer_id uuid NOT NULL,
 buyer_hash text NOT NULL,
 stamp text NOT NULL,
 epoch uuid NOT NULL,
 delivery uuid NOT NULL,
 generation uuid,
 lease_until bigint,
 deadline bigint NOT NULL,
 created_at bigint NOT NULL,
 state text NOT NULL,
 plan jsonb,
 order_id uuid,
 stop boolean NOT NULL,
 reason text,
 attempts integer NOT NULL,
 CONSTRAINT lab_job_key UNIQUE (workspace_id,id),
 CONSTRAINT lab_order UNIQUE (order_id),
 CONSTRAINT lab_jobs_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 CONSTRAINT lab_jobs_organization_id_fk FOREIGN KEY (organization_id) REFERENCES app.organization(id) ON DELETE CASCADE,
 CONSTRAINT lab_jobs_run_id_fk FOREIGN KEY (workspace_id,run_id) REFERENCES data.answer_lab(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT lab_job_reason CHECK (reason in ('cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')),
 CONSTRAINT lab_job_state CHECK (state in ('preview','queued','running','waiting','unknown','finished','failed','stopped') and purpose in ('prepare','calibrate','answers','rewrite') and (purpose='calibrate')=(run_id is null)),
 CONSTRAINT lab_job_limits CHECK (attempts>=0 and deadline>created_at and (state<>'preview' or deadline<=created_at+300000) and (plan is null or (jsonb_typeof(plan)='object' and plan->>'channel'='selfhost' and (plan->>'maximumCents')::integer>=0 and plan->'price' is not null and octet_length(plan::text)<=16384)))
);
CREATE INDEX lab_deadline ON jobs.answer_lab (state,deadline);
CREATE UNIQUE INDEX lab_active ON jobs.answer_lab (workspace_id,actor) WHERE state in ('queued','running','waiting') and purpose<>'calibrate';
CREATE UNIQUE INDEX lab_one_job ON jobs.answer_lab (workspace_id,run_id,purpose) WHERE state in ('queued','running','waiting','unknown');
CREATE UNIQUE INDEX lab_checking ON jobs.answer_lab (workspace_id) WHERE purpose='calibrate' and state in ('queued','running');

CREATE TABLE jobs.answer_lab_part (
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 job_id uuid NOT NULL,
 part integer NOT NULL,
 operation_id uuid NOT NULL,
 state text NOT NULL,
 sent_at bigint,
 receipt_id text,
 usd text,
 unbilled boolean NOT NULL,
 result jsonb,
 reason text,
 CONSTRAINT answer_lab_part_workspace_id_job_id_part_pk PRIMARY KEY (workspace_id,job_id,part),
 CONSTRAINT lab_operation UNIQUE (operation_id),
 CONSTRAINT lab_receipt UNIQUE (receipt_id),
 CONSTRAINT lab_parts_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 CONSTRAINT lab_parts_organization_id_fk FOREIGN KEY (organization_id) REFERENCES app.organization(id) ON DELETE CASCADE,
 CONSTRAINT lab_parts_job_id_fk FOREIGN KEY (workspace_id,job_id) REFERENCES jobs.answer_lab(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT lab_part_reason CHECK (reason in ('cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')),
 CONSTRAINT lab_part_limits CHECK (part between 1 and 10 and state in ('pending','sent','unknown','finished') and (state='pending')=(sent_at is null) and (usd is null or usd ~ '^[0-9]{1,10}([.][0-9]{1,18})?$') and (result is null or (jsonb_typeof(result)='object' and octet_length(result::text)<=65536 and jsonb_array_length(result->'sentences')<=20)))
);
CREATE INDEX lab_part_status ON jobs.answer_lab_part (state,sent_at);

CREATE TABLE data.answer_lab_check (
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 answer uuid NOT NULL,
 rule integer NOT NULL,
 version integer NOT NULL,
 digest text,
 k integer,
 m integer,
 hits jsonb,
 pairs jsonb,
 reason text,
 dirty boolean NOT NULL,
 checked_at bigint,
 expires_at bigint,
 CONSTRAINT answer_lab_check_workspace_id_answer_rule_pk PRIMARY KEY (workspace_id,answer,rule),
 CONSTRAINT lab_checks_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 CONSTRAINT lab_checks_organization_id_fk FOREIGN KEY (organization_id) REFERENCES app.organization(id) ON DELETE CASCADE,
 CONSTRAINT lab_check_reason CHECK (reason in ('cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')),
 CONSTRAINT lab_score_limits CHECK (rule>0 and version>=0 and k between 1 and m-1 and m between 2 and 10 and jsonb_typeof(hits)='object' and jsonb_typeof(pairs)='object')
);
CREATE INDEX lab_dirty ON data.answer_lab_check (dirty,workspace_id,checked_at);

-- The counted answers predate the Drizzle schema.
ALTER TABLE data.answer_lab_check ADD CONSTRAINT lab_answer FOREIGN KEY(workspace_id,answer)
 REFERENCES data.visibility_answer(workspace_id,answer) ON DELETE CASCADE;
ALTER TABLE data.answer_lab ADD CONSTRAINT lab_before FOREIGN KEY(workspace_id,before_id)
 REFERENCES data.answer_lab(workspace_id,id) ON DELETE SET NULL (before_id);
CREATE FUNCTION data.answer_lab_tenant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM app.workspace s WHERE s.id=NEW.workspace_id AND s.organization_id=NEW.organization_id)
 THEN RAISE foreign_key_violation; END IF;
 RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['jobs.answer_lab_part','jobs.answer_lab','data.answer_lab_text','data.answer_lab_check','data.answer_lab'] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK(true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker,cf_auth',t);
   EXECUTE format('CREATE TRIGGER check_lab_tenant BEFORE INSERT OR UPDATE OF workspace_id,organization_id ON %s FOR EACH ROW EXECUTE FUNCTION data.answer_lab_tenant()',t);
   INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
     SELECT max(position)+1,t,'erase','workspace_id=$1','organization_id=$1',NULL,'{}','search lab' FROM app.erasure_rule;
 END LOOP;
END $$;
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('ai_visibility','read','visibility'),('ai_visibility','write','visibility'),('ai_visibility','delete','visibility'),
 ('ai_visibility','buy','visibility'),('ai_visibility','buy',''),('actions','read','visibility'),('actions','write','visibility'),
 ('content','write','visibility') ON CONFLICT DO NOTHING;

CREATE FUNCTION jobs.answer_lab_direct() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode()='selfhost' AND app.supply_source('answers')='own_key'
$$;
ALTER TABLE jobs.company_brief DROP CONSTRAINT company_brief_bound, ADD CONSTRAINT company_brief_bound CHECK (
 source IN ('stored','address','document','review','analysis','answer_lab') AND (NOT automatic OR source='stored')
 AND (source='review')=(review_id IS NOT NULL) AND (source<>'answer_lab' OR price_version IS NULL)
 AND (result IS NULL OR result IN ('ready','little','failed')));
-- The list of orders reads names, rights and progress of a text through small functions of its own.
CREATE FUNCTION jobs.brief_words(origin text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE origin WHEN 'review' THEN 'Antwort auf eine Rezension Vorschlag Answer to a review Suggestion'
  WHEN 'analysis' THEN 'Auswertung der Website Website analysis' WHEN 'answer_lab' THEN 'Such-Labor Search lab'
  ELSE 'Zusammenfassung der Website Website summary' END
$$;
CREATE FUNCTION jobs.brief_shown(w uuid,origin text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE origin WHEN 'review' THEN jobs.run_shown(w,'local') WHEN 'answer_lab' THEN jobs.run_shown(w,'ai_visibility') ELSE true END
$$;
CREATE FUNCTION jobs.answer_lab_progress(ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('stopping',j.stop,'sent',
  (SELECT count(*) FROM jobs.answer_lab_part p WHERE p.workspace_id=j.workspace_id AND p.job_id=j.id AND sent_at IS NOT NULL))
  FROM jobs.company_brief b JOIN jobs.answer_lab j ON j.order_id=b.id AND j.workspace_id=b.workspace_id
   AND j.organization_id=b.organization_id WHERE b.id=ref),'{}'::jsonb)
$$;
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('jobs.brief_module(text)',$a$WHEN 'review' THEN 'keywords'$a$,$b$WHEN 'answer_lab' THEN 'visibility' WHEN 'review' THEN 'keywords'$b$),
 ('jobs.brief_tool(text)',$a$WHEN 'analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'analysis' THEN 'websiteAnalysis' WHEN 'answer_lab' THEN 'answerLab'$b$),
 ('jobs.company_brief_paid(uuid)',$a$b.source NOT IN ('review','analysis')$a$,$b$b.source NOT IN ('review','analysis','answer_lab')$b$),
 ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',$a$PERFORM app.lock_module(w,jobs.brief_module(origin));$a$,
  $b$PERFORM app.lock_module(w,jobs.brief_module(origin));
 IF origin='answer_lab' THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.supply_source'));
   IF jobs.answer_lab_direct() IS NOT TRUE OR binding->>'channel'='connect' THEN RETURN 'channel'; END IF;
 END IF;$b$),
 ('jobs.close_company_briefs()',$a$FOR ref IN SELECT b.id FROM jobs.company_brief b WHERE$a$,
  $b$FOR ref IN SELECT b.id FROM jobs.company_brief b WHERE b.source<>'answer_lab' AND$b$),
 ('jobs.note_agent_order()',$a$IF origin='brief' AND o.kind<>'knowledge.analysis' AND ($a$,
  $b$IF origin='brief' AND ((o.kind='ai_visibility.lab') IS DISTINCT FROM (to_jsonb(NEW)->>'source'='answer_lab')
   OR (o.kind='ai_visibility.lab' AND (NEW.id<>o.id OR (to_jsonb(NEW)->>'maximum_cents')::integer IS DISTINCT FROM o.maximum_cents)))
 THEN RAISE insufficient_privilege; END IF;
 IF origin='brief' AND o.kind NOT IN ('knowledge.analysis','ai_visibility.lab') AND ($b$),
 ('jobs.purchase_entries(uuid,uuid,boolean)',$a$CASE b.source WHEN 'review' THEN 'Antwort auf eine Rezension Vorschlag Answer to a review Suggestion' WHEN 'analysis' THEN 'Auswertung der Website Website analysis'
     ELSE 'Zusammenfassung der Website Website summary' END$a$,'jobs.brief_words(b.source)'),
 ('jobs.purchase_entries(uuid,uuid,boolean)',$a$CASE WHEN b.source='analysis' THEN coalesce(($a$,
  $b$CASE WHEN b.source='answer_lab' THEN jobs.answer_lab_progress(b.id) WHEN b.source='analysis' THEN coalesce(($b$),
 ('jobs.purchase_entries(uuid,uuid,boolean)',$a$AND (b.source<>'review' OR jobs.run_shown(w,'local'))$a$,'AND jobs.brief_shown(w,b.source)'),
 -- The list of runs reads the same purchases through its own function.
 ('jobs.purchase_entries(uuid,uuid,boolean,uuid[],text[],bigint,bigint,boolean,boolean)',$a$CASE b.source WHEN 'review' THEN 'Antwort auf eine Rezension Vorschlag Answer to a review Suggestion' WHEN 'analysis' THEN 'Auswertung der Website Website analysis'
     ELSE 'Zusammenfassung der Website Website summary' END$a$,'jobs.brief_words(b.source)'),
 ('jobs.purchase_entries(uuid,uuid,boolean,uuid[],text[],bigint,bigint,boolean,boolean)',$a$CASE WHEN b.source='analysis' THEN coalesce(($a$,
  $b$CASE WHEN b.source='answer_lab' THEN jobs.answer_lab_progress(b.id) WHEN b.source='analysis' THEN coalesce(($b$),
 ('jobs.purchase_entries(uuid,uuid,boolean,uuid[],text[],bigint,bigint,boolean,boolean)',$a$AND (b.source<>'review' OR jobs.run_shown(w,'local'))$a$,'AND jobs.brief_shown(w,b.source)'),
 ('billing.booking_job(uuid,text,uuid)',$a$WHEN 'analysis' THEN 'website_analysis'$a$,$b$WHEN 'analysis' THEN 'website_analysis' WHEN 'answer_lab' THEN 'answer_lab'$b$),
 ('billing.monthly_usage(uuid,uuid,text)',$a$WHEN 'website_analysis' THEN j.purpose$a$,$b$WHEN 'website_analysis' THEN j.purpose WHEN 'answer_lab' THEN j.purpose$b$),
 ('billing.monthly_usage(uuid,uuid,text)',$a$WHEN 'website_analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'website_analysis' THEN 'websiteAnalysis' WHEN 'answer_lab' THEN 'answerLab'$b$),
 ('jobs.run_area(text,text)',$a$WHEN 'websiteAnalysis' THEN 'knowledge'$a$,$b$WHEN 'websiteAnalysis' THEN 'knowledge' WHEN 'answerLab' THEN 'ai_visibility'$b$),
 ('app.handover_blocks(app.workspace,uuid)',$a$OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id AND settled_at IS NULL)$a$,
  $b$OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id AND settled_at IS NULL)
     OR EXISTS(SELECT FROM jobs.answer_lab WHERE workspace_id=s.id AND state IN ('queued','running','waiting','unknown'))$b$)
 ) changes(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- cost: a buyer sees the amount while reading, buy: the command that spends it.
CREATE FUNCTION data.answer_lab_scope(w uuid,need text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.module_site('visibility',need NOT IN ('read','cost'))=w
 AND (app.channel()='app' OR app.grant_allows(w,'ai_visibility',CASE need WHEN 'cost' THEN 'buy' ELSE need END))
 AND (need NOT IN ('buy','cost') OR app.preferences(w)->>'canBuy'='true')
 AND (need<>'delete' OR app.preferences(w)->>'canManage'='true' OR app.channel()<>'app'),false)
$$;
-- A page of Content opens for a program through its own right there, never through the right of this area.
CREATE FUNCTION data.answer_lab_content(w uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.module_site('content',false)=w ELSE app.grant_allows(w,'content','read')
   AND EXISTS(SELECT FROM app.workspace s WHERE s.id=w AND jobs.schedule_module_enabled(s.organization_id,'content',w)) END,false)
$$;
CREATE FUNCTION data.answer_lab_speaker(a data.visibility_answer) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT concat_ws(':',a.origin,CASE WHEN a.provider IS NULL OR a.provider IN ('openrouter','local') THEN lower(btrim(a.model)) ELSE a.provider END)
$$;
CREATE FUNCTION data.answer_lab_answers(w uuid) RETURNS SETOF data.visibility_answer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a FROM data.visibility_answer a JOIN data.document q ON q.workspace_id=w AND q.id=a.prompt AND q.kind='prompt'
 WHERE a.workspace_id=w AND a.question=q.body->>'text' AND a.counted_at IS NOT NULL AND a.mentioned IS NOT NULL
 AND a.measured_at>=billing.now_ms()-7776000000 AND a.provider IS NOT NULL AND a.origin<>'unknown'
 AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=a.run AND b.workspace_id=w AND b.state='running')
   AND NOT EXISTS(SELECT FROM data.visibility_run v WHERE v.workspace_id=w AND v.id=a.answer AND v.finished_at IS NULL)
 AND (app.channel()='app' OR a.answer IN (SELECT data.visibility_open()))
$$;
CREATE FUNCTION data.answer_lab_access(r data.answer_lab,exporting boolean DEFAULT false) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(NOT r.removed AND r.expires_at>billing.now_ms() AND r.organization_id=app.config('org')::uuid
 AND data.answer_lab_scope(r.workspace_id,'read') AND EXISTS(SELECT FROM app.workspace s WHERE s.id=r.workspace_id AND s.customer_id=r.customer_id AND s.organization_id=r.organization_id)
 AND (r.prompt IS NULL OR EXISTS(SELECT FROM data.document d WHERE d.workspace_id=r.workspace_id AND d.id=r.prompt AND d.version=r.prompt_version AND d.kind='prompt'))
 AND (r.input#>>'{own,kind}' IS DISTINCT FROM 'page' OR (data.answer_lab_content(r.workspace_id) AND EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=r.workspace_id AND u.id=(r.input#>>'{own,urlId}')::uuid)))
 AND NOT EXISTS(SELECT FROM jsonb_each_text(r.sources->'answers') x WHERE NOT EXISTS(
   SELECT FROM data.answer_lab_answers(r.workspace_id) a WHERE a.answer=x.key::uuid AND a.version=x.value::int
   AND (NOT exporting OR billing.visibility_permitted(r.workspace_id,a.answer,'export'))))
 AND (r.sources->'words'='[]' OR (app.module_site('keywords',false)=r.workspace_id AND (app.channel()='app' OR app.grant_allows(r.workspace_id,'research','read'))
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.sources->'words') v WHERE CASE v->>'kind'
   WHEN 'fanout' THEN NOT (data.discovery_question_rights() ? ('t:'||(v->>'id'))) OR (exporting AND NOT EXISTS(
     SELECT FROM data.discovery_task t WHERE t.workspace_id=r.workspace_id AND t.id=(v->>'id')::uuid AND (t.plan->>'channel'='selfhost' OR
       billing.discovery_text_right(t,'export') OR billing.agreement_covers('cloud','openrouter',t.plan#>>'{binding,accountHash}','agent','export'))))
   WHEN 'page' THEN NOT EXISTS(SELECT FROM data.serp_lookup l WHERE l.workspace_id=r.workspace_id AND l.id=(v->>'id')::uuid AND l.value IS NOT NULL
     AND NOT app.in_trash(l.workspace_id,'research.serp',l.id::text) AND NOT l.order_id=ANY(data.withheld_serps())
     AND (NOT exporting OR EXISTS(SELECT FROM billing.discovery_live d JOIN app.installation i ON true WHERE d.id=l.order_id
       AND d.workspace_id=l.workspace_id AND billing.supplier_permitted(d.organization_id,d.workspace_id,i.epoch,d.account_hash,data.discovery_product(d.kind),'export',NULL))))
   ELSE NOT EXISTS(SELECT FROM data.keyword_reading k WHERE k.workspace_id=r.workspace_id AND k.keyword_id=(v->>'id')::uuid AND k.observed_at=(v->>'at')::bigint
     AND k.kind='serp' AND (k.order_id IS NULL OR billing.keyword_permitted(k.workspace_id,k.order_id,CASE WHEN exporting THEN 'export' WHEN app.channel()='app' THEN 'reuse' ELSE app.channel() END))) END))),false)
$$;

CREATE FUNCTION data.answer_lab_seed(r data.answer_lab) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=r.workspace_id; domain_name text; root text; a record; x record; searches jsonb:='[]'; answers jsonb:='{}'; pages jsonb:='[]';
 readings jsonb:='[]'; refs jsonb:='[]'; chosen text:=r.target; best text; town text; idx integer; term text; list record;
BEGIN
 SELECT s.domain,coalesce(s.origin,'https://'||s.domain),coalesce(t.place,'') INTO STRICT domain_name,root,town
 FROM app.workspace s LEFT JOIN data.tracking_settings t ON t.workspace_id=s.id AND t.organization_id=s.organization_id WHERE s.id=w;
 IF r.input#>>'{own,kind}'='page' THEN
   -- answer_lab_start checked the right to Content. The readers of Content answer a browser session only.
   SELECT root||u.path INTO chosen FROM data.url_ref u
   WHERE u.workspace_id=w AND u.id=(r.input#>>'{own,urlId}')::uuid AND u.host=0 AND EXISTS(
     SELECT FROM data.audit_page p JOIN data.audit c ON c.workspace_id=w AND c.id=p.audit_id
     WHERE p.workspace_id=w AND p.url_id=u.id AND data.accessible_audit(w,c.id)
       AND data.expiry(c.checked_at)>extract(epoch FROM statement_timestamp())*1000);
   IF chosen IS NULL THEN RAISE SQLSTATE 'CF404'; END IF;
 END IF;
 FOR a IN SELECT b.*,d.body->'followUps' AS follow FROM data.answer_lab_answers(w) b
   JOIN data.document q ON q.workspace_id=w AND q.id=b.prompt JOIN data.document d ON d.workspace_id=w AND d.id=b.answer AND d.kind='answer'
   WHERE data.claim_key(b.question)=data.claim_key(r.question) AND q.body->>'market'=r.market AND q.body->>'language'=r.language
     AND (r.speaker IS NULL OR data.answer_lab_speaker(b)=r.speaker) ORDER BY b.measured_at DESC,b.answer LIMIT 1987 LOOP
   answers:=answers||jsonb_build_object(a.answer::text,a.version);
   IF chosen IS NULL THEN
     SELECT c.url INTO chosen FROM data.visibility_citation c WHERE c.workspace_id=w AND c.answer=a.answer AND c.kind='cited'
       AND c.url LIKE root||'/%' AND c.url !~ '[?#]' ORDER BY c.page LIMIT 1;
   END IF;
   FOR x IN SELECT c.page,c.url FROM data.visibility_citation c WHERE c.workspace_id=w AND c.answer=a.answer AND c.kind='cited'
     AND c.host<>regexp_replace(domain_name,'^www[.]','') AND length(c.url)<=1500 AND c.url ~ '^https://[a-zA-Z0-9.-]+/[^?#]*$'
     ORDER BY c.place LOOP
     EXIT WHEN jsonb_array_length(pages)>=9;
     IF NOT pages @> jsonb_build_array(jsonb_build_object('key',x.url)) THEN
       pages:=pages||jsonb_build_object('key',x.url,'url',x.url,'own',false,'answer',a.answer); END IF;
   END LOOP;
   readings:=readings||jsonb_build_object('source','answer','search',0,'at',a.measured_at,'position',NULL,'depth',0,'id',a.answer);
   FOR term IN SELECT value FROM jsonb_array_elements_text(a.follow) LOOP
     EXIT WHEN jsonb_array_length(searches)>=12-coalesce(jsonb_array_length(r.input->'searches'),0);
     IF length(term) BETWEEN 1 AND 200 AND NOT EXISTS(SELECT FROM jsonb_array_elements(searches) s WHERE data.claim_key(s->>'text')=data.claim_key(term)) THEN
       searches:=searches||jsonb_build_object('text',term,'origin',CASE WHEN a.provider IN ('google_ai_overview','google_ai_mode') THEN 'related' ELSE 'measured' END);
     END IF;
   END LOOP;
 END LOOP;
 IF app.module_site('keywords',false)=w AND (app.channel()='app' OR app.grant_allows(w,'research','read')) THEN
   FOR x IN SELECT f.order_id,f.provider,f.state,v.phrase FROM data.discovery_fanout f JOIN data.discovery_task t ON t.workspace_id=w AND t.id=f.order_id AND t.run_id=f.run_id
     JOIN data.discovery_run d ON d.workspace_id=w AND d.id=f.run_id
     CROSS JOIN LATERAL jsonb_array_elements_text(f.queries) v(phrase)
     WHERE f.workspace_id=w AND f.state IN ('ok','stated') AND data.claim_key(f.prompt)=data.claim_key(r.question) AND f.language=r.language
       AND d.market=r.market AND d.language=r.language AND data.discovery_question_rights() ? ('t:'||f.order_id::text)
       AND (app.channel()='app' OR f.provider NOT IN ('google_ai_overview','google_ai_mode')) ORDER BY (f.state='ok') DESC,f.created_at DESC,v.phrase LIMIT 400 LOOP
     EXIT WHEN jsonb_array_length(searches)>=12-coalesce(jsonb_array_length(r.input->'searches'),0);
     IF length(x.phrase) BETWEEN 1 AND 200 AND NOT EXISTS(SELECT FROM jsonb_array_elements(searches) s WHERE data.claim_key(s->>'text')=data.claim_key(x.phrase)) THEN
       searches:=searches||jsonb_build_object('text',x.phrase,'origin',CASE WHEN x.state='stated' THEN 'stated' WHEN x.provider IN ('google_ai_overview','google_ai_mode') THEN 'related' ELSE 'measured' END);
       refs:=refs||jsonb_build_object('kind','fanout','id',x.order_id);
     END IF;
   END LOOP;
 END IF;
 FOR term IN SELECT value FROM jsonb_array_elements_text(r.input->'searches') LOOP
   IF NOT EXISTS(SELECT FROM jsonb_array_elements(searches) s WHERE data.claim_key(s->>'text')=data.claim_key(term)) THEN
     searches:=searches||jsonb_build_object('text',term,'origin','own'); END IF;
 END LOOP;
 IF jsonb_array_length(searches)>12 THEN RAISE SQLSTATE 'CF409'; END IF;
 IF app.module_site('keywords',false)=w AND (app.channel()='app' OR app.grant_allows(w,'research','read')) THEN
   FOR idx IN 0..jsonb_array_length(searches) LOOP
     term:=CASE WHEN idx=0 THEN r.question ELSE searches->(idx-1)->>'text' END;
     SELECT * INTO list FROM (
       SELECT 'page' AS kind,l.id,l.measured_at AS at,l.depth,l.value FROM data.serp_lookup l WHERE l.workspace_id=w AND l.kind='page'
         AND l.market=r.market AND l.language=r.language AND l.device=r.device AND l.location=town AND data.claim_key(l.phrase)=data.claim_key(term)
         AND l.value IS NOT NULL AND (l.depth>=l.asked OR l.value->>'whole'='true')
         AND NOT app.in_trash(w,'research.serp',l.id::text) AND NOT l.order_id=ANY(data.withheld_serps())
       UNION ALL SELECT 'keyword',k.id,y.observed_at,y.depth,y.value FROM data.keyword k JOIN data.keyword_reading y ON y.workspace_id=w AND y.keyword_id=k.id
         WHERE k.workspace_id=w AND k.engine='google' AND k.market=r.market AND k.language=r.language AND k.device=r.device AND k.location=town
         AND data.claim_key(k.phrase)=data.claim_key(term) AND y.kind='serp' AND y.source='provider' AND y.profile=''
         AND billing.keyword_permitted(w,y.order_id,CASE WHEN app.channel()='app' THEN 'reuse' ELSE app.channel() END) AND (y.depth>=10 OR y.value->>'whole'='true')
     ) z ORDER BY at DESC,id LIMIT 1;
     IF FOUND THEN
       refs:=refs||jsonb_build_object('kind',list.kind,'id',list.id,'at',list.at);
       SELECT v->>'url' INTO best FROM jsonb_array_elements(list.value->'results') v WHERE v->>'url' LIKE root||'/%'
         AND v->>'url' !~ '[?#]' AND v->>'organic' IS NOT NULL AND v->>'cut' IS DISTINCT FROM 'true' ORDER BY (v->>'organic')::int,v->>'url' LIMIT 1;
       chosen:=coalesce(chosen,best);
       readings:=readings||jsonb_build_object('source','results','search',idx,'depth',list.depth,'at',list.at,'position',
         (SELECT min((v->>'organic')::int) FROM jsonb_array_elements(list.value->'results') v WHERE v->>'url'=chosen AND v->>'cut' IS DISTINCT FROM 'true'));
     END IF;
   END LOOP;
 END IF;
 IF chosen IS NOT NULL AND (left(chosen,length(root)+1)<>root||'/' OR chosen ~ '[?#[:cntrl:]]' OR length(chosen)>1500) THEN RAISE SQLSTATE 'CF400'; END IF;
 SELECT coalesce(jsonb_agg(CASE WHEN v ? 'id' THEN (v-'id')||jsonb_build_object('position',c.pos,'depth',c.depth) ELSE v END ORDER BY n),'[]')
 INTO readings FROM jsonb_array_elements(readings) WITH ORDINALITY t(v,n) CROSS JOIN LATERAL (
   SELECT min(place) FILTER(WHERE url=chosen) pos,count(*) depth FROM data.visibility_citation WHERE workspace_id=w AND answer=(v->>'id')::uuid AND kind='cited') c;
 RETURN jsonb_build_object('answers',answers,'words',refs,'searches',searches,'readings',readings,'target',chosen,'root',root,
   'pages',jsonb_build_array(jsonb_build_object('key',coalesce(chosen,'draft'),'url',chosen,'own',true))||pages);
END $$;

CREATE FUNCTION jobs.answer_lab_delivery(j jobs.answer_lab) RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('v',1,'site',j.workspace_id,'org',j.organization_id,'id',j.delivery,'jobId',j.id,'kind',
   CASE WHEN j.purpose IN ('answers','rewrite') THEN 'answer' ELSE j.purpose END)
$$;
-- Only until the confirmation. An accepted order keeps the price stored in its plan.
CREATE FUNCTION jobs.answer_lab_priced(plan jsonb) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT plan#>>'{price,model}'=plan->>'model' AND EXISTS(SELECT FROM app.agent_model_catalog c CROSS JOIN LATERAL (
   SELECT m entry FROM jsonb_array_elements(c.value->'models') m
   UNION ALL SELECT r->'entry' FROM jsonb_array_elements(c.value->'retired') r WHERE r->>'state'='superseded') x
   WHERE entry->>'model'=plan->>'model' AND entry#>>'{storage,kind}'='none' AND entry->'price'=plan->'price')
$$;
CREATE FUNCTION jobs.answer_lab_new(r data.answer_lab,k uuid,phase text,details jsonb,stage text) RETURNS jobs.answer_lab
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO jobs.answer_lab(id,workspace_id,organization_id,run_id,purpose,actor,customer_id,buyer_hash,stamp,epoch,
   delivery,created_at,deadline,state,plan,stop,attempts)
 VALUES(k,r.workspace_id,r.organization_id,r.id,phase,app.config('actor'),r.customer_id,coalesce(app.session_digest(),(SELECT encode(sha256(convert_to(i.binding,'UTF8')),'hex') FROM app.identity() i)),app.config('stamp'),
   app.config('epoch')::uuid,gen_random_uuid(),billing.now_ms(),CASE WHEN stage='preview' THEN (details->>'expiresAt')::bigint ELSE billing.now_ms()+900000 END,
   stage,details,false,0) RETURNING *
$$;
CREATE FUNCTION data.answer_lab_start(w uuid,team uuid,v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.answer_lab; old data.answer_lab; q data.document; hash text:=data.data_fingerprint(v); previous uuid:=(v->>'before')::uuid;
BEGIN
 PERFORM app.lock_module(w,'visibility');
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.answer_lab_scope(w,'write') OR NOT data.answer_lab_scope(w,'read') THEN RAISE insufficient_privilege; END IF;
 IF v#>>'{own,kind}'='page' AND NOT data.answer_lab_content(w) THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=team FOR UPDATE;
 SELECT * INTO old FROM data.answer_lab WHERE workspace_id=w AND organization_id=team AND actor=app.config('actor') AND request=(v->>'request')::uuid;
 IF FOUND THEN
   IF old.request_hash<>hash THEN RAISE SQLSTATE 'CF410'; END IF;
   RETURN jsonb_build_object('id',old.id);
 END IF;
 SELECT s.customer_id,s.market,s.language,coalesce(t.device,'desktop') INTO STRICT r.customer_id,r.market,r.language,r.device
 FROM app.workspace s LEFT JOIN data.tracking_settings t ON t.workspace_id=s.id AND t.organization_id=team WHERE s.id=w AND s.organization_id=team;
 r.workspace_id:=w; r.organization_id:=team; r.id:=gen_random_uuid(); r.request:=(v->>'request')::uuid; r.request_hash:=hash;
 r.actor:=app.config('actor'); r.revision:=1; r.rule:=1; r.state:='queued'; r.removed:=false; r.before_id:=previous;
 r.created_at:=billing.now_ms(); r.expires_at:=r.created_at+7776000000; r.prompt:=(v#>>'{question,promptId}')::uuid;
 r.target:=v->>'target'; r.speaker:=v->>'speaker'; r.question:=v#>>'{question,text}'; r.input:=v;
 IF r.prompt IS NOT NULL THEN
   SELECT * INTO q FROM data.document WHERE workspace_id=w AND id=r.prompt AND kind='prompt';
   IF NOT FOUND THEN RAISE SQLSTATE 'CF404'; END IF;
   r.prompt_version:=q.version; r.question:=q.body->>'text'; r.market:=q.body->>'market'; r.language:=q.body->>'language';
 END IF;
 IF length(r.question) NOT BETWEEN 1 AND 400 OR length(v#>>'{own,text}')>150000 OR jsonb_array_length(v->'searches')>12 THEN RAISE SQLSTATE 'CF400'; END IF;
 IF previous IS NOT NULL THEN
   SELECT * INTO old FROM data.answer_lab WHERE workspace_id=w AND organization_id=team AND id=previous AND data.answer_lab_access(answer_lab) FOR UPDATE;
   IF NOT FOUND THEN RAISE SQLSTATE 'CF404'; END IF;
   -- The same words without the saved question still mean that question.
   IF r.prompt IS NULL AND old.prompt IS NOT NULL AND r.question=old.question THEN
     r.prompt:=old.prompt; r.prompt_version:=old.prompt_version; r.market:=old.market; r.language:=old.language;
   END IF;
   IF (old.question,old.prompt,old.language,old.market,old.device) IS DISTINCT FROM (r.question,r.prompt,r.language,r.market,r.device)
     OR (r.target IS NOT NULL AND old.target IS DISTINCT FROM r.target) OR (r.speaker IS NOT NULL AND r.speaker IS DISTINCT FROM old.speaker)
     OR v#>>'{own,kind}'='page' OR (v ? 'searches' AND v->'searches' IS DISTINCT FROM old.input->'searches') THEN RAISE SQLSTATE 'CF410'; END IF;
   r.speaker:=old.speaker; r.sources:=old.sources; r.target:=old.target; r.input:=old.input||v;
 ELSE r.sources:=data.answer_lab_seed(r); r.target:=r.sources->>'target'; END IF;
 r.sources:=r.sources-'grant';
 IF app.channel()<>'app' THEN r.sources:=r.sources||jsonb_build_object('grant',(SELECT app.bound_grant(i.binding) FROM app.identity() i)); END IF;
 IF EXISTS(SELECT FROM jobs.answer_lab WHERE workspace_id=w AND actor=r.actor AND state IN ('queued','running','waiting')) THEN RAISE SQLSTATE 'CF410'; END IF;
 IF (SELECT count(*) FROM data.answer_lab WHERE workspace_id=w AND NOT removed AND expires_at>billing.now_ms())>=100 THEN RAISE SQLSTATE 'CF409'; END IF;
 r.number:=app.next_number(w,'answer_lab');
 INSERT INTO data.answer_lab SELECT r.*;
 IF previous IS NOT NULL THEN
   INSERT INTO data.answer_lab_text SELECT workspace_id,organization_id,gen_random_uuid(),r.id,origin,page,version,words,read_at,expires_at
     FROM data.answer_lab_text WHERE workspace_id=w AND run_id=previous AND expires_at>billing.now_ms() AND (origin='cited' OR NOT v ? 'own');
 END IF;
 RETURN jsonb_build_object('id',r.id,'job',jobs.answer_lab_delivery(jobs.answer_lab_new(r,gen_random_uuid(),'prepare',NULL,'queued')));
END $$;

CREATE FUNCTION data.answer_lab_result(r data.answer_lab) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ranked AS (SELECT p,n,row_number() OVER(PARTITION BY p->'search',p->'page' ORDER BY (p->>'rank')::int,n) page_rank
   FROM jsonb_array_elements(r.result->'proof') WITH ORDINALITY t(p,n) WHERE r.selection ? (p->>'id')),
 chosen AS (SELECT p,n,row_number() OVER(PARTITION BY p->'search' ORDER BY (p->>'rank')::int,n) place FROM ranked WHERE page_rank<=2),
 selected AS (SELECT * FROM chosen WHERE place<=4),
 -- Without a passage of another page nothing was chosen.
 contest AS (SELECT EXISTS(SELECT FROM ranked WHERE p->>'own'='false') held)
 SELECT CASE WHEN r.selection IS NULL THEN r.result ELSE r.result||jsonb_build_object(
   'proof',coalesce((SELECT jsonb_agg(x||jsonb_build_object('selected',s.n IS NOT NULL,'rank',coalesce(to_jsonb(s.place),x->'rank')) ORDER BY t.i)
      FROM jsonb_array_elements(r.result->'proof') WITH ORDINALITY t(x,i) LEFT JOIN selected s ON s.n=t.i),'[]'),
   'fit',coalesce((SELECT jsonb_agg(x||jsonb_build_object('place',CASE WHEN held THEN best END,'selected',CASE WHEN held THEN best IS NOT NULL END,'state',CASE WHEN best IS NULL THEN 'open' ELSE x->>'state' END) ORDER BY i)
      FROM jsonb_array_elements(r.result->'fit') WITH ORDINALITY t(x,i) CROSS JOIN contest CROSS JOIN LATERAL
        (SELECT min(place) best FROM selected WHERE p->'search'=x->'search' AND p->>'own'='true') q),'[]'),
   'gaps',coalesce((SELECT jsonb_agg(g ORDER BY i) FROM jsonb_array_elements(r.result->'gaps') WITH ORDINALITY t(g,i)
     WHERE (g#>>'{here,passage}' IS NULL OR EXISTS(SELECT FROM selected WHERE p->>'id'=g#>>'{here,passage}'))
       AND (g#>>'{there,passage}' IS NULL OR EXISTS(SELECT FROM selected WHERE p->>'id'=g#>>'{there,passage}'))),'[]')) END
$$;
CREATE FUNCTION jobs.answer_lab_fresh(r data.answer_lab) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.expires_at>billing.now_ms() AND NOT r.removed AND r.rule=1 AND NOT EXISTS(
   SELECT FROM jsonb_array_elements(r.result->'proof') v WHERE coalesce(r.selection ? (v->>'id'),(v->>'selected')::boolean) AND NOT (v->>'own')::boolean AND NOT EXISTS(
   SELECT FROM data.answer_lab_text t WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id AND t.page=v->>'page'
     AND t.version=v->>'version' AND t.expires_at>billing.now_ms() AND t.origin='cited'))
$$;
CREATE FUNCTION jobs.answer_lab_allowed(j jobs.answer_lab) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.answer_lab; s app.workspace;
BEGIN
 IF j.id IS NULL OR j.stop OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid OR NOT app.ready() OR j.deadline<=billing.now_ms() THEN RETURN false; END IF;
 SELECT * INTO s FROM app.workspace WHERE id=j.workspace_id AND organization_id=j.organization_id AND customer_id=j.customer_id FOR SHARE;
 IF NOT FOUND OR app.closure_state(s.id) IS NOT NULL OR NOT jobs.schedule_module_enabled(s.organization_id,'visibility',s.id) THEN RETURN false; END IF;
 IF j.purpose='calibrate' THEN RETURN true; END IF;
 SELECT * INTO r FROM data.answer_lab WHERE id=j.run_id AND workspace_id=s.id AND organization_id=j.organization_id AND customer_id=j.customer_id;
 IF NOT FOUND OR NOT jobs.answer_lab_fresh(r) OR r.sources->>'root' IS DISTINCT FROM coalesce(s.origin,'https://'||s.domain)
 OR jobs.buyer_signed_off(j.actor,j.buyer_hash,j.created_at) OR NOT EXISTS(SELECT FROM app.authority(j.actor,s.id) x
   WHERE x.site=s.id AND x.org=j.organization_id AND x.customer=j.customer_id AND x.writable AND x.stamp=j.stamp)
 OR (r.prompt IS NOT NULL AND NOT EXISTS(SELECT FROM data.document d WHERE d.id=r.prompt AND d.workspace_id=s.id AND d.version=r.prompt_version))
 OR EXISTS(SELECT FROM jsonb_each_text(r.sources->'answers') x WHERE NOT EXISTS(SELECT FROM data.visibility_answer a
   WHERE a.workspace_id=s.id AND a.answer=x.key::uuid AND a.version=x.value::int AND a.counted_at IS NOT NULL AND a.mentioned IS NOT NULL))
 OR EXISTS(SELECT FROM jsonb_array_elements(r.sources->'pages') v WHERE v ? 'answer' AND NOT EXISTS(SELECT FROM data.visibility_citation c
   WHERE c.workspace_id=s.id AND c.answer=(v->>'answer')::uuid AND c.kind='cited' AND c.url=v->>'url'))
 OR (r.sources->'words'<>'[]' AND NOT jobs.schedule_module_enabled(s.organization_id,'keywords',s.id))
 OR (r.input#>>'{own,kind}'='page' AND (NOT jobs.schedule_module_enabled(s.organization_id,'content',s.id) OR NOT EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=s.id AND u.id=(r.input#>>'{own,urlId}')::uuid AND coalesce(s.origin,'https://'||s.domain)||u.path=r.target))) THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(r.sources->'words') ref WHERE CASE ref->>'kind'
   WHEN 'fanout' THEN NOT EXISTS(SELECT FROM data.discovery_task t WHERE t.workspace_id=s.id AND t.id=(ref->>'id')::uuid AND t.organization_id=s.organization_id
     AND (t.plan->>'channel'='selfhost' OR (t.plan->>'channel'='connect' AND billing.discovery_text_right(t,'show'))
     OR (t.plan->>'channel'='cloud' AND billing.agreement_covers('cloud','openrouter',t.plan#>>'{binding,accountHash}','agent','show'))))
   WHEN 'page' THEN NOT EXISTS(SELECT FROM data.serp_lookup l WHERE l.workspace_id=s.id AND l.id=(ref->>'id')::uuid AND l.value IS NOT NULL
     AND NOT app.in_trash(s.id,'research.serp',l.id::text))
   ELSE NOT EXISTS(SELECT FROM data.keyword_reading k WHERE k.workspace_id=s.id AND k.keyword_id=(ref->>'id')::uuid AND k.observed_at=(ref->>'at')::bigint AND k.kind='serp' AND billing.keyword_permitted(s.id,k.order_id,'reuse')) END)
 THEN RETURN false; END IF;
 IF j.purpose='prepare' THEN
   IF r.sources ? 'grant' THEN
     PERFORM FROM app.access_grant g JOIN app.grant_site a ON a.grant_id=g.id AND a.workspace_id=s.id
       JOIN app.grant_right h ON h.grant_id=g.id AND h.area='ai_visibility' AND h.need='write'
       WHERE g.id=(r.sources->>'grant')::uuid AND g.organization_id=s.organization_id AND g.customer_id=s.customer_id
         AND g.user_id=j.actor AND app.live_grant(g)
         AND EXISTS(SELECT FROM app.grant_right h WHERE h.grant_id=g.id AND h.area='ai_visibility' AND h.need='read')
         AND (r.sources->'words'='[]' OR EXISTS(SELECT FROM app.grant_right h WHERE h.grant_id=g.id AND h.area='research' AND h.need='read'))
         AND (r.input#>>'{own,kind}' IS DISTINCT FROM 'page' OR EXISTS(SELECT FROM app.grant_right h WHERE h.grant_id=g.id AND h.area='content' AND h.need='read'))
         FOR SHARE OF g;
     IF NOT FOUND THEN RETURN false; END IF;
   END IF;
   -- Pages come from stored answers, stored results or an own crawl, so a website that was never crawled may read them.
   RETURN true;
 END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.supply_source'));
 IF EXISTS(SELECT FROM jsonb_each_text(r.sources->'answers') x WHERE billing.visibility_permitted(s.id,x.key::uuid,'reuse') IS NOT TRUE)
   OR NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=s.organization_id AND m.user_id=j.actor AND m.active
    AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))) THEN RETURN false; END IF;
 RETURN jobs.answer_lab_direct() AND j.plan->>'channel'='selfhost' AND app.agents_enabled(j.organization_id,s.id)
   AND app.agent_price_permitted(j.organization_id,j.plan->'price') AND jobs.company_brief_current(j.order_id) AND jobs.agent_may_send('brief',j.order_id)
   AND EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=j.order_id AND b.workspace_id=s.id AND b.organization_id=s.organization_id
     AND b.customer_id=s.customer_id AND b.actor=j.actor AND b.source='answer_lab' AND b.settled_at IS NULL AND b.price_version IS NULL
     AND b.maximum_cents=(j.plan->>'maximumCents')::integer AND jobs.buyer_may_spend(s.id,s.organization_id,s.customer_id,b.actor,b.maximum_cents));
END $$;

CREATE FUNCTION jobs.answer_lab_lease(j jobs.answer_lab) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.answer_lab_delivery(j)||jsonb_build_object('generation',j.generation,'until',j.lease_until,'part',coalesce((
   SELECT min(part) FROM jobs.answer_lab_part WHERE job_id=j.id AND workspace_id=j.workspace_id AND state<>'finished'),0))
$$;
CREATE FUNCTION jobs.answer_lab_lock(v jsonb) RETURNS jobs.answer_lab LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab;
BEGIN
 IF session_user='cf_app' AND v->>'kind'='answer' THEN PERFORM billing.lock_text_order((v->>'jobId')::uuid); END IF;
 SELECT * INTO j FROM jobs.answer_lab WHERE id=(v->>'jobId')::uuid AND workspace_id=(v->>'site')::uuid AND organization_id=(v->>'org')::uuid
   AND state='running' AND epoch=app.config('epoch')::uuid AND generation=(v->>'generation')::uuid AND lease_until>billing.now_ms() FOR UPDATE;
 IF NOT FOUND OR v IS DISTINCT FROM jobs.answer_lab_lease(j) OR (session_user='cf_worker') IS DISTINCT FROM (j.order_id IS NULL) THEN RETURN NULL; END IF;
 RETURN j;
END $$;
CREATE FUNCTION jobs.answer_lab_claim(v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab;
BEGIN
 SELECT * INTO j FROM jobs.answer_lab WHERE id=(v->>'jobId')::uuid AND workspace_id=(v->>'site')::uuid AND organization_id=(v->>'org')::uuid
   AND state='queued' AND NOT stop AND epoch=app.config('epoch')::uuid AND deadline>billing.now_ms() FOR UPDATE;
 IF NOT FOUND OR v IS DISTINCT FROM jobs.answer_lab_delivery(j) THEN RETURN NULL; END IF;
 IF j.order_id IS NOT NULL THEN
   UPDATE jobs.answer_lab SET state='waiting',lease_until=NULL WHERE id=j.id;
   PERFORM pg_notify('cf_answer_lab',j.id::text); RETURN NULL;
 END IF;
 UPDATE jobs.answer_lab SET generation=gen_random_uuid(),lease_until=least(deadline,billing.now_ms()+90000),state='running',attempts=attempts+1
 WHERE id=j.id RETURNING * INTO j;
 UPDATE data.answer_lab SET state='running' WHERE id=j.run_id AND workspace_id=j.workspace_id;
 RETURN jobs.answer_lab_lease(j);
END $$;
CREATE FUNCTION jobs.answer_lab_allow(v jsonb,dispatch boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab:=jobs.answer_lab_lock(v);
BEGIN
 IF jobs.answer_lab_allowed(j) IS NOT TRUE THEN RETURN false; END IF;
 IF NOT dispatch OR j.order_id IS NULL THEN RETURN true; END IF;
 IF session_user<>'cf_app' THEN RETURN false; END IF;
 UPDATE jobs.answer_lab_part SET state='sent',sent_at=billing.now_ms() WHERE job_id=j.id AND workspace_id=j.workspace_id AND organization_id=j.organization_id
   AND part=(v->>'part')::int AND state='pending' AND sent_at IS NULL;
 RETURN FOUND;
END $$;

CREATE FUNCTION jobs.answer_lab_work(v jsonb,op text,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab:=jobs.answer_lab_lock(v); r data.answer_lab; why text; one jsonb; current_ms bigint:=billing.now_ms();
BEGIN
 IF j.id IS NULL OR j.stop THEN RETURN NULL; END IF;
 IF j.order_id IS NOT NULL THEN
   IF op='fail' AND session_user='cf_app' THEN PERFORM jobs.answer_lab_close(j,arg->>'reason'); END IF;
   RETURN NULL; END IF;
 IF op='fail' THEN why:=arg->>'reason';
 ELSIF jobs.answer_lab_allowed(j) IS NOT TRUE THEN why:='no_access';
 ELSIF j.purpose='prepare' THEN
   SELECT * INTO STRICT r FROM data.answer_lab WHERE id=j.run_id AND workspace_id=j.workspace_id AND organization_id=j.organization_id FOR UPDATE;
   IF op='basis' THEN RETURN jsonb_build_object('input',jsonb_strip_nulls(r.input||jsonb_build_object('question',jsonb_build_object('text',r.question),'target',r.target)),
     'pages',(SELECT jsonb_agg((p-'answer')||jsonb_build_object('text',coalesce(t.words,CASE WHEN (p->>'own')::boolean THEN r.input#>>'{own,text}' END),
       'at',coalesce(t.read_at,r.created_at),'version',coalesce(t.version,r.request_hash)) ORDER BY n)
       FROM jsonb_array_elements(r.sources->'pages') WITH ORDINALITY u(p,n)
       LEFT JOIN LATERAL (SELECT * FROM data.answer_lab_text WHERE workspace_id=j.workspace_id AND run_id=r.id AND page=p->>'key' AND expires_at>current_ms ORDER BY read_at DESC LIMIT 1) t ON true),
     'readings',r.sources->'readings','searches',r.sources->'searches','language',r.language,'digest',data.data_fingerprint(jsonb_build_array(r.sources,r.request_hash,r.rule))); END IF;
   IF op='store' THEN
     IF EXISTS(SELECT FROM data.answer_lab_text t WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id AND t.page=arg->>'key' AND t.expires_at>current_ms) THEN RETURN 'true'; END IF;
     IF NOT EXISTS(SELECT FROM jsonb_array_elements(r.sources->'pages') p WHERE p->'key'=arg->'key' AND p->'url'=arg->'url' AND p->'own'=arg->'own')
       OR (arg->>'at')::bigint>current_ms OR (arg->>'at')::bigint<j.created_at OR arg->>'text' IS NULL THEN RAISE insufficient_privilege; END IF;
     INSERT INTO data.answer_lab_text VALUES(j.workspace_id,j.organization_id,gen_random_uuid(),r.id,CASE WHEN (arg->>'own')::boolean THEN 'own' ELSE 'cited' END,
       arg->>'key',arg->>'version',arg->>'text',(arg->>'at')::bigint,least(r.expires_at,(arg->>'at')::bigint+CASE WHEN (arg->>'own')::boolean THEN 7776000000 ELSE 86400000 END))
       ON CONFLICT DO NOTHING; RETURN 'true';
   END IF;
   IF op<>'prepared' OR (SELECT count(DISTINCT p->>'id') FROM jsonb_array_elements(arg->'proof') p WHERE (p->>'selected')::boolean)>24
     OR EXISTS(SELECT FROM jsonb_array_elements(arg->'proof') p WHERE length(p->>'quote')>300 OR NOT EXISTS(
       SELECT FROM jsonb_array_elements(r.sources->'pages') s WHERE s->'key'=p->'page' AND p->'own'=s->'own')) THEN RAISE check_violation; END IF;
   UPDATE data.answer_lab SET result=arg,sources=CASE WHEN arg ? 'searches' THEN sources||jsonb_build_object('searches',arg->'searches') ELSE sources END,
     state=CASE WHEN jsonb_array_length(arg->'skipped')>0 THEN 'partial' ELSE 'ready' END WHERE id=r.id AND workspace_id=j.workspace_id;
 ELSIF op IN ('skip','scores') THEN
   FOR one IN SELECT value FROM jsonb_array_elements(arg) LOOP
     UPDATE data.answer_lab_check c SET checked_at=current_ms,dirty=false,reason=one->>'reason',digest=one->>'digest',
       k=(one->>'k')::int,m=(one->>'m')::int,hits=one->'hits',pairs=one->'pairs',expires_at=least(current_ms+86400000,j.deadline+86400000)
       WHERE c.workspace_id=j.workspace_id AND c.organization_id=j.organization_id AND c.answer=(one->>'answer')::uuid AND c.rule=1 AND c.dirty
       AND c.expires_at=j.lease_until AND c.version=coalesce((one->>'version')::int,c.version) AND EXISTS(SELECT FROM data.visibility_answer a
         WHERE a.workspace_id=c.workspace_id AND a.answer=c.answer AND a.version=c.version AND a.counted_at IS NOT NULL);
   END LOOP;
   IF op='skip' THEN RETURN 'true'; END IF;
 ELSE RAISE insufficient_privilege; END IF;
 UPDATE jobs.answer_lab SET state=CASE WHEN why IS NULL THEN 'finished' ELSE 'failed' END,reason=why,generation=NULL,lease_until=NULL WHERE id=j.id;
 IF why IS NOT NULL THEN UPDATE data.answer_lab SET state='failed',reason=why WHERE id=j.run_id AND workspace_id=j.workspace_id; END IF;
 PERFORM pg_notify('cf_changes',''); RETURN 'true';
END $$;

CREATE FUNCTION jobs.answer_lab_models(w uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.agent_model_desk(s.organization_id) FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND data.answer_lab_scope(w,'buy') AND jobs.answer_lab_direct() AND app.agents_enabled(s.organization_id,w)
$$;
CREATE FUNCTION jobs.answer_lab_buy(w uuid,team uuid,k uuid,details jsonb,accept boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab; r data.answer_lab; offer jobs.agent_offer; at_ms bigint:=billing.now_ms(); purpose_name text:=details->>'purpose';
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.answer_lab_scope(w,'buy') THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'visibility'); PERFORM app.lock_purchase(w);
 SELECT * INTO j FROM jobs.answer_lab WHERE id=k AND workspace_id=w AND organization_id=team AND actor=app.config('actor')
   AND buyer_hash=app.session_digest() AND epoch=app.config('epoch')::uuid AND stamp=app.config('stamp') FOR UPDATE;
 IF FOUND THEN
   IF j.stop OR (j.state='preview' AND j.deadline<=at_ms) THEN RETURN NULL; END IF;
   IF details IS NULL THEN RETURN j.plan; END IF;
   IF j.plan IS DISTINCT FROM details THEN RAISE SQLSTATE 'CF410'; END IF;
   IF NOT accept OR j.order_id IS NOT NULL THEN RETURN CASE WHEN accept THEN jsonb_build_object('id',j.run_id) ELSE j.plan END; END IF;
 ELSIF details IS NULL THEN RETURN NULL;
 ELSIF accept THEN
   offer:=jobs.agent_purchase();
   IF offer.id IS DISTINCT FROM k OR offer.kind<>'ai_visibility.lab' OR offer.workspace_id<>w OR offer.organization_id<>team
     OR offer.maximum_cents IS DISTINCT FROM (details->>'maximumCents')::int OR (offer.terms->'order' @> details OR offer.terms#>'{order,plan}'=details) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
 ELSIF app.channel()<>'app' THEN RAISE insufficient_privilege; END IF;
 IF (jobs.answer_lab_direct() AND details->>'channel'='selfhost' AND (details->>'expiresAt')::bigint BETWEEN at_ms+1 AND at_ms+300000
   AND (details->>'maximumCents')::int>0 AND (details->>'rate')::numeric>0 AND jobs.answer_lab_priced(details) AND (CASE purpose_name WHEN 'answers' THEN (details->>'count')::int BETWEEN 3 AND 10
     WHEN 'rewrite' THEN (details->>'count')::int=1 END) AND app.agent_model_open(team,details->>'model')) IS NOT TRUE THEN RAISE SQLSTATE 'CF410'; END IF;
 IF EXISTS(SELECT FROM jobs.answer_lab WHERE workspace_id=w AND actor=app.config('actor') AND state IN ('queued','running','waiting')) THEN RAISE SQLSTATE 'CF410'; END IF;
 SELECT * INTO r FROM data.answer_lab WHERE id=(details->>'id')::uuid AND workspace_id=w AND organization_id=team AND data.answer_lab_access(answer_lab) FOR UPDATE;
 IF NOT FOUND THEN RAISE SQLSTATE 'CF404'; END IF;
 IF r.revision IS DISTINCT FROM (details->>'revision')::int OR r.state NOT IN ('ready','partial','stopped') OR NOT jobs.answer_lab_fresh(r)
   OR NOT EXISTS(SELECT FROM jsonb_array_elements(data.answer_lab_result(r)->'proof') p WHERE p->>'selected'='true' AND p->>'own'='true')
   OR EXISTS(SELECT FROM jobs.answer_lab t WHERE t.workspace_id=w AND t.run_id=r.id AND t.state IN ('queued','running','waiting','unknown'))
   THEN RAISE SQLSTATE 'CF410'; END IF;
 IF j.id IS NULL THEN j:=jobs.answer_lab_new(r,k,purpose_name,details,'preview'); END IF;
 IF NOT accept THEN RETURN j.plan; END IF;
 IF NOT EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id=w AND b.organization_id=team AND b.id=k AND b.actor=j.actor
   AND b.customer_id=j.customer_id AND b.maximum_cents=(details->>'maximumCents')::int AND b.source='answer_lab' AND b.price_version IS NULL AND b.settled_at IS NULL)
   THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.answer_lab SET state='queued',order_id=k,deadline=at_ms+900000 WHERE id=k AND workspace_id=w AND organization_id=team RETURNING * INTO j;
 INSERT INTO jobs.answer_lab_part(workspace_id,organization_id,job_id,part,operation_id,state,unbilled)
   SELECT w,team,k,i,gen_random_uuid(),'pending',false FROM generate_series(1,(details->>'count')::int) i WHERE NOT EXISTS(
     SELECT FROM jobs.answer_lab t JOIN jobs.answer_lab_part p ON p.job_id=t.id AND p.workspace_id=w
     WHERE t.run_id=r.id AND t.workspace_id=w AND t.purpose=j.purpose AND t.plan->'digest'=details->'digest' AND t.plan->'model'=details->'model' AND t.plan->'priceHash'=details->'priceHash'
       AND p.part=i AND p.state='finished' AND p.reason IS NULL AND p.result IS NOT NULL);
 IF NOT FOUND THEN RAISE SQLSTATE 'CF410'; END IF;
 UPDATE data.answer_lab SET state='queued',reason=NULL WHERE id=r.id AND workspace_id=w;
 RETURN jsonb_build_object('id',r.id,'job',jobs.answer_lab_delivery(j));
END $$;

CREATE FUNCTION jobs.answer_lab_close(j jobs.answer_lab,why text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE amount numeric; cost numeric; open_part boolean; good boolean; final_state text;
BEGIN
 SELECT coalesce(sum(p.usd::numeric),0),coalesce(bool_or(p.state IN ('sent','unknown')),false),
   coalesce(bool_or(p.state='finished' AND p.reason IS NULL),false) INTO amount,open_part,good
 FROM jobs.answer_lab_part p WHERE p.job_id=j.id AND p.workspace_id=j.workspace_id;
 IF j.order_id IS NOT NULL THEN
   cost:=CASE WHEN amount=0 THEN 0 ELSE ceil(amount*100*(j.plan->>'rate')::numeric) END;
   IF open_part OR cost IS NULL OR cost NOT BETWEEN 0 AND (j.plan->>'maximumCents')::int THEN why:='unknown_receipt'; open_part:=true;
   ELSE PERFORM jobs.settle_company_brief(j.order_id,CASE WHEN good THEN 'ready' ELSE 'failed' END,cost::int,cost::int,amount); END IF;
 END IF;
 final_state:=CASE WHEN open_part THEN 'unknown' WHEN j.stop OR why='cancelled' THEN 'stopped' WHEN why IS NULL THEN 'finished' ELSE 'failed' END;
 UPDATE jobs.answer_lab SET state=final_state,reason=why,generation=CASE WHEN open_part THEN generation END,lease_until=CASE WHEN open_part THEN j.lease_until END
   WHERE id=j.id AND workspace_id=j.workspace_id AND organization_id=j.organization_id;
 -- The free result stays usable when a purchase brought nothing. The reason names what happened.
 UPDATE data.answer_lab SET state=CASE WHEN final_state='stopped' THEN 'stopped' WHEN why IS NULL THEN 'ready' WHEN j.order_id IS NOT NULL THEN 'partial' ELSE 'failed' END,reason=why
   WHERE id=j.run_id AND workspace_id=j.workspace_id AND organization_id=j.organization_id;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE FUNCTION jobs.answer_lab_finish(v jsonb,outcome jsonb,receipt jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab; p jobs.answer_lab_part; unknown_cost boolean; why text; free boolean:=(receipt->>'confirmedUnbilled')::boolean;
BEGIN
 PERFORM billing.lock_text_order((v->>'jobId')::uuid);
 SELECT * INTO j FROM jobs.answer_lab WHERE id=(v->>'jobId')::uuid AND workspace_id=(v->>'site')::uuid AND organization_id=(v->>'org')::uuid
   AND epoch=app.config('epoch')::uuid AND generation=(v->>'generation')::uuid AND delivery=(v->>'id')::uuid AND state IN ('running','unknown') AND order_id IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO p FROM jobs.answer_lab_part WHERE job_id=j.id AND workspace_id=j.workspace_id AND organization_id=j.organization_id AND part=(v->>'part')::int
   AND part=(outcome->>'part')::int AND operation_id=(receipt->>'operationId')::uuid AND state IN ('sent','unknown') FOR UPDATE;
 IF NOT FOUND OR v IS DISTINCT FROM jobs.answer_lab_lease(j) OR v->>'kind'<>'answer' OR v->>'v'<>'1' OR (p.receipt_id IS NOT NULL AND p.receipt_id IS DISTINCT FROM receipt->>'receiptId') THEN RETURN; END IF;
 unknown_cost:=NOT free AND receipt->>'usd' IS NULL;
 IF free AND coalesce((receipt->>'usd')::numeric,0)<>0 THEN RAISE check_violation; END IF;
 UPDATE jobs.answer_lab_part SET state=CASE WHEN unknown_cost THEN 'unknown' ELSE 'finished' END,receipt_id=receipt->>'receiptId',
   usd=CASE WHEN free THEN '0' ELSE receipt->>'usd' END,unbilled=free,reason=CASE WHEN unknown_cost THEN 'unknown_receipt' ELSE outcome->>'reason' END,
   result=CASE WHEN NOT unknown_cost AND j.state='running' AND j.lease_until>billing.now_ms() AND jobs.answer_lab_allowed(j) THEN outcome END
   WHERE operation_id=p.operation_id AND workspace_id=j.workspace_id;
 IF NOT unknown_cost AND j.state='running' AND j.lease_until>billing.now_ms() AND jobs.answer_lab_allowed(j)
 AND EXISTS(SELECT FROM jobs.answer_lab_part WHERE job_id=j.id AND state='pending') THEN
   UPDATE jobs.answer_lab SET state='waiting',generation=NULL,lease_until=NULL,attempts=0 WHERE id=j.id AND workspace_id=j.workspace_id AND organization_id=j.organization_id;
   PERFORM pg_notify('cf_answer_lab',j.id::text); RETURN;
 END IF;
 SELECT reason INTO why FROM jobs.answer_lab_part WHERE job_id=j.id AND reason IS NOT NULL ORDER BY part LIMIT 1;
 PERFORM jobs.answer_lab_close(j,CASE WHEN j.stop THEN 'cancelled' WHEN j.deadline<=billing.now_ms() THEN 'expired' WHEN j.state='running' AND jobs.answer_lab_allowed(j) IS NOT TRUE THEN 'no_access' ELSE why END);
END $$;

CREATE FUNCTION jobs.answer_lab_next() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab; r data.answer_lab; p jobs.answer_lab_part;
BEGIN
 SELECT id INTO j.id FROM jobs.answer_lab WHERE state='waiting' AND NOT stop AND epoch=app.config('epoch')::uuid ORDER BY created_at LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM billing.lock_text_order(j.id);
 SELECT * INTO j FROM jobs.answer_lab WHERE id=j.id AND state='waiting' AND NOT stop AND epoch=app.config('epoch')::uuid FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF jobs.answer_lab_allowed(j) IS NOT TRUE THEN PERFORM jobs.answer_lab_close(j,'no_access'); RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM data.answer_lab WHERE workspace_id=j.workspace_id AND id=j.run_id;
 SELECT * INTO STRICT p FROM jobs.answer_lab_part WHERE workspace_id=j.workspace_id AND job_id=j.id AND state='pending' ORDER BY part LIMIT 1;
 UPDATE jobs.answer_lab SET state='running',lease_until=least(billing.now_ms()+90000,deadline),generation=gen_random_uuid(),attempts=attempts+1
   WHERE id=j.id RETURNING * INTO j;
 UPDATE data.answer_lab SET state='running' WHERE id=r.id AND workspace_id=j.workspace_id;
 RETURN jsonb_build_object('lease',jobs.answer_lab_lease(j),'plan',j.plan,'question',r.question,'operationId',p.operation_id,'searches',r.sources->'searches',
   'passages',(SELECT jsonb_agg(x ORDER BY n) FROM (SELECT DISTINCT ON (x->>'id') x,n
     FROM jsonb_array_elements(data.answer_lab_result(r)->'proof') WITH ORDINALITY t(x,n)
     WHERE x->>'selected'='true' AND (j.purpose='answers' OR x->>'own'='true') ORDER BY x->>'id',n) picked));
END $$;

CREATE FUNCTION data.answer_lab_row(r data.answer_lab) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'number',r.number,'revision',r.revision,'question',r.question,'target',r.target,'state',r.state,'reason',r.reason,'at',r.created_at)
$$;
CREATE FUNCTION data.answer_lab_read(w uuid,team uuid,v jsonb,op text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.answer_lab; j jobs.answer_lab; outrow jsonb; can_buy boolean; mine text; key_id uuid; fresh boolean;
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.answer_lab_scope(w,'read') THEN RETURN NULL; END IF;
 IF op='list' THEN RETURN (WITH visible AS MATERIALIZED(SELECT id,number,data.answer_lab_row(a) item FROM data.answer_lab a
   WHERE workspace_id=w AND organization_id=team AND data.answer_lab_access(a))
   SELECT jsonb_build_object('total',count(*),'rows',coalesce((SELECT jsonb_agg(item ORDER BY number DESC) FROM
   (SELECT * FROM visible ORDER BY number DESC LIMIT 25 OFFSET (((v->>'page')::int-1)*25)) page),'[]')) FROM visible); END IF;
 SELECT * INTO r FROM data.answer_lab WHERE workspace_id=w AND organization_id=team AND (id=(v->>'id')::uuid OR number=(v->>'number')::int);
 IF NOT FOUND OR NOT data.answer_lab_access(r) THEN RETURN NULL; END IF;
 IF op='export' THEN RETURN to_jsonb(data.answer_lab_access(r,true)
   AND NOT EXISTS(SELECT FROM data.answer_lab b WHERE b.workspace_id=w AND b.id=r.before_id AND data.answer_lab_access(b) AND NOT data.answer_lab_access(b,true))
   AND NOT EXISTS(SELECT FROM data.visibility_answer a WHERE a.workspace_id=w AND a.measured_at>=billing.now_ms()-7776000000
     AND a.mentioned IS NOT NULL AND a.origin<>'unknown' AND (app.channel()='app' OR a.answer IN (SELECT data.visibility_open()))
     AND billing.visibility_permitted(w,a.answer,'export') IS NOT TRUE)); END IF;
 -- A file only reads the own text. Taking it into Content also needs the right to write there.
 IF op IN ('draft','own') THEN
   IF op='draft' AND (app.module_site('content',true) IS DISTINCT FROM w OR (app.channel()<>'app' AND NOT app.grant_allows(w,'content','write')))
     THEN RAISE insufficient_privilege; END IF;
   IF r.revision IS DISTINCT FROM (v->>'revision')::int THEN RAISE SQLSTATE 'CF410'; END IF;
   SELECT coalesce(r.input#>>'{own,text}',(SELECT words FROM data.answer_lab_text t WHERE t.workspace_id=w AND t.run_id=r.id AND t.origin='own'
     AND t.expires_at>billing.now_ms() ORDER BY t.read_at DESC LIMIT 1)) INTO mine;
   IF mine IS NULL THEN RAISE SQLSTATE 'CF410'; END IF;
   RETURN jsonb_build_object('text',mine,'title',r.question,'target',r.target);
 END IF;
 SELECT * INTO j FROM jobs.answer_lab WHERE run_id=r.id AND workspace_id=w AND organization_id=team AND order_id IS NOT NULL ORDER BY created_at DESC LIMIT 1;
 can_buy:=data.answer_lab_scope(w,'cost'); fresh:=jobs.answer_lab_fresh(r) AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.result->'proof') p
   WHERE p->>'own'='false' AND (p->>'at')::bigint<=billing.now_ms()-86400000);
 RETURN data.answer_lab_row(r)||jsonb_build_object('before',(SELECT b.id FROM data.answer_lab b WHERE b.workspace_id=w AND b.id=r.before_id AND data.answer_lab_access(b)),
   'market',r.market,'language',r.language,'device',r.device,'orderId',j.order_id,'model',j.plan->>'model','searches',r.sources->'searches',
   'comparison',CASE WHEN fresh THEN (SELECT data.data_fingerprint(jsonb_build_array(r.question,r.target,r.language,r.market,r.device,r.rule,r.sources-'grant',
     t.plan->'model',t.plan->'priceHash',t.plan->'count',(SELECT jsonb_agg(jsonb_build_array(p->'page',p->'version',p->'id',p->'selected') ORDER BY p->>'id')
     FROM jsonb_array_elements(data.answer_lab_result(r)->'proof') p WHERE p->>'own'='false'))) FROM jobs.answer_lab t
     WHERE t.run_id=r.id AND t.workspace_id=w AND t.purpose='answers' AND t.order_id IS NOT NULL ORDER BY t.created_at DESC LIMIT 1) END,
   'result',CASE WHEN fresh THEN data.answer_lab_result(r) ELSE r.result-'proof'-'gaps' END,'chargedCents',CASE WHEN can_buy THEN
    (SELECT b.charged_cents FROM jobs.company_brief b WHERE b.id=j.order_id AND b.workspace_id=w AND b.organization_id=team) END,
   'repeated',(SELECT jsonb_build_object('word',word,'share',n::numeric/total) FROM (
     SELECT word,count(*) n,sum(count(*)) OVER () total FROM regexp_split_to_table(lower(r.input#>>'{own,text}'),'[^[:alnum:]]+') word
       WHERE length(word) BETWEEN 4 AND 200 GROUP BY word) terms WHERE total>=60 AND n>=10 AND n*10>total ORDER BY n DESC,word LIMIT 1),
   'numbers',ARRAY(SELECT DISTINCT x[1] FROM regexp_matches(coalesce(r.input#>>'{own,text}',(SELECT words FROM data.answer_lab_text t WHERE t.workspace_id=w AND t.run_id=r.id AND t.origin='own' AND t.expires_at>billing.now_ms() ORDER BY t.read_at DESC LIMIT 1)), '([0-9]{1,30}(?:[.,][0-9]{1,10})?)', 'g') x WHERE x[1] IS NOT NULL LIMIT 6000),
   'answerCount',(SELECT (plan->>'count')::int FROM jobs.answer_lab WHERE run_id=r.id AND workspace_id=w AND purpose='answers' AND order_id IS NOT NULL ORDER BY created_at DESC LIMIT 1),
   'total',coalesce((j.plan->>'count')::int,1),'done',CASE WHEN j.id IS NULL THEN (r.state NOT IN ('queued','running'))::int
     ELSE (j.plan->>'count')::int-(SELECT count(*) FROM jobs.answer_lab_part WHERE job_id=j.id AND state<>'finished') END,
   'trials',coalesce((SELECT jsonb_agg(item ORDER BY part) FROM (SELECT DISTINCT ON (p.part) p.part,p.result item
     FROM jobs.answer_lab t JOIN jobs.answer_lab_part p ON p.job_id=t.id AND p.workspace_id=w WHERE t.workspace_id=w AND t.run_id=r.id
     AND t.purpose='answers' AND t.plan->'digest'=(SELECT plan->'digest' FROM jobs.answer_lab WHERE workspace_id=w AND run_id=r.id
       AND purpose='answers' AND order_id IS NOT NULL ORDER BY created_at DESC LIMIT 1) AND p.result IS NOT NULL ORDER BY p.part,t.created_at DESC) parts),'[]'),
   'rewrite',(SELECT string_agg(x->>'text',' ' ORDER BY n) FROM (SELECT p.result FROM jobs.answer_lab t JOIN jobs.answer_lab_part p ON t.id=p.job_id
     WHERE t.run_id=r.id AND t.workspace_id=w AND p.workspace_id=w AND t.purpose='rewrite' AND p.result IS NOT NULL AND p.reason IS NULL ORDER BY t.created_at DESC LIMIT 1) s
     CROSS JOIN LATERAL jsonb_array_elements(s.result->'sentences') WITH ORDINALITY a(x,n)));
END $$;
CREATE FUNCTION data.answer_lab_change(w uuid,team uuid,op text,v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.answer_lab; j jobs.answer_lab; selected jsonb:=v->'passages'; copy_id uuid; old uuid;
BEGIN
 PERFORM app.lock_module(w,'visibility');
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.answer_lab_scope(w,CASE op WHEN 'remove' THEN 'delete' WHEN 'reconcile' THEN 'buy' ELSE 'write' END)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=team FOR UPDATE;
 SELECT * INTO r FROM data.answer_lab WHERE workspace_id=w AND organization_id=team AND NOT removed AND id=CASE WHEN op='reconcile' THEN
   (SELECT run_id FROM jobs.answer_lab WHERE workspace_id=w AND organization_id=team AND order_id=(v->>'orderId')::uuid) ELSE (v->>'id')::uuid END FOR UPDATE;
 IF NOT FOUND OR (op<>'remove' AND NOT data.answer_lab_access(r)) THEN RAISE SQLSTATE 'CF404'; END IF;
 IF op='pick' THEN
   IF r.revision IS DISTINCT FROM (v->>'revision')::int OR r.result IS NULL OR NOT jobs.answer_lab_fresh(r)
     OR EXISTS(SELECT FROM jobs.answer_lab WHERE run_id=r.id AND state IN ('queued','running','waiting','unknown')) THEN RAISE SQLSTATE 'CF410'; END IF;
   IF jsonb_array_length(selected)>24 OR EXISTS(SELECT FROM jsonb_array_elements_text(selected) k WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(r.result->'proof') p WHERE p->>'id'=k)) THEN RAISE SQLSTATE 'CF400'; END IF;
   IF EXISTS(SELECT FROM jobs.answer_lab WHERE run_id=r.id AND order_id IS NOT NULL) THEN
     IF (SELECT count(*) FROM data.answer_lab WHERE workspace_id=w)>=100 THEN RAISE SQLSTATE 'CF409'; END IF;
     old:=r.id; r.before_id:=old; r.id:=gen_random_uuid(); r.request:=gen_random_uuid(); r.actor:=app.config('actor'); r.created_at:=billing.now_ms();
     r.number:=app.next_number(w,'answer_lab');
     INSERT INTO data.answer_lab SELECT r.*;
     INSERT INTO data.answer_lab_text SELECT workspace_id,organization_id,gen_random_uuid(),r.id,origin,page,version,words,read_at,expires_at
       FROM data.answer_lab_text WHERE workspace_id=w AND run_id=old AND expires_at>billing.now_ms();
   END IF;
   UPDATE data.answer_lab SET selection=selected,revision=revision+1
     WHERE workspace_id=w AND id=r.id;
   DELETE FROM jobs.answer_lab WHERE workspace_id=w AND run_id=r.id AND state='preview';
 ELSIF op IN ('stop','remove') THEN
   IF op='stop' AND coalesce((SELECT actor FROM jobs.answer_lab WHERE workspace_id=w AND run_id=r.id AND state IN ('queued','running','waiting','unknown') ORDER BY created_at DESC LIMIT 1),r.actor)<>app.config('actor') AND app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
     THEN RAISE insufficient_privilege; END IF;
   UPDATE jobs.answer_lab SET stop=true WHERE workspace_id=w AND organization_id=team AND run_id=r.id AND state IN ('queued','running','waiting','unknown');
   IF FOUND THEN UPDATE data.answer_lab SET state='stopped',reason='cancelled' WHERE workspace_id=w AND id=r.id; END IF;
   DELETE FROM jobs.answer_lab WHERE workspace_id=w AND run_id=r.id AND state='preview';
   IF op='remove' THEN
     UPDATE data.answer_lab SET removed=true,input='{}',sources='{}',result=NULL,question='-',selection=NULL,target=NULL WHERE workspace_id=w AND id=r.id;
     DELETE FROM data.answer_lab_text WHERE workspace_id=w AND run_id=r.id;
     UPDATE jobs.answer_lab_part p SET result=NULL FROM jobs.answer_lab t WHERE p.workspace_id=w AND t.workspace_id=w AND p.job_id=t.id AND t.run_id=r.id;
     RETURN '{"removed":true}';
   END IF;
 ELSIF op='reconcile' THEN
   SELECT * INTO STRICT j FROM jobs.answer_lab WHERE workspace_id=w AND organization_id=team AND order_id=(v->>'orderId')::uuid FOR UPDATE;
   IF j.state='unknown' THEN PERFORM pg_notify('cf_answer_lab',j.order_id::text); END IF;
 ELSE RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('id',r.id);
END $$;

CREATE FUNCTION jobs.answer_lab_stop_site() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.answer_lab j SET stop=true FROM app.workspace s WHERE s.id=j.workspace_id AND s.organization_id=j.organization_id
   AND (NEW.kind,NEW.target) IN (('site',s.id::text),('customer',s.customer_id::text),('organization',s.organization_id::text))
   AND j.state IN ('queued','running','waiting','unknown','preview');
 RETURN NULL;
END $$;
CREATE TRIGGER stop_lab AFTER INSERT OR UPDATE OF state ON app.closure FOR EACH ROW EXECUTE FUNCTION jobs.answer_lab_stop_site();

CREATE FUNCTION data.answer_lab_dirty() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=coalesce(NEW.workspace_id,OLD.workspace_id); key_id uuid:=coalesce(NEW.answer,OLD.answer);
BEGIN
 INSERT INTO data.answer_lab_check(workspace_id,organization_id,answer,rule,version,dirty)
 SELECT w,s.organization_id,a.answer,1,a.version,true FROM data.visibility_answer a JOIN app.workspace s ON s.id=w
   WHERE a.workspace_id=w AND a.answer=key_id AND a.measured_at>=billing.now_ms()-7776000000
 ON CONFLICT(workspace_id,answer,rule) DO UPDATE SET dirty=true,version=excluded.version,checked_at=NULL,expires_at=NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER lab_dirty AFTER INSERT OR UPDATE OF version,counted_at,rule ON data.visibility_answer FOR EACH ROW EXECUTE FUNCTION data.answer_lab_dirty();
CREATE TRIGGER lab_citation AFTER INSERT OR UPDATE OR DELETE ON data.visibility_citation FOR EACH ROW EXECUTE FUNCTION data.answer_lab_dirty();

CREATE FUNCTION data.answer_lab_sample(w uuid) RETURNS TABLE(answer uuid,speaker text,model text,question text,market text,lang text,measured bigint,version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (data.claim_key(a.question),data.answer_lab_speaker(a),a.model,q.body->>'market',q.body->>'language')
 a.answer,data.answer_lab_speaker(a),a.model,a.question,q.body->>'market',q.body->>'language',a.measured_at,a.version
 FROM data.visibility_answer a JOIN data.document q ON q.workspace_id=w AND q.id=a.prompt AND q.kind='prompt'
 WHERE a.workspace_id=w AND a.question=q.body->>'text' AND length(a.question) BETWEEN 1 AND 400 AND a.counted_at IS NOT NULL
   AND a.mentioned IS NOT NULL AND a.origin<>'unknown' AND a.provider IS NOT NULL AND a.measured_at>=billing.now_ms()-7776000000
   AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.workspace_id=w AND b.id=a.run AND b.state='running')
   AND NOT EXISTS(SELECT FROM data.visibility_run v WHERE v.workspace_id=w AND v.id=a.answer AND v.finished_at IS NULL)
 ORDER BY data.claim_key(a.question),data.answer_lab_speaker(a),a.model,q.body->>'market',q.body->>'language',a.measured_at DESC,a.answer
$$;
CREATE FUNCTION data.answer_lab_scores(w uuid,team uuid,who text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('speaker',a.speaker,'model',a.model,'lang',a.lang,'market',a.market,'at',c.checked_at,
   'dirty',coalesce(c.dirty,true) OR c.expires_at<=billing.now_ms(),'k',c.k,'m',c.m,'hits',c.hits,'pairs',c.pairs) ORDER BY a.answer),'[]')
 FROM data.answer_lab_sample(w) a LEFT JOIN data.answer_lab_check c ON c.workspace_id=w AND c.organization_id=team AND c.answer=a.answer AND c.rule=1 AND c.version=a.version
 WHERE data.answer_lab_scope(w,'read') AND team=app.config('org')::uuid AND (who IS NULL OR a.speaker=who)
   AND (app.channel()='app' OR (a.answer IN (SELECT data.visibility_open()) AND NOT EXISTS(SELECT FROM data.visibility_answer b WHERE b.workspace_id=w AND data.claim_key(b.question)=data.claim_key(a.question) AND b.answer NOT IN (SELECT data.visibility_open()))))
$$;
CREATE FUNCTION jobs.answer_lab_cases(v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab:=jobs.answer_lab_lock(v); batch jsonb;
BEGIN
 IF j.purpose IS DISTINCT FROM 'calibrate' OR jobs.answer_lab_allowed(j) IS NOT TRUE THEN RETURN '[]'; END IF;
 batch:=(WITH sample AS (SELECT a.* FROM data.answer_lab_sample(j.workspace_id) a JOIN data.answer_lab_check c
   ON c.workspace_id=j.workspace_id AND c.answer=a.answer AND c.rule=1 AND c.dirty AND c.version=a.version ORDER BY a.answer LIMIT 10 FOR UPDATE OF c)
 SELECT coalesce(jsonb_agg(jsonb_build_object('answer',a.answer,'version',a.version,'cited',coalesce(p.cited,'[]'),'basis',
   jsonb_build_object('input',jsonb_build_object('request',a.answer,'question',jsonb_build_object('text',a.question)),
     'pages',coalesce(p.pages,'[]'),'readings','[]'::jsonb,'searches','[]'::jsonb,'language',a.lang,'digest',data.data_fingerprint(jsonb_build_array(a.answer,a.version,a.question,a.lang,a.market,p.pages,p.cited))))),'[]')
 FROM sample a CROSS JOIN LATERAL (
   SELECT jsonb_agg(jsonb_build_object('key',t.page,'url',t.page,'text',t.words,'at',t.read_at,'own',false,'version',t.version) ORDER BY t.sort) pages,
     jsonb_agg(t.page ORDER BY t.sort) FILTER(WHERE EXISTS(SELECT FROM data.visibility_citation z WHERE z.workspace_id=j.workspace_id AND z.answer=a.answer AND z.url=t.page AND z.kind='cited')) cited
   FROM (SELECT d.*,data.claim_key(a.question||d.page) sort FROM (SELECT DISTINCT ON (b.page) b.page,b.words,b.version,b.read_at
     FROM data.answer_lab_text b JOIN data.answer_lab r ON r.id=b.run_id AND r.workspace_id=b.workspace_id
     WHERE b.workspace_id=j.workspace_id AND b.organization_id=j.organization_id AND b.expires_at>billing.now_ms() AND NOT r.removed
     AND b.origin='cited' AND EXISTS(SELECT FROM data.visibility_citation x JOIN data.visibility_answer y ON y.workspace_id=x.workspace_id AND y.answer=x.answer
       JOIN data.document q ON q.workspace_id=y.workspace_id AND q.id=y.prompt WHERE x.workspace_id=b.workspace_id AND x.url=b.page AND x.kind='cited'
       AND data.claim_key(y.question)=data.claim_key(a.question) AND q.body->>'market'=a.market AND q.body->>'language'=a.lang AND y.measured_at<=a.measured)
     ORDER BY b.page,b.read_at DESC) d ORDER BY sort LIMIT 10) t) p);
 UPDATE data.answer_lab_check c SET expires_at=CASE WHEN c.digest=x#>>'{basis,digest}' THEN billing.now_ms()+86400000 ELSE j.lease_until END,
   dirty=c.digest IS DISTINCT FROM x#>>'{basis,digest}', checked_at=CASE WHEN c.digest=x#>>'{basis,digest}' THEN billing.now_ms() END
 FROM jsonb_array_elements(batch) x WHERE c.workspace_id=j.workspace_id AND c.organization_id=j.organization_id AND c.rule=1
   AND c.answer=(x->>'answer')::uuid AND c.version=(x->>'version')::int AND c.dirty;
 RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM jsonb_array_elements(batch) x JOIN data.answer_lab_check c
   ON c.workspace_id=j.workspace_id AND c.rule=1 AND c.answer=(x->>'answer')::uuid AND c.dirty AND c.expires_at=j.lease_until);
END $$;

-- Poll in the server transaction that publishes the next pg-boss delivery.
CREATE FUNCTION jobs.answer_lab_tick() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.answer_lab; s app.workspace; now_ms bigint:=billing.now_ms(); ready jsonb:='[]'; ident uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.answer_lab')) THEN RETURN ready; END IF;
 FOR ident IN SELECT id FROM jobs.answer_lab WHERE state IN ('queued','running','waiting') AND
   (stop OR deadline<=now_ms OR epoch<>app.config('epoch')::uuid OR (state='running' AND lease_until<=now_ms)
     OR (state='queued' AND coalesce(lease_until,created_at+90000)<=now_ms)) ORDER BY deadline LIMIT 20 LOOP
   PERFORM billing.lock_text_order(ident);
   SELECT * INTO j FROM jobs.answer_lab WHERE id=ident AND state IN ('queued','running','waiting') FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN CONTINUE; END IF;
   IF j.stop OR j.epoch<>app.config('epoch')::uuid OR j.deadline<=now_ms OR j.attempts>=3
     OR EXISTS(SELECT FROM jobs.answer_lab_part WHERE job_id=j.id AND state='sent') THEN
     PERFORM jobs.answer_lab_close(j,CASE WHEN j.stop THEN 'cancelled' WHEN j.attempts>=3 THEN 'interrupted' ELSE 'expired' END);
   ELSIF j.state IN ('queued','running') AND coalesce(j.lease_until,j.created_at+90000)<=now_ms THEN
     UPDATE jobs.answer_lab SET delivery=gen_random_uuid(),state='queued',generation=NULL,lease_until=now_ms+90000 WHERE id=j.id RETURNING * INTO j;
     ready:=ready||jobs.answer_lab_delivery(j);
   END IF;
 END LOOP;
 DELETE FROM jobs.answer_lab WHERE id IN (SELECT id FROM jobs.answer_lab WHERE (state='preview' AND (stop OR deadline<=now_ms OR epoch<>app.config('epoch')::uuid))
   OR (purpose='calibrate' AND state IN ('finished','failed','stopped')) LIMIT 100);
 DELETE FROM data.answer_lab_text WHERE id IN (SELECT id FROM data.answer_lab_text WHERE expires_at<=now_ms LIMIT 100);
 UPDATE data.answer_lab SET result=result-'proof'-'gaps' WHERE id IN (SELECT id FROM data.answer_lab WHERE created_at<=now_ms-86400000
   AND result ? 'proof' AND EXISTS(SELECT FROM jsonb_array_elements(result->'proof') p WHERE p->>'own'='false' AND (p->>'at')::bigint<=now_ms-86400000) LIMIT 50);
 WITH expired AS (UPDATE data.answer_lab SET removed=true,input='{}',sources='{}',result=NULL,question='-',selection=NULL,target=NULL
   WHERE id IN (SELECT id FROM data.answer_lab WHERE expires_at<=now_ms AND NOT removed LIMIT 50) RETURNING id,workspace_id)
 UPDATE jobs.answer_lab_part p SET result=NULL FROM jobs.answer_lab t JOIN expired x ON x.id=t.run_id AND x.workspace_id=t.workspace_id
 WHERE p.job_id=t.id AND p.workspace_id=t.workspace_id;
 DELETE FROM data.answer_lab WHERE id IN (SELECT r.id FROM data.answer_lab r WHERE r.removed
   AND NOT EXISTS(SELECT FROM jobs.answer_lab t WHERE t.run_id=r.id AND t.state IN ('queued','running','waiting','unknown')) LIMIT 50);
 DELETE FROM data.answer_lab_check WHERE ctid IN (SELECT c.ctid FROM data.answer_lab_check c JOIN data.visibility_answer a USING(workspace_id,answer)
   WHERE a.measured_at<now_ms-7776000000 OR c.rule<>1 LIMIT 100);
 INSERT INTO data.answer_lab_check(workspace_id,organization_id,answer,rule,version,dirty)
 SELECT a.workspace_id,b.organization_id,a.answer,1,a.version,true FROM data.visibility_answer a JOIN app.workspace b ON b.id=a.workspace_id
 WHERE a.measured_at>=now_ms-7776000000 AND a.counted_at IS NOT NULL AND NOT EXISTS(
   SELECT FROM data.answer_lab_check c WHERE c.answer=a.answer AND c.workspace_id=a.workspace_id AND c.rule=1) LIMIT 100 ON CONFLICT DO NOTHING;
 UPDATE data.answer_lab_check SET dirty=true WHERE ctid IN (SELECT ctid FROM data.answer_lab_check WHERE NOT dirty AND expires_at<=now_ms LIMIT 100);
 SELECT b.* INTO s FROM app.workspace b WHERE jobs.schedule_module_enabled(b.organization_id,'visibility',b.id) AND app.closure_state(b.id) IS NULL
 AND NOT EXISTS(SELECT FROM jobs.answer_lab t WHERE t.workspace_id=b.id AND t.purpose='calibrate' AND t.state IN ('queued','running'))
 AND EXISTS(SELECT FROM data.answer_lab_check c JOIN data.answer_lab_sample(b.id) a ON a.answer=c.answer
   WHERE c.workspace_id=b.id AND c.dirty AND c.rule=1) ORDER BY b.id LIMIT 1 FOR SHARE SKIP LOCKED;
 IF FOUND THEN
   INSERT INTO jobs.answer_lab(id,workspace_id,organization_id,customer_id,purpose,actor,buyer_hash,stamp,epoch,delivery,created_at,deadline,state,stop,attempts)
   VALUES(gen_random_uuid(),s.id,s.organization_id,s.customer_id,'calibrate','system','','',app.config('epoch')::uuid,gen_random_uuid(),now_ms,now_ms+900000,'queued',false,0) RETURNING * INTO j;
   ready:=ready||jobs.answer_lab_delivery(j);
 END IF;
 RETURN ready;
END $$;

CREATE FUNCTION data.answer_lab_candidates(w uuid) RETURNS TABLE(run_id uuid,gap_no integer,ref text,at_ms bigint,finding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id,(n-1)::int,data.data_fingerprint(jsonb_build_array('answer_lab',w,data.claim_key(r.question),r.target,data.claim_key(q.term),g->>'kind')),r.created_at,
   jsonb_build_object('source','answer_lab','number',r.number,'url',r.target,'question',r.question,'speaker',coalesce(r.speaker,a.speaker),
     'search',q.term,'gap',g->>'kind','rank',(SELECT p->'rank' FROM jsonb_array_elements(data.answer_lab_result(r)->'proof') p WHERE p->'search'=g->'search' AND p->>'own'='true'
       AND EXISTS(SELECT FROM jsonb_array_elements(data.answer_lab_result(r)->'fit') f WHERE f->'selected'<>'null') ORDER BY (p->>'rank')::int LIMIT 1),
     'passage',coalesce(g#>>'{here,passage}',g#>>'{there,passage}'),'cited',a.cited)
 FROM data.answer_lab r CROSS JOIN LATERAL jsonb_array_elements(data.answer_lab_result(r)->'gaps') WITH ORDINALITY t(g,n)
 CROSS JOIN LATERAL (SELECT CASE WHEN g->>'search'='0' THEN r.question ELSE r.sources->'searches'->((g->>'search')::int-1)->>'text' END term) q
 LEFT JOIN LATERAL (SELECT data.answer_lab_speaker(b) speaker,EXISTS(SELECT FROM data.visibility_citation c WHERE c.workspace_id=w AND c.answer=b.answer AND c.kind='cited' AND c.url=r.target) cited
   FROM data.answer_lab_answers(w) b WHERE (r.sources->'answers') ? b.answer::text ORDER BY b.measured_at DESC,b.answer LIMIT 1) a ON true
 WHERE r.workspace_id=w AND r.target IS NOT NULL AND r.state IN ('ready','partial','stopped') AND data.answer_lab_access(r) AND jobs.answer_lab_fresh(r)
   AND data.expiry(r.created_at)>billing.now_ms() AND q.term IS NOT NULL AND coalesce(g#>>'{here,passage}',g#>>'{there,passage}') IS NOT NULL
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.result->'proof') p WHERE p->>'own'='false' AND (p->>'at')::bigint<=billing.now_ms()-86400000)
   AND (app.channel()='app' OR app.grant_allows(w,'actions','read'))
$$;
CREATE FUNCTION data.answer_lab_suggestion(w uuid,team uuid,v jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.answer_lab;
BEGIN
 PERFORM data.lock_site(w);
 IF NOT data.answer_lab_scope(w,'read') OR team IS DISTINCT FROM app.config('org')::uuid OR (app.channel()<>'app' AND NOT app.grant_allows(w,'actions','write')) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.answer_lab WHERE id=(v->>'id')::uuid AND workspace_id=w AND organization_id=team AND data.answer_lab_access(answer_lab) FOR UPDATE;
 IF NOT FOUND THEN RAISE SQLSTATE 'CF404'; END IF;
 IF r.revision IS DISTINCT FROM (v->>'revision')::int THEN RAISE SQLSTATE 'CF410'; END IF;
 RETURN (SELECT ref FROM data.answer_lab_candidates(w) WHERE run_id=r.id AND gap_no=(v->>'gap')::int);
END $$;

-- The receipt path never returns passages, even when the buyer still has access.
CREATE FUNCTION jobs.answer_lab_receipt(ref uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('lease',jobs.answer_lab_lease(j),'operationId',p.operation_id,'receiptId',p.receipt_id)
 FROM jobs.answer_lab j JOIN jobs.answer_lab_part p ON p.job_id=j.id AND p.workspace_id=j.workspace_id AND p.organization_id=j.organization_id
 WHERE j.order_id=ref AND j.state='unknown' AND j.epoch=app.config('epoch')::uuid AND j.generation IS NOT NULL AND p.state IN ('sent','unknown')
$$;

-- An admission can only commit together with its own reservation.
CREATE FUNCTION jobs.answer_lab_reserved() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.answer_lab j WHERE j.order_id=NEW.id AND j.actor=NEW.actor AND j.workspace_id=NEW.workspace_id
   AND j.organization_id=NEW.organization_id AND j.customer_id=NEW.customer_id AND j.epoch=app.config('epoch')::uuid
   AND (j.plan->>'maximumCents')::integer=NEW.maximum_cents AND j.plan->>'channel'='selfhost') THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER lab_reserved AFTER INSERT ON jobs.company_brief DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (NEW.source='answer_lab') EXECUTE FUNCTION jobs.answer_lab_reserved();

CREATE FUNCTION data.answer_lab_text_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=coalesce(NEW.workspace_id,OLD.workspace_id); address text:=coalesce(NEW.page,OLD.page);
BEGIN
 UPDATE data.answer_lab_check c SET dirty=true,checked_at=NULL,expires_at=NULL WHERE c.workspace_id=w AND c.rule=1 AND EXISTS(
   SELECT FROM data.visibility_answer a JOIN data.visibility_answer b ON a.workspace_id=b.workspace_id AND data.claim_key(a.question)=data.claim_key(b.question)
   JOIN data.visibility_citation x ON x.workspace_id=w AND x.answer=b.answer AND x.url=address AND x.kind='cited'
   WHERE a.workspace_id=w AND a.answer=c.answer);
 RETURN NULL;
END $$;
CREATE TRIGGER lab_text_added AFTER INSERT ON data.answer_lab_text FOR EACH ROW WHEN (NEW.origin='cited') EXECUTE FUNCTION data.answer_lab_text_changed();
CREATE TRIGGER lab_text_gone AFTER DELETE ON data.answer_lab_text FOR EACH ROW WHEN (OLD.origin='cited') EXECUTE FUNCTION data.answer_lab_text_changed();

REVOKE ALL ON FUNCTION
 data.answer_lab_tenant(),jobs.answer_lab_direct(),data.answer_lab_scope(uuid,text),data.answer_lab_content(uuid),
 data.answer_lab_speaker(data.visibility_answer),data.answer_lab_answers(uuid),data.answer_lab_access(data.answer_lab,boolean),
 data.answer_lab_seed(data.answer_lab),jobs.answer_lab_delivery(jobs.answer_lab),jobs.answer_lab_priced(jsonb),
 jobs.answer_lab_new(data.answer_lab,uuid,text,jsonb,text),data.answer_lab_start(uuid,uuid,jsonb),jobs.answer_lab_fresh(data.answer_lab),
 jobs.answer_lab_allowed(jobs.answer_lab),jobs.answer_lab_lease(jobs.answer_lab),jobs.answer_lab_lock(jsonb),
 jobs.answer_lab_claim(jsonb),jobs.answer_lab_allow(jsonb,boolean),jobs.answer_lab_work(jsonb,text,jsonb),
 jobs.answer_lab_models(uuid),jobs.answer_lab_buy(uuid,uuid,uuid,jsonb,boolean),jobs.answer_lab_close(jobs.answer_lab,text),
 jobs.answer_lab_finish(jsonb,jsonb,jsonb),jobs.answer_lab_next(),data.answer_lab_row(data.answer_lab),
 data.answer_lab_read(uuid,uuid,jsonb,text),data.answer_lab_change(uuid,uuid,text,jsonb),jobs.answer_lab_stop_site(),
 data.answer_lab_dirty(),data.answer_lab_sample(uuid),data.answer_lab_scores(uuid,uuid,text),
 jobs.answer_lab_cases(jsonb),jobs.answer_lab_tick(),data.answer_lab_candidates(uuid),data.answer_lab_result(data.answer_lab),
 data.answer_lab_suggestion(uuid,uuid,jsonb),jobs.answer_lab_receipt(uuid),jobs.answer_lab_reserved(),
 data.answer_lab_text_changed(),jobs.brief_words(text),jobs.brief_shown(uuid,text),jobs.answer_lab_progress(uuid)
 FROM PUBLIC,cf_worker,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION data.answer_lab_start(uuid,uuid,jsonb),data.answer_lab_read(uuid,uuid,jsonb,text),data.answer_lab_change(uuid,uuid,text,jsonb),
 data.answer_lab_suggestion(uuid,uuid,jsonb),data.answer_lab_scores(uuid,uuid,text),jobs.answer_lab_models(uuid),jobs.answer_lab_buy(uuid,uuid,uuid,jsonb,boolean),
 jobs.answer_lab_next(),jobs.answer_lab_tick(),jobs.answer_lab_receipt(uuid),jobs.answer_lab_finish(jsonb,jsonb,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.answer_lab_claim(jsonb),jobs.answer_lab_cases(jsonb) TO cf_worker;
GRANT EXECUTE ON FUNCTION jobs.answer_lab_allow(jsonb,boolean),jobs.answer_lab_work(jsonb,text,jsonb) TO cf_app,cf_worker;
