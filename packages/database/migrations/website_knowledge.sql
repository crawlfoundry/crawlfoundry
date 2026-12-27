-- Confirmed words live only in data.document. Keep evidence while those words still match.
CREATE TABLE data.knowledge_claim(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 area text NOT NULL CHECK(area IN ('brand','offer','audience','tone','locations','people_evidence',
   'products_prices','questions','competitors','taboos')),
 words text,
 page text,
 quote text,
 origin text NOT NULL CHECK(origin IN ('person','analysis')),
 state text NOT NULL DEFAULT 'proposed' CHECK(state IN ('proposed','confirmed','rejected')),
 version integer NOT NULL DEFAULT 0,
 updated_at bigint NOT NULL,
 -- When the page was read, whether the quote has left it since, and the claim a new sentence takes over from.
 read_at bigint,
 gone boolean NOT NULL DEFAULT false,
 replaces uuid,
 signature text NOT NULL,
 document_id uuid,
 field text,
 FOREIGN KEY(workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE,
 CHECK((words IS NULL)=(document_id IS NOT NULL)),
 CHECK(origin<>'analysis' OR (page IS NOT NULL AND quote IS NOT NULL))
);
CREATE INDEX knowledge_claim_site ON data.knowledge_claim(workspace_id,signature);
CREATE UNIQUE INDEX knowledge_claim_document ON data.knowledge_claim(workspace_id,document_id,coalesce(field,'')) WHERE document_id IS NOT NULL;

-- The existing brief order holds the total for all groups. No page content in the queue.
CREATE TABLE jobs.knowledge_analysis(
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 epoch uuid NOT NULL,
 stamp text NOT NULL,
 buyer_hash text NOT NULL,
 plan jsonb NOT NULL,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 state text NOT NULL CHECK(state IN ('preview','queued','running','cancelling','completed','cancelled','failed')),
 reason text CHECK(reason IN ('no_access','unreachable','invalid_response','unknown_receipt','interrupted')),
 generation uuid,
 lease_until bigint,
 attempts integer NOT NULL DEFAULT 0,
 fetching boolean NOT NULL DEFAULT false,
 sent boolean NOT NULL DEFAULT false,
 processed integer NOT NULL DEFAULT 0,
 reused integer NOT NULL DEFAULT 0,
 skipped integer NOT NULL DEFAULT 0,
 proposed integer NOT NULL DEFAULT 0,
 receipts jsonb NOT NULL DEFAULT '[]',
 -- What the finished groups cost together, so the worker can close a job without a new receipt.
 paid jsonb NOT NULL DEFAULT '{"usd":"0","supplierCents":0,"chargedCents":0}',
 CHECK(jsonb_array_length(plan->'paths') BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX knowledge_active ON jobs.knowledge_analysis(workspace_id) WHERE state IN ('queued','running','cancelling');
CREATE INDEX knowledge_recent ON jobs.knowledge_analysis(workspace_id,created_at DESC);
CREATE TABLE data.knowledge_page(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 page text NOT NULL,
 fingerprint text NOT NULL,
 PRIMARY KEY(workspace_id,page)
);
DO $$
DECLARE relation_name text;
BEGIN
 FOREACH relation_name IN ARRAY ARRAY['data.knowledge_claim','jobs.knowledge_analysis','data.knowledge_page'] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',relation_name);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation_name);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation_name);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation_name);
   INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
     SELECT max(position)+1,relation_name,'erase','workspace_id=$1',CASE relation_name WHEN 'jobs.knowledge_analysis' THEN 'organization_id=$1' END,
       NULL,'{}','website knowledge' FROM app.erasure_rule;
 END LOOP;
END $$;
INSERT INTO app.grant_opening(area,need,feature) VALUES ('knowledge','buy',''),('knowledge','buy','knowledge');

-- A program may retag a confirmed note without changing its meaning.
CREATE FUNCTION data.guard_knowledge_confirmation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_app' AND app.channel() IS DISTINCT FROM 'app' AND
    (NEW.kind='profile' OR (NEW.kind='note' AND NEW.body->>'reviewed'='true' AND
      (TG_OP='INSERT' OR OLD.title IS DISTINCT FROM NEW.title OR OLD.body-'tags' IS DISTINCT FROM NEW.body-'tags')))
   THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.guard_knowledge_confirmation() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER guard_knowledge_confirmation BEFORE INSERT OR UPDATE OF body,title ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('note','profile')) EXECUTE FUNCTION data.guard_knowledge_confirmation();

CREATE FUNCTION data.claim_key(words text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(regexp_replace(lower(normalize(words,NFKC) COLLATE pg_catalog.pg_unicode_fast),
   '[[:space:]]+',' ','g'),'UTF8')),'hex')
$$;

-- The area a note of the notes page belongs to. NULL: its category leaves the area open.
CREATE FUNCTION data.note_area(body jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN body->>'chamber'='competitor' THEN 'competitors'
   WHEN body->>'category' IN ('brand','offer','audience','tone') THEN body->>'category'
   WHEN body->>'category'='rule' THEN 'taboos' END
$$;

-- A profile contributes its actual fields, an existing note contributes one statement.
-- Long notes come whole only when one entry is looked up. OFFSET 0: the key of a text is only
-- computed for the few notes with evidence, which takes milliseconds for a long one.
-- A plan from the first days of an installation reads every claim once per note, so none is kept.
CREATE FUNCTION data.knowledge_entries(w uuid,people boolean,lookup uuid)
RETURNS TABLE(id uuid,field text,version integer,area text,words text,shortened boolean,page text,quote text,state text,origin text,
 updated_at bigint,read_at bigint,gone boolean,claim uuid,replaces uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
 SELECT d.id,v.field,d.version,coalesce(v.field,data.note_area(d.head),
     CASE WHEN c.area IN ('locations','people_evidence','products_prices','questions') THEN c.area END,'people_evidence'),
   CASE WHEN lookup IS NULL THEN left(v.words,4000) ELSE v.words END,lookup IS NULL AND length(v.words)>4000,
   coalesce(c.page,d.head->>'origin'),c.quote,
   CASE WHEN d.kind='profile' OR d.head->>'reviewed'='true' THEN 'confirmed'
     WHEN c.state='rejected' THEN 'rejected' ELSE 'proposed' END,coalesce(c.origin,'person'),d.updated_at,
   c.read_at,coalesce(c.gone,false),c.id,NULL::uuid
 FROM (SELECT x.id,x.kind,x.version,x.updated_at,x.body-'content' AS head,x.body->>'content' AS content FROM data.document x
   WHERE x.workspace_id=w AND x.kind IN ('note','profile') AND (lookup IS NULL OR x.id=lookup) OFFSET 0) d
 CROSS JOIN LATERAL (
   SELECT k AS field,d.head->>k AS words FROM unnest(ARRAY['brand','offer','audience','tone']) k WHERE d.kind='profile'
   UNION ALL SELECT NULL,d.content WHERE d.kind='note') v
 LEFT JOIN LATERAL (SELECT * FROM data.knowledge_claim x WHERE x.workspace_id=w AND x.document_id=d.id
   AND coalesce(x.field,'')=coalesce(v.field,'') OFFSET 0) c ON c.signature=data.claim_key(v.words)
 WHERE v.words IS NOT NULL AND NOT app.in_trash(w,'knowledge.document',d.id::text)
   AND (people OR d.id IN (SELECT r.id FROM data.company_ready(w) r))
 UNION ALL
 SELECT c.id,c.field,c.version,c.area,c.words,false,c.page,c.quote,c.state,c.origin,c.updated_at,c.read_at,false,c.id,c.replaces
 FROM data.knowledge_claim c WHERE people AND c.workspace_id=w AND c.document_id IS NULL AND (lookup IS NULL OR c.id=lookup)
$$;

-- previous: the confirmed statement whose own quote left the page this one was found on.
CREATE FUNCTION data.knowledge_list(w uuid,topic text,filter_state text,amount integer,skipped integer,lookup uuid,part text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH all_rows AS MATERIALIZED (SELECT * FROM data.knowledge_entries(w,app.channel()='app',lookup)
   WHERE w=app.module_site('knowledge',false)),
 selected AS (SELECT * FROM all_rows e WHERE (topic IS NULL OR e.area=topic)
   AND (filter_state IS NULL OR e.state=filter_state)
   AND (lookup IS NULL OR e.field IS NOT DISTINCT FROM part))
 SELECT jsonb_build_object('workspaceId',w,'total',(SELECT count(*) FROM selected),
   'counts',(SELECT coalesce(jsonb_agg(jsonb_build_object('area',g.area,'state',g.state,'count',g.n) ORDER BY g.area,g.state),'[]')
     FROM (SELECT area,state,count(*) AS n FROM all_rows GROUP BY area,state) g),'items',
   coalesce(jsonb_agg(jsonb_build_object('id',s.id,'field',s.field,'version',s.version,'area',s.area,
    'text',s.words,'shortened',s.shortened,'page',s.page,'quote',s.quote,'readAt',s.read_at,'state',s.state,'origin',s.origin,
    'updatedAt',s.updated_at,
    'evidenceMissing',CASE WHEN s.page IS NULL THEN 'no_source' WHEN s.quote IS NULL THEN 'no_quote' WHEN s.gone THEN 'outdated' END,
    'previous',CASE WHEN s.state='proposed' AND s.replaces IS NOT NULL THEN (
       SELECT jsonb_build_object('id',p.id,'field',p.field,'version',p.version,'text',p.words)
       FROM all_rows p WHERE p.claim=s.replaces AND p.state='confirmed' AND p.gone AND p.area=s.area) END)
    ORDER BY s.updated_at DESC,s.id,s.field),'[]'))
 FROM (SELECT * FROM selected ORDER BY updated_at DESC,id,field LIMIT least(amount,100) OFFSET skipped) s
$$;

-- An analysis reads the same sentence again whenever anything else on its page changes. What a
-- person has decided about a quote stays decided, however the model words it this time.
CREATE FUNCTION data.add_claims(w uuid,items jsonb,source text) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer; at_ms bigint:=billing.now_ms();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.knowledge'),hashtext(w::text));
 WITH entries AS (SELECT DISTINCT ON (data.claim_key(v->>'text')) v,data.claim_key(v->>'text') AS sig
    FROM jsonb_array_elements(items) v),
 known AS (SELECT c.signature AS sig FROM data.knowledge_claim c WHERE c.workspace_id=w AND (source='analysis'
     OR c.document_id IS NULL OR c.state='rejected' OR NOT app.in_trash(w,'knowledge.document',c.document_id::text))
   UNION ALL SELECT data.claim_key(t) FROM data.document d CROSS JOIN LATERAL unnest(CASE d.kind
     WHEN 'profile' THEN ARRAY[d.body->>'brand',d.body->>'offer',d.body->>'audience',d.body->>'tone']
     ELSE ARRAY[d.body->>'content'] END) t
   WHERE d.workspace_id=w AND d.kind IN ('note','profile') AND length(t)<=2000
     AND NOT app.in_trash(w,'knowledge.document',d.id::text))
 INSERT INTO data.knowledge_claim(workspace_id,area,words,page,quote,origin,signature,updated_at,read_at,replaces)
 SELECT w,v->>'area',v->>'text',v->>'page',v->>'quote',source,sig,at_ms,CASE WHEN source='analysis' THEN at_ms END,
   CASE WHEN source='analysis' THEN (v->>'replaces')::uuid END
 FROM entries e WHERE NOT EXISTS(SELECT FROM known k WHERE k.sig=e.sig)
   AND NOT EXISTS(SELECT FROM data.knowledge_claim c WHERE c.workspace_id=w AND c.quote=v->>'quote'
      AND ((c.state='rejected' AND c.page=v->>'page') OR (source='analysis' AND c.area=v->>'area')));
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n>0 THEN
   IF source='person' THEN PERFORM app.changed(w);
   ELSE
     UPDATE app.workspace s SET revision=s.revision+1 WHERE s.id=w AND EXISTS(
       SELECT FROM jobs.knowledge_analysis a WHERE a.workspace_id=s.id AND a.organization_id=s.organization_id
         AND a.state IN ('running','cancelling') AND a.sent);
     IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
     PERFORM pg_notify('cf_changes','');
   END IF;
 END IF;
 RETURN n;
END $$;
CREATE FUNCTION data.suggest_claims(w uuid,items jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 IF jsonb_array_length(items) NOT BETWEEN 1 AND 50 THEN RAISE insufficient_privilege; END IF;
 RETURN data.add_claims(w,items,'person');
END $$;

-- The caller saves the note/profile in this same transaction. Compare the version again.
CREATE FUNCTION data.review_claim(w uuid,entry jsonb,target uuid,part text,decision text,content text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate uuid:=(entry->>'id')::uuid; changed integer; before data.knowledge_claim; same data.knowledge_claim;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 IF app.channel() IS DISTINCT FROM 'app' OR decision NOT IN ('confirmed','proposed','rejected') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.knowledge'),hashtext(w::text));
 IF target IS NOT NULL THEN
   IF NOT EXISTS(SELECT FROM data.document d WHERE d.id=target AND d.workspace_id=w
      AND ((part IS NULL AND d.kind='note' AND d.body->>'content'=content AND (d.body->>'reviewed'='true')=(decision='confirmed'))
        OR (part IS NOT NULL AND d.kind='profile' AND d.body->>part=content AND decision='confirmed')))
     THEN RETURN false; END IF;
   DELETE FROM data.knowledge_claim WHERE workspace_id=w AND document_id=target AND field IS NOT DISTINCT FROM part RETURNING * INTO before;
   IF NOT EXISTS(SELECT FROM data.knowledge_claim c WHERE c.id=candidate AND c.workspace_id=w AND c.document_id IS NULL)
     AND EXISTS(SELECT FROM data.document d WHERE d.id=candidate AND d.workspace_id=w) THEN
     -- A person enters what an open proposal already says. Its evidence moves to the entry.
     IF decision='confirmed' AND entry->>'quote' IS NULL THEN
       DELETE FROM data.knowledge_claim WHERE id=(SELECT c.id FROM data.knowledge_claim c WHERE c.workspace_id=w
         AND c.document_id IS NULL AND c.state='proposed' AND c.signature=data.claim_key(content) ORDER BY c.updated_at DESC,c.id LIMIT 1)
         RETURNING * INTO same;
     END IF;
     INSERT INTO data.knowledge_claim(id,workspace_id,area,page,quote,origin,state,signature,document_id,field,updated_at,read_at,gone)
     VALUES(coalesce(before.id,gen_random_uuid()),w,entry->>'area',coalesce(same.page,entry->>'page'),coalesce(same.quote,entry->>'quote'),
       entry->>'origin',decision,data.claim_key(content),target,part,billing.now_ms(),coalesce(same.read_at,before.read_at),
       same.id IS NULL AND coalesce(before.gone,false));
     RETURN true;
   END IF;
 END IF;
 -- A rejected proposal can only be opened again.
 UPDATE data.knowledge_claim SET words=CASE WHEN target IS NULL THEN content END,document_id=target,field=part,area=entry->>'area',
   signature=data.claim_key(content),state=decision,version=version+1,updated_at=billing.now_ms()
 WHERE workspace_id=w AND id=candidate AND document_id IS NULL AND version=(entry->>'version')::integer
   AND (state='proposed' OR (state='rejected' AND decision='proposed'));
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed=1 THEN PERFORM app.changed(w); END IF;
 RETURN changed=1;
END $$;

ALTER TABLE jobs.company_brief DROP CONSTRAINT company_brief_bound,
 ADD CONSTRAINT company_brief_bound CHECK (
   source IN ('stored','address','document','review','analysis') AND (NOT automatic OR source='stored')
   AND (source='review')=(review_id IS NOT NULL)
   AND (result IS NULL OR result IN ('ready','little','failed')));

CREATE OR REPLACE FUNCTION jobs.company_brief_paid(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('cents',sum(coalesce(b.charged_cents,b.maximum_cents)),
   'exact',bool_and(b.charged_cents IS NOT NULL)) END FROM jobs.company_brief b
 WHERE b.source NOT IN ('review','analysis') AND app.module_site('knowledge',false)=w AND app.preferences(w)->>'canBuy'='true'
   AND b.workspace_id=w AND b.organization_id=app.config('org')::uuid
$$;

-- In lists, limits and invoices an analysis has a name of its own, as the answer to a review does.
CREATE OR REPLACE FUNCTION jobs.brief_tool(origin text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE origin WHEN 'review' THEN 'reviewAnswer' WHEN 'analysis' THEN 'websiteAnalysis' ELSE 'companyBrief' END
$$;
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.purchase_entries(uuid,uuid,boolean)',$a$'Antwort auf eine Rezension Vorschlag Answer to a review Suggestion'$a$,
    $b$ WHEN 'analysis' THEN 'Auswertung der Website Website analysis'$b$),
   ('billing.booking_job(uuid,text,uuid)',$a$WHEN 'review' THEN 'review_answer'$a$,$b$ WHEN 'analysis' THEN 'website_analysis'$b$),
   ('billing.monthly_usage(uuid,uuid,text)',$a$WHEN 'review_answer' THEN j.purpose$a$,$b$ WHEN 'website_analysis' THEN j.purpose$b$),
   ('jobs.run_area(text,text)',$a$WHEN 'reviewAnswer' THEN 'local'$a$,$b$ WHEN 'websiteAnalysis' THEN 'knowledge'$b$)) v(name,marker,addition) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.marker||edit.addition);
 END LOOP;
END $$;

-- A buyer can use automatic model selection here without gaining access to agent management.
CREATE FUNCTION jobs.knowledge_models(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.agent_model_desk(s.organization_id) FROM app.workspace s
 WHERE s.id=w AND w=app.module_site('knowledge',false) AND s.organization_id=app.config('org')::uuid
   AND app.preferences(w)->>'canBuy'='true' AND app.agents_enabled(s.organization_id)
$$;

-- The facts of a crawl stay out of the reach of the server, which only learns the paths.
-- Important pages come first. The core drops what says nothing about the company.
CREATE FUNCTION jobs.knowledge_pages(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('audit',a.id,'origin',coalesce(s.origin,'https://'||s.domain),'paths',coalesce((
   SELECT jsonb_agg(x.path ORDER BY x.place) FROM (
     SELECT u.path,row_number() OVER (ORDER BY u.path<>'/',p.incoming DESC,p.ordinal) AS place
     FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
     WHERE p.workspace_id=s.id AND p.audit_id=a.id AND p.status=200 AND p.facts IS NOT NULL AND u.host=0
       AND p.facts->'noindex' IS DISTINCT FROM 'true'::jsonb AND strpos(u.path,'?')=0
     ORDER BY place LIMIT 300) x),'[]'))
 FROM app.workspace s JOIN LATERAL (SELECT r.id FROM data.audit r WHERE r.workspace_id=s.id AND r.domain=s.domain
   ORDER BY r.checked_at DESC,r.revision DESC LIMIT 1) a ON true
 WHERE s.id=w AND w=app.module_site('knowledge',false) AND s.organization_id=app.config('org')::uuid
$$;

-- ended: the last analysis that read the whole selection, for "as of".
CREATE FUNCTION jobs.knowledge_status(w uuid,ref uuid,ended boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',a.id,'state',a.state,'reason',a.reason,'pages',jsonb_array_length(a.plan->'paths'),
    'processed',a.processed,'reused',a.reused,'skipped',a.skipped,'proposed',a.proposed,
    'maximumCents',b.maximum_cents,'chargedCents',b.charged_cents,'createdAt',b.created_at,'finishedAt',b.settled_at)
 FROM jobs.knowledge_analysis a JOIN jobs.company_brief b ON b.id=a.id AND b.workspace_id=a.workspace_id
 WHERE w=app.module_site('knowledge',false) AND a.workspace_id=w AND a.organization_id=app.config('org')::uuid
   AND a.epoch=app.config('epoch')::uuid AND (ref IS NULL OR a.id=ref) AND (NOT ended OR a.state='completed')
 ORDER BY (b.settled_at IS NULL) DESC,b.created_at DESC LIMIT 1
$$;

CREATE FUNCTION jobs.knowledge_preview(w uuid,ref uuid,details jsonb,until_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); result jsonb;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 PERFORM app.lock_purchase(w);
 IF app.channel() IS DISTINCT FROM 'app' THEN RAISE insufficient_privilege; END IF;
 IF details IS NOT NULL THEN
   IF until_ms NOT BETWEEN at_ms+1 AND at_ms+300000 THEN RAISE insufficient_privilege; END IF;
   DELETE FROM jobs.knowledge_analysis WHERE workspace_id=w AND state='preview' AND expires_at<=at_ms;
   INSERT INTO jobs.knowledge_analysis(id,workspace_id,organization_id,epoch,stamp,buyer_hash,plan,created_at,expires_at,state)
   VALUES(ref,w,app.config('org')::uuid,app.config('epoch')::uuid,app.config('stamp'),app.session_digest(),details,at_ms,until_ms,'preview');
 END IF;
 SELECT a.plan INTO result FROM jobs.knowledge_analysis a WHERE a.id=ref AND a.workspace_id=w
   AND a.organization_id=app.config('org')::uuid AND a.epoch=app.config('epoch')::uuid AND a.stamp=app.config('stamp')
   AND a.buyer_hash=app.session_digest() AND (a.state<>'preview' OR a.expires_at>at_ms) FOR UPDATE;
 RETURN result;
END $$;

CREATE FUNCTION jobs.queue_knowledge(w uuid,ref uuid,details jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 PERFORM app.lock_purchase(w);
 IF NOT EXISTS(SELECT FROM jobs.company_brief b JOIN app.workspace s ON s.id=b.workspace_id AND s.organization_id=b.organization_id
   WHERE b.id=ref AND b.workspace_id=w AND b.organization_id=team AND b.actor=app.config('actor') AND b.source='analysis'
     AND b.settled_at IS NULL AND b.maximum_cents=(details->>'maximumCents')::integer AND coalesce(s.origin,'https://'||s.domain)=details->>'origin'
     AND app.agents_enabled(team)) THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM jobs.knowledge_analysis a WHERE a.workspace_id=w AND a.state IN ('queued','running','cancelling')) THEN RETURN false; END IF;
 IF (jobs.agent_purchase()).kind='knowledge.analysis' AND (jobs.agent_purchase()).id=ref THEN
   INSERT INTO jobs.knowledge_analysis(id,workspace_id,organization_id,epoch,stamp,buyer_hash,plan,created_at,expires_at,state)
   VALUES(ref,w,team,app.config('epoch')::uuid,app.config('stamp'),app.session_digest(),details,at_ms,at_ms+300000,'queued');
 ELSE
   UPDATE jobs.knowledge_analysis SET state='queued',created_at=at_ms WHERE id=ref AND workspace_id=w AND organization_id=team
     AND buyer_hash=app.session_digest() AND plan=details AND expires_at>at_ms AND state='preview' AND app.channel()='app';
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- A server that waits for the pages of this lease stops waiting. The name of the lease stays secret.
CREATE FUNCTION jobs.release_knowledge(gen uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT pg_notify('cf_knowledge',jsonb_build_array(encode(sha256(convert_to(gen::text,'UTF8')),'hex'),'stop')::text) WHERE gen IS NOT NULL
$$;
-- As with every order: people stop their own, whoever manages the website stops any.
CREATE FUNCTION jobs.cancel_knowledge(w uuid,ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.knowledge_analysis;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 IF app.channel() IS DISTINCT FROM 'app' THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.knowledge_analysis SET state='cancelling',lease_until=CASE WHEN sent THEN lease_until END WHERE id=ref AND workspace_id=w
   AND organization_id=app.config('org')::uuid AND state IN ('queued','running','cancelling') RETURNING * INTO a;
 IF NOT FOUND THEN RETURN false; END IF;
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
    AND NOT EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=ref AND b.actor=app.config('actor')) THEN RAISE insufficient_privilege; END IF;
 IF NOT a.sent THEN PERFORM jobs.release_knowledge(a.generation); END IF;
 RETURN true;
END $$;

CREATE FUNCTION jobs.knowledge_allowed(a jobs.knowledge_analysis) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.company_brief b JOIN app.workspace s ON s.id=b.workspace_id AND s.organization_id=b.organization_id
   JOIN app.membership m ON m.organization_id=s.organization_id AND m.user_id=b.actor
   JOIN LATERAL app.authority(b.actor,s.id) x ON x.org=s.organization_id AND x.site=s.id
   WHERE b.id=a.id AND s.id=a.workspace_id AND s.organization_id=a.organization_id AND b.customer_id=s.customer_id
     AND a.epoch=app.config('epoch')::uuid AND app.ready() AND x.writable AND x.stamp=a.stamp AND coalesce(s.origin,'https://'||s.domain)=a.plan->>'origin'
     AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
     AND NOT jobs.buyer_signed_off(b.actor,a.buyer_hash,b.created_at)
     AND jobs.buyer_may_spend(s.id,s.organization_id,s.customer_id,b.actor,b.maximum_cents)
     AND data.company_available(s.id) AND app.agents_enabled(s.organization_id)
     AND app.agent_model_open(s.organization_id,a.plan#>>'{price,model}')
     AND jobs.company_brief_current(a.id) AND jobs.agent_may_send('brief',a.id))
$$;

-- A lease covers exactly one group. Only the server can cross the send boundary.
CREATE FUNCTION jobs.next_knowledge() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.knowledge_analysis; at_ms bigint:=billing.now_ms(); stop text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE state IN ('queued','running','cancelling')
   AND coalesce(lease_until,0)<at_ms ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 stop:=CASE WHEN a.sent THEN 'unknown_receipt' WHEN a.state='cancelling' THEN 'cancelled'
   WHEN a.attempts>=3 THEN 'interrupted' WHEN NOT jobs.knowledge_allowed(a) THEN 'no_access' END;
 UPDATE jobs.knowledge_analysis SET generation=gen_random_uuid(),lease_until=at_ms+300000,attempts=attempts+1,fetching=stop IS NULL,
   state=CASE WHEN state='cancelling' THEN state ELSE 'running' END WHERE id=a.id RETURNING * INTO a;
 RETURN jsonb_build_object('id',a.id,'generation',a.generation,'site',a.workspace_id,'org',a.organization_id,
   'plan',a.plan,'stop',stop,'processed',a.processed,'receipts',a.receipts,
   'known',coalesce((SELECT jsonb_object_agg(p.page,p.fingerprint) FROM data.knowledge_page p
     WHERE p.workspace_id=a.workspace_id AND (a.plan->'paths') ? p.page),'{}'),
   'quotes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'area',c.area,'page',c.page,'quote',c.quote) ORDER BY c.id)
     FROM data.knowledge_claim c JOIN jsonb_array_elements_text(a.plan->'paths') WITH ORDINALITY t(path,n) ON t.path=c.page
     WHERE c.workspace_id=a.workspace_id AND c.state='confirmed' AND c.quote IS NOT NULL
       AND t.n BETWEEN a.processed+1 AND a.processed+10),'[]'));
END $$;
CREATE FUNCTION jobs.fetch_knowledge() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.knowledge_analysis;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE state='running' AND fetching AND lease_until>billing.now_ms()
   AND epoch=app.config('epoch')::uuid ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT jobs.knowledge_allowed(a) THEN
   UPDATE jobs.knowledge_analysis SET generation=NULL,lease_until=NULL,fetching=false WHERE id=a.id;
   PERFORM jobs.release_knowledge(a.generation);
   RETURN NULL;
 END IF;
 UPDATE jobs.knowledge_analysis SET fetching=false WHERE id=a.id AND generation=a.generation;
 RETURN jsonb_build_object('id',a.id,'generation',a.generation,'site',a.workspace_id,'org',a.organization_id,
    'origin',a.plan->'origin','paths',(SELECT jsonb_agg(p ORDER BY n) FROM jsonb_array_elements(a.plan->'paths')
      WITH ORDINALITY t(p,n) WHERE n BETWEEN a.processed+1 AND a.processed+10));
END $$;
CREATE FUNCTION jobs.check_knowledge(ref uuid,gen uuid,w uuid,team uuid,dispatch boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.knowledge_analysis;
BEGIN
 IF (dispatch AND session_user<>'cf_app') OR (NOT dispatch AND session_user<>'cf_worker') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team
   AND state='running' AND lease_until>billing.now_ms() AND NOT fetching AND NOT sent FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT jobs.knowledge_allowed(a) THEN RETURN false; END IF;
 IF dispatch THEN
   UPDATE jobs.knowledge_analysis SET sent=true,lease_until=billing.now_ms()+240000 WHERE id=ref AND generation=gen;
 END IF;
 RETURN true;
END $$;

-- Closes the purchase with the groups that were finished. Without the receipt of the last call the
-- account of the operator keeps its reservation, and a balance pays the earlier groups only.
CREATE FUNCTION jobs.settle_knowledge(a jobs.knowledge_analysis,ending text,known boolean) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.settle_company_brief(a.id,CASE WHEN jsonb_array_length(a.receipts)>0 THEN 'ready' WHEN ending='failed' THEN 'failed' ELSE 'little' END,
   CASE WHEN known THEN (a.paid->>'supplierCents')::integer END,
   CASE WHEN known OR a.plan->>'payer'='wallet' THEN (a.paid->>'chargedCents')::integer END,
   CASE WHEN known THEN (a.paid->>'usd')::numeric END)
$$;

CREATE FUNCTION jobs.finish_knowledge(ref uuid,gen uuid,w uuid,team uuid,batch jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.knowledge_analysis; more integer:=0; n integer:=0; problem text:=batch->>'reason'; unknown boolean;
 ending text; missed integer:=0; may boolean; kept boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team
   AND state IN ('running','cancelling') AND lease_until>billing.now_ms() FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 IF NOT a.sent AND batch->'items'<>'[]'::jsonb THEN RAISE insufficient_privilege; END IF;
 -- The supplier was too busy and charged nothing, so the same group is asked again a little later.
 IF a.sent AND a.state='running' AND a.attempts<3 AND batch->'busy'='true'::jsonb THEN
   UPDATE jobs.knowledge_analysis SET sent=false,fetching=false,generation=NULL,lease_until=billing.now_ms()+30000*a.attempts WHERE id=ref;
   RETURN;
 END IF;
 may:=jobs.knowledge_allowed(a);
 unknown:=a.sent AND jsonb_typeof(batch->'total') IS DISTINCT FROM 'object';
 IF unknown THEN problem:='unknown_receipt';
 ELSIF problem IS NULL AND a.state='running' AND NOT may THEN problem:='no_access'; END IF;
 -- A usable answer is kept, also when the person cancelled meanwhile or its receipt is missing.
 kept:=a.sent AND may AND batch->'fingerprints'<>'{}'::jsonb;
 IF kept THEN
   more:=data.add_claims(w,batch->'items','analysis');
   UPDATE data.knowledge_claim c SET gone=(batch->'gone') ? c.id::text WHERE c.workspace_id=w AND c.state='confirmed'
     AND c.quote IS NOT NULL AND (batch->'fingerprints') ? c.page AND c.gone<>((batch->'gone') ? c.id::text);
   INSERT INTO data.knowledge_page(workspace_id,page,fingerprint)
     SELECT w,k,v FROM jsonb_each_text(batch->'fingerprints') f(k,v) WHERE (a.plan->'paths') ? k
     ON CONFLICT(workspace_id,page) DO UPDATE SET fingerprint=excluded.fingerprint;
 END IF;
 IF kept OR (problem IS NULL AND a.state='running') THEN
   n:=least(10,jsonb_array_length(a.plan->'paths')-a.processed);
   missed:=(batch->>'skipped')::integer;
 END IF;
 IF unknown THEN ending:='failed';
 ELSIF a.state='cancelling' THEN ending:='cancelled'; problem:=NULL;
 ELSIF problem IS NOT NULL THEN ending:='failed';
 ELSIF a.processed+n<jsonb_array_length(a.plan->'paths') THEN ending:='queued';
 ELSIF a.skipped+missed=a.processed+n THEN ending:='failed'; problem:='unreachable';
 ELSE ending:='completed'; END IF;
 UPDATE jobs.knowledge_analysis SET state=ending,reason=problem,generation=NULL,lease_until=NULL,attempts=0,fetching=false,sent=false,
   processed=processed+n,reused=reused+CASE WHEN n>0 THEN (batch->>'reused')::integer ELSE 0 END,skipped=skipped+missed,proposed=proposed+more,
   receipts=receipts||CASE WHEN kept AND NOT unknown THEN jsonb_build_array(batch->'usd') ELSE '[]'::jsonb END,
   paid=CASE WHEN NOT a.sent OR unknown THEN paid WHEN kept THEN batch->'total'
     ELSE batch->'total'||jsonb_build_object('chargedCents',batch->'spared') END
 WHERE id=ref AND generation=gen RETURNING * INTO a;
 IF ending<>'queued' THEN PERFORM jobs.settle_knowledge(a,ending,NOT unknown); END IF;
 PERFORM pg_notify('cf_changes','');
END $$;

-- A multi-group job can outlive the timeout of a single brief. The server ends it by itself. This
-- closes what it has left for hours and what lost its website.
CREATE OR REPLACE FUNCTION jobs.close_company_briefs() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ref uuid; a jobs.knowledge_analysis; lost boolean;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 FOR ref IN SELECT b.id FROM jobs.company_brief b WHERE b.settled_at IS NULL
   AND b.created_at<floor(extract(epoch FROM clock_timestamp())*1000)-600000
   AND NOT EXISTS(SELECT FROM jobs.knowledge_analysis x WHERE x.id=b.id
     AND greatest(x.created_at,coalesce(x.lease_until,0))>billing.now_ms()-7200000)
   ORDER BY b.created_at LIMIT 20 LOOP
   SELECT * INTO a FROM jobs.knowledge_analysis x WHERE x.id=ref AND x.state IN ('running','queued','cancelling') FOR UPDATE;
   IF FOUND THEN
     lost:=a.sent;
     UPDATE jobs.knowledge_analysis SET state='failed',reason=CASE WHEN lost THEN 'unknown_receipt' ELSE 'interrupted' END,
       generation=NULL,lease_until=NULL,fetching=false,sent=false WHERE id=ref;
     PERFORM jobs.settle_knowledge(a,'failed',NOT lost);
   ELSE PERFORM jobs.settle_company_brief(ref,'failed',NULL,NULL,NULL); END IF;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION data.claim_key(text),data.note_area(jsonb),data.knowledge_entries(uuid,boolean,uuid),data.add_claims(uuid,jsonb,text),
 data.knowledge_list(uuid,text,text,integer,integer,uuid,text),data.suggest_claims(uuid,jsonb),
 data.review_claim(uuid,jsonb,uuid,text,text,text),jobs.knowledge_models(uuid),jobs.knowledge_pages(uuid),jobs.knowledge_status(uuid,uuid,boolean),
 jobs.knowledge_preview(uuid,uuid,jsonb,bigint),jobs.queue_knowledge(uuid,uuid,jsonb),jobs.cancel_knowledge(uuid,uuid),
 jobs.release_knowledge(uuid),jobs.settle_knowledge(jobs.knowledge_analysis,text,boolean),
 jobs.knowledge_allowed(jobs.knowledge_analysis),jobs.next_knowledge(),jobs.fetch_knowledge(),
 jobs.check_knowledge(uuid,uuid,uuid,uuid,boolean),jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.knowledge_list(uuid,text,text,integer,integer,uuid,text),data.suggest_claims(uuid,jsonb),
 data.review_claim(uuid,jsonb,uuid,text,text,text),jobs.knowledge_models(uuid),jobs.knowledge_pages(uuid),jobs.knowledge_status(uuid,uuid,boolean),
 jobs.knowledge_preview(uuid,uuid,jsonb,bigint),jobs.queue_knowledge(uuid,uuid,jsonb),jobs.cancel_knowledge(uuid,uuid),
 jobs.next_knowledge(),jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.fetch_knowledge() TO cf_worker;
GRANT EXECUTE ON FUNCTION jobs.check_knowledge(uuid,uuid,uuid,uuid,boolean) TO cf_app,cf_worker;
