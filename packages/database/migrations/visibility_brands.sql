-- How people write the own brand, and the topics of the questions. Neither raises the revision of the
-- website: nothing an open price or a running order refers to changes with them.
CREATE TABLE data.visibility_brand (
  workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
  -- One brand. A question about any of these names counts every one of them.
  names text[] NOT NULL CHECK (cardinality(names)<=20),
  -- Phrases that contain a name and mean something else.
  excludes text[] NOT NULL CHECK (cardinality(excludes)<=20),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_at bigint NOT NULL
);
-- Beside the question, not inside: its version and the proof of the asked text stay as they are.
CREATE TABLE data.visibility_topic (
  workspace_id uuid NOT NULL,
  prompt uuid NOT NULL,
  topic text NOT NULL CHECK (topic=btrim(topic) AND length(topic) BETWEEN 1 AND 80),
  PRIMARY KEY (workspace_id,prompt),
  FOREIGN KEY (workspace_id,prompt) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX visibility_topic_name ON data.visibility_topic(workspace_id,lower(topic));

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['data.visibility_brand','data.visibility_topic'] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',t);
   EXECUTE format('CREATE POLICY read_own ON %s FOR SELECT TO cf_app USING (workspace_id=(SELECT app.module_site(''visibility'',false)))',t);
   EXECUTE format('CREATE POLICY add_own ON %s FOR INSERT TO cf_app WITH CHECK (workspace_id=(SELECT app.module_site(''visibility'',true)))',t);
   EXECUTE format('CREATE POLICY change_own ON %s FOR UPDATE TO cf_app USING (workspace_id=(SELECT app.module_site(''visibility'',true)))
     WITH CHECK (workspace_id=(SELECT app.module_site(''visibility'',true)))',t);
 END LOOP;
END $$;
CREATE POLICY remove_own ON data.visibility_topic FOR DELETE TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',true)));
-- An approved agent reads the same figures, so it needs the spellings behind them.
CREATE POLICY shared_brand ON data.visibility_brand FOR SELECT TO cf_app
 USING (workspace_id=nullif(app.config('site'),'')::uuid AND 'visibility'=ANY(app.measurement_features(workspace_id)));
GRANT SELECT,INSERT,UPDATE(names,excludes,version,updated_at) ON data.visibility_brand TO cf_app;
GRANT SELECT,INSERT,UPDATE(topic),DELETE ON data.visibility_topic TO cf_app;

-- Only a question has a topic.
CREATE FUNCTION data.check_visibility_topic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=NEW.workspace_id AND d.id=NEW.prompt AND d.kind='prompt')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_visibility_topic BEFORE INSERT ON data.visibility_topic
 FOR EACH ROW EXECUTE FUNCTION data.check_visibility_topic();

-- Other spellings: every stored answer is read again, none is bought again. Until then the figures of
-- before stay and count as waiting.
CREATE FUNCTION data.recount_visibility_brand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.names,OLD.excludes)=(NEW.names,NEW.excludes) THEN RETURN NULL; END IF;
 INSERT INTO data.visibility_recount(workspace_id) VALUES (NEW.workspace_id)
 ON CONFLICT (workspace_id) DO UPDATE SET reached=NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER recount_visibility_brand AFTER INSERT OR UPDATE ON data.visibility_brand
 FOR EACH ROW EXECUTE FUNCTION data.recount_visibility_brand();
REVOKE ALL ON FUNCTION data.check_visibility_topic(),data.recount_visibility_brand() FROM PUBLIC,cf_app,cf_worker;

-- As in visibility_evidence.sql, now with the further spellings of a competitor.
CREATE OR REPLACE FUNCTION data.recount_visibility_answers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=CASE WHEN TG_OP='DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
 doc uuid:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END; was jsonb; now_is jsonb;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.kind='competitor' THEN was:=jsonb_build_array(OLD.body->'domain',OLD.body->'brand',OLD.body->'names'); END IF;
 IF TG_OP<>'DELETE' AND NEW.kind='competitor' THEN now_is:=jsonb_build_array(NEW.body->'domain',NEW.body->'brand',NEW.body->'names'); END IF;
 IF was IS NOT DISTINCT FROM now_is THEN RETURN NULL; END IF;
 IF (was IS NULL OR now_is IS NULL) AND EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.kind='competitor'
     AND d.id<>doc AND jsonb_build_array(d.body->'domain',d.body->'brand',d.body->'names')=coalesce(now_is,was)) THEN RETURN NULL; END IF;
 -- A second change starts again. A website that is being erased has no row any more.
 INSERT INTO data.visibility_recount(workspace_id) SELECT s.id FROM app.workspace s WHERE s.id=w
 ON CONFLICT (workspace_id) DO UPDATE SET reached=NULL;
 RETURN NULL;
END $$;

-- As in visibility_evidence.sql, now with the spellings of the own brand (own) and of the competitors (names).
CREATE OR REPLACE FUNCTION data.uncounted_answers(current_rule integer,most integer) RETURNS jsonb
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
     'own',(SELECT jsonb_build_object('names',b.names,'excludes',b.excludes) FROM data.visibility_brand b WHERE b.workspace_id=s.id),
     'rivals',(SELECT coalesce(jsonb_agg(x.rival),'[]') FROM (
       SELECT DISTINCT ON (d.body->>'domain') jsonb_build_object('domain',d.body->'domain','brand',d.body->'brand',
         'names',coalesce(d.body->'names','[]'::jsonb)) AS rival
       FROM data.document d WHERE d.workspace_id=s.id AND d.kind='competitor'
       ORDER BY d.body->>'domain',(d.body->>'brand') IS NULL,d.id) x),
     'answers',(SELECT jsonb_agg(jsonb_build_object('id',p.answer,'version',p.version,'body',d.body,
         'brand',q.body->'brand') ORDER BY p.measured_at DESC,p.answer)
       FROM picked p JOIN data.document d ON d.workspace_id=p.workspace_id AND d.id=p.answer
       LEFT JOIN data.document q ON q.workspace_id=p.workspace_id AND q.id=p.prompt AND q.kind='prompt'
       WHERE p.workspace_id=s.id))),'[]')
   FROM app.workspace s WHERE s.id IN (SELECT workspace_id FROM picked));
END $$;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}',v.note FROM (VALUES
 (1,'data.visibility_brand','erase','workspace_id=$1',''),
 (2,'data.visibility_topic','cascade',NULL,'with data.document')) v(n,relation,mode,site,note);
