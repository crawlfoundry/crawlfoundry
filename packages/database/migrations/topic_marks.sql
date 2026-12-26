-- Topics of AI questions that somebody marked as important, only to sort and filter them. No figure
-- reads this table. The mark belongs to the name, whatever case it is written in: it stays while the
-- questions of a topic wait in the trash.
CREATE TABLE data.visibility_topic_mark (
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name=lower(btrim(name)) AND length(name) BETWEEN 1 AND 160),
  PRIMARY KEY (workspace_id,name)
);
ALTER TABLE data.visibility_topic_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.visibility_topic_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.visibility_topic_mark TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.visibility_topic_mark FROM PUBLIC,cf_app,cf_worker;
CREATE POLICY read_own ON data.visibility_topic_mark FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',false)));
CREATE POLICY add_own ON data.visibility_topic_mark FOR INSERT TO cf_app
 WITH CHECK (workspace_id=(SELECT app.module_site('visibility',true)));
CREATE POLICY remove_own ON data.visibility_topic_mark FOR DELETE TO cf_app
 USING (workspace_id=(SELECT app.module_site('visibility',true)));
GRANT SELECT,INSERT,DELETE ON data.visibility_topic_mark TO cf_app;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.visibility_topic_mark','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;
