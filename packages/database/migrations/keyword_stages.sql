-- Board columns per website: free names, colors and order instead of five fixed
-- stages. A keyword keeps the key of its column. The five standard columns keep
-- their keys and a localized name until someone renames them (name IS NULL).
ALTER TABLE data.keyword DROP CONSTRAINT keyword_workflow_bound;
ALTER TABLE data.keyword
 ADD CONSTRAINT keyword_workflow_bound CHECK (
   status ~ '^[a-z][a-z0-9_]{0,39}$'
   AND data.keyword_tags_valid(tags)
 );

CREATE TABLE data.keyword_stage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 key text NOT NULL,
 name text,
 color text NOT NULL,
 position integer NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT keyword_stage_key UNIQUE (workspace_id, key),
 CONSTRAINT keyword_stage_bound CHECK (
   key ~ '^[a-z][a-z0-9_]{0,39}$'
   AND (name IS NULL OR (length(name) BETWEEN 1 AND 40 AND name = btrim(name) AND name !~ '[[:cntrl:]]'))
   AND color IN ('teal','green','blue','purple','pink','red','amber','slate')
   AND position BETWEEN 0 AND 99
   AND created_at > 0
   AND updated_at >= created_at
 )
);

ALTER TABLE data.keyword_stage ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_stage FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword_stage TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY keyword_stage_select ON data.keyword_stage FOR SELECT TO cf_app
 USING (workspace_id = app.module_site('keywords', false));
CREATE POLICY keyword_stage_change ON data.keyword_stage FOR ALL TO cf_app
 USING (workspace_id = app.module_site('keywords', true))
 WITH CHECK (workspace_id = app.module_site('keywords', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON data.keyword_stage TO cf_app;

-- Every website with keywords gets the five standard columns once (idempotent).
-- Websites without rows read the same five columns until their first change.
INSERT INTO data.keyword_stage (workspace_id, key, name, color, position, created_at, updated_at)
SELECT w.workspace_id, d.key, NULL, d.color, d.position, w.at, w.at
FROM (SELECT workspace_id, min(created_at) AS at FROM data.keyword GROUP BY workspace_id) w
CROSS JOIN (VALUES ('backlog','slate',0),('researched','blue',1),('in_progress','amber',2),
  ('published','teal',3),('archived','red',4)) AS d(key, color, position)
ON CONFLICT (workspace_id, key) DO NOTHING;
