-- Keyword organization: planning fields (target page, priority), first-class
-- manual & rule-based smart lists, and saved filter views per workspace.
ALTER TABLE data.keyword
 ADD COLUMN target_page text,
 ADD COLUMN priority text;

ALTER TABLE data.keyword
 ADD CONSTRAINT keyword_planning_bound CHECK (
   (target_page IS NULL OR (length(target_page) BETWEEN 1 AND 1024 AND target_page ~ '^https?://' AND target_page !~ '[[:cntrl:][:space:]\\?#]'))
   AND (priority IS NULL OR priority IN ('high','medium','low'))
 );

CREATE INDEX keyword_priority ON data.keyword(workspace_id, priority) WHERE priority IS NOT NULL;

GRANT INSERT(target_page,priority), UPDATE(target_page,priority) ON data.keyword TO cf_app;

CREATE TABLE data.keyword_list (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 name text NOT NULL,
 mode text NOT NULL DEFAULT 'manual',
 rules jsonb,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT keyword_list_unique UNIQUE (workspace_id, name),
 CONSTRAINT keyword_list_bound CHECK (
   length(name) BETWEEN 1 AND 80
   AND name = btrim(name)
   AND name !~ '[[:cntrl:]]'
   AND mode IN ('manual','smart')
   AND ((mode = 'manual' AND rules IS NULL) OR (mode = 'smart' AND jsonb_typeof(rules) = 'object'))
   AND created_at > 0
   AND updated_at >= created_at
 )
);
CREATE INDEX keyword_list_workspace ON data.keyword_list(workspace_id, name);

ALTER TABLE data.keyword_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_list FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword_list TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY keyword_list_select ON data.keyword_list FOR SELECT TO cf_app
 USING (workspace_id = app.module_site('keywords', false));
CREATE POLICY keyword_list_change ON data.keyword_list FOR ALL TO cf_app
 USING (workspace_id = app.module_site('keywords', true))
 WITH CHECK (workspace_id = app.module_site('keywords', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON data.keyword_list TO cf_app;

INSERT INTO data.keyword_list (workspace_id, name, mode, rules, created_at, updated_at)
SELECT k.workspace_id, l.name, 'manual', NULL, min(k.created_at), greatest(min(k.created_at), max(k.updated_at))
FROM data.keyword k
CROSS JOIN LATERAL unnest(k.lists) AS l(name)
WHERE length(l.name) BETWEEN 1 AND 80 AND l.name = btrim(l.name) AND l.name !~ '[[:cntrl:]]'
GROUP BY k.workspace_id, l.name
ON CONFLICT (workspace_id, name) DO NOTHING;

CREATE TABLE data.keyword_saved_view (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 name text NOT NULL,
 state jsonb NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT keyword_saved_view_unique UNIQUE (workspace_id, name),
 CONSTRAINT keyword_saved_view_bound CHECK (
   length(name) BETWEEN 1 AND 60
   AND name = btrim(name)
   AND name !~ '[[:cntrl:]]'
   AND jsonb_typeof(state) = 'object'
   AND created_at > 0
   AND updated_at >= created_at
 )
);
CREATE INDEX keyword_saved_view_workspace ON data.keyword_saved_view(workspace_id, name);

ALTER TABLE data.keyword_saved_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_saved_view FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword_saved_view TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY keyword_saved_view_select ON data.keyword_saved_view FOR SELECT TO cf_app
 USING (workspace_id = app.module_site('keywords', false));
CREATE POLICY keyword_saved_view_change ON data.keyword_saved_view FOR ALL TO cf_app
 USING (workspace_id = app.module_site('keywords', true))
 WITH CHECK (workspace_id = app.module_site('keywords', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON data.keyword_saved_view TO cf_app;
