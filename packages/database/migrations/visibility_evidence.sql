-- One countable row for each AI answer: where it came from, whether it names and cites the own
-- brand, and which links and brands it contains. The answer itself stays in data.document.
-- The words and links are read by one rule only, answerFindings in contracts/src/visibility.ts.
-- SQL never repeats it: a new answer waits here with rule 0 until the server has counted it.
CREATE TABLE data.visibility_answer (
  workspace_id uuid NOT NULL,
  answer uuid NOT NULL,
  prompt uuid NOT NULL,
  -- The text that was asked. Empty when it cannot be proven any more, never a later text.
  question text,
  provider text,
  model text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('api','app','search','unknown')),
  measured_at bigint NOT NULL,
  -- The run of a schedule or of several questions that ordered this answer.
  run uuid,
  -- Empty until counted, and after it when the stored answer could not be read.
  mentioned boolean,
  cited boolean,
  counted_at bigint,
  rule smallint NOT NULL DEFAULT 0 CHECK (rule>=0),
  -- Rises with every reset, so a count from before the reset is never stored.
  version integer NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id,answer),
  FOREIGN KEY (workspace_id,answer) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE,
  CHECK ((rule=0)=(counted_at IS NULL)),
  CHECK ((mentioned IS NULL)=(cited IS NULL))
);
CREATE INDEX visibility_answer_measured ON data.visibility_answer(workspace_id,measured_at);
CREATE INDEX visibility_answer_waiting ON data.visibility_answer(rule,measured_at DESC,answer);

CREATE TABLE data.visibility_citation (
  workspace_id uuid NOT NULL,
  answer uuid NOT NULL,
  -- linkLimit in contracts/src/visibility.ts: written out, a stored link can take nine times its length.
  url text NOT NULL CHECK (length(url) BETWEEN 1 AND 10000),
  -- The address for grouping (citationPage), its host without www. and the registrable domain.
  page text NOT NULL,
  host text NOT NULL,
  domain text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cited','read')),
  place smallint NOT NULL CHECK (place BETWEEN 1 AND 100),
  -- One row for each address. The rule names every address of an answer once.
  PRIMARY KEY (workspace_id,answer,place),
  FOREIGN KEY (workspace_id,answer) REFERENCES data.visibility_answer(workspace_id,answer) ON DELETE CASCADE
);
CREATE INDEX visibility_citation_domain ON data.visibility_citation(workspace_id,domain,answer);

-- Hits only. An answer without a row for a brand neither names nor cites it.
CREATE TABLE data.visibility_mention (
  workspace_id uuid NOT NULL,
  answer uuid NOT NULL,
  domain text NOT NULL,
  own boolean NOT NULL,
  named boolean NOT NULL,
  cited boolean NOT NULL,
  PRIMARY KEY (workspace_id,answer,domain),
  FOREIGN KEY (workspace_id,answer) REFERENCES data.visibility_answer(workspace_id,answer) ON DELETE CASCADE,
  CHECK (named OR cited)
);
-- A website whose stored answers are counted again after a change of its competitors, and how far that is.
-- The server resets them in parts (data.reset_answer_counts), saving a competitor stays quick.
CREATE TABLE data.visibility_recount (
  workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
  reached uuid
);

DO $$
DECLARE t regclass;
BEGIN
 FOREACH t IN ARRAY ARRAY['data.visibility_answer','data.visibility_citation','data.visibility_mention','data.visibility_recount']::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',t);
 END LOOP;
END $$;
CREATE POLICY read_answer ON data.visibility_answer FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',false)));
CREATE POLICY read_citation ON data.visibility_citation FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',false)));
-- The other brands are the stored competitors and belong to their module as well.
CREATE POLICY read_mention ON data.visibility_mention FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',false))
   AND (own OR workspace_id=(SELECT app.module_site('competition',false))));
CREATE POLICY read_recount ON data.visibility_recount FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',false)));
GRANT SELECT ON data.visibility_recount TO cf_app;
GRANT SELECT(workspace_id,answer,prompt,question,provider,model,origin,measured_at,run,mentioned,cited,counted_at)
 ON data.visibility_answer TO cf_app;
GRANT SELECT ON data.visibility_citation,data.visibility_mention TO cf_app;

CREATE FUNCTION data.visibility_answer_origin(provider text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN provider IS NULL THEN 'unknown'
   WHEN provider IN ('google_ai_overview','google_ai_mode') THEN 'search'
   WHEN provider IN ('chatgpt_app','gemini_app') THEN 'app' ELSE 'api' END
$$;

-- An answer has the id of its run. An imported one has none, even when a person chose the id of
-- a failed run for it: the question and the model must match as well.
CREATE FUNCTION data.visibility_answer_source(d data.document) RETURNS data.visibility_answer
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; a data.visibility_answer;
BEGIN
 a.workspace_id:=d.workspace_id; a.answer:=d.id; a.prompt:=(d.body->>'prompt')::uuid;
 a.model:=d.body->>'model'; a.measured_at:=(d.body->>'observedAt')::bigint; a.rule:=0; a.version:=0;
 SELECT * INTO r FROM data.visibility_run x WHERE x.id=d.id AND x.workspace_id=d.workspace_id
   AND x.prompt=a.prompt AND x.model=a.model;
 a.provider:=r.provider; a.origin:=data.visibility_answer_origin(r.provider);
 IF r.plan IS NOT NULL THEN SELECT b.id INTO a.run FROM jobs.visibility_batch b WHERE b.id=r.plan; END IF;
 -- The free local model has no query_hash. There an untouched question is the proof.
 IF r.id IS NOT NULL THEN
   SELECT q.body->>'text' INTO a.question FROM data.document q
   WHERE q.workspace_id=d.workspace_id AND q.id=a.prompt AND q.kind='prompt'
     AND CASE WHEN r.query_hash IS NULL THEN q.updated_at<=r.started_at
       ELSE r.query_hash=data.visibility_query(q.workspace_id,q.body->>'text',q.body->>'market',q.body->>'language') END;
 END IF;
 RETURN a;
END $$;

CREATE FUNCTION data.capture_visibility_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO data.visibility_answer SELECT * FROM data.visibility_answer_source(NEW);
 RETURN NULL;
END $$;
CREATE TRIGGER capture_visibility_answer AFTER INSERT ON data.document
 FOR EACH ROW WHEN (NEW.kind='answer') EXECUTE FUNCTION data.capture_visibility_answer();

-- Another competitor or another name of one: every answer of the website is read again. No answer
-- is bought again. The own values stay visible meanwhile, a competitor cannot change them.
-- The same competitor stored for a further market changes nothing.
CREATE FUNCTION data.recount_visibility_answers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=CASE WHEN TG_OP='DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
 doc uuid:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END; was jsonb; now_is jsonb;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.kind='competitor' THEN was:=jsonb_build_array(OLD.body->'domain',OLD.body->'brand'); END IF;
 IF TG_OP<>'DELETE' AND NEW.kind='competitor' THEN now_is:=jsonb_build_array(NEW.body->'domain',NEW.body->'brand'); END IF;
 IF was IS NOT DISTINCT FROM now_is THEN RETURN NULL; END IF;
 IF (was IS NULL OR now_is IS NULL) AND EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.kind='competitor'
     AND d.id<>doc AND jsonb_build_array(d.body->'domain',d.body->'brand')=coalesce(now_is,was)) THEN RETURN NULL; END IF;
 -- A second change starts again. A website that is being erased has no row any more.
 INSERT INTO data.visibility_recount(workspace_id) SELECT s.id FROM app.workspace s WHERE s.id=w
 ON CONFLICT (workspace_id) DO UPDATE SET reached=NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER recount_visibility_saved AFTER INSERT OR UPDATE OF body ON data.document
 FOR EACH ROW WHEN (NEW.kind='competitor') EXECUTE FUNCTION data.recount_visibility_answers();
CREATE TRIGGER recount_visibility_removed AFTER DELETE ON data.document
 FOR EACH ROW WHEN (OLD.kind='competitor') EXECUTE FUNCTION data.recount_visibility_answers();

-- Resets the next part of one website. False when no website waits. A count from before its reset
-- is refused by the version, one from before the change is reset later.
CREATE FUNCTION data.reset_answer_counts(most integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.visibility_recount; n integer; last uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
   OR (most BETWEEN 1 AND 10000) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM data.visibility_recount x ORDER BY x.workspace_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 WITH part AS (
   SELECT a.answer FROM data.visibility_answer a WHERE a.workspace_id=c.workspace_id
     AND (c.reached IS NULL OR a.answer>c.reached) ORDER BY a.answer LIMIT most FOR NO KEY UPDATE
 ), done AS (
   UPDATE data.visibility_answer a SET rule=0,counted_at=NULL,version=a.version+1 FROM part p
   WHERE a.workspace_id=c.workspace_id AND a.answer=p.answer RETURNING a.answer
 ) SELECT count(*),(array_agg(d.answer ORDER BY d.answer DESC))[1] INTO n,last FROM done d;
 IF n<most THEN DELETE FROM data.visibility_recount WHERE workspace_id=c.workspace_id;
 ELSE UPDATE data.visibility_recount SET reached=last WHERE workspace_id=c.workspace_id; END IF;
 RETURN true;
END $$;

-- Newest first, new answers before those of an older rule. One statement, so the brands belong to
-- the version that is returned with each answer.
CREATE FUNCTION data.uncounted_answers(current_rule integer,most integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
   OR (current_rule>0 AND most BETWEEN 1 AND 200) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (
   WITH picked AS MATERIALIZED (
     SELECT a.workspace_id,a.answer,a.prompt,a.version,a.rule,a.measured_at FROM data.visibility_answer a
     WHERE a.rule<current_rule AND jobs.visibility_site_open(a.workspace_id)
     ORDER BY a.rule,a.measured_at DESC,a.answer LIMIT most
   )
   SELECT coalesce(jsonb_agg(jsonb_build_object('workspaceId',s.id,'domain',s.domain,
     'rivals',(SELECT coalesce(jsonb_agg(x.rival),'[]') FROM (
       SELECT DISTINCT ON (d.body->>'domain') jsonb_build_object('domain',d.body->'domain','brand',d.body->'brand') AS rival
       FROM data.document d WHERE d.workspace_id=s.id AND d.kind='competitor'
       ORDER BY d.body->>'domain',(d.body->>'brand') IS NULL,d.id) x),
     'answers',(SELECT jsonb_agg(jsonb_build_object('id',p.answer,'version',p.version,'body',d.body,
         'brand',q.body->'brand') ORDER BY p.measured_at DESC,p.answer)
       FROM picked p JOIN data.document d ON d.workspace_id=p.workspace_id AND d.id=p.answer
       LEFT JOIN data.document q ON q.workspace_id=p.workspace_id AND q.id=p.prompt AND q.kind='prompt'
       WHERE p.workspace_id=s.id))),'[]')
   FROM app.workspace s WHERE s.id IN (SELECT workspace_id FROM picked));
END $$;

-- Stores the counts of one website. An answer that was erased, reset or counted by another server
-- in the meantime is left out. A website that closes takes no more rows. The revision of the website
-- stays: nobody changed anything, so other lists, their pages and offers remain valid. The views of the
-- answers read again by themselves while answers wait.
CREATE FUNCTION data.record_answer_counts(w uuid,current_rule integer,items jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); item jsonb; n integer:=0; doc uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL OR current_rule<1
   OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>200 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace WHERE id=w FOR NO KEY UPDATE;
 IF NOT FOUND OR NOT jobs.visibility_site_open(w) THEN RETURN 0; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(items) ORDER BY value->>'id' LOOP
   doc:=(item->>'id')::uuid;
   UPDATE data.visibility_answer SET mentioned=(item->>'mentioned')::boolean,cited=(item->>'cited')::boolean,
     counted_at=at_ms,rule=current_rule
   WHERE workspace_id=w AND answer=doc AND version=(item->>'version')::integer AND rule<current_rule;
   CONTINUE WHEN NOT FOUND;
   DELETE FROM data.visibility_citation WHERE workspace_id=w AND answer=doc;
   DELETE FROM data.visibility_mention WHERE workspace_id=w AND answer=doc;
   INSERT INTO data.visibility_citation(workspace_id,answer,url,page,host,domain,kind,place)
   SELECT w,doc,l.url,l.page,l.host,l.domain,l.kind,l.place
   FROM jsonb_to_recordset(item->'links') l(url text,page text,host text,domain text,kind text,place smallint);
   INSERT INTO data.visibility_mention(workspace_id,answer,domain,own,named,cited)
   SELECT w,doc,b.domain,b.own,b.named,b.cited
   FROM jsonb_to_recordset(item->'brands') b(domain text,own boolean,named boolean,cited boolean);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;

REVOKE ALL ON FUNCTION data.visibility_answer_origin(text),data.visibility_answer_source(data.document),
 data.capture_visibility_answer(),data.recount_visibility_answers(),data.reset_answer_counts(integer),data.uncounted_answers(integer,integer),
 data.record_answer_counts(uuid,integer,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.reset_answer_counts(integer),data.uncounted_answers(integer,integer),data.record_answer_counts(uuid,integer,jsonb) TO cf_app;

-- Answers from before. The server counts them in blocks, new ones first.
INSERT INTO data.visibility_answer
SELECT s.* FROM data.document d CROSS JOIN LATERAL data.visibility_answer_source(d) s WHERE d.kind='answer';
